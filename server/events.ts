import { getDb } from "./queries/connection";
import { users, drivers, customers, commerces, orders, orderItems, deviceTokens } from "@db/schema";
import { and, eq } from "drizzle-orm";
import { sendPushNotification } from "./lib/firebase";
import type { DeviceRole } from "./lib/device-tokens";
import { translateOrderStatus } from "@contracts/events";

// Bus de eventos en memoria para SSE (una sola instancia). La entrega confiable del outbox
// se hace en server/outbox.ts; aquí quedan la publicación local y el envío push por canal.
type Listener = (data: unknown) => void;

const listeners: Map<string, Set<Listener>> = new Map();
const ADMIN_PUSH_TYPES = new Set([
  "new_order", "payment_receipt", "pending_transfer", "incident", "collection", "admin_alert",
  "commerce_rejected", "order_cancelled", "order_delivered", "refund_registered",
]);

export function publishLocal(channel: string, data: unknown) {
  const channelListeners = listeners.get(channel);
  if (!channelListeners) return;
  channelListeners.forEach((listener) => {
    try {
      listener(data);
    } catch (err) {
      console.error(`[SSE] Error in listener for ${channel}:`, err);
    }
  });
}

type Db = ReturnType<typeof getDb>;
export type PushDeliveryResult = { sent: number; failed: number; firstError?: string };
export type PushEventData = Record<string, unknown>;

async function tokensFor(db: Db, role: DeviceRole, ownerId: number, legacyToken?: string | null): Promise<string[]> {
  const rows = await db.select({ token: deviceTokens.token }).from(deviceTokens)
    .where(and(eq(deviceTokens.role, role), eq(deviceTokens.ownerId, ownerId)));
  const tokens = new Set(rows.map((row) => row.token).filter(Boolean));
  if (legacyToken) tokens.add(legacyToken);
  return [...tokens];
}

async function pushTo(db: Db, role: DeviceRole, ownerId: number, legacyToken: string | null | undefined, title: string, body: string, data: PushEventData): Promise<PushDeliveryResult> {
  const tokens = await tokensFor(db, role, ownerId, legacyToken);
  const result: PushDeliveryResult = { sent: 0, failed: 0 };
  // El proveedor push requiere valores de datos serializables como texto.
  const pushData: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) continue;
    pushData[key] = typeof value === "string" ? value : JSON.stringify(value);
  }
  for (const token of tokens) {
    try {
      await sendPushNotification(token, title, body, pushData);
      result.sent++;
    } catch (err) {
      result.failed++;
      if (!result.firstError) result.firstError = (err as Error)?.message || "Error enviando notificación push";
      console.error(`[Firebase] Error enviando a ${role}#${ownerId}:`, (err as Error)?.message);
    }
  }
  return result;
}

function merge(target: PushDeliveryResult, partial: PushDeliveryResult) {
  target.sent += partial.sent;
  target.failed += partial.failed;
  if (!target.firstError && partial.firstError) target.firstError = partial.firstError;
}

/**
 * Envía las notificaciones push correspondientes a un evento (según canal y tipo).
 * Devuelve cuántas se enviaron y fallaron; no lanza por fallos parciales.
 */
