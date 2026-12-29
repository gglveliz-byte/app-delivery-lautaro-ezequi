import { TRPCError } from "@trpc/server";
import { and, eq, inArray, sql } from "drizzle-orm";
import { moneyToCents, percentOfCents } from "@contracts/money";
import {
  commissionEntries,
  drivers,
  financialMovements,
  orderCommerceFinancials,
  orderCommerceStatus,
  orderItems,
  orders,
  orderStatusHistory,
} from "@db/schema";
import { getDb } from "./queries/connection";

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type OrderReconciliation = {
  orderId: number;
  status: string;
  ok: boolean;
  balanced: boolean;
  billedCents: number;
  expectedTotalCents: number;
  collectedCents: number;
  platformNetCents: number;
  diffCents: number;
  issues: string[];
};

function sumCents(rows: Array<{ category: string; partyType: string; amountCents: number }>, predicate: (row: { category: string; partyType: string }) => boolean) {
  return rows.filter(predicate).reduce((total, row) => total + Number(row.amountCents), 0);
}

/**
 * Concilia un pedido contra el libro financiero.
 * - Las categorías de riqueza (todo excepto 'collection') deben sumar 0.
 * - La facturación debe ser el negativo del total definitivo.
 * - El dinero recaudado debe igualar el total definitivo.
 * - Comisiones, envío y ganancia del repartidor deben coincidir con el snapshot congelado.
 */
export async function reconcileOrderInTx(tx: Tx, orderId: number): Promise<OrderReconciliation | null> {
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId));
  if (!order) return null;

  const movements = await tx.select().from(financialMovements).where(eq(financialMovements.orderId, orderId));
  const issues: string[] = [];
  const expectedTotalCents = moneyToCents(order.definitiveTotal ?? order.total);
  const billedCents = -sumCents(movements, (m) => m.category === "billing");
  const collectedCents = sumCents(movements, (m) => m.category === "collection");
  const wealthCents = sumCents(movements, (m) => m.category !== "collection");
  // Ganancia operativa de la plataforma: comisiones ganadas + parte de envío (sin custodia ni rendiciones).
  const platformNetCents = sumCents(movements, (m) => m.partyType === "platform" && (m.category === "commission" || m.category === "shipping"));

  if (movements.some((m) => m.requiresReconciliation)) {
    issues.push("El pedido tiene movimientos legados marcados como pendientes de conciliación administrativa.");
  }

  if (order.status === "delivered") {
    if (movements.length === 0) {
      issues.push("Pedido entregado sin movimientos en el libro financiero.");
    }
    if (billedCents !== expectedTotalCents) {
      issues.push(`Facturación registrada (${billedCents}) no coincide con el total definitivo (${expectedTotalCents}).`);
    }
    if (collectedCents !== expectedTotalCents) {
      issues.push(`Dinero recaudado registrado (${collectedCents}) no coincide con el total definitivo (${expectedTotalCents}).`);
    }
    if (wealthCents !== 0) {
      issues.push(`El libro financiero no cuadra a cero: diferencia de ${wealthCents} centavos.`);
    }

    const snapshots = await tx.select().from(orderCommerceFinancials).where(eq(orderCommerceFinancials.orderId, orderId));
    const snapshotCommission = snapshots.reduce((sum, row) => sum + Number(row.commissionCents), 0);
    const platformCommission = sumCents(movements, (m) => m.category === "commission" && m.partyType === "platform");
    const commerceCommission = -sumCents(movements, (m) => m.category === "commission" && m.partyType === "commerce");
    if (platformCommission !== snapshotCommission || commerceCommission !== snapshotCommission) {
      issues.push(`Comisiones del libro (plataforma ${platformCommission}, comercios ${commerceCommission}) no coinciden con el snapshot congelado (${snapshotCommission}).`);
    }

    const feeCents = moneyToCents(order.deliveryFee ?? "0");
    let expectedDriverShare = 0;
    if (order.driverId) {
      const [driver] = await tx.select({ rate: drivers.commissionRate }).from(drivers).where(eq(drivers.id, order.driverId));
      const rate = order.driverRateSnapshot ?? driver?.rate ?? "75.00";
      expectedDriverShare = Math.min(feeCents, percentOfCents(feeCents, rate));
    }
    const driverEarning = sumCents(movements, (m) => m.category === "driver_earning");
    if (driverEarning !== expectedDriverShare) {
      issues.push(`Ganancia del repartidor en el libro (${driverEarning}) no coincide con la esperada (${expectedDriverShare}).`);
    }
    const platformShipping = sumCents(movements, (m) => m.category === "shipping");
    const expectedShipping = feeCents - expectedDriverShare;
    if (platformShipping !== expectedShipping) {
      issues.push(`Ganancia de envío de la plataforma (${platformShipping}) no coincide con la esperada (${expectedShipping}).`);
    }
  } else if (movements.length > 0 && wealthCents !== 0) {
    issues.push(`El libro financiero del pedido no cuadra a cero: diferencia de ${wealthCents} centavos.`);
  }

  return {
    orderId,
    status: order.status,
    ok: issues.length === 0,
    balanced: wealthCents === 0,
    billedCents,
    expectedTotalCents,
    collectedCents,
    platformNetCents,
    diffCents: billedCents - expectedTotalCents,
    issues,
  };
}

