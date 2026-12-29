import { z } from "zod";
import { and, desc, eq, inArray } from "drizzle-orm";
import { commissionEntries } from "@db/schema";
import { getDb } from "../queries/connection";
import { adminQuery } from "../middleware";
import { emit } from "../outbox";
import { assertOrdersReconciledInTx, reconcileOrderInTx } from "../financials";

export const adminCommissionProcedures = {
  commissions: adminQuery.query(async () => {
    return getDb()
      .select()
      .from(commissionEntries)
      .orderBy(desc(commissionEntries.deliveredAt), desc(commissionEntries.id));
  }),

  // Diagnóstico de conciliación: pedidos con asientos pendientes que no cuadran contra el libro.
  reconciliation: adminQuery.query(async () => {
    return getDb().transaction(async (tx) => {
      const rows = await tx.selectDistinct({ orderId: commissionEntries.orderId }).from(commissionEntries)
        .where(eq(commissionEntries.settled, false))
        .limit(500);
      const issues = [];
      for (const row of rows) {
        const result = await reconcileOrderInTx(tx, row.orderId);
        if (result && !result.ok) issues.push(result);
      }
      return { checkedOrders: rows.length, issues };
    });
  }),

  settleCommissions: adminQuery
    .input(z.object({
      partyType: z.enum(["commerce", "driver"]),
      partyId: z.number().int().positive(),
      direction: z.enum(["collect", "pay"]),
      entryIds: z.array(z.number().int().positive()).min(1).max(2000),
    }))
    .mutation(async ({ ctx, input }) => {
      // The client sends its exact reviewed snapshot. New entries are not covered by
      // it, and a concurrent settlement can never overwrite a closed entry.
      const uniqueIds = [...new Set(input.entryIds)];
      const result = await getDb().transaction(async (tx) => {
        const targetRows = await tx.select({ id: commissionEntries.id, orderId: commissionEntries.orderId })
          .from(commissionEntries)
          .where(and(
            eq(commissionEntries.partyType, input.partyType),
            eq(commissionEntries.partyId, input.partyId),
            eq(commissionEntries.direction, input.direction),
            eq(commissionEntries.settled, false),
            inArray(commissionEntries.id, uniqueIds),
          ));
        if (targetRows.length === 0) return { settledCount: 0 };

        // Bloqueo contable: si algún pedido afectado no cuadra contra el libro financiero
        // (o tiene saldos legados ambiguos), no se liquida nada.
        await assertOrdersReconciledInTx(tx, targetRows.map((row) => row.id));

        const updated = await tx.update(commissionEntries)
          .set({ settled: true, settledAt: new Date(), settledBy: ctx.admin.id })
          .where(and(
            eq(commissionEntries.partyType, input.partyType),
            eq(commissionEntries.partyId, input.partyId),
            eq(commissionEntries.direction, input.direction),
            eq(commissionEntries.settled, false),
            inArray(commissionEntries.id, uniqueIds),
          ))
          .returning({ id: commissionEntries.id });
        return { settledCount: updated.length };
      });

      if (result.settledCount) {
        const settledRows = await getDb().select({ amount: commissionEntries.amount }).from(commissionEntries)
          .where(and(
            eq(commissionEntries.partyType, input.partyType),
            eq(commissionEntries.partyId, input.partyId),
            eq(commissionEntries.direction, input.direction),
            inArray(commissionEntries.id, uniqueIds),
          ));
        const amountCents = settledRows.reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0);
        emit(`${input.partyType}:${input.partyId}`, { type: "commission_settled" });
        emit(`${input.partyType}:${input.partyId}`, {
          type: "settlement_confirmed", reference: "Ajuste manual",
          amountCents, direction: input.direction,
        });
        emit("admin:dashboard", { type: "dashboard_update" });
      }
      return result;
    }),
};
