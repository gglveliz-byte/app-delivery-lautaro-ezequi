import { randomUUID } from "node:crypto";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { outboxEvents, systemAlerts } from "@db/schema";
import { getDb } from "./queries/connection";
import { deliverPushForEvent, publishLocal, type PushDeliveryResult } from "./events";
import { notifyCluster } from "./realtime";

type Db = ReturnType<typeof getDb>;
export type OutboxTx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type OutboxData = Record<string, unknown>;

export type OutboxEnqueueInput = { channel: string; data: OutboxData; idempotencyKey?: string };

function freshKey(channel: string, data: OutboxData) {
  const type = typeof data?.type === "string" ? data.type : "event";
  const orderId = typeof data?.orderId === "number" || typeof data?.orderId === "string" ? String(data.orderId) : "";
  return `${channel}:${type}:${orderId}:${randomUUID()}`.slice(0, 160);
}

/**
 * Inserta un evento en el outbox dentro de la MISMA transacción del cambio de negocio.
 * La clave de idempotencia única evita duplicados si se reintenta la operación.
 */
export async function enqueueOutboxInTx(tx: OutboxTx, input: OutboxEnqueueInput): Promise<{ id: number; idempotencyKey: string } | null> {
  const idempotencyKey = (input.idempotencyKey?.trim() || freshKey(input.channel, input.data)).slice(0, 160);
  const payload = JSON.parse(JSON.stringify(input.data ?? {})) as Record<string, unknown>;
  const [row] = await tx.insert(outboxEvents).values({
    idempotencyKey,
    channel: input.channel,
    payload,
  }).onConflictDoNothing({ target: outboxEvents.idempotencyKey }).returning({
    id: outboxEvents.id,
    idempotencyKey: outboxEvents.idempotencyKey,
  });
  return row ?? null;
}

/** Encola un evento dentro de una transacción existente (se publica recién si la transacción confirma). */
export async function emitInTx(tx: OutboxTx, channel: string, data: OutboxData, opts?: { idempotencyKey?: string }) {
  return enqueueOutboxInTx(tx, { channel, data, idempotencyKey: opts?.idempotencyKey });
}

export async function enqueueOutbox(input: OutboxEnqueueInput) {
  const db = getDb();
  return db.transaction((tx) => enqueueOutboxInTx(tx, input));
}

/**
 * Encola una notificación para entrega asíncrona por el worker. Los flujos críticos usan
 * emitInTx para que el evento quede en la misma transacción que el cambio.
 */
export function emit(channel: string, data: OutboxData, opts?: { idempotencyKey?: string }) {
  void enqueueOutbox({ channel, data, idempotencyKey: opts?.idempotencyKey })
    .then(() => kickOutbox())
    .catch((error: unknown) => console.error("[outbox] enqueue error:", (error as Error)?.message));
}

let kickScheduled = false;

/** Dispara un procesamiento casi inmediato del outbox (además del worker periódico). */
export function kickOutbox() {
  if (kickScheduled) return;
  kickScheduled = true;
  const timer = setTimeout(() => {
    kickScheduled = false;
    if (process.env.OUTBOX_WORKER_DISABLED === "1") return;
    void processOutbox().catch((error: unknown) => console.error("[outbox] process error:", (error as Error)?.message));
  }, 25);
  timer.unref?.();
}

export type OutboxWorkerOptions = {
  batchSize?: number;
  now?: Date;
  retryBaseMs?: number;
  publish?: (channel: string, data: OutboxData) => void;
  deliverPush?: (channel: string, data: OutboxData) => Promise<PushDeliveryResult>;
};

/**
 * Worker del outbox: reclama eventos vencidos con SKIP LOCKED (seguro con varios workers),
 * publica SSE local y envía push; en fallo reintenta con backoff exponencial persistente y,
 * agotados los intentos, marca `failed` y crea una alerta administrativa.
 */
export async function processOutbox(opts: OutboxWorkerOptions = {}) {
  const db = getDb();
  const now = opts.now ?? new Date();
  const batchSize = Math.max(1, Math.min(opts.batchSize ?? 20, 200));
  const retryBaseMs = opts.retryBaseMs ?? 60_000;
  const customPublish = opts.publish;
  const deliverPush = opts.deliverPush ?? deliverPushForEvent;

  const claimed = await db.transaction(async (tx) => {
    const due = await tx.select({ id: outboxEvents.id }).from(outboxEvents)
      .where(and(eq(outboxEvents.status, "pending"), lte(outboxEvents.availableAt, now)))
      .orderBy(outboxEvents.id)
      .limit(batchSize)
      .for("update", { skipLocked: true });
    if (due.length === 0) return [];
    const ids = due.map((row) => row.id);
    return tx.update(outboxEvents)
      .set({ status: "processing", attempts: sql`${outboxEvents.attempts} + 1`, lockedAt: now })
      .where(inArray(outboxEvents.id, ids))
      .returning();
  });

  let processed = 0;
  let retried = 0;
  let failed = 0;
  for (const row of claimed) {
    let errorMessage: string | null = null;
    try {
      if (customPublish) {
        customPublish(row.channel, row.payload);
      } else {
        // SSE local + difusión a las demás instancias por PostgreSQL NOTIFY.
        publishLocal(row.channel, row.payload);
        try {
          await notifyCluster(row.channel, row.payload);
        } catch (error) {
          console.warn("[outbox] no se pudo difundir el evento a otras instancias:", (error as Error)?.message);
        }
      }
    } catch (error) {
      console.warn("[outbox] SSE publish failed:", (error as Error)?.message);
    }
    try {
      const result = await deliverPush(row.channel, { ...row.payload, outboxEventId: row.id, outboxKey: row.idempotencyKey });
      if (result.sent === 0 && result.failed > 0) {
        errorMessage = (result.firstError || "No se pudo entregar la notificación push.").slice(0, 500);
      }
    } catch (error) {
      errorMessage = ((error as Error)?.message || "Error de entrega de notificaciones").slice(0, 500);
    }

    if (!errorMessage) {
      await db.update(outboxEvents).set({ status: "processed", processedAt: new Date(), lastError: null }).where(eq(outboxEvents.id, row.id));
      processed++;
      continue;
    }
    if (row.attempts >= row.maxAttempts) {
      await db.update(outboxEvents).set({ status: "failed", lastError: errorMessage }).where(eq(outboxEvents.id, row.id));
      const [existingAlert] = await db.select({ id: systemAlerts.id }).from(systemAlerts).where(and(
        eq(systemAlerts.type, "outbox_failure"),
        eq(systemAlerts.reference, `outbox:${row.id}`),
        eq(systemAlerts.status, "open"),
      )).limit(1);
      if (!existingAlert) {
        await db.insert(systemAlerts).values({
          type: "outbox_failure",
          severity: "warning",
          title: `Notificación no entregada (${row.channel})`,
          message: `No se pudo entregar "${row.idempotencyKey}" tras ${row.attempts} intento(s): ${errorMessage}`,
          reference: `outbox:${row.id}`,
        });
      }
      failed++;
      continue;
    }
    const delayMs = Math.min(retryBaseMs * 2 ** (row.attempts - 1), 3_600_000);
    await db.update(outboxEvents).set({
      status: "pending",
      lastError: errorMessage,
      availableAt: new Date(now.getTime() + delayMs),
    }).where(eq(outboxEvents.id, row.id));
    retried++;
  }
  return { claimed: claimed.length, processed, retried, failed };
}
