import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  appSettings, categories, commerces, commissionEntries, customers, driverEarnings, drivers,
  financialMovements, incidents, orderCollections, orderCommerceFinancials, orderCommerceStatus,
  orderItems, orderStatusHistory, orders, paymentReceipts, products, users,
  type Customer, type Driver, type User,
} from "@db/schema";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Payments/states tests require an explicitly disposable loopback database.");

const suffix = () => randomUUID().replaceAll("-", "").slice(0, 10);
const phone = () => `+593${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const validReceipt = () => `data:image/png;base64,${Buffer.from("comprobante-ficticio-de-prueba").toString("base64")}`;

function callerCtx(extra: Record<string, unknown> = {}) {
  return {
    req: new Request("http://localhost:3000/api/trpc/test", { method: "POST" }),
    resHeaders: new Headers(),
    ...extra,
  };
}

describe.skipIf(!disposable)("Fases 2–3: pagos anticipados, cobro, incidencias y estados multiplomercio", () => {
  let db: ReturnType<typeof import("../server/queries/connection")["getDb"]>;
  let appRouter: typeof import("../server/router")["appRouter"];
  let originalFee: string | null = null;

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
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
    if (originalFee !== null) {
      await db.update(appSettings).set({ value: originalFee }).where(eq(appSettings.key, "delivery_fee"));
    } else {
      await db.delete(appSettings).where(eq(appSettings.key, "delivery_fee"));
    }
    vi.unstubAllEnvs();
  });

  async function seedBase(rates: string[]) {
    const s = suffix();
    const [category] = await db.insert(categories).values({ name: `Pagos ${s}` }).returning();
    const [customer] = await db.insert(customers).values({
      firstName: "Cliente", lastName: "Pagos", phone: phone(), address: "Dirección ficticia",
    }).returning();
    const [admin] = await db.insert(users).values({
      unionId: `pay-admin-${s}`, name: "Admin Pagos", email: `pay-admin-${s}@test.local`, role: "admin",
    }).returning();
    const [driver] = await db.insert(drivers).values({
      name: "Moto Pagos", phone: String(Math.floor(Math.random() * 9e8) + 1e8),
      passwordHash: await bcrypt.hash("x", 4), commissionRate: "75.00", status: "offline",
    }).returning();
    const shops = [];
    const merchants = [];
    for (const [index, rate] of rates.entries()) {
      const [merchant] = await db.insert(users).values({
        unionId: `pay-mer-${s}-${index}`, name: `Comercio ${index}`, email: `pay-mer-${s}-${index}@test.local`, role: "merchant",
      }).returning();
      const [shop] = await db.insert(commerces).values({
        name: `Tienda Pagos ${s} ${index}`, categoryId: category.id, address: "Dir", phone: "0000000000",
        status: "active", isOpen: "open", commissionRate: rate, merchantUserId: merchant.id,
      }).returning();
      shops.push(shop);
      merchants.push(merchant);
    }
    return { s, category, customer, admin, driver, shops, merchants };
  }

  async function cleanupAll(
    base: { category: { id: number }; customer: { id: number }; admin: { id: number }; driver: { id: number }; shops: Array<{ id: number }>; merchants: Array<{ id: number }> },
    orderIds: number[],
    productIds: number[],
  ) {
    for (const orderId of orderIds) {
      await db.delete(incidents).where(eq(incidents.orderId, orderId));
      await db.delete(paymentReceipts).where(eq(paymentReceipts.orderId, orderId));
      await db.delete(orderCollections).where(eq(orderCollections.orderId, orderId));
      await db.delete(financialMovements).where(eq(financialMovements.orderId, orderId));
      await db.delete(commissionEntries).where(eq(commissionEntries.orderId, orderId));
      await db.delete(driverEarnings).where(eq(driverEarnings.orderId, orderId));
      await db.delete(orderCommerceFinancials).where(eq(orderCommerceFinancials.orderId, orderId));
      await db.delete(orderItems).where(eq(orderItems.orderId, orderId));
      await db.delete(orderStatusHistory).where(eq(orderStatusHistory.orderId, orderId));
      await db.delete(orderCommerceStatus).where(eq(orderCommerceStatus.orderId, orderId));
      await db.delete(orders).where(eq(orders.id, orderId));
    }
    if (productIds.length) await db.delete(products).where(inArray(products.id, productIds));
    for (const shop of base.shops) await db.delete(commerces).where(eq(commerces.id, shop.id));
    for (const merchant of base.merchants) await db.delete(users).where(eq(users.id, merchant.id));
    await db.delete(drivers).where(eq(drivers.id, base.driver.id));
    await db.delete(users).where(eq(users.id, base.admin.id));
    await db.delete(customers).where(eq(customers.id, base.customer.id));
    await db.delete(categories).where(eq(categories.id, base.category.id));
  }

  function createApis(base: { customer: Customer; admin: User; driver: Driver; merchants: User[] }) {
    return {
      customerApi: appRouter.createCaller(callerCtx({ customer: base.customer })),
      adminApi: appRouter.createCaller(callerCtx({ admin: base.admin })),
      driverApi: appRouter.createCaller(callerCtx({ driver: base.driver })),
      merchantApi: (index: number) => appRouter.createCaller(callerCtx({ merchant: base.merchants[index] })),
      publicApi: appRouter.createCaller(callerCtx()),
      strangerApi: appRouter.createCaller(callerCtx({ customer: { ...base.customer, id: -999999 } })),
    };
  }

  it("transferencia anticipada: comprobante, aprobación, rechazo con motivo y reenvío", async () => {
    const base = await seedBase(["10.00"]);
    const shop = base.shops[0];
    const [product] = await db.insert(products).values({ commerceId: shop.id, name: "Producto 180", price: "180.00" }).returning();
    const orderIds: number[] = [];
    try {
      const { customerApi, adminApi, merchantApi } = createApis(base);
      const createAdvance = async () => {
        const { order } = await customerApi.order.create({
          customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
          paymentMethod: "transfer_advance", items: [{ commerceId: shop.id, productId: product.id, quantity: 1 }],
        });
        orderIds.push(order.id);
        return order;
      };

      const order = await createAdvance();
      expect(order).toMatchObject({ status: "pending_payment", paymentMethod: "transfer", transferRecipient: null, total: "200.00" });
      const [storedOrder] = await db.select().from(orders).where(eq(orders.id, order.id));
      expect(storedOrder).toMatchObject({ status: "pending_payment", paymentMethod: "transfer", transferRecipient: null });

      // El comercio no ve ni puede atender el pedido antes de la aprobación del pago.
      const merchant = merchantApi(0);
      expect((await merchant.order.getCommerceOrders({ commerceId: shop.id })).some((row) => row.id === order.id)).toBe(false);
      await expect(merchant.commerce.respondToOrder({ orderId: order.id, commerceId: shop.id, decision: "accept" }))
        .rejects.toThrow(/pago aprobado/);
      await expect(merchant.commerce.markReady({ orderId: order.id, commerceId: shop.id })).rejects.toThrow(/preparación/);

      // Validación del comprobante.
      await expect(customerApi.payment.submitReceipt({ orderId: order.id, receipt: "data:text/html;base64,PHNjcmlwdD4=" }))
        .rejects.toThrow(/JPG/);
      await expect(customerApi.payment.submitReceipt({ orderId: order.id, receipt: `data:image/png;base64,${"A".repeat(7_000_000)}`, bankReference: `REF-GIGANTE-${base.s}` }))
        .rejects.toThrow(/5 MB/);

      const firstRef = `REF-${base.s}`;
      const submitted = await customerApi.payment.submitReceipt({ orderId: order.id, receipt: validReceipt(), bankReference: firstRef });
      expect(submitted).toMatchObject({ success: true, status: "pending_payment", amountCents: 20000 });
      const tracked = await customerApi.order.getById({ id: order.id });
      expect(tracked?.paymentReview).toMatchObject({ status: "pending", bankReference: firstRef, amountCents: 20000 });
      // No se puede mandar otro comprobante mientras hay uno en revisión.
      await expect(customerApi.payment.submitReceipt({ orderId: order.id, receipt: validReceipt(), bankReference: `REF-2-${base.s}` }))
        .rejects.toThrow(/en revisión/);

      // Reutilización de referencia bancaria en otro pedido.
      const other = await createAdvance();
      await expect(customerApi.payment.submitReceipt({ orderId: other.id, receipt: validReceipt(), bankReference: firstRef }))
        .rejects.toThrow(/referencia bancaria/);

      // Aprobar exige que el importe verificado coincida con el total.
      await expect(adminApi.payment.review({ receiptId: submitted.receiptId, decision: "approve", verifiedAmountCents: 19999 }))
        .rejects.toThrow(/no coincide/);
      const approved = await adminApi.payment.review({ receiptId: submitted.receiptId, decision: "approve", verifiedAmountCents: 20000 });
      expect(approved).toMatchObject({ success: true, status: "received" });
      const [receiptRow] = await db.select().from(paymentReceipts).where(eq(paymentReceipts.id, submitted.receiptId));
      expect(receiptRow).toMatchObject({ status: "approved", reviewedBy: base.admin.id, approvedAmountCents: 20000, amountCents: 20000 });
      expect(receiptRow.reviewedAt).toBeInstanceOf(Date);
      expect((await db.select().from(orders).where(eq(orders.id, order.id)))[0].status).toBe("received");
      // Impide aprobaciones repetidas.
      await expect(adminApi.payment.review({ receiptId: submitted.receiptId, decision: "approve" })).rejects.toThrow(/ya fue revisado/);

      // Ahora el comercio ve el pedido y puede aceptarlo.
      const merchantView = (await merchant.order.getCommerceOrders({ commerceId: shop.id })).find((row) => row.id === order.id);
      expect(merchantView?.myCommerceStatus).toBe("pending");
      await expect(merchant.order.updateStatus({ id: order.id, status: "preparing" })).resolves.toBeTruthy();
      // (flujo legado sigue disponible; no afecta la aprobación)

      // Rechazo con motivo y reenvío.
      const rejectedOrder = other;
      const secondSubmission = await customerApi.payment.submitReceipt({ orderId: rejectedOrder.id, receipt: validReceipt(), bankReference: `REF-B-${base.s}` });
      await expect(adminApi.payment.review({ receiptId: secondSubmission.receiptId, decision: "reject" })).rejects.toThrow(/motivo/);
      const rejected = await adminApi.payment.review({ receiptId: secondSubmission.receiptId, decision: "reject", reason: "Comprobante ilegible" });
      expect(rejected).toMatchObject({ success: true, status: "payment_rejected" });
      const rejectedTracked = await customerApi.order.getById({ id: rejectedOrder.id });
      expect(rejectedTracked?.paymentReview).toMatchObject({ status: "rejected", reviewNote: "Comprobante ilegible" });
      expect((await db.select().from(orders).where(eq(orders.id, rejectedOrder.id)))[0].status).toBe("payment_rejected");
      await expect(merchant.commerce.respondToOrder({ orderId: rejectedOrder.id, commerceId: shop.id, decision: "accept" }))
        .rejects.toThrow(/pago aprobado/);

      const resubmitted = await customerApi.payment.submitReceipt({ orderId: rejectedOrder.id, receipt: validReceipt(), bankReference: `REF-C-${base.s}` });
      expect(resubmitted.status).toBe("pending_payment");
      expect((await db.select().from(paymentReceipts).where(eq(paymentReceipts.orderId, rejectedOrder.id))).length).toBe(2);
      await adminApi.payment.review({ receiptId: resubmitted.receiptId, decision: "approve" });
      expect((await db.select().from(orders).where(eq(orders.id, rejectedOrder.id)))[0].status).toBe("received");

      // Revalidación de disponibilidad antes de liberar: comercio cerrado bloquea la aprobación.
      const third = await createAdvance();
      const thirdSubmission = await customerApi.payment.submitReceipt({ orderId: third.id, receipt: validReceipt(), bankReference: `REF-D-${base.s}` });
      await db.update(commerces).set({ isOpen: "closed" }).where(eq(commerces.id, shop.id));
      await expect(adminApi.payment.review({ receiptId: thirdSubmission.receiptId, decision: "approve" })).rejects.toThrow(/ya no está disponible/);
      expect((await db.select().from(paymentReceipts).where(eq(paymentReceipts.id, thirdSubmission.receiptId)))[0].status).toBe("pending");
      await db.update(commerces).set({ isOpen: "open" }).where(eq(commerces.id, shop.id));
      const retried = await adminApi.payment.review({ receiptId: thirdSubmission.receiptId, decision: "approve" });
      expect(retried.status).toBe("received");
    } finally {
      await db.update(commerces).set({ isOpen: "open" }).where(eq(commerces.id, shop.id));
      await cleanupAll(base, orderIds, [product.id]);
    }
  }, 60000);

  it("cobro verificado y entrega: efectivo, transferencia al repartidor y pedido anticipado", async () => {
    const base = await seedBase(["10.00"]);
    const shop = base.shops[0];
    const [product] = await db.insert(products).values({ commerceId: shop.id, name: "Producto 100", price: "100.00" }).returning();
    const orderIds: number[] = [];
    try {
      const { customerApi, adminApi, driverApi, merchantApi } = createApis(base);
      const merchant = merchantApi(0);

      const prepareToOnTheWay = async (paymentMethod: "cash" | "transfer" | "transfer_advance") => {
        const { order } = await customerApi.order.create({
          customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
          paymentMethod, items: [{ commerceId: shop.id, productId: product.id, quantity: 1 }],
        });
        orderIds.push(order.id);
        if (paymentMethod === "transfer_advance") {
          const submission = await customerApi.payment.submitReceipt({ orderId: order.id, receipt: validReceipt(), bankReference: `REF-${base.s}-ADV` });
          await adminApi.payment.review({ receiptId: submission.receiptId, decision: "approve" });
        }
        await merchant.commerce.respondToOrder({ orderId: order.id, commerceId: shop.id, decision: "accept" });
        await merchant.commerce.markReady({ orderId: order.id, commerceId: shop.id });
        await driverApi.driver.acceptOrder({ driverId: base.driver.id, orderId: order.id });
        await driverApi.driver.markCommercePickup({ driverId: base.driver.id, orderId: order.id, commerceId: shop.id });
        await driverApi.order.updateStatus({ id: order.id, status: "on_the_way", driverId: base.driver.id });
        return order.id;
      };

      // T01 — efectivo: no se completa la entrega sin registrar el cobro.
      const cashId = await prepareToOnTheWay("cash");
      await expect(driverApi.driver.completeDelivery({ orderId: cashId })).rejects.toThrow(/confirmación del cobro/);
      const cashCollection = await driverApi.payment.confirmCollection({ orderId: cashId });
      expect(cashCollection).toMatchObject({ success: true, amountCents: 12000, method: "cash" });
      await expect(driverApi.payment.confirmCollection({ orderId: cashId })).rejects.toThrow(/ya fue confirmado/);
      await driverApi.driver.completeDelivery({ orderId: cashId });
      const [cashOrder] = await db.select().from(orders).where(eq(orders.id, cashId));
      expect(cashOrder.status).toBe("delivered");
      const [earning] = await db.select().from(driverEarnings).where(eq(driverEarnings.orderId, cashId));
      expect(earning).toMatchObject({ amount: "15.00", type: "delivery_fee", driverId: base.driver.id });
      const cashMovements = await db.select().from(financialMovements).where(eq(financialMovements.orderId, cashId));
      expect(cashMovements.find((m) => m.category === "collection")).toMatchObject({ partyType: "driver", amountCents: 12000 });
      const [cashCollectionRow] = await db.select().from(orderCollections).where(eq(orderCollections.orderId, cashId));
      expect(cashCollectionRow).toMatchObject({ collectorType: "driver", collectorId: base.driver.id, amountCents: 12000, method: "cash", verified: true });

      // T04 — transferencia al recibir: exige verificación del receptor y referencia.
      const transferId = await prepareToOnTheWay("transfer");
      await expect(driverApi.payment.confirmCollection({ orderId: transferId })).rejects.toThrow(/verificar el ingreso/);
      await expect(driverApi.payment.confirmCollection({ orderId: transferId, verified: true })).rejects.toThrow(/referencia bancaria/);
      const transferCollection = await driverApi.payment.confirmCollection({ orderId: transferId, verified: true, reference: "TRX-778899" });
      expect(transferCollection).toMatchObject({ success: true, amountCents: 12000, method: "transfer" });
      await driverApi.driver.completeDelivery({ orderId: transferId });
      expect((await db.select().from(orders).where(eq(orders.id, transferId)))[0].status).toBe("delivered");
      const [transferCollectionRow] = await db.select().from(orderCollections).where(eq(orderCollections.orderId, transferId));
      expect(transferCollectionRow).toMatchObject({ method: "transfer", reference: "TRX-778899", verified: true });

      // Pedido anticipado aprobado: ya fue cobrado por la plataforma → prohibido cobrar de nuevo.
      const advanceId = await prepareToOnTheWay("transfer_advance");
      await expect(driverApi.payment.confirmCollection({ orderId: advanceId })).rejects.toThrow(/ya recibió el pago/);
      await driverApi.driver.completeDelivery({ orderId: advanceId });
      expect((await db.select().from(orders).where(eq(orders.id, advanceId)))[0].status).toBe("delivered");
      expect(await db.select().from(orderCollections).where(eq(orderCollections.orderId, advanceId))).toHaveLength(0);
      const advanceMovements = await db.select().from(financialMovements).where(eq(financialMovements.orderId, advanceId));
      expect(advanceMovements.find((m) => m.category === "collection")).toMatchObject({ partyType: "platform", amountCents: 12000 });
    } finally {
      await cleanupAll(base, orderIds, [product.id]);
    }
  }, 60000);

  it("un repartidor solo puede tener un pedido activo, también en asignaciones administrativas", async () => {
    const base = await seedBase(["10.00"]);
    const shop = base.shops[0];
    const [product] = await db.insert(products).values({ commerceId: shop.id, name: "Producto 100", price: "100.00" }).returning();
    const orderIds: number[] = [];
    try {
      const { customerApi, adminApi, driverApi, merchantApi } = createApis(base);
      const merchant = merchantApi(0);
      const makeReady = async () => {
        const { order } = await customerApi.order.create({
          customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
          paymentMethod: "cash", items: [{ commerceId: shop.id, productId: product.id, quantity: 1 }],
        });
        orderIds.push(order.id);
        await merchant.commerce.respondToOrder({ orderId: order.id, commerceId: shop.id, decision: "accept" });
        await merchant.commerce.markReady({ orderId: order.id, commerceId: shop.id });
        return order.id;
      };
      const firstId = await makeReady();
      const secondId = await makeReady();

      await driverApi.driver.acceptOrder({ driverId: base.driver.id, orderId: firstId });
      await expect(driverApi.driver.acceptOrder({ driverId: base.driver.id, orderId: secondId })).rejects.toThrow(/pedido activo/);
      await expect(adminApi.admin.assignDriver({ orderId: secondId, driverId: base.driver.id })).rejects.toThrow(/pedido activo/);
      // La restricción de unicidad de la base es el respaldo final, incluso fuera de la API.
      const directError = await db.update(orders).set({ driverId: base.driver.id }).where(eq(orders.id, secondId))
        .then(() => null, (error: unknown) => error as { message?: string; cause?: { code?: string } });
      expect(directError).not.toBeNull();
      expect(directError?.cause?.code).toBe("23505");

      // Al completar el primero, el repartidor queda libre y puede recibir el segundo.
      await driverApi.driver.markCommercePickup({ driverId: base.driver.id, orderId: firstId, commerceId: shop.id });
      await driverApi.order.updateStatus({ id: firstId, status: "on_the_way", driverId: base.driver.id });
      await driverApi.payment.confirmCollection({ orderId: firstId });
      await driverApi.driver.completeDelivery({ orderId: firstId });
      await expect(adminApi.admin.assignDriver({ orderId: secondId, driverId: base.driver.id }))
        .resolves.toMatchObject({ id: secondId, driverId: base.driver.id });
    } finally {
      await cleanupAll(base, orderIds, [product.id]);
    }
  }, 60000);

  it("estados por comercio y por producto: aceptación independiente, rechazo parcial y rechazo total", async () => {
    const base = await seedBase(["10.00", "20.00"]);
    const [shopA, shopB] = base.shops;
    const [productA] = await db.insert(products).values({ commerceId: shopA.id, name: "A", price: "100.00" }).returning();
    const [productB] = await db.insert(products).values({ commerceId: shopB.id, name: "B", price: "50.00" }).returning();
    const orderIds: number[] = [];
    try {
      const { customerApi, merchantApi } = createApis(base);
      const merchantA = merchantApi(0);
      const merchantB = merchantApi(1);
      const createOrder = async () => {
        const { order } = await customerApi.order.create({
          customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
          paymentMethod: "cash", items: [
            { commerceId: shopA.id, productId: productA.id, quantity: 1 },
            { commerceId: shopB.id, productId: productB.id, quantity: 1 },
          ],
        });
        orderIds.push(order.id);
        return order;
      };

      // Aceptación independiente: el pedido pasa a "accepted" cuando todos los restantes aceptan.
      const first = await createOrder();
      expect(first.total).toBe("170.00");
      const firstViewA = (await merchantA.order.getCommerceOrders({ commerceId: shopA.id })).find((row) => row.id === first.id);
      expect(firstViewA?.myCommerceStatus).toBe("pending");
      expect(await merchantA.commerce.respondToOrder({ orderId: first.id, commerceId: shopA.id, decision: "accept" }))
        .toMatchObject({ success: true, allAccepted: false, orderAccepted: false });
      expect((await db.select().from(orders).where(eq(orders.id, first.id)))[0].status).toBe("received");
      expect(await merchantB.commerce.respondToOrder({ orderId: first.id, commerceId: shopB.id, decision: "accept" }))
        .toMatchObject({ success: true, allAccepted: true, orderAccepted: true });
      const [acceptedOrder] = await db.select().from(orders).where(eq(orders.id, first.id));
      expect(acceptedOrder.status).toBe("accepted");
      // Una tienda no puede responder por la parte de otra.
      await expect(merchantA.commerce.respondToOrder({ orderId: first.id, commerceId: shopB.id, decision: "accept" }))
        .rejects.toThrow(/no pertenece/);
      expect(await merchantA.commerce.markReady({ orderId: first.id, commerceId: shopA.id })).toEqual({ allReady: false });
      expect(await merchantB.commerce.markReady({ orderId: first.id, commerceId: shopB.id })).toEqual({ allReady: true });
      expect((await db.select().from(orders).where(eq(orders.id, first.id)))[0].status).toBe("ready_for_pickup");

      // Rechazo de productos individuales: solo afecta lo rechazado y recalcula el total.
      const second = await createOrder();
      const secondItems = await db.select().from(orderItems).where(eq(orderItems.orderId, second.id));
      const itemA = secondItems.find((item) => item.commerceId === shopA.id)!;
      const itemB = secondItems.find((item) => item.commerceId === shopB.id)!;
      await expect(merchantB.commerce.rejectItems({ orderId: second.id, itemIds: [itemA.id], reason: "No es mío" }))
        .rejects.toThrow(/de tu comercio/);
      const partial = await merchantB.commerce.rejectItems({ orderId: second.id, itemIds: [itemB.id], reason: "Sin stock" });
      expect(partial).toMatchObject({
        success: true, subtotal: "100.00", definitiveTotal: "120.00", commission: "10.00",
        allRejected: false, cancelled: false, refundCents: 0,
      });
      const [rejectedItem] = await db.select().from(orderItems).where(eq(orderItems.id, itemB.id));
      expect(rejectedItem.rejectedAt).toBeInstanceOf(Date);
      expect(rejectedItem.rejectionReason).toBe("Sin stock");
      const [snapshotB] = await db.select().from(orderCommerceFinancials).where(and(eq(orderCommerceFinancials.orderId, second.id), eq(orderCommerceFinancials.commerceId, shopB.id)));
      expect(snapshotB).toMatchObject({ acceptedCents: 0, commissionCents: 0, commissionRate: "20.00" });
      const [statusB] = await db.select().from(orderCommerceStatus).where(and(eq(orderCommerceStatus.orderId, second.id), eq(orderCommerceStatus.commerceId, shopB.id)));
      expect(statusB.status).toBe("rejected");
      await expect(merchantB.commerce.respondToOrder({ orderId: second.id, commerceId: shopB.id, decision: "reject" }))
        .rejects.toThrow(/rechazaste/);
      // A sigue pendiente y el pedido no se cancela; al aceptar A, el pedido avanza solo con su parte.
      expect(await merchantA.commerce.respondToOrder({ orderId: second.id, commerceId: shopA.id, decision: "accept" }))
        .toMatchObject({ allAccepted: true, orderAccepted: true });
      expect((await db.select().from(orders).where(eq(orders.id, second.id)))[0]).toMatchObject({ status: "accepted", total: "120.00", subtotal: "100.00" });

      // Rechazo de toda la parte de un comercio.
      const third = await createOrder();
      const wholeReject = await merchantB.commerce.respondToOrder({ orderId: third.id, commerceId: shopB.id, decision: "reject", reason: "Local cerrado" });
      expect(wholeReject).toMatchObject({ success: true, allRejected: false, cancelled: false, definitiveTotal: "120.00" });
      expect(await merchantA.commerce.respondToOrder({ orderId: third.id, commerceId: shopA.id, decision: "accept" }))
        .toMatchObject({ allAccepted: true, orderAccepted: true });
      expect((await db.select().from(orders).where(eq(orders.id, third.id)))[0].status).toBe("accepted");

      // Si todos rechazan, el pedido se cancela por completo.
      const { order: soloB } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "cash", items: [{ commerceId: shopB.id, productId: productB.id, quantity: 1 }],
      });
      orderIds.push(soloB.id);
      const fullReject = await merchantB.commerce.respondToOrder({ orderId: soloB.id, commerceId: shopB.id, decision: "reject", reason: "Agotado" });
      expect(fullReject).toMatchObject({ success: true, allRejected: true, cancelled: true, definitiveTotal: "0.00" });
      const [cancelledOrder] = await db.select().from(orders).where(eq(orders.id, soloB.id));
      expect(cancelledOrder).toMatchObject({ status: "cancelled", total: "0.00", definitiveTotal: "0.00", originalTotal: "70.00" });
    } finally {
      await cleanupAll(base, orderIds, [productA.id, productB.id]);
    }
  }, 60000);

  it("incidencias: el repartidor reporta sin marcar entrega y el administrador las gestiona", async () => {
    const base = await seedBase(["10.00"]);
    const shop = base.shops[0];
    const [product] = await db.insert(products).values({ commerceId: shop.id, name: "Producto 100", price: "100.00" }).returning();
    const orderIds: number[] = [];
    try {
      const { customerApi, adminApi, driverApi, merchantApi, strangerApi } = createApis(base);
      const merchant = merchantApi(0);
      const { order } = await customerApi.order.create({
        customerId: base.customer.id, customerPhone: base.customer.phone, deliveryAddress: base.customer.address,
        paymentMethod: "cash", items: [{ commerceId: shop.id, productId: product.id, quantity: 1 }],
      });
      orderIds.push(order.id);
      await merchant.commerce.respondToOrder({ orderId: order.id, commerceId: shop.id, decision: "accept" });
      await merchant.commerce.markReady({ orderId: order.id, commerceId: shop.id });
      await driverApi.driver.acceptOrder({ driverId: base.driver.id, orderId: order.id });
      await driverApi.driver.markCommercePickup({ driverId: base.driver.id, orderId: order.id, commerceId: shop.id });
      await driverApi.order.updateStatus({ id: order.id, status: "on_the_way", driverId: base.driver.id });

      await expect(strangerApi.incident.create({ orderId: order.id, category: "order_issue", description: "No participo en este pedido." }))
        .rejects.toThrow(/No participas/);
      const created = await driverApi.incident.create({
        orderId: order.id, category: "customer_no_pay", description: "El cliente no contesta y no tiene el efectivo.",
      });
      expect(created).toMatchObject({ success: true, status: "open" });
      const [incident] = await db.select().from(incidents).where(eq(incidents.id, created.incidentId));
      expect(incident).toMatchObject({ orderId: order.id, reportedByType: "driver", reportedById: base.driver.id, category: "customer_no_pay", status: "open" });

      // La incidencia no marca entrega ni libera al repartidor ni borra productos.
      const [stillAssigned] = await db.select().from(orders).where(eq(orders.id, order.id));
      expect(stillAssigned).toMatchObject({ status: "on_the_way", driverId: base.driver.id });
      expect(await db.select().from(orderItems).where(eq(orderItems.orderId, order.id))).toHaveLength(1);
      expect(await db.select().from(orderCollections).where(eq(orderCollections.orderId, order.id))).toHaveLength(0);

      const list = await adminApi.incident.list({ status: "open" });
      expect(list.rows.some((row) => row.id === created.incidentId)).toBe(true);
      expect((await adminApi.incident.updateStatus({ id: created.incidentId, status: "in_review" })).status).toBe("in_review");
      await expect(adminApi.incident.updateStatus({ id: created.incidentId, status: "resolved" })).rejects.toThrow(/resolución/);
      expect((await adminApi.incident.updateStatus({ id: created.incidentId, status: "resolved", resolution: "Se contactó al cliente y se reprogramó la entrega." })).status).toBe("resolved");
      const [resolved] = await db.select().from(incidents).where(eq(incidents.id, created.incidentId));
      expect(resolved.closedAt).toBeInstanceOf(Date);
      expect(resolved.resolvedBy).toBe(base.admin.id);
      await expect(adminApi.incident.updateStatus({ id: created.incidentId, status: "resolved", resolution: "otra vez" })).rejects.toThrow(/ya está resuelta/);
    } finally {
      await cleanupAll(base, orderIds, [product.id]);
    }
  }, 60000);
});
