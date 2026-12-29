import { randomBytes } from "node:crypto";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, gt, lt, sql } from "drizzle-orm";
import { claims } from "@db/schema";
import { adminQuery, createRouter, publicQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { emit } from "./outbox";

const claimType = z.enum(["claim", "regret"]);
const claimStatus = z.enum(["pending", "in_review", "resolved", "rejected"]);

function rejectCrossSite(req: Request) {
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  const requestHost = req.headers.get("host") || new URL(req.url).host;
  if ((site && site !== "same-origin" && site !== "none") ||
      (origin && origin !== "https://" + requestHost && origin !== "http://" + requestHost)) {
    throw new TRPCError({ code: "FORBIDDEN" });
  }
}

function normalizeContact(value: string) {
  const trimmed = value.trim();
  return trimmed.includes("@") ? trimmed.toLowerCase() : trimmed.replace(/[\s().-]/g, "");
}

function makeReference(type: "claim" | "regret", country: string | undefined) {
  const prefix = type === "claim" ? "REC" : "ARR";
  const zone = country ? `${country.toUpperCase()}-` : "";
  return `${prefix}-${zone}${new Date().getFullYear()}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

export const claimRouter = createRouter({
  create: publicQuery
    .input(z.object({
      type: claimType,
      country: z.enum(["ec", "ar"]).optional(),
      name: z.string().trim().min(2, "Escribe tu nombre.").max(200),
      contact: z.string().trim().min(5, "Escribe un teléfono o correo de contacto.").max(254),
      orderReference: z.string().trim().max(120).optional(),
      subject: z.string().trim().max(200).optional(),
      detail: z.string().trim().max(4000).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      rejectCrossSite(ctx.req);
      ctx.resHeaders.set("Cache-Control", "no-store");
      if (input.type === "regret" && !input.orderReference) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "El número de pedido es obligatorio para el botón de arrepentimiento." });
      }
      const detail = input.detail?.trim() || (input.type === "regret" ? "Sin motivo indicado." : "");
      if (input.type === "claim" && detail.length < 5) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Describe brevemente tu reclamo." });
      }
      const contact = normalizeContact(input.contact);
      return getDb().transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(623741090, hashtext(${contact}))`);
        // Freno anti-abuso: hasta 5 solicitudes por contacto en 24 horas.
        const recent = await tx.select({ id: claims.id }).from(claims).where(and(
          eq(claims.reporterContact, contact),
          gt(claims.createdAt, sql`now() - interval '1 day'`),
        )).limit(5);
        if (recent.length >= 5) {
          throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Ya registramos varias solicitudes con este contacto. Inténtalo de nuevo mañana." });
        }
        const reference = makeReference(input.type, input.country);
        const [created] = await tx.insert(claims).values({
          reference,
          type: input.type,
          country: input.country ?? null,
          reporterName: input.name,
          reporterContact: contact,
          orderReference: input.orderReference || null,
          subject: input.subject || null,
          detail,
        }).returning({ reference: claims.reference, createdAt: claims.createdAt });
        return { success: true, reference: created.reference, createdAt: created.createdAt };
      });
    }),

  list: adminQuery
    .input(z.object({
      status: claimStatus.optional(),
      type: claimType.optional(),
      before: z.number().int().positive().optional(),
    }))
    .query(async ({ ctx, input }) => {
      ctx.resHeaders.set("Cache-Control", "no-store");
      const rows = await getDb().select().from(claims).where(and(
        input.status ? eq(claims.status, input.status) : undefined,
        input.type ? eq(claims.type, input.type) : undefined,
        input.before ? lt(claims.id, input.before) : undefined,
      )).orderBy(desc(claims.id)).limit(51);
      return { rows: rows.slice(0, 50), next: rows.length > 50 ? rows[49].id : null };
    }),

  updateStatus: adminQuery
    .input(z.object({
      id: z.number().int().positive(),
      status: claimStatus,
      resolution: z.string().trim().max(4000).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      rejectCrossSite(ctx.req);
      const db = getDb();
      const result = await db.transaction(async (tx) => {
        const [current] = await tx.select().from(claims).where(eq(claims.id, input.id)).for("update");
        if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "Solicitud no encontrada." });
        if (current.status === "resolved" || current.status === "rejected") {
          throw new TRPCError({ code: "CONFLICT", message: "La solicitud ya está cerrada." });
        }
        const closing = input.status === "resolved" || input.status === "rejected";
        const resolution = input.resolution?.trim() || current.resolution;
        if (closing && (!resolution || resolution.length < 3)) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Escribe una respuesta para cerrar la solicitud." });
        }
        const [updated] = await tx.update(claims).set({
          status: input.status,
          resolution: resolution || null,
          handledBy: ctx.admin.id,
          updatedAt: new Date(),
          closedAt: closing ? new Date() : null,
        }).where(eq(claims.id, input.id)).returning({ id: claims.id, status: claims.status, reference: claims.reference });
        return updated;
      });
      emit("admin:dashboard", { type: "dashboard_update" });
      return result;
    }),
});
