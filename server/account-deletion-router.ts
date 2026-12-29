import { and, desc, eq, gt, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { accountDeletionRequests as requests } from "@db/schema";
import { adminQuery, createRouter, publicQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { executeAccountDeletion } from "./account-deletion-exec";

const roles = z.enum(["customer", "merchant", "driver", "commercial"]);
const email = z.string().email();
const contact = z.string().trim().max(254).transform((value, ctx) => {
  if (email.safeParse(value).success) return value.toLowerCase();
  const phone = value.replace(/[\s().-]/g, "");
  if (/^\+[1-9]\d{7,14}$/.test(phone)) return phone;
  ctx.addIssue({ code: "custom", message: "Usa tu correo registrado o tu teléfono con código de país (+56, +593, etc.)." });
  return z.NEVER;
});

function rejectCrossSite(req: Request) {
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  const requestHost = req.headers.get("host") || new URL(req.url).host;
  if ((site && site !== "same-origin" && site !== "none") ||
      (origin && origin !== "https://" + requestHost && origin !== "http://" + requestHost)) {
    throw new TRPCError({ code: "FORBIDDEN" });
  }
}

function transitionFailed(): never {
  throw new TRPCError({ code: "CONFLICT", message: "La solicitud cambió. Recarga la bandeja antes de continuar." });
}

export const accountDeletionRouter = createRouter({
  submit: publicQuery.input(z.object({
    reference: z.string().uuid(),
    accountRole: roles,
    accountContact: contact,
    confirm: z.literal(true),
  })).mutation(async ({ ctx, input }) => {
    rejectCrossSite(ctx.req);
    ctx.resHeaders.set("Cache-Control", "no-store");
    const { reference, accountRole, accountContact } = input;
    await getDb().transaction(async (tx) => {
      // Limit repeats without exposing whether the account actually exists.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(623741086, hashtext(${accountRole + ":" + accountContact}))`);
      const [replay] = await tx.select({ id: requests.id }).from(requests).where(eq(requests.reference, reference));
      if (replay) return;
      const recent = await tx.select({ id: requests.id }).from(requests).where(and(
        eq(requests.accountRole, accountRole), eq(requests.accountContact, accountContact),
        gt(requests.createdAt, sql`now() - interval '1 day'`),
      )).limit(3);
      if (recent.length >= 3) throw new TRPCError({
        code: "TOO_MANY_REQUESTS", message: "Ya se alcanzó el límite de solicitudes. Guarda tu folio o inténtalo mañana.",
      });
      await tx.insert(requests).values({ reference, accountRole, accountContact }).onConflictDoNothing({ target: requests.reference });
    });
    return { reference };
  }),

  list: adminQuery.input(z.object({
    before: z.number().int().positive().optional(),
    closed: z.boolean(),
  })).query(async ({ ctx, input }) => {
    ctx.resHeaders.set("Cache-Control", "no-store");
    const matches = await getDb().select({
      id: requests.id, reference: requests.reference, accountRole: requests.accountRole,
      accountContact: requests.accountContact, createdAt: requests.createdAt, verifiedAt: requests.verifiedAt,
      closedAt: requests.closedAt, outcome: requests.outcome, executedAt: requests.executedAt,
    }).from(requests).where(and(
      input.closed ? isNotNull(requests.closedAt) : isNull(requests.closedAt),
      input.before ? lt(requests.id, input.before) : undefined,
    )).orderBy(desc(requests.id)).limit(21);
    return { rows: matches.slice(0, 20), next: matches.length > 20 ? matches[19].id : null };
  }),

  verify: adminQuery.input(z.object({ id: z.number().int().positive(), verifiedUsingRegisteredContact: z.literal(true) }))
    .mutation(async ({ ctx, input }) => {
      rejectCrossSite(ctx.req);
      const [row] = await getDb().update(requests)
        .set({ verifiedAt: sql`now()`, verifiedBy: ctx.admin.id })
        .where(and(eq(requests.id, input.id), isNull(requests.closedAt), isNull(requests.verifiedAt)))
        .returning({ id: requests.id });
      if (!row) transitionFailed();
      return { ok: true };
    }),

  close: adminQuery.input(z.object({
    id: z.number().int().positive(), outcome: z.enum(["processed", "rejected"]), confirmed: z.literal(true),
  })).mutation(async ({ ctx, input }) => {
    rejectCrossSite(ctx.req);
    ctx.resHeaders.set("Cache-Control", "no-store");
    return getDb().transaction(async (tx) => {
      const [request] = await tx.select().from(requests).where(eq(requests.id, input.id)).for("update");
      if (!request || request.closedAt) transitionFailed();
      if (input.outcome === "processed" && !request.verifiedAt) transitionFailed();
      if (input.outcome === "processed") {
        // Cerrar como "procesada" ejecuta la baja real: despersonaliza la cuenta,
        // desactiva accesos y conserva pedidos y movimientos contables.
        const execution = await executeAccountDeletion(tx, request.accountRole, request.accountContact, request.reference);
        if (!execution.found) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "No se encontró una cuenta que coincida con el contacto verificado. No se cerró la solicitud.",
          });
        }
      }
      const [row] = await tx.update(requests)
        .set({
          closedAt: sql`now()`,
          closedBy: ctx.admin.id,
          outcome: input.outcome,
          accountContact: null,
          executedAt: input.outcome === "processed" ? sql`now()` : null,
        })
        .where(and(eq(requests.id, input.id), isNull(requests.closedAt)))
        .returning({ id: requests.id });
      if (!row) transitionFailed();
      return { ok: true, executed: input.outcome === "processed" };
    });
  }),
});
