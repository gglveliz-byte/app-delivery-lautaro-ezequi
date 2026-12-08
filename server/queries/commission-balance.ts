import { and, eq, sql } from "drizzle-orm";
import { commissionEntries } from "@db/schema";
import { getDb } from "./connection";

export async function readCommissionBalance(partyType: "commerce" | "driver", partyId: number) {
  const [balance] = await getDb()
    .select({
      pending: sql<string>`COALESCE(SUM(${commissionEntries.amount}) FILTER (WHERE ${commissionEntries.direction} = 'collect'), 0)::text`,
      receivable: sql<string>`COALESCE(SUM(${commissionEntries.amount}) FILTER (WHERE ${commissionEntries.direction} = 'pay'), 0)::text`,
    })
    .from(commissionEntries)
    .where(and(
      eq(commissionEntries.partyType, partyType),
      eq(commissionEntries.partyId, partyId),
      eq(commissionEntries.settled, false),
    ));
  return { pending: balance?.pending ?? "0.00", receivable: balance?.receivable ?? "0.00" };
}
