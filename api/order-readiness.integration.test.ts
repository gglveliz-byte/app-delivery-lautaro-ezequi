import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { categories, commerces, customers, drivers, financialMovements, orderCommerceFinancials, orderCommerceStatus, orders, products, users } from "@db/schema";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Use a disposable Ya Llega PostgreSQL test database.");

describe.skipIf(!disposable)("preparación entre comercios y asignación de pedidos", () => {
  it("coordina los retiros sin perder pedidos ni duplicar asignaciones", async () => {
    vi.stubEnv("DATABASE_URL", testUrl);
    const [{ getDb }, { appRouter }] = await Promise.all([
      import("../server/queries/connection"), import("../server/router"),
    ]);
    const db = getDb();
    const tag = randomUUID();
    const context = { req: new Request("http://localhost/"), resHeaders: new Headers() };
    const [category] = await db.insert(categories).values({ name: "Rubro de pruebas" }).returning();
    const [buyer] = await db.insert(customers).values({
      firstName: "Cliente", lastName: "Prueba", phone: tag.slice(0, 14), address: "Dirección ficticia",
    }).returning();
    const [driver] = await db.insert(drivers).values({ name: "Repartidor de pruebas", phone: "000000000", status: "online" }).returning();
    const merchants = await db.insert(users).values([1, 2].map((i) => ({
      unionId: tag + i, name: `Comercio ${i}`, role: "merchant" as const,
    }))).returning();
    const shops = await db.insert(commerces).values(merchants.map((m) => ({
      name: m.name || "Comercio", categoryId: category.id, address: "Dirección ficticia", phone: "000000000",
      status: "active" as const, merchantUserId: m.id,
    }))).returning();
    const prods = await db.insert(products).values(shops.map((s) => ({
      commerceId: s.id, name: "Producto de pruebas", price: "100.00",
    }))).returning();
    const ids: number[] = [];
    try {
      const customerApi = appRouter.createCaller({ ...context, customer: buyer });
      const driverApi = appRouter.createCaller({ ...context, driver });
      const [merchantA, merchantB] = merchants.map((merchant) => appRouter.createCaller({ ...context, merchant }));
      const firstShop = { commerceId: shops[0].id };
      const secondShop = { commerceId: shops[1].id };
      const create = async (withTwoShops = true) => {
        const { order } = await customerApi.order.create({
          items: prods.slice(0, withTwoShops ? 2 : 1).map((p) => ({ productId: p.id, commerceId: p.commerceId, quantity: 1 })),
          deliveryAddress: buyer.address, deliveryLocation: { lat: -34.6, lng: -58.4 }, customerId: buyer.id, customerPhone: buyer.phone, paymentMethod: "cash",
        });
        ids.push(order.id);
        return { orderId: order.id };
      };
      const first = await create();
      const merchantView = (await merchantA.order.getCommerceOrders(firstShop)).find((row) => row.id === first.orderId);
      expect(merchantView?.myCommerceStatus).toBe("pending");
      expect(merchantView).not.toHaveProperty("deliveryLat");
      expect(merchantView).not.toHaveProperty("deliveryLng");
      await merchantA.order.updateStatus({ id: first.orderId, status: "preparing" });
      const results = await Promise.all([
        merchantA.commerce.markReady({ ...first, ...firstShop }),
        merchantB.order.markCommerceReady({ ...first, ...secondShop }),
      ]);
      expect(results.map(({ allReady }) => allReady).sort()).toEqual([false, true]);
      expect((await db.select().from(orders).where(eq(orders.id, first.orderId)))[0].status).toBe("ready_for_pickup");
      expect((await db.select().from(orderCommerceStatus).where(eq(orderCommerceStatus.orderId, first.orderId)))
        .every((shop) => shop.status === "ready_for_pickup")).toBe(true);

      const assigned = await create();
      await db.update(orders).set({ driverId: driver.id, status: "driver_assigned" }).where(eq(orders.id, assigned.orderId));
      expect((await driverApi.driver.getActiveOrders({ id: driver.id })).some((row) => row.id === assigned.orderId)).toBe(true);
      expect(await merchantA.commerce.markReady({ ...assigned, ...firstShop })).toEqual({ allReady: false });
      await driverApi.driver.markCommercePickup({ ...assigned, ...firstShop, driverId: driver.id });
      expect(await merchantB.order.markCommerceReady({ ...assigned, ...secondShop })).toEqual({ allReady: true });
      expect((await db.select().from(orders).where(eq(orders.id, assigned.orderId)))[0]).toMatchObject({
        status: "ready_for_pickup", driverId: driver.id,
      });
      await db.update(orders).set({ status: "cancelled" }).where(eq(orders.id, assigned.orderId));

      const rejected = await create(false);
      await db.update(orders).set({ status: "payment_rejected" }).where(eq(orders.id, rejected.orderId));
      expect((await merchantA.order.getCommerceOrders(firstShop)).some((row) => row.id === rejected.orderId)).toBe(false);
      await expect(merchantA.commerce.markReady({ ...rejected, ...firstShop })).rejects.toMatchObject({ code: "CONFLICT" });

      const second = await create(false);
      await merchantA.commerce.markReady({ ...second, ...firstShop });
      const attempts = await Promise.allSettled([
        driverApi.driver.acceptOrder({ ...first, driverId: driver.id }),
        driverApi.driver.acceptOrder({ ...second, driverId: driver.id }),
      ]);
      expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await driverApi.driver.getActiveOrders({ id: driver.id })).toHaveLength(1);
    } finally {
      if (ids.length) {
        await db.delete(financialMovements).where(inArray(financialMovements.orderId, ids));
        await db.delete(orderCommerceFinancials).where(inArray(orderCommerceFinancials.orderId, ids));
        await db.delete(orders).where(inArray(orders.id, ids));
      }
      await db.delete(products).where(inArray(products.id, prods.map((p) => p.id)));
      await db.delete(commerces).where(inArray(commerces.id, shops.map((s) => s.id)));
      await db.delete(users).where(inArray(users.id, merchants.map((u) => u.id)));
      await db.delete(drivers).where(eq(drivers.id, driver.id));
      await db.delete(customers).where(eq(customers.id, buyer.id));
      await db.delete(categories).where(eq(categories.id, category.id));
      vi.unstubAllEnvs();
    }
  }, 15000);
});
