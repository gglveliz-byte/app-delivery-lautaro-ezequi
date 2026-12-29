import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import {
  commerces,
  customers,
  orderCollections,
  orderItems,
  orderStatusHistory,
  orders,
  paymentReceipts,
  products,
} from "@db/schema";
import { getDb } from "./queries/connection";
import { adminQuery, customerQuery, driverQuery, createRouter } from "./middleware";
import { moneyToCents } from "@contracts/money";
import { emitInTx } from "./outbox";

const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
const RECEIPT_DATA_URL = /^data:(image\/(?:jpeg|jpg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/=\s]+)$/;

function parseReceipt(receipt: string) {
  const trimmed = receipt.trim();
  const match = RECEIPT_DATA_URL.exec(trimmed);
  if (!match) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "El comprobante debe ser una imagen JPG, PNG, WEBP o un PDF." });
  }
  const mimeType = match[1] === "image/jpg" ? "image/jpeg" : match[1];
  const base64 = match[2].replace(/\s+/g, "");
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const sizeBytes = Math.floor((base64.length * 3) / 4) - padding;
  if (sizeBytes <= 0) throw new TRPCError({ code: "BAD_REQUEST", message: "El comprobante está vacío." });
  if (sizeBytes > MAX_RECEIPT_BYTES) throw new TRPCError({ code: "BAD_REQUEST", message: "El comprobante supera el máximo permitido de 5 MB." });
  return { mimeType, sizeBytes, trimmed };
}

function errorCode(error: unknown): string | undefined {
  const candidate = error as { code?: string; cause?: { code?: string } };
  return candidate?.cause?.code ?? candidate?.code;
}