export async function reconcileOrder(orderId: number): Promise<OrderReconciliation | null> {
  return getDb().transaction((tx) => reconcileOrderInTx(tx, orderId));
}

/** Bloquea una liquidación si alguno de los pedidos afectados presenta diferencias contables. */
export async function assertOrdersReconciledInTx(tx: Tx, entryIds: number[]): Promise<void> {
  if (entryIds.length === 0) return;
  const rows = await tx.select({ orderId: commissionEntries.orderId }).from(commissionEntries)
    .where(inArray(commissionEntries.id, [...new Set(entryIds)]));
  const orderIds = [...new Set(rows.map((row) => row.orderId))];
  const problems: string[] = [];
  for (const orderId of orderIds) {
    const result = await reconcileOrderInTx(tx, orderId);
    if (!result) {
      problems.push(`Pedido #${orderId}: no existe.`);
      continue;
    }
    if (result.status !== "delivered") {
      problems.push(`Pedido #${orderId}: no está entregado (${result.status}); no se puede liquidar.`);
      continue;
    }
    if (!result.ok) {
      problems.push(`Pedido #${orderId}: ${result.issues.join(" ")}`);
    }
  }
  if (problems.length > 0) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `No se puede liquidar: hay diferencias contables sin resolver. ${problems.slice(0, 3).join(" | ")}`,
    });
  }
}

export type RejectionSummary = {
  orderId: number;
  originalTotal: string;
  definitiveTotal: string;
  subtotal: string;
  deliveryFee: string;
  commission: string;
  allRejected: boolean;
  cancelled: boolean;
  refundCents: number;
  commerces: Array<{ commerceId: number; acceptedCents: number; commissionRate: string; commissionCents: number }>;
};

async function ensureSnapshotsInTx(tx: Tx, orderId: number) {
  // Pedidos legados sin snapshot: se crea una sola vez con la tasa vigente del comercio.
  await tx.execute(sql`
    INSERT INTO order_commerce_financials (order_id, commerce_id, subtotal_cents, commission_rate, accepted_cents, commission_cents)
    SELECT ${orderId}, i.commerce_id,
      COALESCE(SUM(ROUND(i.total * 100)::bigint), 0),
      LEAST(100, GREATEST(0, COALESCE(c.commission_rate, 10))),
      COALESCE(SUM(ROUND(i.total * 100)::bigint) FILTER (WHERE i.rejected_at IS NULL), 0),
      FLOOR((COALESCE(SUM(ROUND(i.total * 100)::bigint) FILTER (WHERE i.rejected_at IS NULL), 0)
        * ROUND(LEAST(100, GREATEST(0, COALESCE(c.commission_rate, 10))) * 100) + 5000) / 10000)::bigint
    FROM order_items i JOIN commerces c ON c.id = i.commerce_id
    WHERE i.order_id = ${orderId}
    GROUP BY i.commerce_id, c.commission_rate
    ON CONFLICT (order_id, commerce_id) DO NOTHING
  `);
}

/**
 * Recalcula los importes del pedido tras rechazos parciales o totales (§2.1):
 * - El envío fijo se conserva íntegro mientras quede al menos un producto por entregar.
 * - La comisión de cada comercio se recalcula solo sobre sus productos aceptados y con la tasa congelada.
 * - Si todo se rechaza, el total queda en 0, el pedido se cancela y la devolución es total.
 * - En pedidos anticipados (transferencia administrada por la plataforma) la reducción genera
 *   una obligación de devolución por la diferencia contra el importe original.
 */