export async function deliverPushForEvent(channel: string, data: PushEventData): Promise<PushDeliveryResult> {
  const totals: PushDeliveryResult = { sent: 0, failed: 0 };
  const type = typeof data?.type === "string" ? data.type : "";
  if (type === "commission_settled" || type === "location_update") return totals;
  const db = getDb();

  if (channel.startsWith("commerce:")) {
    const commerceId = parseInt(channel.split(":")[1]);
    const [commerce] = await db.select().from(commerces).where(eq(commerces.id, commerceId));
    if (commerce?.merchantUserId) {
      const [owner] = await db.select().from(users).where(eq(users.id, commerce.merchantUserId));
      let title = "Actualización de Comercio";
      let body = "Tienes una nueva notificación";
      if (type === "new_order") {
        title = "¡Nuevo Pedido Entrante!";
        body = `Has recibido el pedido #${String(data.orderId)}. Revisa tu panel.`;
      } else if (type === "settlement_confirmed") {
        title = "Liquidación confirmada";
        body = `Se confirmó la liquidación ${String(data.reference ?? "")} por $${(Number(data.amountCents || 0) / 100).toFixed(2)}.`;
      } else if (type === "order_updated" || type === "order_cancelled" || type === "order_delivered") {
        title = "Pedido actualizado";
        body = `El pedido #${String(data.orderId)} tuvo una actualización.`;
      } else if (type === "incident_created") {
        title = "Incidencia en un pedido";
        body = `Se reportó una incidencia en el pedido #${String(data.orderId)}.`;
      }
      merge(totals, await pushTo(db, "merchant", commerce.merchantUserId, owner?.fcmToken, title, body, data));
    }
  }

  if (channel.startsWith("driver:")) {
    const driverId = parseInt(channel.split(":")[1]);
    const [driver] = await db.select().from(drivers).where(eq(drivers.id, driverId));
    if (driver && driver.active !== false) {
      let title = "Alerta de Repartidor";
      let body = "Tienes una nueva notificación";
      if (type === "new_available") {
        title = "¡Nuevo pedido disponible!";
        body = `Hay un nuevo pedido #${String(data.orderId)} listo para ser retirado.`;
      } else if (type === "settlement_confirmed") {
        title = "Liquidación confirmada";
        body = `Se confirmó la liquidación ${String(data.reference ?? "")} por $${(Number(data.amountCents || 0) / 100).toFixed(2)}.`;
      } else if (type === "order_unassigned") {
        title = "Pedido reasignado";
        body = `El pedido #${String(data.orderId)} fue reasignado a otro repartidor.`;
      } else if (type === "order_cancelled") {
        title = "Pedido cancelado";
        body = `El pedido #${String(data.orderId)} fue cancelado.`;
      } else if (type === "incident_created") {
        title = "Incidencia en un pedido";
        body = `Se reportó una incidencia en el pedido #${String(data.orderId)}.`;
      }
      merge(totals, await pushTo(db, "driver", driverId, driver.fcmToken, title, body, data));
    }
  }

  if (channel.startsWith("order:")) {
    const orderId = parseInt(channel.split(":")[1]);
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
    if (order) {
      // El chat avisa a los demás participantes del pedido (nunca al remitente).
      if (type === "chat_message") {
        const senderType = typeof data.senderType === "string" ? data.senderType : "";
        const senderId = Number(data.senderId ?? 0);
        const chatTitle = "Nuevo mensaje en tu pedido";
        const chatBody = `Tienes un mensaje nuevo en el pedido #${orderId}.`;
        if (senderType !== "customer") {
          const [customer] = await db.select().from(customers).where(eq(customers.id, order.customerId));
          if (customer) merge(totals, await pushTo(db, "customer", customer.id, customer.fcmToken, chatTitle, chatBody, data));
        }
        if (order.driverId && !(senderType === "driver" && senderId === order.driverId)) {
          const [driver] = await db.select().from(drivers).where(eq(drivers.id, order.driverId));
          if (driver && driver.active !== false) {
            merge(totals, await pushTo(db, "driver", order.driverId, driver.fcmToken, chatTitle, chatBody, data));
          }
        }
        const shops = await db.select({ commerceId: commerces.id, merchantUserId: commerces.merchantUserId })
          .from(orderItems)
          .innerJoin(commerces, eq(commerces.id, orderItems.commerceId))
          .where(eq(orderItems.orderId, orderId));
        const notified = new Set<number>();
        for (const shop of shops) {
          const merchantUserId = shop.merchantUserId;
          if (!merchantUserId || notified.has(merchantUserId)) continue;
          notified.add(merchantUserId);
          if (senderType === "commerce" && senderId === shop.commerceId) continue;
          const [owner] = await db.select().from(users).where(eq(users.id, merchantUserId));
          if (owner) merge(totals, await pushTo(db, "merchant", merchantUserId, owner.fcmToken, chatTitle, chatBody, data));
        }
        return totals;
      }
      const [customer] = await db.select().from(customers).where(eq(customers.id, order.customerId));
      if (customer) {
        let title = "Actualización de tu pedido";
        let body = "Tu pedido tiene novedades.";
        if (type === "status_update") {
          title = "Estado del Pedido Actualizado";
          body = `El estado de tu pedido ha cambiado a: ${translateOrderStatus(data.status)}`;
        } else if (type === "commerce_ready") {
          title = "Pedido Listo";
          body = "El comercio ha terminado de preparar tu pedido.";
        } else if (type === "commerce_accepted") {
          title = "Un comercio aceptó tu pedido";
          body = "Uno de los comercios confirmó que atenderá tu pedido.";
        } else if (type === "commerce_rejected") {
          title = "Actualización de tu pedido";
          body = typeof data.status === "string" && data.status === "cancelled"
            ? "Los comercios rechazaron el pedido; fue cancelado."
            : `Un comercio rechazó parte de tu pedido. Nuevo total: $${Number(data.definitiveTotal ?? 0).toFixed(2)}.`;
        } else if (type === "total_modified") {
          title = "Tu pedido cambió de total";
          body = `El total de tu pedido se actualizó a $${Number(data.definitiveTotal ?? 0).toFixed(2)}.`;
        } else if (type === "refund_registered") {
          title = "Devolución registrada";
          body = `Registramos una devolución de $${(Number(data.refundCents || 0) / 100).toFixed(2)} por productos rechazados.`;
        } else if (type === "order_delivered") {
          title = "Pedido entregado";
          body = "Tu pedido fue marcado como entregado.";
        } else if (type === "order_cancelled") {
          title = "Pedido cancelado";
          body = `El pedido #${String(data.orderId)} fue cancelado.`;
        }
        merge(totals, await pushTo(db, "customer", customer.id, customer.fcmToken, title, body, data));
      }
    }
  }

  if ((channel === "admin:dashboard" || channel === "admin:alerts") && ADMIN_PUSH_TYPES.has(type)) {
    const admins = await db.select().from(users).where(eq(users.role, "admin"));
    const title = type === "new_order" ? "Nuevo pedido" : type === "order_delivered" ? "Pedido entregado" : "Aviso administrativo";
    const body = type === "new_order"
      ? `Se creó el pedido #${String(data.orderId)}.`
      : (typeof data.message === "string" && data.message ? data.message : "Revisa el panel de administración.");
    for (const admin of admins) {
      merge(totals, await pushTo(db, "admin", admin.id, admin.fcmToken, title, body, data));
    }
  }

  return totals;
}

export function subscribe(channel: string, listener: Listener): () => void {
  if (!listeners.has(channel)) {
    listeners.set(channel, new Set());
  }
  const channelListeners = listeners.get(channel)!;
  channelListeners.add(listener);
  return () => {
    channelListeners.delete(listener);
    if (channelListeners.size === 0) {
      listeners.delete(channel);
    }
  };
}
