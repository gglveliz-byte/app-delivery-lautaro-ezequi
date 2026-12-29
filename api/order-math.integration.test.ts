import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { appSettings, categories, commerces, customers, financialMovements, orderCommerceFinancials, orders, products } from "@db/schema";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Order math tests require an explicitly disposable loopback database.");

describe.skipIf(!disposable)("order totals and multi-commerce commissions", () => {
  it("calculates decimal quantities, per-store commissions and total on the server", async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    const [{ getDb }, { appRouter }] = await Promise.all([
      import("../server/queries/connection"), import("../server/router"),
    ]);
    const db = getDb();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
    const [category] = await db.insert(categories).values({ name: `Math rubric ${suffix}` }).returning();
    const [buyer] = await db.insert(customers).values({
      firstName: "Mateo", lastName: "Prueba", phone: `593${String(Date.now()).slice(-8)}5`, address: "Dirección ficticia",
    }).returning();
    const [storeA, storeB, closedStore] = await db.insert(commerces).values([
      { name: `Tienda A ${suffix}`, categoryId: category.id, address: "A", phone: "0000000000", status: "active", isOpen: "open", commissionRate: "10.00" },
      { name: `Tienda B ${suffix}`, categoryId: category.id, address: "B", phone: "0000000000", status: "active", isOpen: "open", commissionRate: "7.50" },
      { name: `Tienda cerrada ${suffix}`, categoryId: category.id, address: "C", phone: "0000000000", status: "active", isOpen: "closed", commissionRate: "10.00" },
    ]).returning();
    const [productA1, productA2, productB, productClosed] = await db.insert(products).values([
      { commerceId: storeA.id, name: "A1", price: "19.99" },
      { commerceId: storeA.id, name: "A2", price: "3.33" },
      { commerceId: storeB.id, name: "B1", price: "7.77" },
      { commerceId: closedStore.id, name: "Cerrado", price: "1.00" },
    ]).returning();
    const [feeSetting] = await db.select().from(appSettings).where(eq(appSettings.key, "delivery_fee"));
    const feeCents = Number.isFinite(Number(feeSetting?.value)) ? Math.round(Number(feeSetting?.value) * 100) : 250;
    let orderId: number | undefined;

    try {
      const api = appRouter.createCaller({ req: new Request("http://localhost/"), resHeaders: new Headers(), customer: buyer });
      const base = { customerId: buyer.id, customerPhone: buyer.phone, deliveryAddress: buyer.address, paymentMethod: "cash" as const };
      await expect(api.order.create({ ...base, items: [{ commerceId: closedStore.id, productId: productClosed.id, quantity: 1 }] })).rejects.toThrow("ya no está aceptando pedidos");
      await expect(api.order.create({ ...base, items: [{ commerceId: storeB.id, productId: productA1.id, quantity: 1 }] })).rejects.toThrow("no pertenece a ese comercio");

      const { order } = await api.order.create({
        ...base,
        items: [
          { commerceId: storeA.id, productId: productA1.id, quantity: 2.5 },
          { commerceId: storeA.id, productId: productA2.id, quantity: 0.3 },
          { commerceId: storeB.id, productId: productB.id, quantity: 1.333 },
        ],
      });
      orderId = order.id;
      // El cliente no debe ver la comisión interna; queda en la fila contable del pedido.
      expect(order).toMatchObject({ subtotal: "61.34", total: ((6134 + feeCents) / 100).toFixed(2) });
      expect(order).not.toHaveProperty("commission");

      const [stored] = await db.select({ subtotal: orders.subtotal, commission: orders.commission, total: orders.total }).from(orders).where(eq(orders.id, order.id));
      expect(stored).toEqual({ subtotal: "61.34", commission: "5.88", total: ((6134 + feeCents) / 100).toFixed(2) });
    } finally {
      if (orderId) {
        await db.delete(financialMovements).where(eq(financialMovements.orderId, orderId));
        await db.delete(orderCommerceFinancials).where(eq(orderCommerceFinancials.orderId, orderId));
        await db.delete(orders).where(eq(orders.id, orderId));
      }
      await db.delete(products).where(inArray(products.id, [productA1.id, productA2.id, productB.id, productClosed.id]));
      await db.delete(commerces).where(inArray(commerces.id, [storeA.id, storeB.id, closedStore.id]));
      await db.delete(customers).where(eq(customers.id, buyer.id));
      await db.delete(categories).where(eq(categories.id, category.id));
      vi.unstubAllEnvs();
    }
  }, 30000);
});
