import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import {
  appSettings, categories, commerces, commissionEntries, customers, driverEarnings, drivers,
  financialMovements, incidents, orderCollections, orderCommerceFinancials, orderCommerceStatus,
  orderConfirmations, orderItems, orderStatusHistory, orders, outboxEvents, paymentReceipts, products, users,
} from "@db/schema";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Phase 4-9 tests require an explicitly disposable loopback database.");

const suffix = () => randomUUID().replaceAll("-", "").slice(0, 10);
const phone = () => `+593${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;

function baseCtx(extra: Record<string, unknown> = {}) {
  return { req: new Request("http://localhost:3000/api/trpc/test", { method: "POST" }), resHeaders: new Headers(), ...extra };
}

describe.skipIf(!disposable)("Fases 4–9: recuperación de pedidos, confirmación del cliente y dashboard financiero", () => {
  let db: ReturnType<typeof import("../server/queries/connection")["getDb"]>;
  let appRouter: typeof import("../server/router")["appRouter"];
  let originalFee: string | null = null;

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("OUTBOX_WORKER_DISABLED", "1");
    const [connection, router] = await Promise.all([
      import("../server/queries/connection"),
      import("../server/router"),
    ]);
    db = connection.getDb();
    appRouter = router.appRouter;
    const [fee] = await db.select().from(appSettings).where(eq(appSettings.key, "delivery_fee"));
    originalFee = fee?.value ?? null;
    await db.insert(appSettings).values({ key: "delivery_fee", value: "20.00" })
      .onConflictDoUpdate({ target: appSettings.key, set: { value: "20.00" } });
  });

  afterAll(async () => {
    if (originalFee !== null) await db.update(appSettings).set({ value: originalFee }).where(eq(appSettings.key, "delivery_fee"));
    else await db.delete(appSettings).where(eq(appSettings.key, "delivery_fee"));
    vi.unstubAllEnvs();
  });

  async function seedBase() {
    const s = suffix();
    const [category] = await db.insert(categories).values({ name: `F49 ${s}` }).returning();
    const [customer] = await db.insert(customers).values({
      firstName: "Cliente", lastName: "F49", phone: phone(), address: "Dirección ficticia",
    }).returning();
    const [admin] = await db.insert(users).values({
      unionId: `f49-admin-${s}`, name: "Admin F49", email: `f49-admin-${s}@test.local`, role: "admin",
    }).returning();
    const [merchant] = await db.insert(users).values({
      unionId: `f49-mer-${s}`, name: "Comercio F49", email: `f49-mer-${s}@test.local`, role: "merchant",
    }).returning();
    const [driver] = await db.insert(drivers).values({
      name: "Moto F49", phone: String(Math.floor(Math.random() * 9e8) + 1e8), passwordHash: await bcrypt.hash("x", 4),
      commissionRate: "75.00", status: "offline",
    }).returning();
    const [shop] = await db.insert(commerces).values({
      name: `Tienda F49 ${s}`, categoryId: category.id, address: "Dir", phone: "0000000000",
      status: "active", isOpen: "open", commissionRate: "10.00", merchantUserId: merchant.id,
    }).returning();
    return { s, category, customer, admin, merchant, driver, shop };
  }

  function apis(base: Awaited<ReturnType<typeof seedBase>>) {
    return {
      customerApi: appRouter.createCaller(baseCtx({ customer: base.customer })),
      adminApi: appRouter.createCaller(baseCtx({ admin: base.admin })),
      driverApi: appRouter.createCaller(baseCtx({ driver: base.driver })),
      merchantApi: appRouter.createCaller(baseCtx({ merchant: base.merchant })),
    };
  }

  async function cleanup(base: Awaited<ReturnType<typeof seedBase>>, orderIds: number[], productIds: number[]) {
    if (orderIds.length) {
      await db.delete(orderConfirmations).where(inArray(orderConfirmations.orderId, orderIds));
      await db.delete(incidents).where(inArray(incidents.orderId, orderIds));
      await db.delete(paymentReceipts).where(inArray(paymentReceipts.orderId, orderIds));
      await db.delete(orderCollections).where(inArray(orderCollections.orderId, orderIds));
      await db.delete(financialMovements).where(inArray(financialMovements.orderId, orderIds));
      await db.delete(commissionEntries).where(inArray(commissionEntries.orderId, orderIds));
      await db.delete(driverEarnings).where(inArray(driverEarnings.orderId, orderIds));
      await db.delete(orderCommerceFinancials).where(inArray(orderCommerceFinancials.orderId, orderIds));
      await db.delete(orderItems).where(inArray(orderItems.orderId, orderIds));
      await db.delete(orderStatusHistory).where(inArray(orderStatusHistory.orderId, orderIds));
      await db.delete(orderCommerceStatus).where(inArray(orderCommerceStatus.orderId, orderIds));
      await db.delete(orders).where(inArray(orders.id, orderIds));
    }
    await db.delete(outboxEvents);
    if (productIds.length) await db.delete(products).where(inArray(products.id, productIds));
    await db.delete(commerces).where(eq(commerces.id, base.shop.id));
    await db.delete(drivers).where(eq(drivers.id, base.driver.id));
    await db.delete(users).where(inArray(users.id, [base.admin.id, base.merchant.id]));
    await db.delete(customers).where(eq(customers.id, base.customer.id));
    await db.delete(categories).where(eq(categories.id, base.category.id));
  }

  it("idempotencia de compra: la misma referencia recupera el pedido sin duplicarlo ni reemitir eventos", async () => {
    const base = await seedBase();
    const [product] = await db.insert(products).values({ commerceId: base.shop.id, name: "Producto 50", price: "50.00" }).returning();
    const orderIds: number[] = [];
    try {
      const { customerApi } = apis(base);
      const reference = `buy-${base.s}-${randomUUID()}`;
      const payload = {
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "cash" as const, clientReference: reference,
        items: [{ commerceId: base.shop.id, productId: product.id, quantity: 1 }],
      };
      const first = await customerApi.order.create(payload);
      orderIds.push(first.order.id);
      expect(first.order.total).toBe("70.00");
      expect((first as { replayed?: boolean }).replayed).toBeUndefined();

      // Reintento tras "perder la respuesta": devuelve el mismo pedido, sin duplicar.
      const second = await customerApi.order.create(payload);
      expect(second.order.id).toBe(first.order.id);
      expect((second as { replayed?: boolean }).replayed).toBe(true);
      const rows = await db.select().from(orders).where(eq(orders.clientReference, reference));
      expect(rows).toHaveLength(1);

      // Aunque el producto ya no esté disponible, el reintento con la misma referencia recupera el pedido.
      await db.update(products).set({ isAvailable: "no" }).where(eq(products.id, product.id));
      const third = await customerApi.order.create(payload);
      expect(third.order.id).toBe(first.order.id);
      expect((third as { replayed?: boolean }).replayed).toBe(true);
      await db.update(products).set({ isAvailable: "yes" }).where(eq(products.id, product.id));

      // Los eventos del outbox existen una sola vez por pedido (no se reemitieron en los reintentos).
      const events = await db.select().from(outboxEvents).where(inArray(outboxEvents.idempotencyKey, [
        `order:${first.order.id}:new_order:commerce:${base.shop.id}`,
        `order:${first.order.id}:alert:new_order`,
        `order:${first.order.id}:admin_dashboard`,
      ]));
      expect(events).toHaveLength(3);

      // Otra cuenta no puede reutilizar la referencia de compra.
      const [otherCustomer] = await db.insert(customers).values({
        firstName: "Otro", lastName: "Cliente", phone: phone(), address: "Dir",
      }).returning();
      try {
        const otherApi = appRouter.createCaller(baseCtx({ customer: otherCustomer }));
        await expect(otherApi.order.create({ ...payload, customerId: otherCustomer.id, customerPhone: otherCustomer.phone }))
          .rejects.toThrow(/referencia de compra ya fue utilizada/);
      } finally {
        await db.delete(customers).where(eq(customers.id, otherCustomer.id));
      }
    } finally {
      await cleanup(base, orderIds, [product.id]);
    }
  }, 60000);

  it("confirmación opcional del cliente (T23–T25): única, no bloquea la entrega y un problema genera incidencia", async () => {
    const base = await seedBase();
    const orderIds: number[] = [];
    try {
      const { customerApi, adminApi } = apis(base);
      const orderValues = (extra: Partial<typeof orders.$inferInsert> = {}): typeof orders.$inferInsert => ({
        customerId: base.customer.id, status: "delivered", subtotal: "10.00", deliveryFee: "2.00", commission: "1.00",
        total: "12.00", paymentMethod: "cash", deliveryAddress: "Dir", ...extra,
      });
      const [receivedOrder] = await db.insert(orders).values(orderValues()).returning();
      orderIds.push(receivedOrder.id);
      const [problemOrder] = await db.insert(orders).values(orderValues()).returning();
      orderIds.push(problemOrder.id);
      const [activeOrder] = await db.insert(orders).values(orderValues({ status: "on_the_way" })).returning();
      orderIds.push(activeOrder.id);

      // T25: sin confirmación, la entrega sigue finalizada y no se altera nada.
      const before = await customerApi.order.getById({ id: receivedOrder.id });
      expect(before).toMatchObject({ status: "delivered", confirmation: null });

      // T23: confirmación positiva registrada una sola vez.
      const received = await customerApi.order.confirmDelivery({ orderId: receivedOrder.id, response: "received" });
      expect(received).toMatchObject({ success: true, response: "received", incidentId: null });
      const [confirmationRow] = await db.select().from(orderConfirmations).where(eq(orderConfirmations.orderId, receivedOrder.id));
      expect(confirmationRow).toMatchObject({ customerId: base.customer.id, response: "received", incidentId: null });
      const after = await customerApi.order.getById({ id: receivedOrder.id });
      expect(after).toMatchObject({ status: "delivered", confirmation: { response: "received" } });
      await expect(customerApi.order.confirmDelivery({ orderId: receivedOrder.id, response: "received" }))
        .rejects.toThrow(/ya fue registrada/);

      // T24: "tengo un problema" crea una incidencia visible para el administrador con evidencia.
      const problem = await customerApi.order.confirmDelivery({ orderId: problemOrder.id, response: "problem", comment: "Faltó un producto del pedido." });
      expect(problem).toMatchObject({ success: true, response: "problem" });
      expect(typeof problem.incidentId).toBe("number");
      const [incident] = await db.select().from(incidents).where(eq(incidents.id, problem.incidentId!));
      expect(incident).toMatchObject({
        orderId: problemOrder.id, reportedByType: "customer", reportedById: base.customer.id,
        category: "order_issue", status: "open", description: "Faltó un producto del pedido.",
      });
      const [problemConfirmation] = await db.select().from(orderConfirmations).where(eq(orderConfirmations.orderId, problemOrder.id));
      expect(problemConfirmation.incidentId).toBe(problem.incidentId);
      const adminList = await adminApi.incident.list({ status: "open" });
      expect(adminList.rows.some((row) => row.id === problem.incidentId)).toBe(true);
      // La confirmación con problema no modifica la entrega.
      expect((await db.select().from(orders).where(eq(orders.id, problemOrder.id)))[0].status).toBe("delivered");

      // No se puede confirmar un pedido no entregado ni el pedido de otro cliente.
      await expect(customerApi.order.confirmDelivery({ orderId: activeOrder.id, response: "received" }))
        .rejects.toThrow(/pedido entregado/);
      const [stranger] = await db.insert(customers).values({
        firstName: "Ajeno", lastName: "Cliente", phone: phone(), address: "Dir",
      }).returning();
      try {
        const strangerApi = appRouter.createCaller(baseCtx({ customer: stranger }));
        await expect(strangerApi.order.confirmDelivery({ orderId: receivedOrder.id, response: "received" }))
          .rejects.toThrow(/Pedido no encontrado/);
      } finally {
        await db.delete(customers).where(eq(customers.id, stranger.id));
      }
    } finally {
      await cleanup(base, orderIds, []);
    }
  }, 60000);

  it("dashboard administrativo: indicadores calculados desde financial_movements, comprobantes y outbox", async () => {
    const base = await seedBase();
    const [product] = await db.insert(products).values({ commerceId: base.shop.id, name: "Producto 180", price: "180.00" }).returning();
    const orderIds: number[] = [];
    try {
      const { customerApi, adminApi, driverApi, merchantApi } = apis(base);
      const baseline = (await adminApi.admin.dashboard()).financial;

      // Pedido en efectivo entregado: productos 180 + envío 20 = 200; comisión 18; repartidor 15; plataforma 23.
      const { order } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "cash", clientReference: `dash-${base.s}-${randomUUID()}`,
        items: [{ commerceId: base.shop.id, productId: product.id, quantity: 1 }],
      });
      orderIds.push(order.id);
      await merchantApi.commerce.respondToOrder({ orderId: order.id, commerceId: base.shop.id, decision: "accept" });
      await merchantApi.commerce.markReady({ orderId: order.id, commerceId: base.shop.id });
      await driverApi.driver.acceptOrder({ driverId: base.driver.id, orderId: order.id });
      await driverApi.driver.markCommercePickup({ driverId: base.driver.id, orderId: order.id, commerceId: base.shop.id });
      await driverApi.order.updateStatus({ id: order.id, status: "on_the_way", driverId: base.driver.id });
      await driverApi.payment.confirmCollection({ orderId: order.id });
      await driverApi.driver.completeDelivery({ orderId: order.id });

      // Pedido anticipado con comprobante pendiente (sin libro todavía).
      const { order: advance } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "transfer_advance", clientReference: `dash-adv-${base.s}-${randomUUID()}`,
        items: [{ commerceId: base.shop.id, productId: product.id, quantity: 1 }],
      });
      orderIds.push(advance.id);
      await customerApi.payment.submitReceipt({ orderId: advance.id, receipt: `data:image/png;base64,${Buffer.from("comprobante-dashboard").toString("base64")}`, bankReference: `DASH-${base.s}` });

      const dashboard = await adminApi.admin.dashboard();
      const after = dashboard.financial;
      const delta = (key: keyof typeof after) => Number(after[key]) - Number(baseline[key]);

      expect(delta("deliveredSalesCents")).toBe(18000);
      expect(delta("collectedCents")).toBe(20000);
      expect(delta("collectedByDriversCents")).toBe(20000);
      expect(delta("driverDebtCents")).toBe(18500);
      expect(delta("driverEarningsCents")).toBe(1500);
      expect(delta("commerceNetPayableCents")).toBe(16200);
      expect(delta("platformGrossMarginCents")).toBe(2300);
      expect(delta("platformNetMarginCents")).toBe(2300);
      expect(delta("refundsCents")).toBe(0);
      expect(delta("ledgerOrders")).toBe(1);
      expect(delta("pendingReceipts")).toBe(1);
      expect(delta("outboxFailed")).toBe(0);
      // Los eventos de negocio del flujo quedaron pendientes en el outbox (worker detenido en pruebas).
      expect(after.outboxPending).toBeGreaterThan(baseline.outboxPending);
      // Los contadores clásicos siguen presentes y numéricos.
      expect(typeof dashboard.totalOrders).toBe("number");
      expect(typeof dashboard.totalRevenue).toBe("string");
    } finally {
      await cleanup(base, orderIds, [product.id]);
    }
  }, 60000);
});