export const paymentRouter = createRouter({
  // Bandeja administrativa de comprobantes (metadatos; el archivo se consulta con receiptDetail).
  listReceipts: adminQuery
    .input(z.object({
      status: z.enum(["pending", "approved", "rejected"]).optional(),
      before: z.number().int().positive().optional(),
    }))
    .query(async ({ input, ctx }) => {
      ctx.resHeaders.set("Cache-Control", "no-store");
      const rows = await getDb().select({
        id: paymentReceipts.id,
        orderId: paymentReceipts.orderId,
        mimeType: paymentReceipts.mimeType,
        sizeBytes: paymentReceipts.sizeBytes,
        bankReference: paymentReceipts.bankReference,
        amountCents: paymentReceipts.amountCents,
        status: paymentReceipts.status,
        reviewNote: paymentReceipts.reviewNote,
        reviewedBy: paymentReceipts.reviewedBy,
        reviewedAt: paymentReceipts.reviewedAt,
        approvedAmountCents: paymentReceipts.approvedAmountCents,
        createdAt: paymentReceipts.createdAt,
        orderStatus: orders.status,
        orderTotal: orders.total,
        customerName: sql<string>`COALESCE(NULLIF(TRIM(COALESCE(${customers.firstName}, '') || ' ' || COALESCE(${customers.lastName}, '')), ''), 'Cliente')`,
      }).from(paymentReceipts)
        .leftJoin(orders, eq(orders.id, paymentReceipts.orderId))
        .leftJoin(customers, eq(customers.id, orders.customerId))
        .where(and(
          input.status ? eq(paymentReceipts.status, input.status) : undefined,
          input.before ? lt(paymentReceipts.id, input.before) : undefined,
        ))
        .orderBy(desc(paymentReceipts.id))
        .limit(51);
      return { rows: rows.slice(0, 50), next: rows.length > 50 ? rows[49].id : null };
    }),

  receiptDetail: adminQuery
    .input(z.object({ id: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      ctx.resHeaders.set("Cache-Control", "no-store");
      const [row] = await getDb().select().from(paymentReceipts).where(eq(paymentReceipts.id, input.id)).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Comprobante no encontrado." });
      return { id: row.id, orderId: row.orderId, mimeType: row.mimeType, receipt: row.receipt, bankReference: row.bankReference, status: row.status };
    }),

  // 2.1: el cliente adjunta el comprobante de la transferencia anticipada (historial completo).
  submitReceipt: customerQuery
    .input(z.object({
      orderId: z.number().int().positive(),
      receipt: z.string().min(30).max(8_000_000),
      bankReference: z.string().trim().max(120).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const { mimeType, sizeBytes, trimmed } = parseReceipt(input.receipt);
      const reference = input.bankReference?.trim() || null;
      const db = getDb();
      const result = await db.transaction(async (tx) => {
        const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update");
        if (!order || order.customerId !== ctx.customer.id) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Pedido no encontrado." });
        }
        if (order.paymentMethod !== "transfer" || order.transferRecipient === "driver") {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Este pedido no usa transferencia anticipada." });
        }
        if (order.status !== "pending_payment" && order.status !== "payment_rejected") {
          throw new TRPCError({ code: "CONFLICT", message: "El pedido ya no admite comprobantes de pago." });
        }
        const [pending] = await tx.select({ id: paymentReceipts.id }).from(paymentReceipts)
          .where(and(eq(paymentReceipts.orderId, order.id), eq(paymentReceipts.status, "pending"))).limit(1);
        if (pending) throw new TRPCError({ code: "CONFLICT", message: "Ya hay un comprobante en revisión para este pedido." });
        if (reference) {
          const [reused] = await tx.select({ id: paymentReceipts.id }).from(paymentReceipts)
            .where(eq(paymentReceipts.bankReference, reference)).limit(1);
          if (reused) throw new TRPCError({ code: "CONFLICT", message: "La referencia bancaria ya fue registrada en otro comprobante." });
        }
        const amountCents = moneyToCents(order.definitiveTotal ?? order.total);
        let inserted: { id: number };
        try {
          [inserted] = await tx.insert(paymentReceipts).values({
            orderId: order.id, receipt: trimmed, mimeType, sizeBytes, bankReference: reference, amountCents,
          }).returning({ id: paymentReceipts.id });
        } catch (error: unknown) {
          if (errorCode(error) === "23505") {
            throw new TRPCError({ code: "CONFLICT", message: "La referencia bancaria ya fue registrada en otro comprobante." });
          }
          throw error;
        }
        await tx.update(orders).set({ paymentReceipt: trimmed, status: "pending_payment", updatedAt: new Date() }).where(eq(orders.id, order.id));
        await tx.insert(orderStatusHistory).values({
          orderId: order.id, status: "pending_payment", notes: "Comprobante de transferencia enviado por el cliente",
        });
        const receiptKey = `payment:receipt:${inserted.id}:submitted`;
        await emitInTx(tx, `order:${order.id}`, { type: "status_update", status: "pending_payment" }, { idempotencyKey: `${receiptKey}:customer` });
        await emitInTx(tx, "admin:alerts", { type: "payment_receipt", orderId: order.id, message: `Nuevo comprobante para el pedido #${order.id}.` }, { idempotencyKey: `${receiptKey}:admin` });
        await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `${receiptKey}:dashboard` });
        return { receiptId: inserted.id, amountCents };
      });
      return { success: true, ...result, status: "pending_payment" as const };
    }),

  // 2.1: el administrador verifica el ingreso y aprueba o rechaza el comprobante.
  review: adminQuery
    .input(z.object({
      receiptId: z.number().int().positive(),
      decision: z.enum(["approve", "reject"]),
      reason: z.string().trim().max(500).optional(),
      verifiedAmountCents: z.number().int().positive().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const outcome = await db.transaction(async (tx) => {
        const [receipt] = await tx.select().from(paymentReceipts).where(eq(paymentReceipts.id, input.receiptId)).for("update");
        if (!receipt) throw new TRPCError({ code: "NOT_FOUND", message: "Comprobante no encontrado." });
        if (receipt.status !== "pending") throw new TRPCError({ code: "CONFLICT", message: "El comprobante ya fue revisado." });
        const [order] = await tx.select().from(orders).where(eq(orders.id, receipt.orderId)).for("update");
        if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "Pedido no encontrado." });
        if (order.paymentMethod !== "transfer" || order.transferRecipient === "driver") {
          throw new TRPCError({ code: "BAD_REQUEST", message: "El pedido no es una transferencia anticipada." });
        }
        if (order.status !== "pending_payment") {
          throw new TRPCError({ code: "CONFLICT", message: "El pedido no está pendiente de aprobación de pago." });
        }
        const now = new Date();
        if (input.decision === "approve") {
          const totalCents = moneyToCents(order.definitiveTotal ?? order.total);
          if (input.verifiedAmountCents !== undefined && input.verifiedAmountCents !== totalCents) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: `El importe verificado no coincide con el total del pedido (${(totalCents / 100).toFixed(2)}).`,
            });
          }
          // Revalidar disponibilidad de los comercios y productos antes de liberar el pedido.
          const rows = await tx.select({
            commerceId: orderItems.commerceId,
            commerceName: commerces.name,
            commerceStatus: commerces.status,
            commerceOpen: commerces.isOpen,
            productArchivedAt: products.archivedAt,
            productAvailable: products.isAvailable,
          }).from(orderItems)
            .innerJoin(commerces, eq(commerces.id, orderItems.commerceId))
            .innerJoin(products, eq(products.id, orderItems.productId))
            .where(and(eq(orderItems.orderId, order.id), sql`${orderItems.rejectedAt} IS NULL`));
          if (rows.length === 0) {
            throw new TRPCError({ code: "PRECONDITION_FAILED", message: "El pedido no tiene productos activos que atender." });
          }
          const unavailable = rows.find((row) =>
            row.commerceStatus !== "active" || row.commerceOpen !== "open" ||
            row.productArchivedAt !== null || row.productAvailable !== "yes");
          if (unavailable) {
            throw new TRPCError({
              code: "PRECONDITION_FAILED",
              message: `No se puede aprobar: ${unavailable.commerceName} ya no está disponible para atender el pedido. Rechaza el comprobante o cancela el pedido.`,
            });
          }
          await tx.update(paymentReceipts)
            .set({ status: "approved", reviewedBy: ctx.admin.id, reviewedAt: now, approvedAmountCents: totalCents, reviewNote: input.reason || null })
            .where(eq(paymentReceipts.id, receipt.id));
          await tx.update(orders).set({ status: "received", paymentReceipt: receipt.receipt, updatedAt: now }).where(eq(orders.id, order.id));
          await tx.insert(orderStatusHistory).values({ orderId: order.id, status: "received", notes: "Pago verificado y aprobado por administración" });
          const commerceIds = [...new Set(rows.map((row) => row.commerceId))];
          for (const commerceId of commerceIds) {
            await emitInTx(tx, `commerce:${commerceId}`, { type: "new_order", orderId: order.id }, { idempotencyKey: `payment:receipt:${receipt.id}:approved:commerce:${commerceId}` });
          }
          await emitInTx(tx, `order:${order.id}`, { type: "status_update", status: "received" }, { idempotencyKey: `payment:receipt:${receipt.id}:approved:customer` });
          await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `payment:receipt:${receipt.id}:approved:dashboard` });
          return { status: "received" as const, orderId: order.id, commerceIds };
        }
        if (!input.reason || input.reason.length < 3) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Indica el motivo del rechazo." });
        }
        await tx.update(paymentReceipts)
          .set({ status: "rejected", reviewedBy: ctx.admin.id, reviewedAt: now, reviewNote: input.reason })
          .where(eq(paymentReceipts.id, receipt.id));
        await tx.update(orders).set({ status: "payment_rejected", updatedAt: now }).where(eq(orders.id, order.id));
        await tx.insert(orderStatusHistory).values({ orderId: order.id, status: "payment_rejected", notes: `Pago rechazado: ${input.reason}` });
        await emitInTx(tx, `order:${order.id}`, { type: "status_update", status: "payment_rejected" }, { idempotencyKey: `payment:receipt:${receipt.id}:rejected:customer` });
        await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `payment:receipt:${receipt.id}:rejected:dashboard` });
        return { status: "payment_rejected" as const, orderId: order.id, commerceIds: [] as number[] };
      });
      return { success: true, status: outcome.status, orderId: outcome.orderId };
    }),

  // 2.2/2.3: el repartidor confirma el cobro (efectivo o transferencia verificada) antes de completar la entrega.
  confirmCollection: driverQuery
    .input(z.object({
      orderId: z.number().int().positive(),
      reference: z.string().trim().max(120).optional(),
      verified: z.boolean().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const result = await db.transaction(async (tx) => {
        const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update");
        if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "Pedido no encontrado." });
        if (order.driverId !== ctx.driver.id) throw new TRPCError({ code: "FORBIDDEN", message: "El pedido no está asignado a tu cuenta." });
        const advance = order.paymentMethod === "transfer" && order.transferRecipient !== "driver";
        if (advance || order.status === "pending_payment" || order.status === "payment_rejected") {
          throw new TRPCError({ code: "CONFLICT", message: "Pedido anticipado: la plataforma ya recibió el pago; no debes cobrar al cliente." });
        }
        if (!["picked_up", "on_the_way"].includes(order.status)) {
          throw new TRPCError({ code: "CONFLICT", message: "El cobro solo puede registrarse antes de completar la entrega." });
        }
        const method = order.paymentMethod === "transfer" ? "transfer" : "cash";
        const reference = input.reference?.trim() || null;
        if (method === "transfer") {
          if (input.verified !== true || !reference || reference.length < 3) {
            throw new TRPCError({ code: "BAD_REQUEST", message: "Para transferencia debes verificar el ingreso y registrar la referencia bancaria." });
          }
        }
        const [existing] = await tx.select({ id: orderCollections.id }).from(orderCollections)
          .where(eq(orderCollections.orderId, order.id)).limit(1);
        if (existing) throw new TRPCError({ code: "CONFLICT", message: "El cobro de este pedido ya fue confirmado." });
        const amountCents = moneyToCents(order.definitiveTotal ?? order.total);
        let inserted: { id: number };
        try {
          [inserted] = await tx.insert(orderCollections).values({
            orderId: order.id, collectorType: "driver", collectorId: ctx.driver.id, amountCents, method,
            reference, verified: true,
          }).returning({ id: orderCollections.id });
        } catch (error: unknown) {
          if (errorCode(error) === "23505") {
            throw new TRPCError({ code: "CONFLICT", message: "El cobro de este pedido ya fue confirmado." });
          }
          throw error;
        }
        await tx.insert(orderStatusHistory).values({
          orderId: order.id, status: order.status,
          notes: `Cobro confirmado por el repartidor (${method === "cash" ? "efectivo" : "transferencia"})`,
        });
        const collectionKey = `order:${order.id}:collection:${inserted.id}`;
        await emitInTx(tx, "admin:alerts", {
          type: "collection", orderId: order.id,
          message: `Cobro registrado para el pedido #${order.id}: $${(amountCents / 100).toFixed(2)} (${method}).`,
        }, { idempotencyKey: `${collectionKey}:alert` });
        await emitInTx(tx, `driver:${ctx.driver.id}`, { type: "collection_confirmed", orderId: order.id, amountCents, method }, { idempotencyKey: `${collectionKey}:driver` });
        await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `${collectionKey}:dashboard` });
        return { collectionId: inserted.id, amountCents, method };
      });
      return { success: true, ...result };
    }),
});
