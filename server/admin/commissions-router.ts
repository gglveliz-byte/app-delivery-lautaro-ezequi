import { z } from "zod";
import { and, desc, eq, inArray } from "drizzle-orm";
import { commissionEntries } from "@db/schema";
import { getDb } from "../queries/connection";
import { adminQuery } from "../middleware";
import { emit } from "../events";

export const adminCommissionProcedures = {
  commissions: adminQuery.query(async () => {
    return getDb()
      .select()
      .from(commissionEntries)
      .orderBy(desc(commissionEntries.deliveredAt), desc(commissionEntries.id));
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
      const updated = await getDb().update(commissionEntries)
        .set({ settled: true, settledAt: new Date(), settledBy: ctx.admin.id })
        .where(and(
          eq(commissionEntries.partyType, input.partyType),
          eq(commissionEntries.partyId, input.partyId),
          eq(commissionEntries.direction, input.direction),
          eq(commissionEntries.settled, false),
          inArray(commissionEntries.id, [...new Set(input.entryIds)]),
        ))
        .returning({ id: commissionEntries.id });

      if (updated.length) {
        emit(`${input.partyType}:${input.partyId}`, { type: "commission_settled" });
        emit("admin:dashboard", { type: "dashboard_update" });
      }
      return { settledCount: updated.length };
    }),
};
