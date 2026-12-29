import { and, eq, ne } from "drizzle-orm";
import { customers, deviceTokens, drivers, users } from "@db/schema";
import { getDb } from "../queries/connection";

export type DeviceRole = "customer" | "driver" | "merchant" | "admin";

function cleanToken(token: string): string {
  const value = token.trim();
  if (!value || value.length > 4096) throw new Error("Token de dispositivo inválido");
  return value;
}

function cleanPlatform(platform: string | undefined): string {
  const value = (platform || "unknown").trim().toLowerCase();
  return value.slice(0, 20) || "unknown";
}

/** Registra un dispositivo por cuenta (varios por cuenta) y actualiza el espejo legado fcm_token. */
export async function registerDeviceTokenFor(role: DeviceRole, ownerId: number, token: string, platform?: string): Promise<void> {
  const db = getDb();
  const value = cleanToken(token);
  const safePlatform = cleanPlatform(platform);
  await db.transaction(async (tx) => {
    // Un mismo dispositivo no debe seguir recibiendo avisos de otra cuenta del mismo rol.
    await tx.delete(deviceTokens).where(and(
      eq(deviceTokens.role, role),
      eq(deviceTokens.token, value),
      ne(deviceTokens.ownerId, ownerId),
    ));
    await tx.insert(deviceTokens).values({ role, ownerId, token: value, platform: safePlatform })
      .onConflictDoUpdate({
        target: [deviceTokens.role, deviceTokens.ownerId, deviceTokens.token],
        set: { platform: safePlatform, lastSeenAt: new Date() },
      });
    // Espejo legado para los envíos que todavía leen la columna fcm_token.
    if (role === "customer") {
      await tx.update(customers).set({ fcmToken: value }).where(eq(customers.id, ownerId));
    } else if (role === "driver") {
      await tx.update(drivers).set({ fcmToken: value }).where(eq(drivers.id, ownerId));
    } else {
      await tx.update(users).set({ fcmToken: value }).where(eq(users.id, ownerId));
    }
  });
}

/** Desvincula los dispositivos de una cuenta. Si se indica token, solo ese dispositivo. */
export async function unregisterDeviceTokens(role: DeviceRole, ownerId: number, token?: string): Promise<void> {
  const db = getDb();
  const value = token ? cleanToken(token) : undefined;
  const ownerMatch = and(eq(deviceTokens.role, role), eq(deviceTokens.ownerId, ownerId));
  await db.delete(deviceTokens).where(value ? and(ownerMatch, eq(deviceTokens.token, value)) : ownerMatch);
  if (role === "customer") {
    await db.update(customers).set({ fcmToken: null }).where(eq(customers.id, ownerId));
  } else if (role === "driver") {
    await db.update(drivers).set({ fcmToken: null }).where(eq(drivers.id, ownerId));
  } else {
    await db.update(users).set({ fcmToken: null }).where(eq(users.id, ownerId));
  }
}

export type SessionIdentity = {
  customer?: { id: number };
  driver?: { id: number };
  merchant?: { id: number };
  admin?: { id: number };
};

/** Al cerrar sesión: desvincula los dispositivos de la sesión actual (o solo el token indicado). */
export async function unlinkSessionDevices(session: SessionIdentity, token?: string): Promise<void> {
  if (session.customer?.id) await unregisterDeviceTokens("customer", session.customer.id, token);
  if (session.driver?.id) await unregisterDeviceTokens("driver", session.driver.id, token);
  if (session.merchant?.id) await unregisterDeviceTokens("merchant", session.merchant.id, token);
  if (session.admin?.id) await unregisterDeviceTokens("admin", session.admin.id, token);
}
