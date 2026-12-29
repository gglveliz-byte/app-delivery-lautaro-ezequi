import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { commercialTeam, commerces, customers, deviceTokens, drivers, orderItems, orders, products, users } from "@db/schema";
import type { getDb } from "./queries/connection";
import { bumpSessionVersion } from "./session-store";

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];

function digits(value: string) {
  return value.replace(/\D/g, "");
}

function anonymizedSlug(reference: string) {
  return reference.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12).toLowerCase() || randomUUID().slice(0, 12);
}

async function assertNoActiveOrders(tx: Tx, role: string, ownerId: number) {
  let active: { id: number }[] = [];
  if (role === "customer") {
    active = await tx.select({ id: orders.id }).from(orders).where(and(
      eq(orders.customerId, ownerId),
      sql`${orders.status} NOT IN ('delivered', 'cancelled')`,
    )).limit(1);
  } else if (role === "driver") {
    active = await tx.select({ id: orders.id }).from(orders).where(and(
      eq(orders.driverId, ownerId),
      sql`${orders.status} NOT IN ('delivered', 'cancelled')`,
    )).limit(1);
  } else if (role === "merchant") {
    const shopIds = (await tx.select({ id: commerces.id }).from(commerces).where(eq(commerces.merchantUserId, ownerId))).map((row) => row.id);
    if (shopIds.length > 0) {
      active = await tx.select({ id: orders.id }).from(orders)
        .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
        .where(and(
          inArray(orderItems.commerceId, shopIds),
          sql`${orders.status} NOT IN ('delivered', 'cancelled')`,
        )).limit(1);
    }
  }
  if (active.length > 0) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "La cuenta tiene pedidos activos. Finalízalos o cancélalos antes de ejecutar la baja.",
    });
  }
}

async function removeDevices(tx: Tx, role: "customer" | "driver" | "merchant", ownerId: number) {
  await tx.delete(deviceTokens).where(and(eq(deviceTokens.role, role), eq(deviceTokens.ownerId, ownerId)));
}

/**
 * Ejecuta la baja real de una cuenta verificada: despersonaliza los datos personales,
 * desactiva accesos y dispositivos, y conserva pedidos, ganancias y movimientos contables.
 * Debe llamarse dentro de la misma transacción que cierra la solicitud.
 */
export async function executeAccountDeletion(tx: Tx, role: string, contact: string | null, reference: string): Promise<{ found: boolean }> {
  if (!contact) return { found: false };
  const trimmed = contact.trim();
  const slug = anonymizedSlug(reference);
  const isEmail = trimmed.includes("@");

  if (role === "customer") {
    const phoneDigits = digits(trimmed);
    if (!isEmail && phoneDigits.length < 5) return { found: false };
    const [account] = await tx.select({ id: customers.id }).from(customers).where(and(
      sql`REGEXP_REPLACE(${customers.phone}, '[^0-9]', '', 'g') = ${phoneDigits}`,
      sql`${customers.phone} NOT LIKE 'del-%'`,
    )).limit(1);
    if (!account) return { found: false };
    await assertNoActiveOrders(tx, "customer", account.id);
    await tx.update(customers).set({
      firstName: "Cuenta",
      lastName: "Eliminada",
      phone: `del-${slug}`,
      address: "",
      fcmToken: null,
    }).where(eq(customers.id, account.id));
    await removeDevices(tx, "customer", account.id);
    await bumpSessionVersion("customer", account.id, tx);
    return { found: true };
  }

  if (role === "driver") {
    const phoneDigits = digits(trimmed);
    if (isEmail || phoneDigits.length < 5) return { found: false };
    const matches = or(
      eq(drivers.phone, trimmed),
      sql`REGEXP_REPLACE(${drivers.phone}, '[^0-9]', '', 'g') = ${phoneDigits}`,
    );
    const [account] = await tx.select({ id: drivers.id }).from(drivers).where(and(
      matches,
      sql`${drivers.phone} NOT LIKE 'del-%'`,
    )).limit(1);
    if (!account) return { found: false };
    await assertNoActiveOrders(tx, "driver", account.id);
    await tx.update(drivers).set({
      name: "Repartidor eliminado",
      phone: `del-${slug}`,
      passwordHash: null,
      vehicle: null,
      licensePlate: null,
      status: "offline",
      active: false,
      fcmToken: null,
    }).where(eq(drivers.id, account.id));
    await removeDevices(tx, "driver", account.id);
    await bumpSessionVersion("driver", account.id, tx);
    return { found: true };
  }

  if (role === "merchant") {
    if (!isEmail) return { found: false };
    const email = trimmed.toLowerCase();
    const [account] = await tx.select({ id: users.id }).from(users).where(and(
      eq(users.role, "merchant"),
      sql`lower(${users.email}) = ${email}`,
    )).limit(1);
    if (!account) return { found: false };
    await assertNoActiveOrders(tx, "merchant", account.id);
    const shops = await tx.select({ id: commerces.id }).from(commerces).where(eq(commerces.merchantUserId, account.id));
    await tx.update(users).set({
      name: "Comercio eliminado",
      email: `deleted-${slug}@cuenta.invalid`,
      passwordHash: null,
      fcmToken: null,
    }).where(eq(users.id, account.id));
    if (shops.length > 0) {
      const shopIds = shops.map((shop) => shop.id);
      await tx.update(commerces).set({
        status: "inactive",
        isOpen: "closed",
        email: null,
        phone: "0000000000",
        whatsapp: null,
        address: "Dirección eliminada",
      }).where(inArray(commerces.id, shopIds));
      await tx.update(products).set({ isAvailable: "no" }).where(inArray(products.commerceId, shopIds));
    }
    await removeDevices(tx, "merchant", account.id);
    await bumpSessionVersion("merchant", account.id, tx);
    return { found: true };
  }

  if (role === "commercial") {
    if (!isEmail) return { found: false };
    const email = trimmed.toLowerCase();
    const [account] = await tx.select({ id: commercialTeam.id, sessionVersion: commercialTeam.sessionVersion })
      .from(commercialTeam).where(sql`lower(${commercialTeam.email}) = ${email}`).limit(1);
    if (!account) return { found: false };
    const lockedPassword = await bcrypt.hash(randomUUID(), 10);
    await tx.update(commercialTeam).set({
      name: "Integrante eliminado",
      email: `deleted-${slug}@cuenta.invalid`,
      passwordHash: lockedPassword,
      active: false,
      sessionVersion: account.sessionVersion + 1,
    }).where(eq(commercialTeam.id, account.id));
    return { found: true };
  }

  return { found: false };
}
