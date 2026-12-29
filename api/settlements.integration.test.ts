import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  appSettings, categories, commissionEntries, commerces, customers, financialMovements,
  orderCommerceFinancials, orderCommerceStatus, orderItems, orderStatusHistory, orders, outboxEvents,
  paymentReceipts, products, reconciliationRuns, settlementItems, settlements, systemAlerts, users,
} from "@db/schema";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Settlement tests require an explicitly disposable loopback database.");

const suffix = () => randomUUID().replaceAll("-", "").slice(0, 10);
const phone = () => `+593${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const validReceipt = () => `data:image/png;base64,${Buffer.from("comprobante-ficticio-de-prueba").toString("base64")}`;

function callerCtx(extra: Record<string, unknown> = {}) {
  return { req: new Request("http://localhost:3000/api/trpc/test", { method: "POST" }), resHeaders: new Headers(), ...extra };
}

type Tracker = {
  orderIds: number[];
  entryIds: number[];
  commerceIds: number[];
  merchantIds: number[];
  productIds: number[];
  settlementIds: number[];
  runIds: number[];
  alertRefs: string[];
};

describe.skipIf(!disposable)("liquidaciones periódicas, conciliación programada y bandeja de comprobantes", () => {
  let db: ReturnType<typeof import("../server/queries/connection")["getDb"]>;
  let appRouter: typeof import("../server/router")["appRouter"];
  let settlementsModule: typeof import("../server/settlements");
  const backup = new Map<string, string | null>();

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    const [connection, router, module] = await Promise.all([
      import("../server/queries/connection"),
      import("../server/router"),
      import("../server/settlements"),
    ]);
    db = connection.getDb();
    appRouter = router.appRouter;
    settlementsModule = module;
    for (const key of ["delivery_fee", "settlement_periodicity", "platform_timezone"]) {
      const [row] = await db.select().from(appSettings).where(eq(appSettings.key, key));
      backup.set(key, row?.value ?? null);
    }
    for (const [key, value] of [["delivery_fee", "20.00"], ["settlement_periodicity", "manual"], ["platform_timezone", "America/Guayaquil"]] as const) {
      await db.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
    }
    // Aísla esta prueba de lotes, alertas y asientos residuales que puedan quedar de otros archivos.
    await db.delete(settlements);
    await db.delete(systemAlerts);
    await db.delete(outboxEvents);
    await db.update(commissionEntries).set({ settled: true, settledAt: new Date() }).where(eq(commissionEntries.settled, false));
  });

  afterAll(async () => {
    for (const [key, value] of backup) {
      if (value !== null) await db.update(appSettings).set({ value }).where(eq(appSettings.key, key));
      else await db.delete(appSettings).where(eq(appSettings.key, key));
    }
    vi.unstubAllEnvs();
  });

  async function seedBase() {
    const s = suffix();
    const [category] = await db.insert(categories).values({ name: `Liq ${s}` }).returning();
    const [customer] = await db.insert(customers).values({
      firstName: "Cliente", lastName: "Liquidación", phone: phone(), address: "Dirección ficticia",
    }).returning();
    const [admin] = await db.insert(users).values({
      unionId: `liq-admin-${s}`, name: "Admin Liq", email: `liq-admin-${s}@test.local`, role: "admin",
    }).returning();
    return { category, customer, admin };
  }

  function tracker(): Tracker {
    return { orderIds: [], entryIds: [], commerceIds: [], merchantIds: [], productIds: [], settlementIds: [], runIds: [], alertRefs: [] };
  }

  async function createReconciledEntry(
    base: { category: { id: number }; customer: { id: number } },
    track: Tracker,
    opts: { deliveredAt: Date; commissionCents?: number; tamper?: boolean },
  ) {
    const s = suffix();
    const commissionCents = opts.commissionCents ?? 45;
    const rate = (commissionCents / 10).toFixed(2);
    const [merchant] = await db.insert(users).values({
      unionId: `liq-mer-${s}`, name: `Comercio Liq ${s}`, email: `liq-mer-${s}@test.local`, role: "merchant",
    }).returning();
    track.merchantIds.push(merchant.id);
    const [shop] = await db.insert(commerces).values({
      name: `Tienda Liq ${s}`, categoryId: base.category.id, address: "Dir", phone: "0000000000",
      status: "active", isOpen: "open", commissionRate: rate, merchantUserId: merchant.id,
    }).returning();
    track.commerceIds.push(shop.id);
    const [order] = await db.insert(orders).values({
      customerId: base.customer.id, status: "delivered", subtotal: "10.00", deliveryFee: "0.00",
      commission: (commissionCents / 100).toFixed(2), total: "10.00", originalTotal: "10.00", definitiveTotal: "10.00",
      paymentMethod: "cash", transferRecipient: null, deliveryAddress: "Dir",
    }).returning();
    track.orderIds.push(order.id);
    await db.insert(orderCommerceFinancials).values({
      orderId: order.id, commerceId: shop.id, subtotalCents: 1000, commissionRate: rate, acceptedCents: 1000, commissionCents,
    });
    await db.insert(financialMovements).values([
      { reference: `${order.id}:billing`, orderId: order.id, partyType: "customer", partyId: base.customer.id, partyName: "Cliente Liq", category: "billing", amountCents: -1000, reason: "Importe definitivo del pedido" },
      { reference: `${order.id}:collection`, orderId: order.id, partyType: "platform", partyId: 0, partyName: "Plataforma Ya Llega", category: "collection", amountCents: 1000, reason: "Cobro recibido por la plataforma" },
      { reference: `${order.id}:sale:${shop.id}`, orderId: order.id, partyType: "commerce", partyId: shop.id, partyName: shop.name, category: "sale", amountCents: 1000, reason: "Venta de productos aceptados del comercio" },
      { reference: `${order.id}:commission:${shop.id}:commerce`, orderId: order.id, partyType: "commerce", partyId: shop.id, partyName: shop.name, category: "commission", amountCents: -commissionCents, reason: "Comisión descontada al comercio" },
      { reference: `${order.id}:commission:${shop.id}:platform`, orderId: order.id, partyType: "platform", partyId: 0, partyName: "Plataforma Ya Llega", category: "commission", amountCents: commissionCents, reason: "Comisión ganada por la plataforma" },
    ]);
    const [entry] = await db.insert(commissionEntries).values({
      orderId: order.id, partyType: "commerce", partyId: shop.id, partyName: shop.name,
      direction: "collect", amount: (commissionCents / 100).toFixed(2), deliveredAt: opts.deliveredAt,
    }).returning();
    track.entryIds.push(entry.id);
    if (opts.tamper) {
      await db.delete(financialMovements).where(and(eq(financialMovements.orderId, order.id), eq(financialMovements.category, "sale")));
    }
    return { merchant, shop, order, entry };
  }

  async function cleanup(base: { category: { id: number }; customer: { id: number }; admin: { id: number } }, track: Tracker) {
    if (track.settlementIds.length) {
      await db.delete(settlementItems).where(inArray(settlementItems.settlementId, track.settlementIds));
      await db.delete(settlements).where(inArray(settlements.id, track.settlementIds));
    }
    if (track.alertRefs.length) {
      await db.delete(systemAlerts).where(inArray(systemAlerts.reference, track.alertRefs));
    }
    if (track.runIds.length) {
      await db.delete(reconciliationRuns).where(inArray(reconciliationRuns.id, track.runIds));
    }
    if (track.orderIds.length) {
      await db.delete(paymentReceipts).where(inArray(paymentReceipts.orderId, track.orderIds));
      await db.delete(financialMovements).where(inArray(financialMovements.orderId, track.orderIds));
      await db.delete(commissionEntries).where(inArray(commissionEntries.orderId, track.orderIds));
      await db.delete(orderCommerceFinancials).where(inArray(orderCommerceFinancials.orderId, track.orderIds));
      await db.delete(orderItems).where(inArray(orderItems.orderId, track.orderIds));
      await db.delete(orderCommerceStatus).where(inArray(orderCommerceStatus.orderId, track.orderIds));
      await db.delete(orderStatusHistory).where(inArray(orderStatusHistory.orderId, track.orderIds));
      await db.delete(orders).where(inArray(orders.id, track.orderIds));
    }
    if (track.productIds.length) await db.delete(products).where(inArray(products.id, track.productIds));
    if (track.commerceIds.length) await db.delete(commerces).where(inArray(commerces.id, track.commerceIds));
    if (track.merchantIds.length) await db.delete(users).where(inArray(users.id, track.merchantIds));
    await db.delete(users).where(eq(users.id, base.admin.id));
    await db.delete(customers).where(eq(customers.id, base.customer.id));
    await db.delete(categories).where(eq(categories.id, base.category.id));
  }

  function admins(base: { admin: unknown; customer: unknown }) {
    return {
      adminApi: appRouter.createCaller(callerCtx({ admin: base.admin })),
      customerOnlyApi: appRouter.createCaller(callerCtx({ customer: base.customer })),
    };
  }

  it("liquidación diaria por zona horaria: prepara, no duplica, confirma, cancela y vuelve a preparar", async () => {
    const base = await seedBase();
    const track = tracker();
    try {
      const { adminApi, customerOnlyApi } = admins(base);
      // Validación atómica de configuración.
      await expect(adminApi.admin.updateSetting({ key: "platform_timezone", value: "Mars/Olympus" })).rejects.toThrow(/Zona horaria/);
      await expect(adminApi.admin.updateSetting({ key: "settlement_periodicity", value: "hourly" })).rejects.toThrow(/Periodicidad/);
      await adminApi.admin.updateSettingsBulk({ settings: [
        { key: "settlement_periodicity", value: "daily" },
        { key: "platform_timezone", value: "America/Guayaquil" },
      ] });
      await expect(adminApi.admin.updateSettingsBulk({ settings: [
        { key: "settlement_periodicity", value: "weekly" },
        { key: "platform_timezone", value: "Invalid/Zone" },
      ] })).rejects.toThrow(/Zona horaria/);
      const [periodicityAfter] = await db.select().from(appSettings).where(eq(appSettings.key, "settlement_periodicity"));
      expect(periodicityAfter.value).toBe("daily"); // rollback completo: no quedó "weekly"

      const e1 = await createReconciledEntry(base, track, { deliveredAt: new Date("2026-12-29T15:00:00Z") });
      const e2 = await createReconciledEntry(base, track, { deliveredAt: new Date("2026-12-30T02:00:00Z") }); // 29-dic 21:00 local
      const e3 = await createReconciledEntry(base, track, { deliveredAt: new Date("2026-12-30T06:00:00Z") }); // 30-dic 01:00 local
      const e4 = await createReconciledEntry(base, track, { deliveredAt: new Date("2026-12-28T10:00:00Z") });

      const now = new Date("2026-12-30T12:00:00Z"); // 30-dic 07:00 local → periodo cerrado: 29-dic local
      const first = await settlementsModule.runSettlementCycle({ now });
      expect(first).toMatchObject({
        skipped: false, entriesCount: 2, totalCents: 90, blockedOrders: [],
        periodStart: "2026-12-29T05:00:00.000Z", periodEnd: "2026-12-30T05:00:00.000Z",
        timezone: "America/Guayaquil", periodicity: "daily",
      });
      if (first.skipped) throw new Error("expected batch");
      track.settlementIds.push(first.settlementId);
      track.alertRefs.push(`settlement:${first.settlementId}`);

      const [batch] = await db.select().from(settlements).where(eq(settlements.id, first.settlementId));
      expect(batch.status).toBe("pending_review");
      const items = await db.select().from(settlementItems).where(eq(settlementItems.settlementId, batch.id));
      expect(items.map((item) => item.commissionEntryId).sort()).toEqual([e1.entry.id, e2.entry.id].sort());
      expect(items.find((item) => item.commissionEntryId === e1.entry.id)).toMatchObject({ partyType: "commerce", partyId: e1.shop.id, amountCents: 45, direction: "collect" });

      const again = await settlementsModule.runSettlementCycle({ now });
      expect(again).toMatchObject({ skipped: true, reason: "already_exists", settlementId: batch.id });

      const openAlerts = await adminApi.settlement.alerts({ status: "open" });
      expect(openAlerts.some((alert) => alert.type === "settlement_ready" && alert.reference === `settlement:${batch.id}`)).toBe(true);
      const listed = await adminApi.settlement.list();
      expect(listed.find((row) => row.id === batch.id)?.items).toHaveLength(2);
      await expect(customerOnlyApi.settlement.list()).rejects.toThrow(/UNAUTHORIZED|Admin authentication/);

      // Solo la confirmación administrativa salda los asientos.
      const confirmed = await adminApi.settlement.confirm({ id: batch.id });
      expect(confirmed).toMatchObject({ success: true, settledCount: 2, totalCents: 90, reference: batch.reference });
      const settledRows = await db.select().from(commissionEntries).where(inArray(commissionEntries.id, [e1.entry.id, e2.entry.id]));
      expect(settledRows.every((row) => row.settled && row.settledBy === base.admin.id && row.settledAt instanceof Date)).toBe(true);
      const untouched = await db.select().from(commissionEntries).where(inArray(commissionEntries.id, [e3.entry.id, e4.entry.id]));
      expect(untouched.every((row) => !row.settled)).toBe(true);
      await expect(adminApi.settlement.confirm({ id: batch.id })).rejects.toThrow(/ya fue confirmada/);

      // Día siguiente (30-dic local): solo e3; se cancela y se regenera liberando el asiento.
      const now2 = new Date("2026-12-31T12:00:00Z");
      const second = await settlementsModule.runSettlementCycle({ now: now2 });
      expect(second).toMatchObject({ skipped: false, entriesCount: 1, totalCents: 45, periodStart: "2026-12-30T05:00:00.000Z", periodEnd: "2026-12-31T05:00:00.000Z" });
      if (second.skipped) throw new Error("expected second batch");
      track.settlementIds.push(second.settlementId);
      await expect(adminApi.settlement.cancel({ id: second.settlementId })).resolves.toMatchObject({ success: true, cancelled: true });
      expect((await db.select().from(commissionEntries).where(eq(commissionEntries.id, e3.entry.id)))[0].settled).toBe(false);
      const regenerated = await settlementsModule.runSettlementCycle({ now: now2 });
      expect(regenerated).toMatchObject({ skipped: false, entriesCount: 1, totalCents: 45 });
      if (regenerated.skipped) throw new Error("expected regenerated batch");
      track.settlementIds.push(regenerated.settlementId);
      expect(regenerated.settlementId).not.toBe(second.settlementId);
      await adminApi.settlement.confirm({ id: regenerated.settlementId });

      // Con periodicidad manual el ciclo no prepara nada.
      await adminApi.admin.updateSetting({ key: "settlement_periodicity", value: "manual" });
      expect(await settlementsModule.runSettlementCycle({ now: now2 })).toMatchObject({ skipped: true, reason: "manual" });
    } finally {
      await cleanup(base, track);
    }
  }, 60000);

  it("conciliación programada con alertas persistentes y bloqueo de liquidaciones descuadradas", async () => {
    const base = await seedBase();
    const track = tracker();
    try {
      const { adminApi } = admins(base);
      await adminApi.admin.updateSettingsBulk({ settings: [
        { key: "settlement_periodicity", value: "daily" },
        { key: "platform_timezone", value: "America/Guayaquil" },
      ] });
      const healthy = await createReconciledEntry(base, track, { deliveredAt: new Date("2026-12-29T15:00:00Z") });
      const broken = await createReconciledEntry(base, track, { deliveredAt: new Date("2026-12-29T16:00:00Z"), tamper: true });
      track.alertRefs.push(`order:${broken.order.id}`);

      const rec1 = await adminApi.settlement.runReconciliation();
      track.runIds.push(rec1.runId);
      expect(rec1.ok).toBe(false);
      expect(rec1.issues.map((issue) => issue.orderId)).toContain(broken.order.id);
      expect(rec1.issues.map((issue) => issue.orderId)).not.toContain(healthy.order.id);
      expect(rec1.alertsCreated).toBeGreaterThanOrEqual(1);
      const rec2 = await adminApi.settlement.runReconciliation();
      track.runIds.push(rec2.runId);
      expect(rec2.alertsCreated).toBe(0); // alerta persistente sin duplicados

      const mismatchAlerts = await db.select().from(systemAlerts).where(and(
        eq(systemAlerts.type, "reconciliation_mismatch"), eq(systemAlerts.reference, `order:${broken.order.id}`),
      ));
      expect(mismatchAlerts).toHaveLength(1);
      expect(mismatchAlerts[0]).toMatchObject({ severity: "critical", status: "open" });
      const openAlerts = await adminApi.settlement.alerts({ status: "open" });
      const openAlert = openAlerts.find((alert) => alert.reference === `order:${broken.order.id}`);
      expect(openAlert).toBeDefined();
      await adminApi.settlement.acknowledgeAlert({ id: openAlert!.id });
      await expect(adminApi.settlement.acknowledgeAlert({ id: openAlert!.id })).rejects.toThrow(/ya fue reconocida/);
      const runs = await adminApi.settlement.runs();
      expect(runs.some((run) => run.id === rec1.runId && run.ok === false && run.triggeredBy === "manual" && run.issuesCount >= 1)).toBe(true);

      // El ciclo excluye el pedido descuadrado y liquida solo el sano.
      const cycle = await settlementsModule.runSettlementCycle({ now: new Date("2026-12-30T12:00:00Z") });
      expect(cycle).toMatchObject({ skipped: false, entriesCount: 1, totalCents: 45 });
      if (cycle.skipped) throw new Error("expected cycle batch");
      track.settlementIds.push(cycle.settlementId);
      track.alertRefs.push(`settlement:${cycle.settlementId}`);
      expect(cycle.blockedOrders).toEqual([broken.order.id]);
      const cycleItems = await db.select().from(settlementItems).where(eq(settlementItems.settlementId, cycle.settlementId));
      expect(cycleItems.map((item) => item.commissionEntryId)).toEqual([healthy.entry.id]);
      await adminApi.settlement.confirm({ id: cycle.settlementId });

      // Si el libro se descuadra DESPUÉS de preparar la liquidación, la confirmación se bloquea.
      const h2 = await createReconciledEntry(base, track, { deliveredAt: new Date("2026-12-30T15:00:00Z") });
      const missing = await createReconciledEntry(base, track, { deliveredAt: new Date("2026-12-30T16:00:00Z") });
      const next = await settlementsModule.runSettlementCycle({ now: new Date("2026-12-31T12:00:00Z") });
      expect(next).toMatchObject({ skipped: false, entriesCount: 2, totalCents: 90 });
      if (next.skipped) throw new Error("expected next batch");
      track.settlementIds.push(next.settlementId);
      track.alertRefs.push(`settlement:${next.settlementId}`);
      await db.delete(financialMovements).where(and(eq(financialMovements.orderId, missing.order.id), eq(financialMovements.category, "sale")));
      await expect(adminApi.settlement.confirm({ id: next.settlementId })).rejects.toThrow(/diferencias contables/);
      expect((await db.select().from(settlements).where(eq(settlements.id, next.settlementId)))[0].status).toBe("pending_review");
      expect((await db.select().from(commissionEntries).where(eq(commissionEntries.id, h2.entry.id)))[0].settled).toBe(false);
      // Restaurar el movimiento faltante permite confirmar.
      await db.execute(sql`SELECT record_order_commissions(o, o.updated_at) FROM orders o WHERE o.id = ${missing.order.id}`);
      await expect(adminApi.settlement.confirm({ id: next.settlementId })).resolves.toMatchObject({ settledCount: 2, totalCents: 90 });
    } finally {
      await cleanup(base, track);
    }
  }, 60000);

  it("bandeja administrativa de comprobantes: listado sin archivo, detalle y permisos", async () => {
    const base = await seedBase();
    const track = tracker();
    try {
      const s = suffix();
      const [merchant] = await db.insert(users).values({
        unionId: `rec-mer-${s}`, name: "Comercio Rec", email: `rec-mer-${s}@test.local`, role: "merchant",
      }).returning();
      track.merchantIds.push(merchant.id);
      const [shop] = await db.insert(commerces).values({
        name: `Tienda Rec ${s}`, categoryId: base.category.id, address: "Dir", phone: "0000000000",
        status: "active", isOpen: "open", commissionRate: "10.00", merchantUserId: merchant.id,
      }).returning();
      track.commerceIds.push(shop.id);
      const [product] = await db.insert(products).values({ commerceId: shop.id, name: "Producto 180", price: "180.00" }).returning();
      track.productIds.push(product.id);

      const { adminApi, customerOnlyApi } = admins(base);
      const customerApi = appRouter.createCaller(callerCtx({ customer: base.customer }));
      const { order } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "transfer_advance", items: [{ commerceId: shop.id, productId: product.id, quantity: 1 }],
      });
      track.orderIds.push(order.id);
      const reference = `REC-${s}`;
      await customerApi.payment.submitReceipt({ orderId: order.id, receipt: validReceipt(), bankReference: reference });

      const pending = await adminApi.payment.listReceipts({ status: "pending" });
      const row = pending.rows.find((item) => item.orderId === order.id);
      expect(row).toMatchObject({ orderId: order.id, status: "pending", bankReference: reference, amountCents: 20000, mimeType: "image/png", orderTotal: "200.00" });
      expect(row).not.toHaveProperty("receipt");
      expect(row?.customerName).toBe("Cliente Liquidación");

      const detail = await adminApi.payment.receiptDetail({ id: row!.id });
      expect(detail.receipt.startsWith("data:image/png;base64,")).toBe(true);
      expect(detail.mimeType).toBe("image/png");
      await expect(adminApi.payment.receiptDetail({ id: 2147483000 })).rejects.toThrow(/no encontrado/i);

      await expect(customerOnlyApi.payment.listReceipts({})).rejects.toThrow(/UNAUTHORIZED|Admin authentication/);
      await expect(customerOnlyApi.payment.review({ receiptId: row!.id, decision: "approve" })).rejects.toThrow(/UNAUTHORIZED|Admin authentication/);

      await expect(adminApi.payment.review({ receiptId: row!.id, decision: "approve", verifiedAmountCents: 100 })).rejects.toThrow(/no coincide/);
      await adminApi.payment.review({ receiptId: row!.id, decision: "approve", verifiedAmountCents: 20000 });
      const approved = await adminApi.payment.listReceipts({ status: "approved" });
      expect(approved.rows.some((item) => item.id === row!.id && item.approvedAmountCents === 20000 && item.reviewedBy === base.admin.id)).toBe(true);
      expect((await adminApi.payment.listReceipts({ status: "pending" })).rows.some((item) => item.id === row!.id)).toBe(false);
    } finally {
      await cleanup(base, track);
    }
  }, 60000);
});