export async function recalculateOrderFinancialsInTx(tx: Tx, orderId: number, opts: { actorId?: number } = {}): Promise<RejectionSummary> {
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
  if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "Pedido no encontrado." });
  if (order.status === "delivered" || order.status === "cancelled") {
    throw new TRPCError({ code: "CONFLICT", message: "Un pedido entregado o cancelado no puede recalcularse por rechazos." });
  }

  await ensureSnapshotsInTx(tx, orderId);
  const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  const snapshotRows = await tx.select().from(orderCommerceFinancials).where(eq(orderCommerceFinancials.orderId, orderId));

  const acceptedByCommerce = new Map<number, number>();
  for (const item of items) {
    if (item.rejectedAt) continue;
    acceptedByCommerce.set(item.commerceId, (acceptedByCommerce.get(item.commerceId) ?? 0) + moneyToCents(item.total));
  }

  const commercesSummary: RejectionSummary["commerces"] = [];
  let subtotalCents = 0;
  let commissionCents = 0;
  for (const snapshot of snapshotRows) {
    const acceptedCents = acceptedByCommerce.get(snapshot.commerceId) ?? 0;
    const commission = percentOfCents(acceptedCents, snapshot.commissionRate);
    subtotalCents += acceptedCents;
    commissionCents += commission;
    await tx.update(orderCommerceFinancials)
      .set({ acceptedCents, commissionCents: commission, updatedAt: new Date() })
      .where(eq(orderCommerceFinancials.id, snapshot.id));
    commercesSummary.push({ commerceId: snapshot.commerceId, acceptedCents, commissionRate: snapshot.commissionRate, commissionCents: commission });
  }
  const acceptedCommerceIds = new Set(snapshotRows.map((row) => row.commerceId));
  for (const commerceId of acceptedByCommerce.keys()) {
    if (acceptedCommerceIds.has(commerceId)) continue;
    // Ítem de un comercio sin snapshot (datos legados inconsistentes): se rechaza la operación.
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: `El comercio ${commerceId} del pedido no tiene snapshot financiero.` });
  }

  const feeCents = moneyToCents(order.deliveryFee ?? "0");
  const originalTotalCents = moneyToCents(order.originalTotal ?? order.total);
  const allRejected = subtotalCents === 0;
  const definitiveTotalCents = allRejected ? 0 : subtotalCents + feeCents;
  const originalTotal = (originalTotalCents / 100).toFixed(2);
  const definitiveTotal = (definitiveTotalCents / 100).toFixed(2);

  // Obligación de devolución solo si la plataforma había recibido el pago por adelantado.
  const platformCollectedAdvance = order.paymentMethod === "transfer" && order.transferRecipient !== "driver";
  let refundCents = 0;
  if (platformCollectedAdvance) {
    const [refundRow] = await tx.select({
      total: sql<string>`COALESCE(SUM(${financialMovements.amountCents}) FILTER (WHERE ${financialMovements.partyType} = 'customer'), 0)::text`,
    }).from(financialMovements).where(and(
      eq(financialMovements.orderId, orderId),
      eq(financialMovements.category, "refund"),
    ));
    const existingRefund = Number(refundRow?.total ?? 0);
    const targetRefund = Math.max(0, originalTotalCents - definitiveTotalCents);
    const additional = targetRefund - existingRefund;
    if (additional > 0) {
      const customerNameRows = await tx.execute(sql`
        SELECT COALESCE(NULLIF(TRIM(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')), ''), 'Cliente') AS name
        FROM customers c WHERE c.id = ${order.customerId}
      `);
      const customerName = String((customerNameRows.rows[0] as { name?: string } | undefined)?.name ?? "Cliente");
      await tx.insert(financialMovements).values([
        {
          reference: `${orderId}:refund:${targetRefund}`,
          orderId,
          partyType: "customer",
          partyId: order.customerId,
          partyName: customerName,
          category: "refund",
          amountCents: additional,
          reason: "Devolución por reducción del pedido (rechazo parcial o total)",
          createdBy: opts.actorId ?? null,
        },
        {
          reference: `${orderId}:refund:platform:${targetRefund}`,
          orderId,
          partyType: "platform",
          partyId: 0,
          partyName: "Plataforma Ya Llega",
          category: "refund",
          amountCents: -additional,
          reason: "Devolución pendiente de pagar al cliente por reducción del pedido",
          createdBy: opts.actorId ?? null,
        },
      ]).onConflictDoNothing();
      refundCents = targetRefund;
    } else {
      refundCents = existingRefund;
    }
  }

  const updateData: Partial<typeof orders.$inferInsert> = {
    originalTotal,
    definitiveTotal,
    subtotal: (subtotalCents / 100).toFixed(2),
    commission: (commissionCents / 100).toFixed(2),
    total: definitiveTotal,
    updatedAt: new Date(),
  };
  let cancelled = false;
  if (allRejected && items.length > 0) {
    updateData.status = "cancelled";
    cancelled = true;
  }
  await tx.update(orders).set(updateData).where(eq(orders.id, orderId));
  if (cancelled) {
    await tx.insert(orderStatusHistory).values({
      orderId,
      status: "cancelled",
      notes: "Pedido cancelado: todos los productos fueron rechazados",
    });
  }

  return {
    orderId,
    originalTotal,
    definitiveTotal,
    subtotal: (subtotalCents / 100).toFixed(2),
    deliveryFee: (feeCents / 100).toFixed(2),
    commission: (commissionCents / 100).toFixed(2),
    allRejected,
    cancelled,
    refundCents,
    commerces: commercesSummary,
  };
}

