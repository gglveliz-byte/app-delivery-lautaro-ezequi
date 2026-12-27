import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { commissionEntries, customers, orders, users } from "@db/schema";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Commission tests require an explicitly disposable loopback database.");

describe.skipIf(!disposable)("admin commission settlement", () => {
  it("settles a duplicate concurrent request only once and leaves an idempotent settled state", async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    const [{ getDb }, { appRouter }] = await Promise.all([
      import("../server/queries/connection"), import("../server/router"),
    ]);
    const db = getDb();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
    const [customer] = await db.insert(customers).values({
      firstName: "Commission", lastName: "Test", phone: `+5939${suffix}`, address: "Dirección ficticia",
    }).returning();
    const [admin] = await db.insert(users).values({
      unionId: `commission-admin-${suffix}`, name: "Commission Admin", email: `commission-${suffix}@example.test`, role: "admin",
    }).returning();
    const [order] = await db.insert(orders).values({
      customerId: customer.id, subtotal: "10.00", total: "10.00", deliveryAddress: "Dirección ficticia",
    }).returning();
    const [entry] = await db.insert(commissionEntries).values({
      orderId: order.id, partyType: "commerce", partyId: 999999, partyName: "Comercio prueba",
      direction: "collect", amount: "0.45", deliveredAt: new Date(),
    }).returning();

    try {
      const caller = appRouter.createCaller({
        req: new Request("http://localhost/"), resHeaders: new Headers(), admin,
      });
      const input = {
        partyType: "commerce" as const, partyId: 999999, direction: "collect" as const, entryIds: [entry.id],
      };
      const settledCounts = (await Promise.all([
        caller.admin.settleCommissions(input), caller.admin.settleCommissions(input),
      ])).map((result) => result.settledCount).sort((a, b) => a - b);
      expect(settledCounts).toEqual([0, 1]);

      const [stored] = await db.select().from(commissionEntries).where(eq(commissionEntries.id, entry.id));
      expect(stored.settled).toBe(true);
      expect(stored.settledBy).toBe(admin.id);
      expect(stored.settledAt).toBeInstanceOf(Date);
      expect(await caller.admin.settleCommissions(input)).toEqual({ settledCount: 0 });
    } finally {
      await db.delete(commissionEntries).where(eq(commissionEntries.id, entry.id));
      await db.delete(orders).where(eq(orders.id, order.id));
      await db.delete(customers).where(eq(customers.id, customer.id));
      await db.delete(users).where(eq(users.id, admin.id));
      vi.unstubAllEnvs();
    }
  }, 30000);
});
