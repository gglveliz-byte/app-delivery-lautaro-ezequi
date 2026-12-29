import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import {
  accountDeletionRequests,
  categories,
  claims,
  commerces,
  commissionEntries,
  customers,
  deviceTokens,
  driverEarnings,
  drivers,
  financialMovements,
  orderCommerceFinancials,
  orderItems,
  orders,
  products,
  users,
} from "@db/schema";

// Solo se acepta una base explícitamente desechable en loopback, igual que el resto de integraciones.
const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Production-fix tests require an explicitly disposable loopback database.");

const suffix = () => randomUUID().replaceAll("-", "").slice(0, 10);
const phone = () => `+593${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const localPhone = () => String(Math.floor(Math.random() * 9e8) + 1e8);

function baseCtx(extra: Record<string, unknown> = {}) {
  const headers = new Headers({ host: "localhost:3000", origin: "http://localhost:3000" });
  return {
    req: new Request("http://localhost:3000/api/trpc/test", { method: "POST", headers }),
    resHeaders: new Headers(),
    ...extra,
  };
}

describe.skipIf(!disposable)("correcciones críticas de producción", () => {
  let db: ReturnType<typeof import("../server/queries/connection")["getDb"]>;
  let appRouter: typeof import("../server/router")["appRouter"];

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    const connection = await import("../server/queries/connection");
    const router = await import("../server/router");
    db = connection.getDb();
    appRouter = router.appRouter;
  });

  async function seedAdmin() {
    const s = suffix();
    const [admin] = await db.insert(users).values({
      unionId: `adm-${s}`, name: "Admin Test", email: `adm-${s}@test.local`, role: "admin",
    }).returning();
    return admin;
  }

  async function seedCatalog(extra: Partial<typeof commerces.$inferInsert> = {}) {
    const s = suffix();
    const [category] = await db.insert(categories).values({ name: `Cat ${s}` }).returning();
    const [commerce] = await db.insert(commerces).values({
      name: `Comercio ${s}`, categoryId: category.id, address: "Dirección ficticia", phone: "0000000000",
      status: "active", isOpen: "open", commissionRate: "10.00", ...extra,
    }).returning();
    return commerce;
  }

  function orderValues(customerId: number, extra: Partial<typeof orders.$inferInsert> = {}): typeof orders.$inferInsert {
    return {
      customerId, status: "ready_for_pickup", subtotal: "10.00", deliveryFee: "2.00", commission: "1.00",
      total: "12.00", paymentMethod: "cash", deliveryAddress: "Dirección ficticia", ...extra,
    };
  }

  it("desactivar repartidor bloquea pedidos activos, conserva ganancias y le quita el acceso", async () => {
    const admin = await seedAdmin();
    const [customer] = await db.insert(customers).values({
      firstName: "Cli", lastName: "Test", phone: phone(), address: "Dir",
    }).returning();
    const [driver] = await db.insert(drivers).values({
      name: "Moto Test", phone: localPhone(), passwordHash: await bcrypt.hash("clave-moto", 4), commissionRate: "75.00",
    }).returning();

    const [activeOrder] = await db.insert(orders).values(orderValues(customer.id, { driverId: driver.id, status: "picked_up" })).returning();
    const adminCaller = appRouter.createCaller(baseCtx({ admin }));
    await expect(adminCaller.admin.deleteDriver({ id: driver.id })).rejects.toThrow(/pedidos activos/);

    const [deliveredOrder] = await db.insert(orders).values(orderValues(customer.id, { driverId: driver.id, status: "delivered" })).returning();
    await db.insert(driverEarnings).values({
      driverId: driver.id, orderId: deliveredOrder.id, amount: "1.50", type: "delivery_fee", date: "2026-12-29",
    });
    const [readyOrder] = await db.insert(orders).values(orderValues(customer.id)).returning();

    // Con el pedido activo cancelado, la baja lógica procede y conserva ganancias e historial.
    await db.update(orders).set({ status: "cancelled" }).where(eq(orders.id, activeOrder.id));
    await expect(adminCaller.admin.deleteDriver({ id: driver.id })).resolves.toMatchObject({ success: true });
    const [after] = await db.select().from(drivers).where(eq(drivers.id, driver.id));
    expect(after.active).toBe(false);
    const earnings = await db.select().from(driverEarnings).where(eq(driverEarnings.driverId, driver.id));
    expect(earnings).toHaveLength(1);

    // No se asigna a un repartidor desactivado ni se reabre un pedido entregado.
    await expect(adminCaller.admin.assignDriver({ orderId: readyOrder.id, driverId: driver.id })).rejects.toThrow(/desactivado/);
    await expect(adminCaller.admin.assignDriver({ orderId: deliveredOrder.id, driverId: driver.id })).rejects.toThrow(/no puede reasignarse/);

    // El login del repartidor desactivado queda rechazado.
    const login = await appRouter.createCaller(baseCtx()).login.login({ phone: driver.phone, password: "clave-moto" });
    expect(login.success).toBe(false);

  });

  it("desactivar comercio bloquea cualquier pedido no terminal y el producto vendido se archiva sin borrarse", async () => {
    const admin = await seedAdmin();
    const s = suffix();
    const [merchant] = await db.insert(users).values({
      unionId: `mer-${s}`, name: "Comercio Test", email: `mer-${s}@test.local`, role: "merchant",
    }).returning();
    const commerce = await seedCatalog({ merchantUserId: merchant.id });
    const [customer] = await db.insert(customers).values({
      firstName: "Cli", lastName: "Test", phone: phone(), address: "Dir",
    }).returning();
    const [product] = await db.insert(products).values({ commerceId: commerce.id, name: "Producto Test", price: "5.00" }).returning();
    const [order] = await db.insert(orders).values(orderValues(customer.id, { status: "picked_up" })).returning();
    await db.insert(orderItems).values({
      orderId: order.id, productId: product.id, commerceId: commerce.id, productName: product.name,
      quantity: "1.000", unitPrice: "5.00", total: "5.00",
    });

    const adminCaller = appRouter.createCaller(baseCtx({ admin }));
    await expect(adminCaller.admin.deleteCommerce({ id: commerce.id })).rejects.toThrow(/pedidos activos/);
    await db.update(orders).set({ status: "pending_payment" }).where(eq(orders.id, order.id));
    await expect(adminCaller.admin.deleteCommerce({ id: commerce.id })).rejects.toThrow(/pedidos activos/);
    await db.update(orders).set({ status: "delivered" }).where(eq(orders.id, order.id));

    // El comercio archiva su producto vendido: no se pierde la fila ni el ítem histórico.
    const merchantCaller = appRouter.createCaller(baseCtx({ merchant }));
    await expect(merchantCaller.product.delete({ id: product.id })).resolves.toMatchObject({ success: true, archived: true });
    const [productAfter] = await db.select().from(products).where(eq(products.id, product.id));
    expect(productAfter).toBeDefined();
    expect(productAfter.archivedAt).toBeInstanceOf(Date);
    expect(productAfter.isAvailable).toBe("no");
    expect((await appRouter.createCaller(baseCtx()).product.list()).some((p) => p.id === product.id)).toBe(false);
    expect((await appRouter.createCaller(baseCtx()).product.getByCommerce({ commerceId: commerce.id })).some((p) => p.id === product.id)).toBe(false);

    const customerCaller = appRouter.createCaller(baseCtx({ customer }));
    await expect(customerCaller.order.create({
      customerId: customer.id, customerPhone: customer.phone, deliveryAddress: "Dir", paymentMethod: "cash",
      items: [{ commerceId: commerce.id, productId: product.id, quantity: 1 }],
    })).rejects.toThrow(/no está disponible/);

    // Sin pedidos activos, la desactivación del comercio procede sin tocar el historial.
    await expect(adminCaller.admin.deleteCommerce({ id: commerce.id })).resolves.toMatchObject({ success: true });
    const [commerceAfter] = await db.select().from(commerces).where(eq(commerces.id, commerce.id));
    expect(commerceAfter.status).toBe("inactive");
    expect((await db.select().from(products).where(eq(products.id, product.id)))).toHaveLength(1);
    expect((await db.select().from(orderItems).where(eq(orderItems.productId, product.id)))).toHaveLength(1);

    // Limpieza de la base desechable (el pedido entregado generó libro y asientos por trigger).
    await db.delete(financialMovements).where(eq(financialMovements.orderId, order.id));
    await db.delete(commissionEntries).where(eq(commissionEntries.orderId, order.id));
    await db.delete(driverEarnings).where(eq(driverEarnings.orderId, order.id));
    await db.delete(orderCommerceFinancials).where(eq(orderCommerceFinancials.orderId, order.id));
    await db.delete(orderItems).where(eq(orderItems.orderId, order.id));
    await db.delete(orders).where(eq(orders.id, order.id));
    await db.delete(products).where(eq(products.id, product.id));
    await db.delete(commerces).where(eq(commerces.id, commerce.id));
    await db.delete(users).where(eq(users.id, merchant.id));
    await db.delete(customers).where(eq(customers.id, customer.id));
    await db.delete(categories).where(eq(categories.id, commerce.categoryId));
    await db.delete(users).where(eq(users.id, admin.id));
  });

  it("reclamos y arrepentimientos se persisten en el servidor y el admin los gestiona", async () => {
    const admin = await seedAdmin();
    const contact = phone();
    const publicCaller = appRouter.createCaller(baseCtx());
    const created = await publicCaller.claim.create({
      type: "claim", country: "ec", name: "Ana Pérez", contact, orderReference: "#123",
      detail: "El pedido llegó frío y tarde.",
    });
    expect(created.reference).toMatch(/^REC-EC-\d{4}-[0-9A-F]{8}$/);
    const [row] = await db.select().from(claims).where(eq(claims.reference, created.reference));
    expect(row.status).toBe("pending");
    expect(row.reporterContact).toBe(contact);

    await expect(publicCaller.claim.create({
      type: "regret", name: "Ana", contact: phone(), detail: "Sin pedido",
    })).rejects.toThrow(/pedido/);
    const regret = await publicCaller.claim.create({
      type: "regret", country: "ar", name: "Ana", contact: phone(), orderReference: "55",
    });
    expect(regret.reference).toMatch(/^ARR-AR-\d{4}-[0-9A-F]{8}$/);

    for (let i = 0; i < 4; i++) {
      await publicCaller.claim.create({ type: "claim", country: "ec", name: "Ana", contact, detail: `Reclamo repetido ${i}` });
    }
    await expect(publicCaller.claim.create({
      type: "claim", country: "ec", name: "Ana", contact, detail: "Uno más",
    })).rejects.toThrow(/varias solicitudes/);

    const adminCaller = appRouter.createCaller(baseCtx({ admin }));
    const pending = await adminCaller.claim.list({ status: "pending" });
    expect(pending.rows.some((r) => r.reference === created.reference)).toBe(true);
    expect((await adminCaller.claim.updateStatus({ id: row.id, status: "in_review" })).status).toBe("in_review");
    await expect(adminCaller.claim.updateStatus({ id: row.id, status: "resolved" })).rejects.toThrow(/respuesta/);
    expect((await adminCaller.claim.updateStatus({ id: row.id, status: "resolved", resolution: "Se registró la devolución." })).status).toBe("resolved");
    const [closedRow] = await db.select().from(claims).where(eq(claims.id, row.id));
    expect(closedRow.closedAt).toBeInstanceOf(Date);
    expect(closedRow.handledBy).toBe(admin.id);
    await expect(adminCaller.claim.updateStatus({ id: row.id, status: "rejected", resolution: "no aplica" })).rejects.toThrow(/cerrada/);
  });

  it("varios dispositivos por cuenta, sin avisos cruzados y desvinculados al cerrar sesión", async () => {
    const { registerDeviceTokenFor } = await import("../server/lib/device-tokens");
    const s = suffix();
    const admin = await seedAdmin();
    const [c1] = await db.insert(customers).values({ firstName: "Uno", lastName: "Cliente", phone: phone(), address: "Dir" }).returning();
    const [c2] = await db.insert(customers).values({ firstName: "Dos", lastName: "Cliente", phone: phone(), address: "Dir" }).returning();

    await registerDeviceTokenFor("customer", c1.id, `tok-A-${s}`, "android");
    await registerDeviceTokenFor("customer", c1.id, `tok-B-${s}`, "ios");
    let rows = await db.select().from(deviceTokens).where(and(eq(deviceTokens.role, "customer"), eq(deviceTokens.ownerId, c1.id)));
    expect(rows.map((r) => r.token).sort()).toEqual([`tok-A-${s}`, `tok-B-${s}`].sort());
    // El registro ya no escribe el espejo legado fcm_token (solo cuenta device_tokens).
    const [c1Registered] = await db.select().from(customers).where(eq(customers.id, c1.id));
    expect(c1Registered.fcmToken).toBeNull();

    // El mismo dispositivo inicia sesión con otra cuenta: deja de recibir avisos de la anterior.
    await registerDeviceTokenFor("customer", c2.id, `tok-A-${s}`);
    rows = await db.select().from(deviceTokens).where(and(eq(deviceTokens.role, "customer"), eq(deviceTokens.ownerId, c1.id)));
    expect(rows.map((r) => r.token)).toEqual([`tok-B-${s}`]);
    const c2Tokens = await db.select().from(deviceTokens).where(and(eq(deviceTokens.role, "customer"), eq(deviceTokens.ownerId, c2.id)));
    expect(c2Tokens.map((r) => r.token)).toEqual([`tok-A-${s}`]);

    // Cerrar sesión desvincula el dispositivo y limpia el espejo legado fcm_token.
    await appRouter.createCaller(baseCtx({ customer: c1 })).customer.logout({ token: `tok-B-${s}` });
    rows = await db.select().from(deviceTokens).where(and(eq(deviceTokens.role, "customer"), eq(deviceTokens.ownerId, c1.id)));
    expect(rows).toHaveLength(0);
    const [c1After] = await db.select().from(customers).where(eq(customers.id, c1.id));
    expect(c1After.fcmToken).toBeNull();

    // El administrador también registra dispositivos y los pierde al cerrar sesión.
    const adminCaller = appRouter.createCaller(baseCtx({ admin }));
    await adminCaller.admin.registerDeviceToken({ token: `tok-admin-${s}`, platform: "android" });
    const adminTokens = await db.select().from(deviceTokens).where(and(eq(deviceTokens.role, "admin"), eq(deviceTokens.ownerId, admin.id)));
    expect(adminTokens.map((t) => t.token)).toEqual([`tok-admin-${s}`]);
    await appRouter.createCaller(baseCtx({ admin })).login.logout({});
    const adminTokensAfter = await db.select().from(deviceTokens).where(and(eq(deviceTokens.role, "admin"), eq(deviceTokens.ownerId, admin.id)));
    expect(adminTokensAfter).toHaveLength(0);
  });

  it("cerrar una solicitud como procesada ejecuta la baja real y conserva pedidos y ganancias", async () => {
    const admin = await seedAdmin();
    const adminCaller = appRouter.createCaller(baseCtx({ admin }));
    const publicCaller = appRouter.createCaller(baseCtx());

    // Cliente: la baja despersonaliza la cuenta.
    const [customer] = await db.insert(customers).values({
      firstName: "Lucía", lastName: "Real", phone: phone(), address: "Calle 1",
    }).returning();
    const ref = randomUUID();
    await publicCaller.accountDeletion.submit({ reference: ref, accountRole: "customer", accountContact: customer.phone, confirm: true });
    const [request] = await db.select().from(accountDeletionRequests).where(eq(accountDeletionRequests.reference, ref));
    await adminCaller.accountDeletion.verify({ id: request.id, verifiedUsingRegisteredContact: true });
    await expect(adminCaller.accountDeletion.close({ id: request.id, outcome: "processed", confirmed: true }))
      .resolves.toMatchObject({ ok: true, executed: true });
    const [customerAfter] = await db.select().from(customers).where(eq(customers.id, customer.id));
    expect(customerAfter.firstName).toBe("Cuenta");
    expect(customerAfter.lastName).toBe("Eliminada");
    expect(customerAfter.phone.startsWith("del-")).toBe(true);
    expect(customerAfter.address).toBe("");
    const [requestAfter] = await db.select().from(accountDeletionRequests).where(eq(accountDeletionRequests.id, request.id));
    expect(requestAfter.executedAt).toBeInstanceOf(Date);
    expect(requestAfter.outcome).toBe("processed");

    // Rechazada: no toca la cuenta.
    const [customer2] = await db.insert(customers).values({
      firstName: "Pedro", lastName: "Intacto", phone: phone(), address: "Calle 2",
    }).returning();
    const ref2 = randomUUID();
    await publicCaller.accountDeletion.submit({ reference: ref2, accountRole: "customer", accountContact: customer2.phone, confirm: true });
    const [request2] = await db.select().from(accountDeletionRequests).where(eq(accountDeletionRequests.reference, ref2));
    await adminCaller.accountDeletion.verify({ id: request2.id, verifiedUsingRegisteredContact: true });
    await expect(adminCaller.accountDeletion.close({ id: request2.id, outcome: "rejected", confirmed: true }))
      .resolves.toMatchObject({ ok: true, executed: false });
    expect((await db.select().from(customers).where(eq(customers.id, customer2.id)))[0].firstName).toBe("Pedro");

    // Repartidor con ganancias históricas: se despersonaliza y desactiva, sin borrar sus ganancias.
    const [driver] = await db.insert(drivers).values({
      name: "Moto Real", phone: phone(), passwordHash: await bcrypt.hash("clave", 4),
    }).returning();
    const commerce = await seedCatalog();
    const [order] = await db.insert(orders).values(orderValues(customer.id, { driverId: driver.id, status: "delivered" })).returning();
    await db.insert(driverEarnings).values({
      driverId: driver.id, orderId: order.id, amount: "1.50", type: "delivery_fee", date: "2026-12-29",
    });
    const ref3 = randomUUID();
    await publicCaller.accountDeletion.submit({ reference: ref3, accountRole: "driver", accountContact: driver.phone, confirm: true });
    const [request3] = await db.select().from(accountDeletionRequests).where(eq(accountDeletionRequests.reference, ref3));
    await adminCaller.accountDeletion.verify({ id: request3.id, verifiedUsingRegisteredContact: true });
    await adminCaller.accountDeletion.close({ id: request3.id, outcome: "processed", confirmed: true });
    const [driverAfter] = await db.select().from(drivers).where(eq(drivers.id, driver.id));
    expect(driverAfter.active).toBe(false);
    expect(driverAfter.name).toBe("Repartidor eliminado");
    expect(driverAfter.phone.startsWith("del-")).toBe(true);
    expect(driverAfter.passwordHash).toBeNull();
    expect(await db.select().from(driverEarnings).where(eq(driverEarnings.driverId, driver.id))).toHaveLength(1);
    // El pedido histórico sigue existiendo y apuntando al mismo id.
    expect(await db.select().from(orders).where(and(eq(orders.id, order.id), eq(orders.customerId, customer.id)))).toHaveLength(1);
    expect(commerce.id).toBeGreaterThan(0);

    // Limpieza de la base desechable.
    await db.delete(financialMovements).where(eq(financialMovements.orderId, order.id));
    await db.delete(commissionEntries).where(eq(commissionEntries.orderId, order.id));
    await db.delete(orderCommerceFinancials).where(eq(orderCommerceFinancials.orderId, order.id));
    await db.delete(driverEarnings).where(eq(driverEarnings.orderId, order.id));
    await db.delete(orderItems).where(eq(orderItems.orderId, order.id));
    await db.delete(orders).where(eq(orders.id, order.id));
    await db.delete(drivers).where(eq(drivers.id, driver.id));
    await db.delete(commerces).where(eq(commerces.id, commerce.id));
    await db.delete(categories).where(eq(categories.id, commerce.categoryId));
    await db.delete(accountDeletionRequests).where(inArray(accountDeletionRequests.reference, [ref, ref2, ref3]));
    await db.delete(customers).where(inArray(customers.id, [customer.id, customer2.id]));
    await db.delete(users).where(eq(users.id, admin.id));
  });
});
