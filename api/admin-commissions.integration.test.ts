import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  categories, commissionEntries, commerces, customers, financialMovements, orderCommerceFinancials, orders, users,
} from "@db/schema";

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
    const [category] = await db.insert(categories).values({ name: `Comisión ${suffix}` }).returning();
    const [commerce] = await db.insert(commerces).values({
      name: `Comercio comisión ${suffix}`, categoryId: category.id, address: "Dirección ficticia", phone: "0000000000",
      status: "active", commissionRate: "4.50",
    }).returning();
    const [customer] = await db.insert(customers).values({
      firstName: "Commission", lastName: "Test", phone: `+5939${suffix}`, address: "Dirección ficticia",
    }).returning();
    const [admin] = await db.insert(users).values({
      unionId: `commission-admin-${suffix}`, name: "Commission Admin", email: `commission-${suffix}@example.test`, role: "admin",
    }).returning();
    // Pedido entregado con su libro financiero conciliado (total $10.00, comisión 4.5% = $0.45, envío $0.00).
    const [order] = await db.insert(orders).values({
      customerId: customer.id, status: "delivered", subtotal: "10.00", deliveryFee: "0.00", commission: "0.45",
      total: "10.00", originalTotal: "10.00", definitiveTotal: "10.00", deliveryAddress: "Dirección ficticia",
    }).returning();
    await db.insert(orderCommerceFinancials).values({
      orderId: order.id, commerceId: commerce.id, subtotalCents: 1000, commissionRate: "4.50", acceptedCents: 1000, commissionCents: 45,
    });
    await db.insert(financialMovements).values([
      { reference: `${order.id}:billing`, orderId: order.id, partyType: "customer", partyId: customer.id, partyName: "Commission Test", category: "billing", amountCents: -1000, reason: "Importe definitivo del pedido" },
      { reference: `${order.id}:collection`, orderId: order.id, partyType: "platform", partyId: 0, partyName: "Plataforma Ya Llega", category: "collection", amountCents: 1000, reason: "Cobro recibido por la plataforma" },
      { reference: `${order.id}:sale:${commerce.id}`, orderId: order.id, partyType: "commerce", partyId: commerce.id, partyName: commerce.name, category: "sale", amountCents: 1000, reason: "Venta de productos aceptados del comercio" },
      { reference: `${order.id}:commission:${commerce.id}:commerce`, orderId: order.id, partyType: "commerce", partyId: commerce.id, partyName: commerce.name, category: "commission", amountCents: -45, reason: "Comisión descontada al comercio" },
      { reference: `${order.id}:commission:${commerce.id}:platform`, orderId: order.id, partyType: "platform", partyId: 0, partyName: "Plataforma Ya Llega", category: "commission", amountCents: 45, reason: "Comisión ganada por la plataforma" },
    ]);
    const [entry] = await db.insert(commissionEntries).values({
      orderId: order.id, partyType: "commerce", partyId: commerce.id, partyName: commerce.name,
      direction: "collect", amount: "0.45", deliveredAt: new Date(),
    }).returning();

    try {
      const caller = appRouter.createCaller({
        req: new Request("http://localhost/"), resHeaders: new Headers(), admin,
      });
      const input = {
        partyType: "commerce" as const, partyId: commerce.id, direction: "collect" as const, entryIds: [entry.id],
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
      await db.delete(financialMovements).where(eq(financialMovements.orderId, order.id));
      await db.delete(commissionEntries).where(eq(commissionEntries.id, entry.id));
      await db.delete(orderCommerceFinancials).where(eq(orderCommerceFinancials.orderId, order.id));
      await db.delete(orders).where(eq(orders.id, order.id));
      await db.delete(commerces).where(eq(commerces.id, commerce.id));
      await db.delete(categories).where(eq(categories.id, category.id));
      await db.delete(customers).where(eq(customers.id, customer.id));
      await db.delete(users).where(eq(users.id, admin.id));
      vi.unstubAllEnvs();
    }
  }, 30000);
});
