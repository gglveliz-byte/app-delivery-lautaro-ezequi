import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  categories, commerces, customers, orderCommerceFinancials, orders, outboxEvents, products, systemAlerts, users,
} from "@db/schema";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Outbox tests require an explicitly disposable loopback database.");

const suffix = () => randomUUID().replaceAll("-", "").slice(0, 10);

function callerCtx(extra: Record<string, unknown> = {}) {
  return { req: new Request("http://localhost:3000/api/trpc/test", { method: "POST" }), resHeaders: new Headers(), ...extra };
}

type Published = { channel: string; data: Record<string, unknown> };

describe.skipIf(!disposable)("Fase 10: outbox transaccional, worker con reintentos e idempotencia", () => {
  let db: ReturnType<typeof import("../server/queries/connection")["getDb"]>;
  let appRouter: typeof import("../server/router")["appRouter"];
  let outbox: typeof import("../server/outbox");
  const createdAlertRefs: string[] = [];

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("OUTBOX_WORKER_DISABLED", "1"); // el worker solo se ejecuta explícitamente en las pruebas
    const [connection, router, module] = await Promise.all([
      import("../server/queries/connection"),
      import("../server/router"),
      import("../server/outbox"),
    ]);
    db = connection.getDb();
    appRouter = router.appRouter;
    outbox = module;
    await db.delete(outboxEvents);
  });

  afterAll(async () => {
    await db.delete(outboxEvents);
    if (createdAlertRefs.length) await db.delete(systemAlerts).where(inArray(systemAlerts.reference, createdAlertRefs));
    vi.unstubAllEnvs();
  });

  beforeEach(async () => {
    await db.delete(outboxEvents);
  });

  it("escribe el evento en la misma transacción: si la transacción falla no queda nada; si confirma quedan ambos", async () => {
    const s = suffix();
    const rollbackKey = `tx:rollback:${s}`;
    const rollbackName = `Rollback ${s}`;
    await expect(db.transaction(async (tx) => {
      await tx.insert(categories).values({ name: rollbackName });
      await outbox.emitInTx(tx, "order:999", { type: "status_update", status: "delivered" }, { idempotencyKey: rollbackKey });
      throw new Error("fallo simulado después de encolar");
    })).rejects.toThrow(/fallo simulado/);
    expect(await db.select().from(categories).where(eq(categories.name, rollbackName))).toHaveLength(0);
    expect(await db.select().from(outboxEvents).where(eq(outboxEvents.idempotencyKey, rollbackKey))).toHaveLength(0);

    const commitKey = `tx:commit:${s}`;
    const commitName = `Commit ${s}`;
    let categoryId = 0;
    let inserted: { id: number } | null = null;
    await db.transaction(async (tx) => {
      const [category] = await tx.insert(categories).values({ name: commitName }).returning();
      categoryId = category.id;
      inserted = await outbox.emitInTx(tx, "order:1000", { type: "status_update", status: "accepted" }, { idempotencyKey: commitKey });
    });
    expect(inserted).not.toBeNull();
    expect(await db.select().from(categories).where(eq(categories.id, categoryId))).toHaveLength(1);
    const [row] = await db.select().from(outboxEvents).where(eq(outboxEvents.idempotencyKey, commitKey));
    expect(row).toMatchObject({ channel: "order:1000", status: "pending", attempts: 0, maxAttempts: 5 });
    expect(row.payload).toMatchObject({ type: "status_update", status: "accepted" });

    // Idempotencia por identificador único: el mismo evento no se duplica.
    let duplicate: unknown = "not-run";
    await db.transaction(async (tx) => {
      duplicate = await outbox.emitInTx(tx, "order:1000", { type: "status_update", status: "accepted" }, { idempotencyKey: commitKey });
    });
    expect(duplicate).toBeNull();
    expect(await db.select().from(outboxEvents).where(eq(outboxEvents.idempotencyKey, commitKey))).toHaveLength(1);

    await db.delete(outboxEvents).where(eq(outboxEvents.idempotencyKey, commitKey));
    await db.delete(categories).where(eq(categories.id, categoryId));
  });

  it("el worker publica SSE y push una sola vez y marca el evento como procesado", async () => {
    const key = `deliver:${suffix()}`;
    await db.transaction(async (tx) => {
      await outbox.emitInTx(tx, "order:77", { type: "status_update", status: "on_the_way" }, { idempotencyKey: key });
      // duplicado dentro de la misma transacción: se ignora
      await outbox.emitInTx(tx, "order:77", { type: "status_update", status: "on_the_way" }, { idempotencyKey: key });
    });
    const [stored] = await db.select().from(outboxEvents).where(eq(outboxEvents.idempotencyKey, key));
    const published: Published[] = [];
    const pushed: Array<{ channel: string; data: Record<string, unknown> }> = [];
    const result = await outbox.processOutbox({
      // +1 s: available_at tiene microsegundos en PostgreSQL y puede quedar "en el futuro" frente a un reloj en ms.
      now: new Date(Date.now() + 1000),
      publish: (channel, data) => published.push({ channel, data }),
      deliverPush: async (channel, data) => {
        pushed.push({ channel, data });
        return { sent: 1, failed: 0 };
      },
    });
    expect(result).toMatchObject({ claimed: 1, processed: 1, retried: 0, failed: 0 });
    expect(published).toEqual([{ channel: "order:77", data: stored.payload }]);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toMatchObject({ channel: "order:77" });
    expect(pushed[0].data).toMatchObject({ type: "status_update", status: "on_the_way", outboxEventId: stored.id, outboxKey: key });

    const [after] = await db.select().from(outboxEvents).where(eq(outboxEvents.id, stored.id));
    expect(after).toMatchObject({ status: "processed", attempts: 1, lastError: null });
    expect(after.processedAt).toBeInstanceOf(Date);

    // Volver a ejecutar el worker no reenvía nada (idempotente).
    const again = await outbox.processOutbox({
      now: new Date(Date.now() + 600_000),
      publish: (channel, data) => published.push({ channel, data }),
      deliverPush: async (channel, data) => { pushed.push({ channel, data }); return { sent: 1, failed: 0 }; },
    });
    expect(again).toMatchObject({ claimed: 0, processed: 0 });
    expect(published).toHaveLength(1);
    expect(pushed).toHaveLength(1);
  });

  it("reintenta con backoff persistente y, agotados los intentos, marca failed y crea una alerta", async () => {
    const key = `retry:${suffix()}`;
    await db.transaction(async (tx) => {
      await outbox.emitInTx(tx, "order:88", { type: "status_update", status: "delivered" }, { idempotencyKey: key });
    });
    const [stored] = await db.select().from(outboxEvents).where(eq(outboxEvents.idempotencyKey, key));
    const base = new Date("2026-12-30T12:00:00Z");
    const failingPush = async () => ({ sent: 0, failed: 1, firstError: "FCM temporalmente caído" });
    const published: Published[] = [];
    const publish = (channel: string, data: Record<string, unknown>) => published.push({ channel, data });

    // Intento 1 falla → queda pendiente con backoff de 60 s.
    const first = await outbox.processOutbox({ now: base, retryBaseMs: 60_000, publish, deliverPush: failingPush });
    expect(first).toMatchObject({ claimed: 1, processed: 0, retried: 1, failed: 0 });
    let [row] = await db.select().from(outboxEvents).where(eq(outboxEvents.id, stored.id));
    expect(row).toMatchObject({ status: "pending", attempts: 1, lastError: "FCM temporalmente caído" });
    expect(row.availableAt.toISOString()).toBe(new Date(base.getTime() + 60_000).toISOString());

    // Antes del vencimiento del backoff no se vuelve a reclamar.
    const early = await outbox.processOutbox({ now: new Date(base.getTime() + 30_000), retryBaseMs: 60_000, publish, deliverPush: failingPush });
    expect(early.claimed).toBe(0);

    // Intento 2 en el momento debido falla → backoff exponencial de 120 s.
    const at2 = new Date(base.getTime() + 60_000);
    const second = await outbox.processOutbox({ now: at2, retryBaseMs: 60_000, publish, deliverPush: failingPush });
    expect(second).toMatchObject({ claimed: 1, retried: 1 });
    [row] = await db.select().from(outboxEvents).where(eq(outboxEvents.id, stored.id));
    expect(row).toMatchObject({ status: "pending", attempts: 2 });
    expect(row.availableAt.toISOString()).toBe(new Date(at2.getTime() + 120_000).toISOString());

    // Intentos 3, 4 y 5 (agota maxAttempts=5) → failed + alerta persistente.
    let now = new Date(at2.getTime() + 120_000);
    for (let attempt = 3; attempt <= 5; attempt++) {
      const res = await outbox.processOutbox({ now, retryBaseMs: 60_000, publish, deliverPush: failingPush });
      expect(res.claimed).toBe(1);
      if (attempt < 5) {
        expect(res.retried).toBe(1);
        [row] = await db.select().from(outboxEvents).where(eq(outboxEvents.id, stored.id));
        expect(row.attempts).toBe(attempt);
        now = new Date(row.availableAt.getTime());
      } else {
        expect(res.failed).toBe(1);
      }
    }
    [row] = await db.select().from(outboxEvents).where(eq(outboxEvents.id, stored.id));
    expect(row).toMatchObject({ status: "failed", attempts: 5, lastError: "FCM temporalmente caído" });
    expect(row.processedAt).toBeNull();
    createdAlertRefs.push(`outbox:${stored.id}`);
    const alerts = await db.select().from(systemAlerts).where(and(
      eq(systemAlerts.type, "outbox_failure"), eq(systemAlerts.reference, `outbox:${stored.id}`),
    ));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ severity: "warning", status: "open" });
    expect(alerts[0].message).toContain(key);
    expect(published).toHaveLength(5); // SSE se publica en cada intento; push se reintenta

    // Un evento failed ya no se reclama ni genera nuevas alertas.
    const afterFail = await outbox.processOutbox({ now: new Date(now.getTime() + 86_400_000), publish, deliverPush: failingPush });
    expect(afterFail.claimed).toBe(0);
    expect(await db.select().from(systemAlerts).where(eq(systemAlerts.reference, `outbox:${stored.id}`))).toHaveLength(1);
  });

  it("un fallo transitorio se recupera en el reintento y un fallo parcial de push cuenta como fallo", async () => {
    const recoverKey = `recover:${suffix()}`;
    const partialKey = `partial:${suffix()}`;
    await db.transaction(async (tx) => {
      await outbox.emitInTx(tx, "order:91", { type: "status_update", status: "ready_for_pickup" }, { idempotencyKey: recoverKey });
    });
    const base = new Date("2026-12-31T10:00:00Z");
    const first = await outbox.processOutbox({
      now: base, publish: () => {}, deliverPush: async () => ({ sent: 0, failed: 2, firstError: "APNs no disponible" }),
    });
    expect(first).toMatchObject({ retried: 1 });
    const retried = await outbox.processOutbox({
      now: new Date(base.getTime() + 60_000), publish: () => {},
      deliverPush: async () => ({ sent: 2, failed: 0 }),
    });
    expect(retried).toMatchObject({ claimed: 1, processed: 1, retried: 0, failed: 0 });
    const [recovered] = await db.select().from(outboxEvents).where(eq(outboxEvents.idempotencyKey, recoverKey));
    expect(recovered).toMatchObject({ status: "processed", attempts: 2, lastError: null });

    // Si todos los envíos fallan, el evento no se da por entregado (sent=0, failed>0).
    await db.transaction(async (tx) => {
      await outbox.emitInTx(tx, "order:92", { type: "status_update", status: "delivered" }, { idempotencyKey: partialKey });
    });
    const partial = await outbox.processOutbox({
      now: new Date(base.getTime() + 120_000), publish: () => {},
      deliverPush: async () => ({ sent: 0, failed: 1, firstError: "token inválido" }),
    });
    expect(partial).toMatchObject({ retried: 1, processed: 0 });
    const [pending] = await db.select().from(outboxEvents).where(eq(outboxEvents.idempotencyKey, partialKey));
    expect(pending).toMatchObject({ status: "pending", attempts: 1, lastError: "token inválido" });
  });

  it("dos workers concurrentes no entregan el mismo evento dos veces (SKIP LOCKED)", async () => {
    const keys = Array.from({ length: 6 }, (_, index) => `concurrent:${index}:${suffix()}`);
    await db.transaction(async (tx) => {
      for (const [index, key] of keys.entries()) {
        await outbox.emitInTx(tx, `order:${200 + index}`, { type: "status_update", status: "accepted" }, { idempotencyKey: key });
      }
    });
    const pushedKeys: string[] = [];
    const deliverPush = async (_channel: string, data: Record<string, unknown>) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      pushedKeys.push(String(data.outboxKey));
      return { sent: 1, failed: 0 };
    };
    const [a, b] = await Promise.all([
      outbox.processOutbox({ now: new Date(Date.now() + 1000), batchSize: 10, publish: () => {}, deliverPush }),
      outbox.processOutbox({ now: new Date(Date.now() + 1000), batchSize: 10, publish: () => {}, deliverPush }),
    ]);
    expect(a.processed + b.processed).toBe(6);
    expect(pushedKeys).toHaveLength(6);
    expect(new Set(pushedKeys).size).toBe(6);
    expect(pushedKeys.sort()).toEqual([...keys].sort());
    const rows = await db.select().from(outboxEvents).where(inArray(outboxEvents.idempotencyKey, keys));
    expect(rows.every((row) => row.status === "processed" && row.attempts === 1)).toBe(true);
  });

  it("order.create escribe sus eventos de negocio en el outbox dentro de la misma transacción", async () => {
    const s = suffix();
    const [category] = await db.insert(categories).values({ name: `Outbox ${s}` }).returning();
    const [customer] = await db.insert(customers).values({
      firstName: "Cliente", lastName: "Outbox", phone: `+593${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`, address: "Dir",
    }).returning();
    const [merchant] = await db.insert(users).values({
      unionId: `outbox-mer-${s}`, name: "Comercio Outbox", email: `outbox-mer-${s}@test.local`, role: "merchant",
    }).returning();
    const [shop] = await db.insert(commerces).values({
      name: `Tienda Outbox ${s}`, categoryId: category.id, address: "Dir", phone: "0000000000",
      status: "active", isOpen: "open", merchantUserId: merchant.id,
    }).returning();
    const [product] = await db.insert(products).values({ commerceId: shop.id, name: "Producto Outbox", price: "50.00" }).returning();
    let orderId = 0;
    try {
      const customerApi = appRouter.createCaller(callerCtx({ customer }));
      const { order } = await customerApi.order.create({
        customerId: customer.id, customerPhone: customer.phone, deliveryAddress: customer.address,
        paymentMethod: "cash", items: [{ commerceId: shop.id, productId: product.id, quantity: 1 }],
      });
      orderId = order.id;
      const rows = await db.select().from(outboxEvents).where(inArray(outboxEvents.idempotencyKey, [
        `order:${orderId}:new_order:commerce:${shop.id}`,
        `order:${orderId}:alert:new_order`,
        `order:${orderId}:admin_dashboard`,
      ]));
      expect(rows).toHaveLength(3);
      expect(rows.every((row) => row.status === "pending")).toBe(true);
      expect(rows.find((row) => row.idempotencyKey === `order:${orderId}:new_order:commerce:${shop.id}`))
        .toMatchObject({ channel: `commerce:${shop.id}`, payload: { type: "new_order", orderId } });

      // Un pedido que falla en validación no deja eventos huérfanos.
      await db.delete(outboxEvents);
      await expect(customerApi.order.create({
        customerId: customer.id, customerPhone: customer.phone, deliveryAddress: customer.address,
        paymentMethod: "cash", items: [{ commerceId: shop.id, productId: 2_000_000_000, quantity: 1 }],
      })).rejects.toThrow(/Producto no encontrado/);
      expect(await db.select().from(outboxEvents)).toHaveLength(0);
    } finally {
      await db.delete(outboxEvents).where(inArray(outboxEvents.channel, [`commerce:${shop.id}`, "admin:alerts", "admin:dashboard"]));
      if (orderId) {
        await db.delete(orderCommerceFinancials).where(eq(orderCommerceFinancials.orderId, orderId));
        await db.delete(orders).where(eq(orders.id, orderId));
      }
      await db.delete(products).where(eq(products.id, product.id));
      await db.delete(commerces).where(eq(commerces.id, shop.id));
      await db.delete(users).where(eq(users.id, merchant.id));
      await db.delete(customers).where(eq(customers.id, customer.id));
      await db.delete(categories).where(eq(categories.id, category.id));
    }
  });
});
