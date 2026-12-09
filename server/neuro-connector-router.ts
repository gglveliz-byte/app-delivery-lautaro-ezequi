import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { appSettings } from "@db/schema";
import { adminQuery, createRouter } from "./middleware";
import { getDb } from "./queries/connection";
import { guardOtpOrigin } from "./customer-otp";
import { createNeuroOtpSession, isOwnOtpNumber, isReadyOtpNumber, listNeuroOtpNumbers, neuroOtpConfigured } from "./lib/neuro-otp";
import { getOtpSenderId, getSetting, otpSenderKey, otpSignupKey, parsePending, senderIdSchema } from "./neuro-connector-settings";

export const connectorRoute = "/admin/whatsapp-otp";
function callbackUrl(nonce: string) {
  const raw = process.env.YA_LLEGA_PUBLIC_ORIGIN?.trim() || "https://app-delivery-lautaro-ezequi.onrender.com";
  const origin = new URL(raw);
  if (origin.protocol !== "https:" || origin.username || origin.password ||
      origin.pathname !== "/" || origin.search || origin.hash) throw new TRPCError({
    code: "SERVICE_UNAVAILABLE", message: "La dirección pública de Ya Llega no está configurada correctamente.",
  });
  const url = new URL(connectorRoute, origin);
  url.searchParams.set("intento", nonce);
  return url.href;
}

export const neuroConnectorRouter = createRouter({
  status: adminQuery.query(async ({ ctx }) => {
    ctx.resHeaders.set("Cache-Control", "no-store");
    const selectedId = await getOtpSenderId();
    if (!neuroOtpConfigured()) return { configured: false, selectedId, shared: null, own: [], active: null };
    const all = await listNeuroOtpNumbers();
    const own = all.filter(isOwnOtpNumber).map(n => ({
      id: n.phone_number_id, number: n.phone_number, ready: isReadyOtpNumber(n),
    }));
    const shared = all.find(n => n.is_shared && n.is_system_default && isReadyOtpNumber(n)) ?? null;
    const selected = own.find(n => n.id === selectedId && n.ready);
    return {
      configured: true, selectedId, own, shared: shared?.phone_number ?? null,
      active: selected?.number ?? shared?.phone_number ?? null,
    };
  }),

  start: adminQuery.mutation(async ({ ctx }) => {
    guardOtpOrigin(ctx.req);
    ctx.resHeaders.set("Cache-Control", "no-store");
    const own = (await listNeuroOtpNumbers()).filter(isOwnOtpNumber).map(n => n.phone_number_id);
    const nonce = randomUUID();
    const returnUrl = callbackUrl(nonce);
    // Reserve the pending slot before requesting an external session.
    const previous = await getDb().transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(623741090, 1)`);
      const [row] = await tx.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, otpSignupKey)).for("update");
      const existing = parsePending(row?.value ?? null);
      if (existing && existing.expiresAt > Date.now() + 14 * 60_000) throw new TRPCError({
        code: "TOO_MANY_REQUESTS", message: "Ya hay una conexión recién iniciada. Espera un minuto para volver a intentarlo.",
      });
      const value = JSON.stringify({ nonce, adminId: ctx.admin.id, baseline: own, expiresAt: Date.now() + 15 * 60_000 });
      await tx.insert(appSettings).values({ key: otpSignupKey, value }).onConflictDoUpdate({
        target: appSettings.key, set: { value, updatedAt: new Date() },
      });
      return value;
    });
    const pendingWhere = and(eq(appSettings.key, otpSignupKey), eq(appSettings.value, previous));
    const session = await createNeuroOtpSession(returnUrl).catch(async error => {
      await getDb().update(appSettings).set({ value: null, updatedAt: new Date() }).where(pendingWhere);
      throw error;
    });
    const expiresAt = Math.min(Date.parse(session.expires_at), Date.now() + 15 * 60_000);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "La sesión de conexión venció. Inténtalo de nuevo." });
    // Keep only local correlation, never the one-time NeuroAPI token or URL.
    const [saved] = await getDb().update(appSettings)
      .set({ value: JSON.stringify({ nonce, adminId: ctx.admin.id, baseline: own, expiresAt }), updatedAt: new Date() })
      .where(pendingWhere).returning({ id: appSettings.id });
    if (!saved) throw new TRPCError({ code: "CONFLICT", message: "La conexión cambió. Inténtalo de nuevo." });
    return { url: session.url };
  }),

  finish: adminQuery.input(z.object({ nonce: z.string().uuid() })).mutation(async ({ ctx, input }) => {
    guardOtpOrigin(ctx.req);
    ctx.resHeaders.set("Cache-Control", "no-store");
    const pending = parsePending(await getSetting(otpSignupKey));
    if (!pending || pending.adminId !== ctx.admin.id || pending.nonce !== input.nonce || pending.expiresAt <= Date.now()) {
      return { state: "expired" as const };
    }
    // The callback query isn't proof. Use only the server-to-server account list.
    const candidates = (await listNeuroOtpNumbers()).filter(n => isOwnOtpNumber(n) && !pending.baseline.includes(n.phone_number_id));
    if (candidates.length === 0) return { state: "waiting" as const };
    if (candidates.length !== 1) return { state: "choose" as const };
    const candidate = candidates[0];
    const committed = await getDb().transaction(async (tx) => {
      const [row] = await tx.select().from(appSettings).where(eq(appSettings.key, otpSignupKey)).for("update");
      const current = parsePending(row?.value ?? null);
      if (!current || current.nonce !== pending.nonce || current.adminId !== ctx.admin.id || current.expiresAt <= Date.now()) return false;
      await tx.insert(appSettings).values({ key: otpSenderKey, value: candidate.phone_number_id }).onConflictDoUpdate({
        target: appSettings.key, set: { value: candidate.phone_number_id, updatedAt: new Date() },
      });
      await tx.update(appSettings).set({ value: null, updatedAt: new Date() }).where(eq(appSettings.key, otpSignupKey));
      return true;
    });
    return { state: committed ? "connected" as const : "expired" as const, ready: isReadyOtpNumber(candidate) };
  }),

  select: adminQuery.input(z.object({ id: senderIdSchema.nullable() })).mutation(async ({ ctx, input }) => {
    guardOtpOrigin(ctx.req);
    if (input.id) {
      const all = await listNeuroOtpNumbers();
      if (!all.some(n => n.phone_number_id === input.id && isOwnOtpNumber(n))) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Esta línea no está vinculada a esta cuenta de NeuroAPI." });
      }
    }
    await getDb().transaction(async (tx) => {
      await tx.update(appSettings).set({ value: null, updatedAt: new Date() }).where(eq(appSettings.key, otpSignupKey));
      await tx.insert(appSettings).values({ key: otpSenderKey, value: input.id }).onConflictDoUpdate({
        target: appSettings.key, set: { value: input.id, updatedAt: new Date() },
      });
    });
    return { ok: true };
  }),
});
