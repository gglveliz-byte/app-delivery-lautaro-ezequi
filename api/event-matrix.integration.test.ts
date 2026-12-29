import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  appSettings, categories, chatMessages, commerces, commissionEntries, customers,
  deviceTokens, driverEarnings, drivers, financialMovements, incidents, orderCollections,
  orderCommerceFinancials, orderCommerceStatus, orderConfirmations, orderItems, orderStatusHistory,
  orders, outboxEvents, paymentReceipts, products, settlementItems, settlements, users,
} from "@db/schema";
import { EVENT_MATRIX } from "@contracts/events";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Event matrix tests require an explicitly disposable loopback database.");

const pushMock = vi.hoisted(() => ({
  sent: [] as Array<{ token: string; title: string; body: string; data?: Record<string, string> }>,
}));

vi.mock("../server/lib/firebase", () => ({
  sendPushNotification: async (token: string, title: string, body: string, data?: Record<string, string>) => {
    pushMock.sent.push({ token, title, body, data });
  },
}));

const suffix = () => randomUUID().replaceAll("-", "").slice(0, 10);
const phone = () => `+593${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;

function baseCtx(extra: Record<string, unknown> = {}) {
  return { req: new Request("http://localhost:3000/api/trpc/test", { method: "POST" }), resHeaders: new Headers(), ...extra };
}

describe.skipIf(!disposable)("Fase 10: matriz de eventos (outbox + push)", () => {
  let db: ReturnType<typeof import("../server/queries/connection")["getDb"]>;
  let appRouter: typeof import("../server/router")["appRouter"];
  let eventsMod: typeof import("../server/events");
  let originalFee: string | null = null;

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("OUTBOX_WORKER_DISABLED", "1");
    const [connection, router, eventsModule] = await Promise.all([
      import("../server/queries/connection"),
      import("../server/router"),
      import("../server/events"),
    ]);
    db = connection.getDb();
    appRouter = router.appRouter;
    eventsMod = eventsModule;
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

  async function seedBase(extraShops = 0) {
    const s = suffix();
    const [category] = await db.insert(categories).values({ name: `EV ${s}` }).returning();
    const [customer] = await db.insert(customers).values({
      firstName: "Cliente", lastName: "Eventos", phone: phone(), address: "Calle Falsa 123, Quito",
    }).returning();
    const [admin] = await db.insert(users).values({
      unionId: `ev-admin-${s}`, name: "Admin Eventos", email: `ev-admin-${s}@test.local`, role: "admin",
    }).returning();
    const [merchant] = await db.insert(users).values({
      unionId: `ev-mer-${s}`, name: "Comercio Eventos", email: `ev-mer-${s}@test.local`, role: "merchant",
    }).returning();
    const [driver] = await db.insert(drivers).values({
      name: "Moto Eventos", phone: String(Math.floor(Math.random() * 9e8) + 1e8),
      passwordHash: await bcrypt.hash("x", 4), commissionRate: "75.00", status: "online",
    }).returning();
    const [shop] = await db.insert(commerces).values({
      name: `Tienda EV ${s}`, categoryId: category.id, address: "Av. Comercio 1, Quito", phone: "0000000000",
      status: "active", isOpen: "open", commissionRate: "10.00", merchantUserId: merchant.id,
    }).returning();
    const [product] = await db.insert(products).values({
      commerceId: shop.id, name: `Producto EV ${s}`, price: "180.00",
    }).returning();
    const extra: Array<{ merchant: typeof users.$inferSelect; shop: typeof commerces.$inferSelect; product: typeof products.$inferSelect }> = [];
    for (let index = 0; index < extraShops; index += 1) {
      const [m] = await db.insert(users).values({
        unionId: `ev-mer-${s}-${index}`, name: `Comercio EV ${index}`, email: `ev-mer-${s}-${index}@test.local`, role: "merchant",
      }).returning();
      const [sh] = await db.insert(commerces).values({
        name: `Tienda EV ${s} ${index}`, categoryId: category.id, address: `Av. Comercio ${index + 2}, Quito`, phone: "0000000000",
        status: "active", isOpen: "open", commissionRate: "10.00", merchantUserId: m.id,
      }).returning();
      const [pr] = await db.insert(products).values({
        commerceId: sh.id, name: `Producto EV ${s} ${index}`, price: "40.00",
      }).returning();
      extra.push({ merchant: m, shop: sh, product: pr });
    }
    return { s, category, customer, admin, merchant, driver, shop, product, extra };
  }

  type TestSeed = Awaited<ReturnType<typeof seedBase>>;

  function apis(base: TestSeed) {
    return {
      customerApi: appRouter.createCaller(baseCtx({ customer: base.customer })),
      adminApi: appRouter.createCaller(baseCtx({ admin: base.admin })),
      driverApi: appRouter.createCaller(baseCtx({ driver: base.driver })),
      merchantApi: appRouter.createCaller(baseCtx({ merchant: base.merchant })),
    };
  }

  function merchantApiFor(base: TestSeed, merchant: typeof users.$inferSelect) {
    return appRouter.createCaller(baseCtx({ merchant }));
  }

  async function cleanup(base: TestSeed, orderIds: number[], settlementIds: number[] = []) {
    if (settlementIds.length) {
      await db.delete(settlementItems).where(inArray(settlementItems.settlementId, settlementIds));
      await db.delete(settlements).where(inArray(settlements.id, settlementIds));
    }
    if (orderIds.length) {
      await db.delete(orderConfirmations).where(inArray(orderConfirmations.orderId, orderIds));
      await db.delete(incidents).where(inArray(incidents.orderId, orderIds));
      await db.delete(chatMessages).where(inArray(chatMessages.orderId, orderIds));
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
    const allShopIds = [base.shop.id, ...base.extra.map((row) => row.shop.id)];
    const allMerchantIds = [base.merchant.id, ...base.extra.map((row) => row.merchant.id)];
    await db.delete(deviceTokens).where(inArray(deviceTokens.ownerId, [base.customer.id, base.admin.id, base.driver.id]));
    await db.delete(deviceTokens).where(and(eq(deviceTokens.role, "merchant"), inArray(deviceTokens.ownerId, allMerchantIds)));
    await db.delete(products).where(inArray(products.commerceId, allShopIds));
    await db.delete(commerces).where(inArray(commerces.id, allShopIds));
    await db.delete(drivers).where(eq(drivers.id, base.driver.id));
    await db.delete(users).where(inArray(users.id, [base.admin.id, ...allMerchantIds]));
    await db.delete(customers).where(eq(customers.id, base.customer.id));
    await db.delete(categories).where(eq(categories.id, base.category.id));
  }

  async function drain(seen: Set<number>) {
    const rows = await db.select().from(outboxEvents).orderBy(outboxEvents.id);
    const fresh = rows.filter((row) => !seen.has(row.id));
    for (const row of fresh) seen.add(row.id);
    return fresh.map((row) => {
      const payload = (row.payload ?? {}) as Record<string, unknown>;
      return { channel: row.channel, type: String(payload.type ?? ""), payload };
    });
  }

  async function waitForOutbox(predicate: (row: typeof outboxEvents.$inferSelect) => boolean, timeoutMs = 4000) {
    const start = Date.now();
    for (;;) {
      const rows = await db.select().from(outboxEvents).orderBy(outboxEvents.id);
      if (rows.some(predicate) || Date.now() - start > timeoutMs) return rows;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  }

  it("matriz de eventos: cada canal/tipo notifica solo a los destinatarios definidos", async () => {
    const base = await seedBase();
    const orderIds: number[] = [];
    try {
      const { customerApi } = apis(base);
      const { order } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "cash", clientReference: `ev-matrix-${base.s}-${randomUUID()}`,
        items: [{ commerceId: base.shop.id, productId: base.product.id, quantity: 1 }],
      });
      orderIds.push(order.id);
      await db.update(orders).set({ driverId: base.driver.id, status: "ready_for_pickup" }).where(eq(orders.id, order.id));

      // Cada perfil tiene su propio dispositivo registrado (tabla device_tokens).
      await db.insert(deviceTokens).values([
        { role: "customer", ownerId: base.customer.id, token: `tok-customer-${base.s}` },
        { role: "merchant", ownerId: base.merchant.id, token: `tok-merchant-${base.s}` },
        { role: "driver", ownerId: base.driver.id, token: `tok-driver-${base.s}` },
        { role: "admin", ownerId: base.admin.id, token: `tok-admin-${base.s}` },
      ]);

      const orderCh = `order:${order.id}`;
      const shopCh = `commerce:${base.shop.id}`;
      const driverCh = `driver:${base.driver.id}`;
      const cases: Array<{ channel: string; data: Record<string, unknown>; expected: string[] }> = [
        // Pedido nuevo y pagos
        { channel: "admin:alerts", data: { type: "new_order", orderId: order.id }, expected: ["admin"] },
        { channel: shopCh, data: { type: "new_order", orderId: order.id }, expected: ["merchant"] },
        { channel: "admin:alerts", data: { type: "pending_transfer", orderId: order.id }, expected: ["admin"] },
        { channel: "admin:alerts", data: { type: "payment_receipt", orderId: order.id }, expected: ["admin"] },
        { channel: orderCh, data: { type: "status_update", status: "received" }, expected: ["customer"] },
        { channel: orderCh, data: { type: "status_update", status: "payment_rejected" }, expected: ["customer"] },
        // Aceptación / rechazo / modificaciones
        { channel: orderCh, data: { type: "status_update", status: "accepted" }, expected: ["customer"] },
        { channel: orderCh, data: { type: "commerce_accepted", orderId: order.id, allAccepted: false }, expected: ["customer"] },
        { channel: orderCh, data: { type: "commerce_rejected", definitiveTotal: 100 }, expected: ["customer"] },
        { channel: orderCh, data: { type: "total_modified", definitiveTotal: 100 }, expected: ["customer"] },
        { channel: orderCh, data: { type: "refund_registered", refundCents: 5000 }, expected: ["customer"] },
        { channel: "admin:alerts", data: { type: "commerce_rejected", orderId: order.id }, expected: ["admin"] },
        { channel: "admin:alerts", data: { type: "refund_registered", orderId: order.id }, expected: ["admin"] },
        // Preparación, asignación y retiro
        { channel: orderCh, data: { type: "commerce_ready" }, expected: ["customer"] },
        { channel: shopCh, data: { type: "commerce_ready", orderId: order.id }, expected: ["merchant"] },
        { channel: orderCh, data: { type: "status_update", status: "driver_assigned" }, expected: ["customer"] },
        { channel: driverCh, data: { type: "order_assigned", orderId: order.id }, expected: ["driver"] },
        { channel: driverCh, data: { type: "new_available", orderId: order.id }, expected: ["driver"] },
        { channel: shopCh, data: { type: "order_updated", orderId: order.id }, expected: ["merchant"] },
        { channel: orderCh, data: { type: "commerce_pickup", orderId: order.id }, expected: ["customer"] },
        { channel: shopCh, data: { type: "order_picked_up", orderId: order.id }, expected: ["merchant"] },
        { channel: driverCh, data: { type: "commerce_pickup", orderId: order.id }, expected: ["driver"] },
        { channel: orderCh, data: { type: "status_update", status: "picked_up" }, expected: ["customer"] },
        { channel: orderCh, data: { type: "status_update", status: "on_the_way" }, expected: ["customer"] },
        // Cobro, entrega y cancelación
        { channel: driverCh, data: { type: "collection_confirmed", orderId: order.id, amountCents: 20000 }, expected: ["driver"] },
        { channel: "admin:alerts", data: { type: "collection", orderId: order.id }, expected: ["admin"] },
        { channel: orderCh, data: { type: "status_update", status: "delivered" }, expected: ["customer"] },
        { channel: orderCh, data: { type: "order_delivered", orderId: order.id }, expected: ["customer"] },
        { channel: shopCh, data: { type: "order_delivered", orderId: order.id }, expected: ["merchant"] },
        { channel: "admin:alerts", data: { type: "order_delivered", orderId: order.id }, expected: ["admin"] },
        { channel: orderCh, data: { type: "order_cancelled", orderId: order.id }, expected: ["customer"] },
        { channel: shopCh, data: { type: "order_cancelled", orderId: order.id }, expected: ["merchant"] },
        { channel: driverCh, data: { type: "order_cancelled", orderId: order.id }, expected: ["driver"] },
        { channel: driverCh, data: { type: "order_unassigned", orderId: order.id }, expected: ["driver"] },
        { channel: "admin:alerts", data: { type: "order_cancelled", orderId: order.id }, expected: ["admin"] },
        // Incidencias
        { channel: "admin:alerts", data: { type: "incident", orderId: order.id }, expected: ["admin"] },
        { channel: orderCh, data: { type: "incident_created", orderId: order.id, incidentId: 1 }, expected: ["customer"] },
        { channel: shopCh, data: { type: "incident_created", orderId: order.id, incidentId: 1 }, expected: ["merchant"] },
        { channel: driverCh, data: { type: "incident_created", orderId: order.id, incidentId: 1 }, expected: ["driver"] },
        // Chat: todos los participantes menos el remitente
        { channel: orderCh, data: { type: "chat_message", orderId: order.id, senderType: "customer", senderId: base.customer.id }, expected: ["driver", "merchant"] },
        { channel: orderCh, data: { type: "chat_message", orderId: order.id, senderType: "driver", senderId: base.driver.id }, expected: ["customer", "merchant"] },
        { channel: orderCh, data: { type: "chat_message", orderId: order.id, senderType: "commerce", senderId: base.shop.id }, expected: ["customer", "driver"] },
        // Liquidaciones al beneficiario
        { channel: shopCh, data: { type: "settlement_confirmed", reference: "LIQ-1", amountCents: 1800 }, expected: ["merchant"] },
        { channel: driverCh, data: { type: "settlement_confirmed", reference: "LIQ-1", amountCents: 500 }, expected: ["driver"] },
        // Sin push (solo refresco local / dashboard)
        { channel: orderCh, data: { type: "commission_settled" }, expected: [] },
        { channel: orderCh, data: { type: "location_update", lat: 1, lng: 2 }, expected: [] },
        { channel: "admin:dashboard", data: { type: "dashboard_update" }, expected: [] },
        { channel: "admin:alerts", data: { type: "admin_alert", message: "Aviso" }, expected: ["admin"] },
        { channel: "admin:alerts", data: { type: "settings_update" }, expected: [] },
      ];

      for (const testCase of cases) {
        pushMock.sent.length = 0;
        const result = await eventsMod.deliverPushForEvent(testCase.channel, testCase.data);
        const roles = [...new Set(
          pushMock.sent.map((entry) => entry.token)
            .filter((token) => token.endsWith(`-${base.s}`))
            .map((token) => token.split("-")[1]),
        )].sort();
        expect(roles, `${testCase.channel} ${String(testCase.data.type)}`).toEqual([...testCase.expected].sort());
        expect(result.sent, `${testCase.channel} ${String(testCase.data.type)} sent`).toBe(testCase.expected.length);
        expect(result.failed).toBe(0);
      }

      // La matriz documentada cubre los tipos de negocio principales.
      const matrixTypes = Object.values(EVENT_MATRIX).flatMap((entry) => [...entry.types]);
      for (const required of [
        "pending_transfer", "payment_receipt", "status_update:received", "status_update:payment_rejected",
        "new_order", "commerce_accepted", "commerce_rejected", "total_modified", "status_update:driver_assigned",
        "commerce_ready", "commerce_pickup", "status_update:on_the_way", "collection_confirmed",
        "status_update:delivered", "order_delivered", "incident_created", "order_cancelled",
        "chat_message", "settlement_confirmed", "refund_registered",
      ]) {
        expect(matrixTypes).toContain(required);
      }
      // Un repartidor desactivado no recibe push aunque tenga token registrado.
      await db.update(drivers).set({ active: false }).where(eq(drivers.id, base.driver.id));
      pushMock.sent.length = 0;
      const inactive = await eventsMod.deliverPushForEvent(driverCh, { type: "order_assigned", orderId: order.id });
      expect(inactive.sent).toBe(0);
      expect(pushMock.sent).toHaveLength(0);
    } finally {
      await db.update(drivers).set({ active: true }).where(eq(drivers.id, base.driver.id));
      await cleanup(base, orderIds);
    }
  }, 60000);

  it("flujo completo de pedido multicomercio emite los eventos de la matriz en cada transición", async () => {
    const base = await seedBase(1);
    const other = base.extra[0];
    const orderIds: number[] = [];
    try {
      await db.delete(outboxEvents);
      const { customerApi, adminApi, driverApi } = apis(base);
      const merchantB = merchantApiFor(base, other.merchant);
      const { order } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "cash", clientReference: `ev-flow-${base.s}-${randomUUID()}`,
        items: [
          { commerceId: base.shop.id, productId: base.product.id, quantity: 1 },
          { commerceId: other.shop.id, productId: other.product.id, quantity: 1 },
        ],
      });
      orderIds.push(order.id);
      const seen = new Set<number>();

      const fresh = await drain(seen);
      expect(fresh).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `commerce:${base.shop.id}`, type: "new_order" }),
        expect.objectContaining({ channel: `commerce:${other.shop.id}`, type: "new_order" }),
        expect.objectContaining({ channel: "admin:alerts", type: "new_order" }),
        expect.objectContaining({ channel: "admin:dashboard", type: "dashboard_update" }),
      ]));

      // Aceptación: el primer comercio aún no completa la aceptación; el segundo sí.
      await apis(base).merchantApi.commerce.respondToOrder({ orderId: order.id, commerceId: base.shop.id, decision: "accept" });
      expect(await drain(seen)).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `order:${order.id}`, type: "commerce_accepted" }),
        expect.objectContaining({ channel: "admin:dashboard", type: "dashboard_update" }),
      ]));
      await merchantB.commerce.respondToOrder({ orderId: order.id, commerceId: other.shop.id, decision: "accept" });
      expect(await drain(seen)).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `order:${order.id}`, type: "status_update", payload: expect.objectContaining({ status: "accepted" }) }),
        expect.objectContaining({ channel: "admin:dashboard", type: "dashboard_update" }),
      ]));

      // Preparación y listo: ambos comercios listos → pedido ready_for_pickup y aviso a repartidores online.
      await apis(base).merchantApi.commerce.markReady({ orderId: order.id, commerceId: base.shop.id });
      const firstReady = await drain(seen);
      expect(firstReady).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `commerce:${base.shop.id}`, type: "commerce_ready" }),
        expect.objectContaining({ channel: `order:${order.id}`, type: "commerce_ready" }),
      ]));
      await merchantB.commerce.markReady({ orderId: order.id, commerceId: other.shop.id });
      const secondReady = await drain(seen);
      expect(secondReady).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `commerce:${other.shop.id}`, type: "commerce_ready" }),
        expect.objectContaining({ channel: `order:${order.id}`, type: "commerce_ready" }),
        expect.objectContaining({ channel: `driver:${base.driver.id}`, type: "new_available" }),
        expect.objectContaining({ channel: `order:${order.id}`, type: "status_update", payload: expect.objectContaining({ status: "ready_for_pickup" }) }),
      ]));

      // Asignación por administrador: pedido, repartidor y comercios involucrados.
      await adminApi.admin.assignDriver({ orderId: order.id, driverId: base.driver.id });
      const assigned = await drain(seen);
      expect(assigned).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `order:${order.id}`, type: "status_update", payload: expect.objectContaining({ status: "driver_assigned" }) }),
        expect.objectContaining({ channel: `driver:${base.driver.id}`, type: "order_assigned" }),
        expect.objectContaining({ channel: `commerce:${base.shop.id}`, type: "order_updated" }),
        expect.objectContaining({ channel: `commerce:${other.shop.id}`, type: "order_updated" }),
        expect.objectContaining({ channel: "admin:dashboard", type: "dashboard_update" }),
      ]));

      // Retiro del primer comercio (pedido aún no tiene todos los comercios recogidos) y del segundo.
      await driverApi.driver.markCommercePickup({ driverId: base.driver.id, orderId: order.id, commerceId: base.shop.id });
      const pick1 = await drain(seen);
      expect(pick1).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `order:${order.id}`, type: "commerce_pickup" }),
        expect.objectContaining({ channel: `driver:${base.driver.id}`, type: "commerce_pickup" }),
        expect.objectContaining({ channel: `commerce:${base.shop.id}`, type: "order_picked_up" }),
        expect.objectContaining({ channel: "admin:dashboard", type: "dashboard_update" }),
      ]));
      await driverApi.driver.markCommercePickup({ driverId: base.driver.id, orderId: order.id, commerceId: other.shop.id });
      const pick2 = await drain(seen);
      expect(pick2).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `order:${order.id}`, type: "status_update", payload: expect.objectContaining({ status: "picked_up" }) }),
        expect.objectContaining({ channel: `commerce:${other.shop.id}`, type: "order_picked_up" }),
      ]));

      // En camino, cobro y entrega.
      await driverApi.order.updateStatus({ id: order.id, status: "on_the_way", driverId: base.driver.id });
      expect(await drain(seen)).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `order:${order.id}`, type: "status_update", payload: expect.objectContaining({ status: "on_the_way" }) }),
        expect.objectContaining({ channel: "admin:dashboard", type: "dashboard_update" }),
      ]));
      await driverApi.payment.confirmCollection({ orderId: order.id });
      expect(await drain(seen)).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: "admin:alerts", type: "collection" }),
        expect.objectContaining({ channel: `driver:${base.driver.id}`, type: "collection_confirmed" }),
        expect.objectContaining({ channel: "admin:dashboard", type: "dashboard_update" }),
      ]));
      await driverApi.driver.completeDelivery({ orderId: order.id });
      expect(await drain(seen)).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `order:${order.id}`, type: "status_update", payload: expect.objectContaining({ status: "delivered" }) }),
        expect.objectContaining({ channel: "admin:alerts", type: "order_delivered" }),
        expect.objectContaining({ channel: `commerce:${base.shop.id}`, type: "order_delivered" }),
        expect.objectContaining({ channel: `commerce:${other.shop.id}`, type: "order_delivered" }),
        expect.objectContaining({ channel: "admin:dashboard", type: "dashboard_update" }),
      ]));

      // Confirmación del cliente (T23–T25): evento de confirmación para el panel.
      await customerApi.order.confirmDelivery({ orderId: order.id, response: "received" });
      expect(await drain(seen)).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `order:${order.id}`, type: "delivery_confirmed" }),
        expect.objectContaining({ channel: "admin:dashboard", type: "dashboard_update" }),
      ]));
    } finally {
      await cleanup(base, orderIds);
    }
  }, 60000);

  it("pago anticipado: comprobante, aprobación y rechazo emiten sus eventos", async () => {
    const base = await seedBase();
    const orderIds: number[] = [];
    try {
      await db.delete(outboxEvents);
      const { customerApi, adminApi } = apis(base);
      const receipt = `data:image/png;base64,${Buffer.from("comprobante-matriz-eventos").toString("base64")}`;

      const { order: approvedOrder } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "transfer_advance", clientReference: `ev-adv-${base.s}-${randomUUID()}`,
        items: [{ commerceId: base.shop.id, productId: base.product.id, quantity: 1 }],
      });
      orderIds.push(approvedOrder.id);
      const seen = new Set<number>();
      expect(await drain(seen)).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: "admin:alerts", type: "pending_transfer" }),
      ]));

      const submission = await customerApi.payment.submitReceipt({ orderId: approvedOrder.id, receipt, bankReference: `EV-${base.s}` });
      expect(await drain(seen)).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `order:${approvedOrder.id}`, type: "status_update", payload: expect.objectContaining({ status: "pending_payment" }) }),
        expect.objectContaining({ channel: "admin:alerts", type: "payment_receipt" }),
      ]));
      await adminApi.payment.review({ receiptId: submission.receiptId, decision: "approve" });
      expect(await drain(seen)).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `commerce:${base.shop.id}`, type: "new_order" }),
        expect.objectContaining({ channel: `order:${approvedOrder.id}`, type: "status_update", payload: expect.objectContaining({ status: "received" }) }),
      ]));

      const { order: rejectedOrder } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "transfer_advance", clientReference: `ev-rej-${base.s}-${randomUUID()}`,
        items: [{ commerceId: base.shop.id, productId: base.product.id, quantity: 1 }],
      });
      orderIds.push(rejectedOrder.id);
      await drain(seen);
      const rejectedSubmission = await customerApi.payment.submitReceipt({ orderId: rejectedOrder.id, receipt, bankReference: `EV-R-${base.s}` });
      await drain(seen);
      await adminApi.payment.review({ receiptId: rejectedSubmission.receiptId, decision: "reject", reason: "Comprobante ilegible" });
      expect(await drain(seen)).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `order:${rejectedOrder.id}`, type: "status_update", payload: expect.objectContaining({ status: "payment_rejected" }) }),
        expect.objectContaining({ channel: "admin:dashboard", type: "dashboard_update" }),
      ]));
    } finally {
      await cleanup(base, orderIds);
    }
  }, 60000);

  it("rechazo con devolución, incidencia, chat, cancelación y liquidación emiten sus eventos", async () => {
    const base = await seedBase();
    const [secondProduct] = await db.insert(products).values({
      commerceId: base.shop.id, name: "Producto Rechazable EV", price: "50.00",
    }).returning();
    const orderIds: number[] = [];
    const settlementIds: number[] = [];
    let driver2Id: number | null = null;
    try {
      await db.delete(outboxEvents);
      const { customerApi, adminApi, driverApi, merchantApi } = apis(base);
      const seen = new Set<number>();
      const { order } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "cash", clientReference: `ev-exc-${base.s}-${randomUUID()}`,
        items: [
          { commerceId: base.shop.id, productId: base.product.id, quantity: 1 },
          { commerceId: base.shop.id, productId: secondProduct.id, quantity: 1 },
        ],
      });
      orderIds.push(order.id);
      await drain(seen);
      await merchantApi.commerce.respondToOrder({ orderId: order.id, commerceId: base.shop.id, decision: "accept" });
      await drain(seen);

      // Rechazo de un producto en pedido en efectivo: cambia el total, sin devolución (no se cobró por adelantado).
      const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      const rejectedItem = items.find((item) => item.productId === secondProduct.id)!;
      await merchantApi.commerce.rejectItems({ orderId: order.id, itemIds: [rejectedItem.id], reason: "Sin stock" });
      const rejected = await drain(seen);
      expect(rejected).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `order:${order.id}`, type: "total_modified", payload: expect.objectContaining({ definitiveTotal: "200.00", refundCents: 0 }) }),
        expect.objectContaining({ channel: "admin:alerts", type: "commerce_rejected" }),
        expect.objectContaining({ channel: `commerce:${base.shop.id}`, type: "order_updated" }),
        expect.objectContaining({ channel: "admin:dashboard", type: "dashboard_update" }),
      ]));
      expect(rejected.some((row) => row.type === "refund_registered")).toBe(false);

      // Pedido prepagado con rechazo parcial: además del nuevo total se registra la devolución al cliente.
      const { order: prepaidOrder } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "transfer_advance", clientReference: `ev-refund-${base.s}-${randomUUID()}`,
        items: [
          { commerceId: base.shop.id, productId: base.product.id, quantity: 1 },
          { commerceId: base.shop.id, productId: secondProduct.id, quantity: 1 },
        ],
      });
      orderIds.push(prepaidOrder.id);
      await drain(seen);
      const receiptData = `data:image/png;base64,${Buffer.from("comprobante-reembolso-matriz").toString("base64")}`;
      const prepaidSubmission = await customerApi.payment.submitReceipt({ orderId: prepaidOrder.id, receipt: receiptData, bankReference: `EV-REF-${base.s}` });
      await adminApi.payment.review({ receiptId: prepaidSubmission.receiptId, decision: "approve" });
      await merchantApi.commerce.respondToOrder({ orderId: prepaidOrder.id, commerceId: base.shop.id, decision: "accept" });
      await drain(seen);
      const prepaidItems = await db.select().from(orderItems).where(eq(orderItems.orderId, prepaidOrder.id));
      const prepaidRejected = prepaidItems.find((item) => item.productId === secondProduct.id)!;
      await merchantApi.commerce.rejectItems({ orderId: prepaidOrder.id, itemIds: [prepaidRejected.id], reason: "Sin stock" });
      const refundEvents = await drain(seen);
      expect(refundEvents).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `order:${prepaidOrder.id}`, type: "total_modified" }),
        expect.objectContaining({ channel: `order:${prepaidOrder.id}`, type: "refund_registered", payload: expect.objectContaining({ refundCents: 5000 }) }),
        expect.objectContaining({ channel: "admin:alerts", type: "refund_registered", payload: expect.objectContaining({ orderId: prepaidOrder.id }) }),
      ]));
      // El pedido prepagado queda cerrado (cancelado por admin) para liberar al repartidor y no completarlo.
      await adminApi.admin.updateOrderStatus({ id: prepaidOrder.id, status: "cancelled" });
      await waitForOutbox((row) => row.channel === "admin:alerts"
        && (row.payload as Record<string, unknown>)?.type === "order_cancelled"
        && Number((row.payload as Record<string, unknown>)?.orderId) === prepaidOrder.id);
      await drain(seen);

      // Preparar, asignar y retirar para poder reportar incidencia con todos los participantes.
      await merchantApi.commerce.markReady({ orderId: order.id, commerceId: base.shop.id });
      await drain(seen);
      await adminApi.admin.assignDriver({ orderId: order.id, driverId: base.driver.id });
      await drain(seen);
      await driverApi.driver.markCommercePickup({ driverId: base.driver.id, orderId: order.id, commerceId: base.shop.id });
      await drain(seen);

      // Incidencia reportada por el cliente: admin + repartidor + comercio (sin auto-aviso al cliente).
      const incident = await customerApi.incident.create({
        orderId: order.id, category: "order_issue", description: "El producto llegó incompleto",
      });
      expect(incident.success).toBe(true);
      const incidentEvents = await drain(seen);
      expect(incidentEvents).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `order:${order.id}`, type: "incident_created" }),
        expect.objectContaining({ channel: "admin:alerts", type: "incident" }),
        expect.objectContaining({ channel: `driver:${base.driver.id}`, type: "incident_created" }),
        expect.objectContaining({ channel: `commerce:${base.shop.id}`, type: "incident_created" }),
      ]));

      // Chat: el evento lleva remitente y se emite por el canal del pedido (el push excluye al remitente).
      await customerApi.chat.send({ orderId: order.id, message: "Hola, ¿ya viene?" });
      const chatRows = await waitForOutbox((row) => row.channel === `order:${order.id}`
        && (row.payload as Record<string, unknown>)?.type === "chat_message");
      expect(chatRows.some((row) => {
        const payload = row.payload as Record<string, unknown>;
        return payload.type === "chat_message" && payload.senderType === "customer" && Number(payload.senderId) === base.customer.id;
      })).toBe(true);
      await drain(seen);

      // La cancelación por el comercio cuando aún no hay retiro avisa a cliente, admin y repartidor.
      const { order: cancelOrder } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "cash", clientReference: `ev-cancel-${base.s}-${randomUUID()}`,
        items: [{ commerceId: base.shop.id, productId: base.product.id, quantity: 1 }],
      });
      orderIds.push(cancelOrder.id);
      await drain(seen);
      // El segundo pedido se asigna a otro repartidor (el primero sigue ocupado con `order`).
      const [driver2] = await db.insert(drivers).values({
        name: "Moto Eventos 2", phone: String(Math.floor(Math.random() * 9e8) + 1e8),
        passwordHash: await bcrypt.hash("x", 4), commissionRate: "75.00", status: "online",
      }).returning();
      driver2Id = driver2.id;
      await adminApi.admin.assignDriver({ orderId: cancelOrder.id, driverId: driver2.id });
      await drain(seen);
      await adminApi.admin.updateOrderStatus({ id: cancelOrder.id, status: "cancelled" });
      const cancelRows = await waitForOutbox((row) => row.channel === "admin:alerts"
        && (row.payload as Record<string, unknown>)?.type === "order_cancelled"
        && Number((row.payload as Record<string, unknown>)?.orderId) === cancelOrder.id);
      const cancelEvents = await drain(seen);
      expect(cancelRows.some((row) => (row.payload as Record<string, unknown>)?.type === "order_cancelled")).toBe(true);
      expect(cancelEvents).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `order:${cancelOrder.id}`, type: "status_update", payload: expect.objectContaining({ status: "cancelled" }) }),
        expect.objectContaining({ channel: "admin:alerts", type: "order_cancelled" }),
        expect.objectContaining({ channel: `commerce:${base.shop.id}`, type: "order_cancelled" }),
        expect.objectContaining({ channel: `driver:${driver2.id}`, type: "order_cancelled" }),
      ]));

      // Completar el primer pedido y liquidar sus asientos avisa al beneficiario (comercio y repartidor).
      await driverApi.order.updateStatus({ id: order.id, status: "on_the_way", driverId: base.driver.id });
      await driverApi.payment.confirmCollection({ orderId: order.id });
      await driverApi.driver.completeDelivery({ orderId: order.id });
      await drain(seen);

      const entries = await db.select().from(commissionEntries).where(eq(commissionEntries.orderId, order.id));
      const shopEntry = entries.find((entry) => entry.partyType === "commerce")!;
      const driverEntry = entries.find((entry) => entry.partyType === "driver")!;
      expect(shopEntry).toBeDefined();
      expect(driverEntry).toBeDefined();
      const [batch] = await db.insert(settlements).values({
        reference: `LIQ-EV-${base.s}`, periodicity: "daily",
        periodStart: new Date("2026-12-29T05:00:00Z"), periodEnd: new Date("2026-12-30T05:00:00Z"),
        timezone: "America/Guayaquil", totalCents: Math.round(Number(shopEntry.amount) * 100) + Math.round(Number(driverEntry.amount) * 100),
        entriesCount: 2,
      }).returning();
      settlementIds.push(batch.id);
      await db.insert(settlementItems).values([
        {
          settlementId: batch.id, commissionEntryId: shopEntry.id, partyType: "commerce", partyId: base.shop.id,
          partyName: base.shop.name, direction: shopEntry.direction,
          amountCents: Math.round(Number(shopEntry.amount) * 100),
        },
        {
          settlementId: batch.id, commissionEntryId: driverEntry.id, partyType: "driver", partyId: base.driver.id,
          partyName: base.driver.name, direction: driverEntry.direction,
          amountCents: Math.round(Number(driverEntry.amount) * 100),
        },
      ]);
      await adminApi.settlement.confirm({ id: batch.id });
      // Los envíos del outbox son asíncronos: esperar a que lleguen ambos avisos de liquidación.
      const settleDeadline = Date.now() + 4000;
      let settledRows: Array<typeof outboxEvents.$inferSelect> = [];
      while (Date.now() < settleDeadline) {
        settledRows = await db.select().from(outboxEvents);
        const hasShop = settledRows.some((row) => row.channel === `commerce:${base.shop.id}`
          && (row.payload as Record<string, unknown>)?.type === "settlement_confirmed");
        const hasDriver = settledRows.some((row) => row.channel === `driver:${base.driver.id}`
          && (row.payload as Record<string, unknown>)?.type === "settlement_confirmed");
        if (hasShop && hasDriver) break;
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      const settlementEvents = await drain(seen);
      expect(settledRows.some((row) => row.channel === `commerce:${base.shop.id}`
        && (row.payload as Record<string, unknown>)?.type === "settlement_confirmed")).toBe(true);
      expect(settledRows.some((row) => row.channel === `driver:${base.driver.id}`
        && (row.payload as Record<string, unknown>)?.type === "settlement_confirmed")).toBe(true);
      expect(settlementEvents).toEqual(expect.arrayContaining([
        expect.objectContaining({ channel: `commerce:${base.shop.id}`, type: "commission_settled" }),
        expect.objectContaining({ channel: `driver:${base.driver.id}`, type: "commission_settled" }),
        expect.objectContaining({ channel: `commerce:${base.shop.id}`, type: "settlement_confirmed", payload: expect.objectContaining({ reference: `LIQ-EV-${base.s}` }) }),
        expect.objectContaining({ channel: `driver:${base.driver.id}`, type: "settlement_confirmed", payload: expect.objectContaining({ reference: `LIQ-EV-${base.s}` }) }),
        expect.objectContaining({ channel: "admin:dashboard", type: "dashboard_update" }),
      ]));
    } finally {
      await cleanup(base, orderIds, settlementIds);
      if (driver2Id) await db.delete(drivers).where(eq(drivers.id, driver2Id));
    }
  }, 60000);

  it("aislamiento push: tokens legados ignorados y un teléfono recibe solo la cuenta/rol activo", async () => {
    const base = await seedBase(1);
    const other = base.extra[0];
    const orderIds: number[] = [];
    try {
      const { customerApi } = apis(base);
      const { order } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "cash", clientReference: `ev-push-${base.s}-${randomUUID()}`,
        items: [{ commerceId: base.shop.id, productId: base.product.id, quantity: 1 }],
      });
      orderIds.push(order.id);
      await db.update(orders).set({ driverId: base.driver.id, status: "ready_for_pickup" }).where(eq(orders.id, order.id));
      const orderCh = `order:${order.id}`;
      const shopCh = `commerce:${base.shop.id}`;
      const otherShopCh = `commerce:${other.shop.id}`;
      const driverCh = `driver:${base.driver.id}`;

      // 1) Tokens legados en columnas fcm_token SIN device_tokens: ya no reciben push.
      const legacy = `legacy-token-${base.s}`;
      await db.update(customers).set({ fcmToken: legacy }).where(eq(customers.id, base.customer.id));
      await db.update(drivers).set({ fcmToken: legacy }).where(eq(drivers.id, base.driver.id));
      await db.update(users).set({ fcmToken: legacy }).where(inArray(users.id, [base.merchant.id, base.admin.id]));
      pushMock.sent.length = 0;
      const legacyShop = await eventsMod.deliverPushForEvent(shopCh, { type: "new_order", orderId: order.id });
      const legacyOrder = await eventsMod.deliverPushForEvent(orderCh, { type: "status_update", status: "accepted" });
      const legacyDriver = await eventsMod.deliverPushForEvent(driverCh, { type: "order_assigned", orderId: order.id });
      const legacyAdmin = await eventsMod.deliverPushForEvent("admin:alerts", { type: "new_order", orderId: order.id });
      expect([legacyShop.sent, legacyOrder.sent, legacyDriver.sent, legacyAdmin.sent]).toEqual([0, 0, 0, 0]);
      expect(pushMock.sent).toHaveLength(0);

      const { registerDeviceTokenFor, unlinkSessionDevices } = await import("../server/lib/device-tokens");
      const phoneToken = `phone-${base.s}`;

      // 2) Registro del teléfono para el comercio A: recibe solo el comercio A.
      await registerDeviceTokenFor("merchant", base.merchant.id, phoneToken, "android");
      pushMock.sent.length = 0;
      expect((await eventsMod.deliverPushForEvent(shopCh, { type: "new_order", orderId: order.id })).sent).toBe(1);
      expect((await eventsMod.deliverPushForEvent(otherShopCh, { type: "new_order", orderId: order.id })).sent).toBe(0);
      expect(pushMock.sent.map((entry) => entry.token)).toEqual([phoneToken]);

      // 3) El mismo teléfono inicia sesión con el comercio B: deja de recibir del comercio A
      //    y se purgan las copias legadas de ese token en otras cuentas.
      await db.update(customers).set({ fcmToken: phoneToken }).where(eq(customers.id, base.customer.id));
      await db.update(users).set({ fcmToken: phoneToken }).where(eq(users.id, base.merchant.id));
      await registerDeviceTokenFor("merchant", other.merchant.id, phoneToken, "android");
      pushMock.sent.length = 0;
      expect((await eventsMod.deliverPushForEvent(shopCh, { type: "new_order", orderId: order.id })).sent).toBe(0);
      expect((await eventsMod.deliverPushForEvent(otherShopCh, { type: "new_order", orderId: order.id })).sent).toBe(1);
      expect(pushMock.sent.map((entry) => entry.token)).toEqual([phoneToken]);
      const [legacyPurged] = await db.select({ cTok: customers.fcmToken, uTok: users.fcmToken })
        .from(customers).innerJoin(users, eq(users.id, base.merchant.id))
        .where(eq(customers.id, base.customer.id));
      expect(legacyPurged).toEqual({ cTok: null, uTok: null });
      const ownerRows = await db.select().from(deviceTokens).where(eq(deviceTokens.token, phoneToken));
      expect(ownerRows).toEqual([expect.objectContaining({ role: "merchant", ownerId: other.merchant.id })]);

      // 4) El mismo teléfono cambia de rol (repartidor): deja de recibir como comercio y recibe como repartidor.
      await registerDeviceTokenFor("driver", base.driver.id, phoneToken, "android");
      pushMock.sent.length = 0;
      expect((await eventsMod.deliverPushForEvent(otherShopCh, { type: "new_order", orderId: order.id })).sent).toBe(0);
      expect((await eventsMod.deliverPushForEvent(driverCh, { type: "order_assigned", orderId: order.id })).sent).toBe(1);
      expect(pushMock.sent.map((entry) => entry.token)).toEqual([phoneToken]);
      const driverTokenRows = await db.select().from(deviceTokens).where(eq(deviceTokens.ownerId, base.driver.id));
      expect(driverTokenRows).toEqual([expect.objectContaining({ role: "driver", token: phoneToken })]);

      // 5) Admin: solo dispositivos registrados como admin; el token legado viejo no se usa.
      const adminToken = `admin-dev-${base.s}`;
      await registerDeviceTokenFor("admin", base.admin.id, adminToken, "ios");
      pushMock.sent.length = 0;
      expect((await eventsMod.deliverPushForEvent("admin:alerts", { type: "new_order", orderId: order.id })).sent).toBe(1);
      expect(pushMock.sent.map((entry) => entry.token)).toEqual([adminToken]);
      expect(pushMock.sent.some((entry) => entry.token === legacy)).toBe(false);

      // 6) Cerrar sesión desvincula el dispositivo: no vuelve a recibir avisos.
      await unlinkSessionDevices({ driver: { id: base.driver.id } }, phoneToken);
      pushMock.sent.length = 0;
      expect((await eventsMod.deliverPushForEvent(driverCh, { type: "order_assigned", orderId: order.id })).sent).toBe(0);
      const remaining = await db.select().from(deviceTokens)
        .where(and(eq(deviceTokens.role, "driver"), eq(deviceTokens.ownerId, base.driver.id)));
      expect(remaining).toHaveLength(0);
    } finally {
      await cleanup(base, orderIds);
    }
  }, 60000);
});
