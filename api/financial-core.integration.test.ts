import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  appSettings, categories, commerces, commissionEntries, customers, driverEarnings, drivers,
  financialMovements, orderCommerceFinancials, orderItems, orders, products, users,
} from "@db/schema";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Financial core tests require an explicitly disposable loopback database.");

const suffix = () => randomUUID().replaceAll("-", "").slice(0, 10);
const phone = () => `+593${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;

function ctx(extra: Record<string, unknown> = {}) {
  return {
    req: new Request("http://localhost:3000/api/trpc/test", { method: "POST" }),
    resHeaders: new Headers(),
    ...extra,
  };
}

describe.skipIf(!disposable)("Fase 1: libro financiero, snapshot de tasas, rechazos y conciliación", () => {
  let db: ReturnType<typeof import("../server/queries/connection")["getDb"]>;
  let appRouter: typeof import("../server/router")["appRouter"];
  let financials: typeof import("../server/financials");
  let originalFee: string | null = null;

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    const [connection, router, mod] = await Promise.all([
      import("../server/queries/connection"),
      import("../server/router"),
      import("../server/financials"),
    ]);
    db = connection.getDb();
    appRouter = router.appRouter;
    financials = mod;
    const [fee] = await db.select().from(appSettings).where(eq(appSettings.key, "delivery_fee"));
    originalFee = fee?.value ?? null;
    await db.insert(appSettings).values({ key: "delivery_fee", value: "20.00" })
      .onConflictDoUpdate({ target: appSettings.key, set: { value: "20.00" } });
  });

  afterAll(async () => {
    if (originalFee !== null) {
      await db.update(appSettings).set({ value: originalFee }).where(eq(appSettings.key, "delivery_fee"));
    } else {
      await db.delete(appSettings).where(eq(appSettings.key, "delivery_fee"));
    }
    vi.unstubAllEnvs();
  });

  async function seedBase(commerceRates: string[]) {
    const s = suffix();
    const [category] = await db.insert(categories).values({ name: `Fin ${s}` }).returning();
    const [customer] = await db.insert(customers).values({
      firstName: "Cliente", lastName: "Financiero", phone: phone(), address: "Dirección ficticia",
    }).returning();
    const [admin] = await db.insert(users).values({
      unionId: `fin-admin-${s}`, name: "Admin Fin", email: `fin-${s}@test.local`, role: "admin",
    }).returning();
    const [driver] = await db.insert(drivers).values({
      name: "Moto Fin", phone: String(Math.floor(Math.random() * 9e8) + 1e8), passwordHash: await bcrypt.hash("x", 4),
      commissionRate: "75.00", status: "offline",
    }).returning();
    const shops = [];
    for (const [index, rate] of commerceRates.entries()) {
      const [shop] = await db.insert(commerces).values({
        name: `Tienda Fin ${s} ${index}`, categoryId: category.id, address: "Dir", phone: "0000000000",
        status: "active", isOpen: "open", commissionRate: rate,
      }).returning();
      shops.push(shop);
    }
    return { s, category, customer, admin, driver, shops };
  }

  async function cleanupAll(data: { category: { id: number }; customer: { id: number }; admin: { id: number }; driver: { id: number }; shops: Array<{ id: number }> }, orderIds: number[], productIds: number[]) {
    for (const orderId of orderIds) {
      await db.delete(financialMovements).where(eq(financialMovements.orderId, orderId));
      await db.delete(commissionEntries).where(eq(commissionEntries.orderId, orderId));
      await db.delete(driverEarnings).where(eq(driverEarnings.orderId, orderId));
      await db.delete(orderCommerceFinancials).where(eq(orderCommerceFinancials.orderId, orderId));
      await db.delete(orderItems).where(eq(orderItems.orderId, orderId));
      await db.delete(orders).where(eq(orders.id, orderId));
    }
    if (productIds.length) await db.delete(products).where(inArray(products.id, productIds));
    for (const shop of data.shops) await db.delete(commerces).where(eq(commerces.id, shop.id));
    await db.delete(drivers).where(eq(drivers.id, data.driver.id));
    await db.delete(users).where(eq(users.id, data.admin.id));
    await db.delete(customers).where(eq(customers.id, data.customer.id));
    await db.delete(categories).where(eq(categories.id, data.category.id));
  }

  it("modelo económico §1.2: el escenario efectivo produce la misma ganancia y usa la tasa congelada", async () => {
    const base = await seedBase(["10.00"]);
    const shop = base.shops[0];
    const [product] = await db.insert(products).values({ commerceId: shop.id, name: "Producto 180", price: "180.00" }).returning();
    const orderIds: number[] = [];
    try {
      const customerApi = appRouter.createCaller(ctx({ customer: base.customer }));
      const driverApi = appRouter.createCaller(ctx({ driver: base.driver }));
      const { order } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "cash", items: [{ commerceId: shop.id, productId: product.id, quantity: 1 }],
      });
      orderIds.push(order.id);

      // Tasas congeladas al crear el pedido.
      const [snapshot] = await db.select().from(orderCommerceFinancials).where(eq(orderCommerceFinancials.orderId, order.id));
      expect(snapshot).toMatchObject({ commerceId: shop.id, subtotalCents: 18000, acceptedCents: 18000, commissionCents: 1800, commissionRate: "10.00" });
      const [created] = await db.select().from(orders).where(eq(orders.id, order.id));
      expect(created).toMatchObject({ originalTotal: "200.00", definitiveTotal: "200.00", total: "200.00", subtotal: "180.00", commission: "18.00" });

      // Cambiar la comisión del comercio y el envío DESPUÉS de crear el pedido no debe afectar sus importes.
      await db.update(commerces).set({ commissionRate: "50.00" }).where(eq(commerces.id, shop.id));
      await db.update(appSettings).set({ value: "99.00" }).where(eq(appSettings.key, "delivery_fee"));

      // Entrega en efectivo por el repartidor (la tasa 75% se congela al entregar si no había snapshot).
      await db.update(orders).set({ driverId: base.driver.id, status: "on_the_way" }).where(eq(orders.id, order.id));
      await driverApi.order.updateStatus({ id: order.id, status: "delivered", driverId: base.driver.id });

      const movements = await db.select().from(financialMovements).where(eq(financialMovements.orderId, order.id));
      const byRef = new Map(movements.map((m) => [m.reference, m.amountCents]));
      expect(byRef.get(`${order.id}:billing`)).toBe(-20000);
      expect(byRef.get(`${order.id}:collection`)).toBe(20000);
      expect(byRef.get(`${order.id}:remittance:driver`)).toBe(-18500);
      expect(byRef.get(`${order.id}:remittance:platform`)).toBe(18500);
      expect(byRef.get(`${order.id}:sale:${shop.id}`)).toBe(18000);
      expect(byRef.get(`${order.id}:commission:${shop.id}:commerce`)).toBe(-1800);
      expect(byRef.get(`${order.id}:commission:${shop.id}:platform`)).toBe(1800);
      expect(byRef.get(`${order.id}:driver_earning`)).toBe(1500);
      expect(byRef.get(`${order.id}:shipping:platform`)).toBe(500);
      const collection = movements.find((m) => m.category === "collection");
      expect(collection).toMatchObject({ partyType: "driver", partyId: base.driver.id, amountCents: 20000 });
      const wealth = movements.filter((m) => m.category !== "collection").reduce((sum, m) => sum + Number(m.amountCents), 0);
      expect(wealth).toBe(0);

      const entries = await db.select().from(commissionEntries).where(eq(commissionEntries.orderId, order.id));
      expect(entries).toEqual(expect.arrayContaining([
        expect.objectContaining({ partyType: "commerce", partyId: shop.id, direction: "collect", amount: "18.00" }),
        expect.objectContaining({ partyType: "driver", partyId: base.driver.id, direction: "collect", amount: "5.00" }),
      ]));

      const reconciliation = await financials.reconcileOrder(order.id);
      expect(reconciliation).toMatchObject({ ok: true, balanced: true, billedCents: 20000, expectedTotalCents: 20000, collectedCents: 20000, platformNetCents: 2300, diffCents: 0 });

      // Un pedido entregado no puede reabrirse: el trigger protegido lo impide.
      const reopenError = await db.update(orders).set({ status: "on_the_way" }).where(eq(orders.id, order.id))
        .then(() => null, (error: unknown) => error as { message?: string; cause?: { message?: string } });
      expect(reopenError).not.toBeNull();
      expect(String(reopenError?.cause?.message ?? reopenError?.message)).toMatch(/libro financiero/);
    } finally {
      await db.update(appSettings).set({ value: "20.00" }).where(eq(appSettings.key, "delivery_fee"));
      await cleanupAll(base, orderIds, [product.id]);
    }
  }, 30000);

  it("escenario transferencia administrada: misma ganancia de plataforma y sin rendición del repartidor", async () => {
    const base = await seedBase(["10.00"]);
    const shop = base.shops[0];
    const [product] = await db.insert(products).values({ commerceId: shop.id, name: "Producto 180", price: "180.00" }).returning();
    const orderIds: number[] = [];
    try {
      const customerApi = appRouter.createCaller(ctx({ customer: base.customer }));
      const adminApi = appRouter.createCaller(ctx({ admin: base.admin }));
      const { order } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "transfer", items: [{ commerceId: shop.id, productId: product.id, quantity: 1 }],
      });
      orderIds.push(order.id);
      // Transferencia anticipada al administrador (compatibilidad con pedidos legados centralizados).
      await db.execute(sql`UPDATE orders SET transfer_recipient = NULL WHERE id = ${order.id}`);
      await db.update(orders).set({ driverId: base.driver.id, status: "on_the_way" }).where(eq(orders.id, order.id));
      await adminApi.admin.updateOrderStatus({ id: order.id, status: "delivered", driverId: base.driver.id });

      const movements = await db.select().from(financialMovements).where(eq(financialMovements.orderId, order.id));
      const byRef = new Map(movements.map((m) => [m.reference, m.amountCents]));
      expect(movements.find((m) => m.category === "collection")).toMatchObject({ partyType: "platform", amountCents: 20000 });
      expect([...byRef.keys()].some((ref) => ref.includes(":remittance:"))).toBe(false);
      expect(byRef.get(`${order.id}:driver_earning`)).toBe(1500);
      expect(byRef.get(`${order.id}:shipping:platform`)).toBe(500);
      expect(byRef.get(`${order.id}:commission:${shop.id}:platform`)).toBe(1800);
      expect(movements.filter((m) => m.category !== "collection").reduce((sum, m) => sum + Number(m.amountCents), 0)).toBe(0);

      const entries = await db.select().from(commissionEntries).where(eq(commissionEntries.orderId, order.id));
      expect(entries).toEqual(expect.arrayContaining([
        expect.objectContaining({ partyType: "commerce", partyId: shop.id, direction: "pay", amount: "162.00" }),
        expect.objectContaining({ partyType: "driver", partyId: base.driver.id, direction: "pay", amount: "15.00" }),
      ]));

      const reconciliation = await financials.reconcileOrder(order.id);
      expect(reconciliation).toMatchObject({ ok: true, balanced: true, platformNetCents: 2300, expectedTotalCents: 20000 });
    } finally {
      await cleanupAll(base, orderIds, [product.id]);
    }
  }, 30000);

  it("rechazo parcial y total según §2.1: envío fijo intacto, comisión solo sobre aceptados y devolución por diferencia", async () => {
    const base = await seedBase(["10.00", "20.00"]);
    const [shopA, shopB] = base.shops;
    const [productA] = await db.insert(products).values({ commerceId: shopA.id, name: "A", price: "100.00" }).returning();
    const [productB] = await db.insert(products).values({ commerceId: shopB.id, name: "B", price: "50.00" }).returning();
    const orderIds: number[] = [];
    try {
      const customerApi = appRouter.createCaller(ctx({ customer: base.customer }));
      const adminApi = appRouter.createCaller(ctx({ admin: base.admin }));
      const { order } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "transfer", items: [
          { commerceId: shopA.id, productId: productA.id, quantity: 1 },
          { commerceId: shopB.id, productId: productB.id, quantity: 1 },
        ],
      });
      orderIds.push(order.id);
      await db.execute(sql`UPDATE orders SET transfer_recipient = NULL WHERE id = ${order.id}`);
      expect(order.total).toBe("170.00");

      const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      const itemB = items.find((item) => item.commerceId === shopB.id)!;
      const summary = await financials.rejectOrderItems(order.id, [itemB.id], "Sin stock");
      expect(summary).toMatchObject({
        originalTotal: "170.00", definitiveTotal: "120.00", subtotal: "100.00", deliveryFee: "20.00",
        commission: "10.00", allRejected: false, cancelled: false, refundCents: 5000,
      });
      expect(summary.commerces.find((c) => c.commerceId === shopB.id)).toMatchObject({ acceptedCents: 0, commissionCents: 0, commissionRate: "20.00" });
      expect(summary.commerces.find((c) => c.commerceId === shopA.id)).toMatchObject({ acceptedCents: 10000, commissionCents: 1000 });

      const [afterReject] = await db.select().from(orders).where(eq(orders.id, order.id));
      expect(afterReject).toMatchObject({ subtotal: "100.00", commission: "10.00", deliveryFee: "20.00", total: "120.00", definitiveTotal: "120.00", originalTotal: "170.00", status: "received" });
      const [rejectedItem] = await db.select().from(orderItems).where(eq(orderItems.id, itemB.id));
      expect(rejectedItem.rejectedAt).toBeInstanceOf(Date);
      expect(rejectedItem.rejectionReason).toBe("Sin stock");
      const refunds = await db.select().from(financialMovements).where(and(eq(financialMovements.orderId, order.id), eq(financialMovements.category, "refund")));
      expect(refunds).toHaveLength(2);
      expect(refunds.find((m) => m.partyType === "customer")).toMatchObject({ amountCents: 5000, partyId: base.customer.id });
      expect(refunds.find((m) => m.partyType === "platform")).toMatchObject({ amountCents: -5000 });

      // Al entregar lo que queda, el libro solo reconoce la venta y comisión del comercio A.
      await db.update(orders).set({ driverId: base.driver.id, status: "on_the_way" }).where(eq(orders.id, order.id));
      await adminApi.admin.updateOrderStatus({ id: order.id, status: "delivered", driverId: base.driver.id });
      const movements = await db.select().from(financialMovements).where(eq(financialMovements.orderId, order.id));
      const byRef = new Map(movements.map((m) => [m.reference, m.amountCents]));
      expect(byRef.get(`${order.id}:billing`)).toBe(-12000);
      expect(byRef.get(`${order.id}:collection`)).toBe(12000);
      expect(byRef.get(`${order.id}:sale:${shopA.id}`)).toBe(10000);
      expect(byRef.get(`${order.id}:sale:${shopB.id}`)).toBeUndefined();
      expect(byRef.get(`${order.id}:commission:${shopA.id}:platform`)).toBe(1000);
      expect(byRef.get(`${order.id}:commission:${shopB.id}:platform`)).toBeUndefined();
      expect(byRef.get(`${order.id}:driver_earning`)).toBe(1500);
      expect(byRef.get(`${order.id}:shipping:platform`)).toBe(500);
      expect(movements.filter((m) => m.category !== "collection").reduce((sum, m) => sum + Number(m.amountCents), 0)).toBe(0);
      expect(await financials.reconcileOrder(order.id)).toMatchObject({ ok: true, balanced: true, billedCents: 12000, expectedTotalCents: 12000, collectedCents: 12000, platformNetCents: 1500 });

      // Rechazo total: pedido cancelado, total 0 y devolución completa (incluido envío).
      const { order: full } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "transfer", items: [{ commerceId: shopA.id, productId: productA.id, quantity: 1 }],
      });
      orderIds.push(full.id);
      await db.execute(sql`UPDATE orders SET transfer_recipient = NULL WHERE id = ${full.id}`);
      const fullItems = await db.select().from(orderItems).where(eq(orderItems.orderId, full.id));
      const allRejected = await financials.rejectOrderItems(full.id, fullItems.map((item) => item.id), "Local cerrado");
      expect(allRejected).toMatchObject({ allRejected: true, cancelled: true, definitiveTotal: "0.00", refundCents: 12000 });
      const [fullAfter] = await db.select().from(orders).where(eq(orders.id, full.id));
      expect(fullAfter).toMatchObject({ status: "cancelled", total: "0.00", definitiveTotal: "0.00", originalTotal: "120.00" });
      const fullRefunds = await db.select().from(financialMovements).where(and(eq(financialMovements.orderId, full.id), eq(financialMovements.category, "refund")));
      expect(fullRefunds.find((m) => m.partyType === "customer")?.amountCents).toBe(12000);
      expect(fullRefunds.reduce((sum, m) => sum + Number(m.amountCents), 0)).toBe(0);
      await expect(financials.rejectOrderItems(full.id, fullItems.map((item) => item.id), "otra vez")).rejects.toThrow(/no admite rechazos/);
    } finally {
      await cleanupAll(base, orderIds, [productA.id, productB.id]);
    }
  }, 30000);

  it("una diferencia contable bloquea la liquidación hasta restaurar el libro", async () => {
    const base = await seedBase(["10.00"]);
    const shop = base.shops[0];
    const [product] = await db.insert(products).values({ commerceId: shop.id, name: "Producto 180", price: "180.00" }).returning();
    const orderIds: number[] = [];
    try {
      const customerApi = appRouter.createCaller(ctx({ customer: base.customer }));
      const driverApi = appRouter.createCaller(ctx({ driver: base.driver }));
      const adminApi = appRouter.createCaller(ctx({ admin: base.admin }));
      const { order } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "cash", items: [{ commerceId: shop.id, productId: product.id, quantity: 1 }],
      });
      orderIds.push(order.id);
      await db.update(orders).set({ driverId: base.driver.id, status: "on_the_way" }).where(eq(orders.id, order.id));
      await driverApi.order.updateStatus({ id: order.id, status: "delivered", driverId: base.driver.id });
      const [entry] = await db.select().from(commissionEntries).where(and(eq(commissionEntries.orderId, order.id), eq(commissionEntries.partyType, "commerce")));
      expect(entry.amount).toBe("18.00");

      // Alteración: se borra la ganancia del repartidor del libro.
      await db.delete(financialMovements).where(and(eq(financialMovements.orderId, order.id), eq(financialMovements.category, "driver_earning")));
      const broken = await financials.reconcileOrder(order.id);
      expect(broken?.ok).toBe(false);
      expect(broken?.issues.join(" ")).toMatch(/no cuadra a cero|Ganancia del repartidor/);
      const diag = await adminApi.admin.reconciliation();
      expect(diag.issues.some((issue) => issue.orderId === order.id)).toBe(true);

      const settleInput = { partyType: "commerce" as const, partyId: shop.id, direction: "collect" as const, entryIds: [entry.id] };
      await expect(adminApi.admin.settleCommissions(settleInput)).rejects.toThrow(/diferencias contables/);
      const [stillPending] = await db.select().from(commissionEntries).where(eq(commissionEntries.id, entry.id));
      expect(stillPending.settled).toBe(false);

      // Restaurar el movimiento faltante ejecutando de nuevo la función idempotente del libro.
      await db.execute(sql`
        SELECT record_order_commissions(o, COALESCE(h.delivered_at, o.updated_at, o.created_at))
        FROM orders o LEFT JOIN (
          SELECT order_id, MAX(created_at) AS delivered_at FROM order_status_history WHERE status = 'delivered' GROUP BY order_id
        ) h ON h.order_id = o.id
        WHERE o.id = ${order.id}`);
      expect((await financials.reconcileOrder(order.id))?.ok).toBe(true);
      expect((await db.select().from(financialMovements).where(eq(financialMovements.orderId, order.id))).length).toBe(9);
      expect(await adminApi.admin.settleCommissions(settleInput)).toEqual({ settledCount: 1 });
    } finally {
      await cleanupAll(base, orderIds, [product.id]);
    }
  }, 30000);

  it("backfill idempotente con dry-run para pedidos legados entregados", async () => {
    const base = await seedBase(["10.00"]);
    const shop = base.shops[0];
    const [product] = await db.insert(products).values({ commerceId: shop.id, name: "Legado", price: "180.00" }).returning();
    const orderIds: number[] = [];
    try {
      // Pedido legado: insertado ya entregado directamente (sin pasar por el trigger) y sin libro.
      const [legacy] = await db.insert(orders).values({
        customerId: base.customer.id, driverId: base.driver.id, status: "delivered", subtotal: "180.00",
        deliveryFee: "20.00", commission: "18.00", total: "200.00", paymentMethod: "cash", deliveryAddress: "Dir",
      }).returning();
      orderIds.push(legacy.id);
      await db.insert(orderItems).values({
        orderId: legacy.id, productId: product.id, commerceId: shop.id, productName: "Legado",
        quantity: "1.000", unitPrice: "180.00", total: "180.00",
      });
      await db.insert(commissionEntries).values([
        { orderId: legacy.id, partyType: "commerce", partyId: shop.id, partyName: shop.name, direction: "collect", amount: "18.00", deliveredAt: new Date() },
        { orderId: legacy.id, partyType: "driver", partyId: base.driver.id, partyName: base.driver.name, direction: "collect", amount: "5.00", deliveredAt: new Date() },
      ]);
      expect(await db.select().from(financialMovements).where(eq(financialMovements.orderId, legacy.id))).toHaveLength(0);

      const script = path.resolve("scripts/backfill-financial-ledger.mjs");
      const run = (extra: string[]) => JSON.parse(execFileSync(process.execPath, [script, ...extra], {
        cwd: path.resolve("."), encoding: "utf8", env: { ...process.env, DATABASE_URL: testUrl! }, timeout: 60000,
      }));

      const dry = run([]);
      expect(dry.mode).toBe("dry-run");
      expect(dry.processedOrders).toBeGreaterThanOrEqual(1);
      expect(dry.insertedMovements).toBeGreaterThanOrEqual(9);
      // El dry-run no persiste nada.
      expect(await db.select().from(financialMovements).where(eq(financialMovements.orderId, legacy.id))).toHaveLength(0);
      expect(await db.select().from(orderCommerceFinancials).where(eq(orderCommerceFinancials.orderId, legacy.id))).toHaveLength(0);

      const first = run(["--apply"]);
      expect(first.mode).toBe("apply");
      expect(first.insertedMovements).toBeGreaterThanOrEqual(9);
      const rows = await db.select().from(financialMovements).where(eq(financialMovements.orderId, legacy.id));
      expect(rows).toHaveLength(9);
      expect(rows.every((row) => row.legacy)).toBe(true);
      const [entry] = await db.select().from(commissionEntries).where(and(eq(commissionEntries.orderId, legacy.id), eq(commissionEntries.partyType, "commerce")));
      expect(entry).toMatchObject({ settled: false, amount: "18.00" });
      expect(await financials.reconcileOrder(legacy.id)).toMatchObject({ ok: true, balanced: true, billedCents: 20000, platformNetCents: 2300 });
      expect(await db.select().from(orderCommerceFinancials).where(eq(orderCommerceFinancials.orderId, legacy.id))).toHaveLength(1);

      const second = run(["--apply"]);
      expect(second.insertedMovements).toBe(0);
      expect(second.ordersMissingLedger).toBe(0);
      expect(await db.select().from(commissionEntries).where(eq(commissionEntries.orderId, legacy.id))).toHaveLength(2);
    } finally {
      await cleanupAll(base, orderIds, [product.id]);
    }
  }, 60000);
});
