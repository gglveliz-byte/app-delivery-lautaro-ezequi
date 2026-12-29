import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
  categories, commissionEntries, commerces, customers, drivers, driverEarnings, financialMovements,
  orderCommerceFinancials, orders, products, users,
} from "@db/schema";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Use a disposable Ya Llega PostgreSQL test database.");

describe.skipIf(!disposable)("transferencia directa y liquidación de punta a punta", () => {
  it("recibe la compra sin aprobación, separa la comisión y registra solo lo seleccionado", async () => {
    vi.stubEnv("DATABASE_URL", testUrl);
    const [{ getDb }, { appRouter }] = await Promise.all([
      import("../server/queries/connection"), import("../server/router"),
    ]);
    const db = getDb();
    const tag = randomUUID();
    const ctx = { req: new Request("http://localhost/"), resHeaders: new Headers() };
    const [category] = await db.insert(categories).values({ name: "Rubro de pruebas" }).returning();
    const [buyer] = await db.insert(customers).values({
      firstName: "Cliente", lastName: "Prueba", phone: tag.slice(0, 14), address: "Dirección ficticia",
    }).returning();
    const [admin] = await db.insert(users).values({ unionId: tag, name: "Admin de pruebas", role: "admin" }).returning();
    const [driver] = await db.insert(drivers).values({ name: "Repartidor de pruebas", phone: "000000000", commissionRate: "75.00" }).returning();
    const [store] = await db.insert(commerces).values({ name: "Tienda de pruebas", categoryId: category.id, address: "Dirección ficticia", phone: "000000000", status: "active", commissionRate: "10.00" }).returning();
    const [product] = await db.insert(products).values({ commerceId: store.id, name: "Producto de pruebas", price: "100.00" }).returning();
    const ids: number[] = [];
    try {
      const customerApi = appRouter.createCaller({ ...ctx, customer: buyer });
      const adminApi = appRouter.createCaller({ ...ctx, admin });
      const driverApi = appRouter.createCaller({ ...ctx, driver });
      const orderInput = {
        items: [{ commerceId: store.id, productId: product.id, quantity: 1 }],
        deliveryAddress: buyer.address, customerId: buyer.id, customerPhone: buyer.phone,
      };
      await adminApi.admin.toggleProductAvailability({ id: product.id });
      await expect(customerApi.order.create({ ...orderInput, paymentMethod: "cash" })).rejects.toThrow("ya no está disponible");
      await adminApi.admin.toggleProductAvailability({ id: product.id });
      const { order: transfer } = await customerApi.order.create({
        ...orderInput, paymentMethod: "transfer", deliveryLocation: { lat: -34.12345678, lng: -58.56789123 },
      });
      ids.push(transfer.id);
      const { order: cash } = await customerApi.order.create({ ...orderInput, paymentMethod: "cash" });
      ids.push(cash.id);
      expect(transfer).toMatchObject({ status: "received", paymentMethod: "transfer", transferRecipient: "driver" });
      expect(cash).toMatchObject({ status: "received", paymentMethod: "cash", transferRecipient: null });
      const tracked = await customerApi.order.getById({ id: transfer.id });
      expect(Number(tracked?.total)).toBe(100 + Number(tracked?.deliveryFee));
      expect(tracked).toMatchObject({ deliveryLat: "-34.12345678", deliveryLng: "-58.56789123" });
      expect(cash).toMatchObject({ deliveryLat: null, deliveryLng: null });
      expect(tracked).not.toHaveProperty("commission");
      expect(tracked).not.toHaveProperty("commerceSettled");
      const adminOrders = await adminApi.admin.orders();
      expect(adminOrders.find((order) => order.id === transfer.id)).toMatchObject({ paymentMethod: "transfer" });

      // Un repartidor solo puede tener un pedido activo: primero se entrega la transferencia y luego el efectivo.
      await db.update(orders).set({ driverId: driver.id, status: "on_the_way" }).where(eq(orders.id, transfer.id));
      expect(await driverApi.order.getById({ id: transfer.id })).toMatchObject({
        paymentMethod: "transfer", transferRecipient: "driver", deliveryLat: "-34.12345678", deliveryLng: "-58.56789123",
      });
      await driverApi.order.updateStatus({ id: transfer.id, status: "delivered", driverId: driver.id });
      const [entry] = (await adminApi.admin.commissions()).filter(
        (row) => row.orderId === transfer.id && row.partyType === "commerce");
      expect(entry).toMatchObject({ direction: "collect", amount: "10.00", settled: false });
      await db.update(orders).set({ driverId: driver.id, status: "on_the_way" }).where(eq(orders.id, cash.id));
      await adminApi.admin.updateOrderStatus({ id: cash.id, status: "delivered" });
      const settle = { partyType: "commerce" as const, partyId: store.id, direction: "collect" as const, entryIds: [entry.id] };
      expect(await adminApi.admin.settleCommissions(settle)).toEqual({ settledCount: 1 });
      expect(await adminApi.admin.settleCommissions(settle)).toEqual({ settledCount: 0 });
      const [next] = await db.select().from(commissionEntries).where(and(
        eq(commissionEntries.orderId, cash.id), eq(commissionEntries.partyType, "commerce")));
      expect(next).toMatchObject({ settled: false, amount: "10.00" });
    } finally {
      if (ids.length) {
        await db.delete(financialMovements).where(inArray(financialMovements.orderId, ids));
        await db.delete(commissionEntries).where(inArray(commissionEntries.orderId, ids));
        await db.delete(driverEarnings).where(inArray(driverEarnings.orderId, ids));
        await db.delete(orderCommerceFinancials).where(inArray(orderCommerceFinancials.orderId, ids));
        await db.delete(orders).where(inArray(orders.id, ids));
      }
      await db.delete(products).where(eq(products.id, product.id));
      await db.delete(commerces).where(eq(commerces.id, store.id));
      await db.delete(drivers).where(eq(drivers.id, driver.id));
      await db.delete(users).where(eq(users.id, admin.id));
      await db.delete(customers).where(eq(customers.id, buyer.id));
      await db.delete(categories).where(eq(categories.id, category.id));
      vi.unstubAllEnvs();
    }
  }, 15000);
});
