import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  appSettings, categories, commercialTeam, commerces, commissionEntries, customers, driverEarnings, drivers,
  financialMovements, orderCollections, orderCommerceFinancials, orderCommerceStatus, orderConfirmations,
  orderItems, orderStatusHistory, orders, outboxEvents, paymentReceipts, products, settlementItems, settlements, users,
} from "@db/schema";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Phase 4-10 tests require an explicitly disposable loopback database.");

const suffix = () => randomUUID().replaceAll("-", "").slice(0, 10);
const phone = () => `+593${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;

function baseCtx(extra: Record<string, unknown> = {}) {
  return { req: new Request("http://localhost:3000/api/trpc/test", { method: "POST" }), resHeaders: new Headers(), ...extra };
}

async function waitFor(check: () => boolean, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  return check();
}

describe.skipIf(!disposable)("Fases 4–10: panel de comercio, repartidor, búsqueda, permisos y SSE multiinstancia", () => {
  let db: ReturnType<typeof import("../server/queries/connection")["getDb"]>;
  let appRouter: typeof import("../server/router")["appRouter"];
  let realtime: typeof import("../server/realtime");
  let outbox: typeof import("../server/outbox");
  let eventsMod: typeof import("../server/events");
  let originalFee: string | null = null;

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("OUTBOX_WORKER_DISABLED", "1");
    const [connection, router, realtimeMod, outboxMod, eventsModule] = await Promise.all([
      import("../server/queries/connection"),
      import("../server/router"),
      import("../server/realtime"),
      import("../server/outbox"),
      import("../server/events"),
    ]);
    db = connection.getDb();
    appRouter = router.appRouter;
    realtime = realtimeMod;
    outbox = outboxMod;
    eventsMod = eventsModule;
    const [fee] = await db.select().from(appSettings).where(eq(appSettings.key, "delivery_fee"));
    originalFee = fee?.value ?? null;
    await db.insert(appSettings).values({ key: "delivery_fee", value: "20.00" })
      .onConflictDoUpdate({ target: appSettings.key, set: { value: "20.00" } });
  });

  afterAll(async () => {
    await realtime.stopRealtimeCluster().catch(() => {});
    if (originalFee !== null) await db.update(appSettings).set({ value: originalFee }).where(eq(appSettings.key, "delivery_fee"));
    else await db.delete(appSettings).where(eq(appSettings.key, "delivery_fee"));
    vi.unstubAllEnvs();
  });

  async function seedBase() {
    const s = suffix();
    const [category] = await db.insert(categories).values({ name: `F410 ${s}` }).returning();
    const [customer] = await db.insert(customers).values({
      firstName: "Cliente", lastName: "F410", phone: phone(), address: "Calle Falsa 123, Quito",
    }).returning();
    const [admin] = await db.insert(users).values({
      unionId: `f410-admin-${s}`, name: "Admin F410", email: `f410-admin-${s}@test.local`, role: "admin",
    }).returning();
    const [merchant] = await db.insert(users).values({
      unionId: `f410-mer-${s}`, name: "Comercio F410", email: `f410-mer-${s}@test.local`, role: "merchant",
    }).returning();
    const [driver] = await db.insert(drivers).values({
      name: "Moto F410", phone: String(Math.floor(Math.random() * 9e8) + 1e8), passwordHash: await bcrypt.hash("x", 4),
      commissionRate: "75.00", status: "offline",
    }).returning();
    const [shop] = await db.insert(commerces).values({
      name: `Tienda F410 ${s}`, categoryId: category.id, address: "Av. Comercio 1, Quito", phone: "0000000000",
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
      publicApi: appRouter.createCaller(baseCtx()),
    };
  }

  async function cleanup(
    base: Awaited<ReturnType<typeof seedBase>>,
    orderIds: number[],
    productIds: number[],
    settlementIds: number[] = [],
  ) {
    if (settlementIds.length) {
      await db.delete(settlementItems).where(inArray(settlementItems.settlementId, settlementIds));
      await db.delete(settlements).where(inArray(settlements.id, settlementIds));
    }
    if (orderIds.length) {
      await db.delete(orderConfirmations).where(inArray(orderConfirmations.orderId, orderIds));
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

  async function finishDelivery(base: Awaited<ReturnType<typeof seedBase>>, orderId: number, commerceId: number) {
    const { driverApi } = apis(base);
    await driverApi.driver.acceptOrder({ driverId: base.driver.id, orderId });
    await driverApi.driver.markCommercePickup({ driverId: base.driver.id, orderId, commerceId });
    await driverApi.order.updateStatus({ id: orderId, status: "on_the_way", driverId: base.driver.id });
    await driverApi.payment.confirmCollection({ orderId });
    await driverApi.driver.completeDelivery({ orderId });
  }

  async function deliverCashOrder(base: Awaited<ReturnType<typeof seedBase>>, orderId: number, commerceId: number) {
    const { merchantApi } = apis(base);
    await merchantApi.commerce.respondToOrder({ orderId, commerceId, decision: "accept" });
    await merchantApi.commerce.markReady({ orderId, commerceId });
    await finishDelivery(base, orderId, commerceId);
  }

  it("panel de comercio: estadísticas históricas desde order_commerce_financials (tasas congeladas, rechazos excluidos)", async () => {
    const base = await seedBase();
    const [productA] = await db.insert(products).values({ commerceId: base.shop.id, name: "Producto 180", price: "180.00" }).returning();
    const [productB] = await db.insert(products).values({ commerceId: base.shop.id, name: "Producto Rechazado", price: "50.00" }).returning();
    const orderIds: number[] = [];
    try {
      const { customerApi, merchantApi, adminApi } = apis(base);

      // Pedido 1: producto de 180, entregado.
      const { order: o1 } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "cash", clientReference: `stats-1-${base.s}-${randomUUID()}`,
        items: [{ commerceId: base.shop.id, productId: productA.id, quantity: 1 }],
      });
      orderIds.push(o1.id);
      await deliverCashOrder(base, o1.id, base.shop.id);

      // Pedido 2: dos productos en el mismo comercio; se rechaza uno antes de entregar.
      const { order: o2 } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "cash", clientReference: `stats-2-${base.s}-${randomUUID()}`,
        items: [
          { commerceId: base.shop.id, productId: productA.id, quantity: 1 },
          { commerceId: base.shop.id, productId: productB.id, quantity: 1 },
        ],
      });
      orderIds.push(o2.id);
      const items = await db.select().from(orderItems).where(eq(orderItems.orderId, o2.id));
      const rejected = items.find((item) => item.productId === productB.id)!;
      await merchantApi.commerce.rejectItems({ orderId: o2.id, itemIds: [rejected.id], reason: "Agotado" });
      await deliverCashOrder(base, o2.id, base.shop.id);

      // La tasa vigente del comercio cambia después: las estadísticas deben usar la tasa congelada (10%).
      await db.update(commerces).set({ commissionRate: "50.00" }).where(eq(commerces.id, base.shop.id));

      const stats = await merchantApi.commerce.getStats({ id: base.shop.id });
      expect(stats).toMatchObject({
        totalOrders: 2,
        totalSales: 360,
        totalCommission: 36, // 18 + 18, nunca 180 (50% de 360)
        netSales: 324,
        avgTicket: 180,
        pendingSettlement: 36,
        settledSettlement: 0,
      });
      expect(stats.topProducts).toEqual([
        expect.objectContaining({ name: "Producto 180", sales: 2, revenue: "360.00" }),
      ]);
      expect(stats.topProducts.some((row) => row.name === "Producto Rechazado")).toBe(false);
      expect(stats.dailySales.reduce((sum, day) => sum + day.sales, 0)).toBe(360);

      // Liquidar los dos asientos del comercio mueve pendiente → liquidado.
      const entries = await db.select().from(commissionEntries).where(and(
        eq(commissionEntries.partyType, "commerce"), eq(commissionEntries.partyId, base.shop.id), eq(commissionEntries.direction, "collect"),
      ));
      expect(entries).toHaveLength(2);
      const settled = await adminApi.admin.settleCommissions({
        partyType: "commerce", partyId: base.shop.id, direction: "collect", entryIds: entries.map((entry) => entry.id),
      });
      expect(settled).toEqual({ settledCount: 2 });
      const after = await merchantApi.commerce.getStats({ id: base.shop.id });
      expect(after).toMatchObject({ pendingSettlement: 0, settledSettlement: 36 });
    } finally {
      await cleanup(base, orderIds, [productA.id, productB.id]);
    }
  }, 60000);

  it("panel del motociclista: información previa a aceptar y resumen separado de dinero y liquidaciones", async () => {
    const base = await seedBase();
    const [product] = await db.insert(products).values({ commerceId: base.shop.id, name: "Producto 180", price: "180.00" }).returning();
    const orderIds: number[] = [];
    const settlementIds: number[] = [];
    try {
      const { customerApi, adminApi, driverApi, merchantApi } = apis(base);
      const { order: cashOrder } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: "Calle Falsa 123, Quito",
        paymentMethod: "cash", clientReference: `drv-cash-${base.s}-${randomUUID()}`,
        items: [{ commerceId: base.shop.id, productId: product.id, quantity: 1 }],
      });
      orderIds.push(cashOrder.id);
      await merchantApi.commerce.respondToOrder({ orderId: cashOrder.id, commerceId: base.shop.id, decision: "accept" });
      await merchantApi.commerce.markReady({ orderId: cashOrder.id, commerceId: base.shop.id });

      // Pedido anticipado aprobado, también listo: no es cobrable por el repartidor.
      const { order: advanceOrder } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: "Av. Siempre Viva 742, Valle de los Chillos",
        paymentMethod: "transfer_advance", clientReference: `drv-adv-${base.s}-${randomUUID()}`,
        items: [{ commerceId: base.shop.id, productId: product.id, quantity: 1 }],
      });
      orderIds.push(advanceOrder.id);
      const submission = await customerApi.payment.submitReceipt({ orderId: advanceOrder.id, receipt: `data:image/png;base64,${Buffer.from("comprobante-driver-info").toString("base64")}`, bankReference: `DRV-${base.s}` });
      await adminApi.payment.review({ receiptId: submission.receiptId, decision: "approve" });
      await merchantApi.commerce.respondToOrder({ orderId: advanceOrder.id, commerceId: base.shop.id, decision: "accept" });
      await merchantApi.commerce.markReady({ orderId: advanceOrder.id, commerceId: base.shop.id });

      const offers = await driverApi.order.getAvailableForDriver();
      const cashOffer = offers.find((offer) => offer.id === cashOrder.id)!;
      expect(cashOffer).toMatchObject({
        commerceCount: 1,
        commerceName: base.shop.name,
        destinationZone: "Quito",
        deliveryFee: "20.00",
        total: "200.00",
        estimatedEarnings: "15.00",
        amountToCollect: "200.00",
        amountToCollectCents: 20000,
        isPrepaid: false,
        mustNotAdvance: true,
      });
      expect(cashOffer.commerces).toEqual([expect.objectContaining({ commerceId: base.shop.id, name: base.shop.name, ready: true })]);
      // Antes de aceptar no se exponen dirección exacta ni teléfono del cliente.
      expect(cashOffer).not.toHaveProperty("deliveryAddress");
      expect(cashOffer).not.toHaveProperty("customerPhone");
      expect(cashOffer.destinationZone).not.toContain("Calle Falsa");

      const advanceOffer = offers.find((offer) => offer.id === advanceOrder.id)!;
      expect(advanceOffer).toMatchObject({ isPrepaid: true, amountToCollect: "0.00", amountToCollectCents: 0, destinationZone: "Valle de los Chillos" });

      // Entrega el pedido en efectivo (ya estaba aceptado y listo por el comercio).
      await finishDelivery(base, cashOrder.id, base.shop.id);
      const beforeSettlement = await driverApi.driver.earningsSummary();
      expect(beforeSettlement).toMatchObject({
        collectedCents: 20000,
        earningsCents: 1500,
        remittanceOwedCents: 18500,
        remittedCents: 0,
        remittancePendingCents: 18500,
        pendingToReceiveCents: 0,
        receivedCents: 0,
      });
      expect(beforeSettlement.settlements).toEqual([]);

      // Una liquidación confirmada marca lo rendido y aparece en el historial.
      const [driverEntry] = await db.select().from(commissionEntries).where(and(
        eq(commissionEntries.orderId, cashOrder.id), eq(commissionEntries.partyType, "driver"),
      ));
      expect(driverEntry).toMatchObject({ direction: "collect", amount: "5.00", settled: false });
      const [batch] = await db.insert(settlements).values({
        reference: `LIQ-DRV-${base.s}`, periodicity: "daily",
        periodStart: new Date("2026-12-29T05:00:00Z"), periodEnd: new Date("2026-12-30T05:00:00Z"),
        timezone: "America/Guayaquil", totalCents: 500, entriesCount: 1,
      }).returning();
      settlementIds.push(batch.id);
      await db.insert(settlementItems).values({
        settlementId: batch.id, commissionEntryId: driverEntry.id, partyType: "driver", partyId: base.driver.id,
        partyName: base.driver.name, direction: "collect", amountCents: 500,
      });
      await adminApi.settlement.confirm({ id: batch.id });

      const afterSettlement = await driverApi.driver.earningsSummary();
      expect(afterSettlement).toMatchObject({
        collectedCents: 20000,
        earningsCents: 1500,
        remittedCents: 500,
        remittancePendingCents: 18000,
      });
      expect(afterSettlement.settlements).toEqual([
        expect.objectContaining({ reference: `LIQ-DRV-${base.s}`, status: "confirmed", amountCents: 500, direction: "collect" }),
      ]);
    } finally {
      await cleanup(base, orderIds, [product.id], settlementIds);
    }
  }, 60000);

  it("SSE multiinstancia: PostgreSQL LISTEN/NOTIFY entrega eventos a otra instancia y evita duplicar en el origen", async () => {
    const s = suffix();
    const eventsA: Array<{ channel: string; data: unknown }> = [];
    const eventsB: Array<{ channel: string; data: unknown }> = [];
    const clusterA = new realtime.RealtimeCluster({ origin: `inst-A-${s}`, connectionString: testUrl!, onEvent: (channel, data) => eventsA.push({ channel, data }) });
    const clusterB = new realtime.RealtimeCluster({ origin: `inst-B-${s}`, connectionString: testUrl!, onEvent: (channel, data) => eventsB.push({ channel, data }) });
    const localEvents: unknown[] = [];
    const remoteEvents: Array<{ channel: string; data: unknown }> = [];
    let remoteCluster: InstanceType<typeof realtime.RealtimeCluster> | null = null;
    const unsubscribeLocal = eventsMod.subscribe("order:9002", (data) => localEvents.push(data));
    try {
      await clusterA.start();
      await clusterB.start();
      const event = { type: "status_update", status: "ready_for_pickup", orderId: 9001 };
      expect(await clusterA.publish("order:9001", event)).toBe(true);
      expect(await waitFor(() => eventsB.length === 1)).toBe(true);
      expect(eventsB[0]).toEqual({ channel: "order:9001", data: event });
      expect(eventsA).toHaveLength(0); // la instancia origen ignora su propia notificación
      // Un payload demasiado grande para NOTIFY no se difunde (no rompe ni se trunca).
      expect(await clusterA.publish("order:9001", { type: "x", pad: "a".repeat(9000) })).toBe(false);

      // Integración con el worker del outbox: publica SSE local y difunde a la otra instancia.
      await realtime.startRealtimeCluster({ origin: `inst-origin-${s}`, connectionString: testUrl! });
      remoteCluster = new realtime.RealtimeCluster({
        origin: `inst-remote-${s}`, connectionString: testUrl!,
        onEvent: (channel, data) => remoteEvents.push({ channel, data }),
      });
      await remoteCluster.start();
      await db.delete(outboxEvents);
      const key = `cluster:${s}`;
      await db.transaction(async (tx) => {
        await outbox.emitInTx(tx, "order:9002", { type: "status_update", status: "delivered", orderId: 9002 }, { idempotencyKey: key });
      });
      // +1 s: evita que la precisión de microsegundos de PostgreSQL deje available_at "en el futuro" frente al reloj en ms.
      const result = await outbox.processOutbox({ now: new Date(Date.now() + 1000), deliverPush: async () => ({ sent: 1, failed: 0 }) });
      expect(result).toMatchObject({ claimed: 1, processed: 1 });
      expect(localEvents).toEqual([{ type: "status_update", status: "delivered", orderId: 9002 }]);
      expect(await waitFor(() => remoteEvents.length === 1)).toBe(true);
      expect(remoteEvents[0]).toEqual({ channel: "order:9002", data: { type: "status_update", status: "delivered", orderId: 9002 } });
      // Pequeña espera para asegurar que no llegue una segunda copia por la notificación propia.
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(localEvents).toHaveLength(1);
    } finally {
      unsubscribeLocal();
      await realtime.stopRealtimeCluster();
      await remoteCluster?.stop();
      await clusterA.stop();
      await clusterB.stop();
      await db.delete(outboxEvents);
    }
  }, 60000);

  it("búsqueda sin distinción de mayúsculas y permisos del equipo comercial sin datos financieros", async () => {
    const base = await seedBase();
    const [product] = await db.insert(products).values({ commerceId: base.shop.id, name: "Pan Artesanal", price: "3.50" }).returning();
    const s = suffix();
    const [member] = await db.insert(commercialTeam).values({
      name: `Asesor ${s}`, email: `asesor-${s}@test.local`, passwordHash: await bcrypt.hash("x", 4),
    }).returning();
    try {
      const { publicApi } = apis(base);
      // Búsqueda de productos y comercios en minúsculas contra nombres con mayúsculas.
      const foundProducts = await publicApi.product.search({ query: "pan artesanal" });
      const foundProduct = foundProducts.find((row) => row.id === product.id);
      expect(foundProduct).toMatchObject({ name: "Pan Artesanal", commerceName: base.shop.name, commerceCategoryId: base.category.id });
      const foundShops = await publicApi.commerce.search({ query: `tienda f410 ${base.s}` });
      expect(foundShops.some((row) => row.id === base.shop.id)).toBe(true);
      // Los comodines de LIKE se escapan (no se interpretan como patrones) y la consulta vacía se rechaza.
      expect((await publicApi.product.search({ query: "%" })).some((row) => row.id === product.id)).toBe(false);
      await expect(publicApi.commerce.search({ query: "   " })).rejects.toThrow();

      // El equipo comercial no recibe comisión ni datos económicos y no puede usar endpoints financieros.
      const commercialCaller = appRouter.createCaller(baseCtx({
        commercial: { id: member.id, name: member.name, email: member.email },
      }));
      const shops = await commercialCaller.commercial.shops({ page: 1 });
      const shop = shops.items.find((item) => item.id === base.shop.id);
      expect(shop).toBeDefined();
      expect(Object.keys(shop!)).not.toContain("commissionRate");
      expect(Object.keys(shop!)).not.toContain("merchantUserId");
      const shopDetail = await commercialCaller.commercial.shop({ id: base.shop.id });
      expect(Object.keys(shopDetail.shop ?? {})).not.toContain("commissionRate");
      for (const key of Object.keys(shopDetail.shop ?? {})) {
        expect(/commission|fee|balance|payout|revenue|earning/i.test(key)).toBe(false);
      }
      await expect(commercialCaller.admin.dashboard()).rejects.toThrow(/Admin authentication|UNAUTHORIZED/);
      await expect(commercialCaller.commerce.getStats({ id: base.shop.id })).rejects.toThrow(/Merchant authentication|UNAUTHORIZED/);
      await expect(commercialCaller.commerce.commissionBalance({ id: base.shop.id })).rejects.toThrow(/Merchant authentication|UNAUTHORIZED/);
    } finally {
      await db.delete(commercialTeam).where(eq(commercialTeam.id, member.id));
      await cleanup(base, [], [product.id]);
    }
  }, 60000);
});