/**
 * Marca ítems como rechazados dentro de una transacción existente (el pedido ya debe estar bloqueado),
 * recalcula la parte financiera y actualiza los comercios cuya parte quedó totalmente rechazada.
 */
export async function rejectOrderItemsInTx(
  tx: Tx,
  orderId: number,
  itemIds: number[],
  reason: string,
  opts: { actorId?: number } = {},
): Promise<RejectionSummary> {
  const ids = [...new Set(itemIds)];
  if (ids.length === 0) throw new TRPCError({ code: "BAD_REQUEST", message: "Indica los productos a rechazar." });
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
  if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "Pedido no encontrado." });
  if (order.status === "delivered" || order.status === "cancelled") {
    throw new TRPCError({ code: "CONFLICT", message: "Un pedido entregado o cancelado no admite rechazos." });
  }
  const items = await tx.select({ id: orderItems.id, rejectedAt: orderItems.rejectedAt }).from(orderItems)
    .where(and(eq(orderItems.orderId, orderId), inArray(orderItems.id, ids)));
  if (items.length !== ids.length) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Uno de los productos no pertenece al pedido." });
  }
  if (items.some((item) => item.rejectedAt)) {
    throw new TRPCError({ code: "CONFLICT", message: "Uno de los productos ya estaba rechazado." });
  }
  await tx.update(orderItems)
    .set({ rejectedAt: new Date(), rejectionReason: reason.trim().slice(0, 500) || "Rechazado por el comercio" })
    .where(and(eq(orderItems.orderId, orderId), inArray(orderItems.id, ids)));

  const summary = await recalculateOrderFinancialsInTx(tx, orderId, opts);

  // Comercios cuya parte quedó completamente rechazada pasan a estado "rejected".
  const allItems = await tx.select({ commerceId: orderItems.commerceId, rejectedAt: orderItems.rejectedAt })
    .from(orderItems).where(eq(orderItems.orderId, orderId));
  const statusByCommerce = new Map<number, boolean>();
  for (const item of allItems) {
    statusByCommerce.set(item.commerceId, (statusByCommerce.get(item.commerceId) ?? false) || !item.rejectedAt);
  }
  for (const [commerceId, hasAccepted] of statusByCommerce) {
    if (hasAccepted) continue;
    await tx.update(orderCommerceStatus)
      .set({ status: "rejected", updatedAt: new Date() })
      .where(and(eq(orderCommerceStatus.orderId, orderId), eq(orderCommerceStatus.commerceId, commerceId)));
  }
  return summary;
}

/** Marca ítems como rechazados (permanecen en el historial) y recalcula la parte financiera del pedido. */
export async function rejectOrderItems(orderId: number, itemIds: number[], reason: string, opts: { actorId?: number } = {}): Promise<RejectionSummary> {
  return getDb().transaction((tx) => rejectOrderItemsInTx(tx, orderId, itemIds, reason, opts));
}

/** Helper para crear el snapshot de tasas en la creación del pedido. */
export function frozenCommissionCents(subtotalCents: number, ratePercent: string): number {
  return percentOfCents(subtotalCents, ratePercent);
}
