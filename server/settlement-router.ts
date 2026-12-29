import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray } from "drizzle-orm";
import { reconciliationRuns, settlementItems, settlements, systemAlerts } from "@db/schema";
import { getDb } from "./queries/connection";
import { adminQuery, createRouter } from "./middleware";
import { cancelSettlementRecord, confirmSettlementRecord, runReconciliation, runSettlementCycle } from "./settlements";
import { emit } from "./outbox";

export const settlementRouter = createRouter({
  // Liquidaciones preparadas (pendientes de revisión, confirmadas o canceladas) con sus asientos.
  list: adminQuery.query(async ({ ctx }) => {
    ctx.resHeaders.set("Cache-Control", "no-store");
    const db = getDb();
    const batches = await db.select().from(settlements).orderBy(desc(settlements.createdAt), desc(settlements.id)).limit(50);
    if (batches.length === 0) return [];
    const items = await db.select().from(settlementItems)
      .where(inArray(settlementItems.settlementId, batches.map((batch) => batch.id)));
    return batches.map((batch) => ({
      ...batch,
      items: items.filter((item) => item.settlementId === batch.id),
    }));
  }),

  // Confirmación administrativa explícita: recién aquí se marcan los asientos como saldados.
  confirm: adminQuery
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      const result = await confirmSettlementRecord(input.id, ctx.admin.id);
      const db = getDb();
      const [batch] = await db.select({ reference: settlements.reference }).from(settlements).where(eq(settlements.id, input.id));
      const items = await db.select({
        partyType: settlementItems.partyType, partyId: settlementItems.partyId,
        direction: settlementItems.direction, amountCents: settlementItems.amountCents,
      }).from(settlementItems).where(eq(settlementItems.settlementId, input.id));
      const byParty = new Map<string, { partyType: string; partyId: number; direction: string; amountCents: number }>();
      for (const item of items) {
        const key = `${item.partyType}:${item.partyId}`;
        const current = byParty.get(key);
        if (current) current.amountCents += item.amountCents;
        else byParty.set(key, { ...item });
      }
      for (const party of byParty.values()) {
        const channel = `${party.partyType}:${party.partyId}`;
        // commission_settled refresca la UI local; settlement_confirmed genera el push al beneficiario.
        emit(channel, { type: "commission_settled" });
        emit(channel, {
          type: "settlement_confirmed", reference: batch?.reference ?? `#${input.id}`,
          amountCents: party.amountCents, direction: party.direction,
        });
      }
      emit("admin:dashboard", { type: "dashboard_update" });
      return { success: true, ...result };
    }),

  cancel: adminQuery
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      const result = await cancelSettlementRecord(input.id);
      emit("admin:dashboard", { type: "dashboard_update" });
      return { success: true, ...result };
    }),

  // Dispara manualmente el ciclo (misma lógica que el programador) para el momento indicado.
  runCycle: adminQuery
    .input(z.object({ now: z.string().datetime().optional() }).optional())
    .mutation(async ({ input }) => {
      const result = await runSettlementCycle({ now: input?.now ? new Date(input.now) : undefined });
      emit("admin:dashboard", { type: "dashboard_update" });
      return result;
    }),

  // Dispara manualmente la conciliación (misma lógica que el programador).
  runReconciliation: adminQuery.mutation(async () => {
    const result = await runReconciliation({ triggeredBy: "manual" });
    emit("admin:dashboard", { type: "dashboard_update" });
    return { ...result, alertsCreated: result.alertsCreated };
  }),

  runs: adminQuery.query(async ({ ctx }) => {
    ctx.resHeaders.set("Cache-Control", "no-store");
    return getDb().select().from(reconciliationRuns).orderBy(desc(reconciliationRuns.ranAt), desc(reconciliationRuns.id)).limit(20);
  }),

  alerts: adminQuery
    .input(z.object({ status: z.enum(["open", "acknowledged"]).optional() }).optional())
    .query(async ({ input, ctx }) => {
      ctx.resHeaders.set("Cache-Control", "no-store");
      return getDb().select().from(systemAlerts)
        .where(input?.status ? eq(systemAlerts.status, input.status) : undefined)
        .orderBy(desc(systemAlerts.createdAt), desc(systemAlerts.id)).limit(100);
    }),

  acknowledgeAlert: adminQuery
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const [updated] = await db.update(systemAlerts).set({
        status: "acknowledged",
        acknowledgedBy: ctx.admin.id,
        acknowledgedAt: new Date(),
      }).where(and(eq(systemAlerts.id, input.id), eq(systemAlerts.status, "open"))).returning({ id: systemAlerts.id });
      if (!updated) throw new TRPCError({ code: "CONFLICT", message: "La alerta no existe o ya fue reconocida." });
      emit("admin:dashboard", { type: "dashboard_update" });
      return { success: true, id: updated.id };
    }),
});
