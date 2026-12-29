import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, publicQuery, customerQuery, merchantQuery, driverQuery, adminQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { orders, orderItems, orderStatusHistory, products, drivers, commerces, customers, driverEarnings, orderCommerceStatus, orderCommerceFinancials, paymentReceipts, appSettings, orderConfirmations, incidents, orderCollections } from "@db/schema";
import type { Order } from "@db/schema";
import { eq, and, desc, sql, inArray, isNull } from "drizzle-orm";
import { emitInTx } from "./outbox";
import { markOrderCommerceReady } from "./order-readiness";
import { orderForParticipants, newOrderPayment, needsLegacyTransferApproval } from "./order-payment";
import { lineTotalCents, moneyToCents, percentOfCents } from "@contracts/money";

function destinationZone(address: string): string {
  const parts = address.split(",").map((part) => part.trim()).filter(Boolean);
  const zone = parts.length > 0 ? parts[parts.length - 1] : "";
  return zone.length > 80 ? zone.slice(0, 80) : zone;
}

export const orderRouter = createRouter({
  create: customerQuery
    .input(
      z.object({
        customerId: z.number(),
        items: z.array(
          z.object({
            productId: z.number(),
            commerceId: z.number(),
            quantity: z.number().finite().positive().max(10000),
          })
        ).min(1),
        deliveryAddress: z.string().trim().min(3).max(500),
        deliveryLocation: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
        customerPhone: z.string(),
        paymentMethod: z.enum(["cash", "transfer", "transfer_advance"]),
        notes: z.string().optional(),
        // Referencia única del intento de compra (idempotencia y recuperación sin duplicados).
        clientReference: z.string().trim().min(8).max(80).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (input.customerId !== ctx.customer!.id) {
        throw new Error("No puedes crear pedidos para otro cliente");
      }
      const db = getDb();
      const clientReference = input.clientReference?.trim() || null;

      // Reintento de un intento de compra ya confirmado (p. ej. se perdió la respuesta por red):
      // se devuelve el pedido existente sin volver a validar stock ni duplicar efectos.
      if (clientReference) {
        const [existing] = await db.select().from(orders).where(eq(orders.clientReference, clientReference)).limit(1);
        if (existing) {
          if (existing.customerId !== ctx.customer!.id) {
            throw new TRPCError({ code: "CONFLICT", message: "La referencia de compra ya fue utilizada." });
          }
          return { success: true, order: orderForParticipants(existing), replayed: true };
        }
      }

      let subtotalCents = 0;
      const commerceSubtotals = new Map<number, number>();
      const itemsData: Array<{
        productId: number;
        commerceId: number;
        productName: string;
        quantity: number;
        unitPrice: string;
        total: string;
      }> = [];
      const commerceIds = [...new Set(input.items.map((i) => i.commerceId))];

      for (const item of input.items) {
        const product = await db.select().from(products).where(eq(products.id, item.productId));
        if (product.length === 0) {
          throw new Error(`Producto no encontrado: ID ${item.productId}`);
        }
        if (product[0].commerceId !== item.commerceId) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "El producto no pertenece a ese comercio." });
        }
        if (product[0].isAvailable !== "yes") {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Un producto del carrito ya no está disponible." });
        }
        const unitPrice = product[0].price;
        const lineCents = lineTotalCents(unitPrice, item.quantity);
        subtotalCents += lineCents;
        commerceSubtotals.set(item.commerceId, (commerceSubtotals.get(item.commerceId) ?? 0) + lineCents);
        itemsData.push({
          productId: item.productId,
          commerceId: item.commerceId,
          productName: product[0].name,
          quantity: item.quantity,
          unitPrice,
          total: (lineCents / 100).toFixed(2),
        });
      }

      const commissionRows = await db.select({ id: commerces.id, rate: commerces.commissionRate, status: commerces.status, isOpen: commerces.isOpen })
        .from(commerces).where(inArray(commerces.id, commerceIds));
      if (commissionRows.length !== commerceIds.length || commissionRows.some((shop) => shop.status !== "active" || shop.isOpen !== "open")) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Uno de los comercios ya no está aceptando pedidos." });
      }
      const commissionCents = commissionRows.reduce((sum, commerce) => sum +
        percentOfCents(commerceSubtotals.get(commerce.id) ?? 0, commerce.rate ?? "10"), 0);
      const [feeSetting] = await db.select({ value: appSettings.value }).from(appSettings)
        .where(eq(appSettings.key, "delivery_fee")).limit(1);
      let deliveryFeeCents = 250;
      const configuredFee = Number.parseFloat(feeSetting?.value ?? "");
      if (Number.isFinite(configuredFee) && configuredFee >= 0) {
        try { deliveryFeeCents = moneyToCents(feeSetting!.value ?? "2.50"); } catch { deliveryFeeCents = 250; }
      }
      const payment = newOrderPayment(input.paymentMethod);

      const runCreate = () => db.transaction(async (tx) => {
        const totalValue = ((subtotalCents + deliveryFeeCents) / 100).toFixed(2);
        const [newOrder] = await tx.insert(orders).values({
          customerId: input.customerId,
          ...payment,
          clientReference,
          subtotal: (subtotalCents / 100).toFixed(2),
          deliveryFee: (deliveryFeeCents / 100).toFixed(2),
          commission: (commissionCents / 100).toFixed(2),
          total: totalValue,
          originalTotal: totalValue,
          definitiveTotal: totalValue,
          deliveryAddress: input.deliveryAddress,
          deliveryLat: input.deliveryLocation?.lat.toFixed(8),
          deliveryLng: input.deliveryLocation?.lng.toFixed(8),
          customerPhone: input.customerPhone,
          notes: input.notes,
        }).returning();

        const orderId = newOrder.id;

        for (const item of itemsData) {
          await tx.insert(orderItems).values({
            orderId,
            productId: item.productId,
            commerceId: item.commerceId,
            productName: item.productName,
            quantity: item.quantity.toString(),
            unitPrice: item.unitPrice,
            total: item.total,
          });
        }

        await tx.insert(orderStatusHistory).values({
          orderId,
          status: payment.status,
          notes: "Pedido recibido",
        });

        // Cada comercio empieza en "pending" hasta responder (aceptar/rechazar) su parte.
        for (const cId of commerceIds) {
          await tx.insert(orderCommerceStatus).values({
            orderId,
            commerceId: cId,
            status: "pending",
          });
        }

        // Congela la tasa de comisión de cada comercio para este pedido: cambios futuros
        // de la configuración del comercio no alteran pedidos ya creados.
        for (const cId of commerceIds) {
          const rate = commissionRows.find((row) => row.id === cId)?.rate ?? "10.00";
          const commerceSubtotal = commerceSubtotals.get(cId) ?? 0;
          await tx.insert(orderCommerceFinancials).values({
            orderId,
            commerceId: cId,
            subtotalCents: commerceSubtotal,
            commissionRate: rate,
            acceptedCents: commerceSubtotal,
            commissionCents: percentOfCents(commerceSubtotal, rate),
          });
        }

        // Eventos de negocio en el OUTBOX dentro de la misma transacción del pedido.
        // Los comercios solo reciben el pedido cuando el pago está aprobado (o no requiere aprobación).
        if (payment.status === "received") {
          for (const cId of commerceIds) {
            await emitInTx(tx, `commerce:${cId}`, { type: "new_order", orderId }, { idempotencyKey: `order:${orderId}:new_order:commerce:${cId}` });
          }
          await emitInTx(tx, "admin:alerts", { type: "new_order", orderId, message: `Nuevo pedido #${orderId} recibido.` }, { idempotencyKey: `order:${orderId}:alert:new_order` });
        } else {
          await emitInTx(tx, "admin:alerts", { type: "pending_transfer", orderId, message: `El pedido #${orderId} espera transferencia anticipada y comprobante.` }, { idempotencyKey: `order:${orderId}:alert:pending_transfer` });
        }
        await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `order:${orderId}:admin_dashboard` });

        return newOrder;
      });

      let result: Order;
      try {
        result = await runCreate();
      } catch (error: unknown) {
        const code = (error as { code?: string; cause?: { code?: string } })?.cause?.code ?? (error as { code?: string })?.code;
        if (clientReference && code === "23505") {
          const [existing] = await db.select().from(orders).where(eq(orders.clientReference, clientReference)).limit(1);
          if (existing) {
            if (existing.customerId !== ctx.customer!.id) {
              throw new TRPCError({ code: "CONFLICT", message: "La referencia de compra ya fue utilizada." });
            }
            return { success: true, order: orderForParticipants(existing), replayed: true };
          }
        }
        throw error;
      }

      return { success: true, order: orderForParticipants(result) };
    }),

  getById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input, ctx }) => {
      if (!ctx.customer && !ctx.driver && !ctx.admin) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      const db = getDb();
      const order = await db.select().from(orders).where(eq(orders.id, input.id));
      const current = order[0];
      if (!current) return null;
      if (!(ctx.admin?.role === "admin" || current.customerId === ctx.customer?.id ||
        (ctx.driver && current.driverId === ctx.driver.id))) {
        return null;
      }
      const items = await db.select().from(orderItems).where(eq(orderItems.orderId, input.id));
      const history = await db
        .select()
        .from(orderStatusHistory)
        .where(eq(orderStatusHistory.orderId, input.id))
        .orderBy(orderStatusHistory.createdAt);

      // Get per-commerce status
      const commerceStatuses = await db
        .select()
        .from(orderCommerceStatus)
        .where(eq(orderCommerceStatus.orderId, input.id));

      let driver = null;
      if (order[0].driverId) {
        const driverResult = await db
          .select({
            id: drivers.id,
            name: drivers.name,
            phone: drivers.phone,
            currentLat: drivers.currentLat,
            currentLng: drivers.currentLng,
          })
          .from(drivers)
          .where(eq(drivers.id, order[0].driverId));
        if (driverResult.length > 0) {
          const finalStatus = current.status === "delivered" || current.status === "cancelled";
          const hidePosition = finalStatus && !ctx.admin && !ctx.driver;
          driver = hidePosition ? { ...driverResult[0], currentLat: null, currentLng: null } : driverResult[0];
        }
      }

      const commerceIds = [...new Set(items.map((i) => i.commerceId))];
      const commerceList = commerceIds.length > 0
        ? await db
            .select({ id: commerces.id, name: commerces.name, logo: commerces.logo, lat: commerces.lat, lng: commerces.lng, address: commerces.address })
            .from(commerces)
            .where(sql`${commerces.id} IN (${sql.join(commerceIds, sql`, `)})`)
        : [];

      // Attach commerce status to each commerce
      const commercesWithStatus = commerceList.map(c => ({
        ...c,
        status: commerceStatuses.find(cs => cs.commerceId === c.id)?.status || "preparing",
      }));

      const [latestReceipt] = await db.select({
        id: paymentReceipts.id,
        status: paymentReceipts.status,
        reviewNote: paymentReceipts.reviewNote,
        bankReference: paymentReceipts.bankReference,
        amountCents: paymentReceipts.amountCents,
        approvedAmountCents: paymentReceipts.approvedAmountCents,
        reviewedAt: paymentReceipts.reviewedAt,
        createdAt: paymentReceipts.createdAt,
      }).from(paymentReceipts).where(eq(paymentReceipts.orderId, input.id)).orderBy(desc(paymentReceipts.id)).limit(1);

      const [confirmation] = await db.select({
        response: orderConfirmations.response,
        comment: orderConfirmations.comment,
        incidentId: orderConfirmations.incidentId,
        createdAt: orderConfirmations.createdAt,
      }).from(orderConfirmations).where(eq(orderConfirmations.orderId, input.id)).limit(1);

      const [collectionRow] = await db.select({
        method: orderCollections.method,
        amountCents: orderCollections.amountCents,
        reference: orderCollections.reference,
        verified: orderCollections.verified,
        confirmedAt: orderCollections.confirmedAt,
      }).from(orderCollections).where(eq(orderCollections.orderId, input.id)).limit(1);

      return {
        ...orderForParticipants(current), items, history, driver, commerces: commercesWithStatus,
        commerceStatuses, paymentReview: latestReceipt ?? null, confirmation: confirmation ?? null,
        collection: collectionRow ?? null,
      };
    }),

  getByCustomer: customerQuery
    .input(z.object({ customerId: z.number() }))
    .query(async ({ input, ctx }) => {
      if (input.customerId !== ctx.customer!.id) throw new TRPCError({ code: "FORBIDDEN" });
      const rows = await getDb().select().from(orders)
        .where(eq(orders.customerId, input.customerId))
        .orderBy(desc(orders.createdAt));
      return rows.map(orderForParticipants);
    }),

  getByDriver: driverQuery
    .input(z.object({ driverId: z.number() }))
    .query(async ({ input, ctx }) => {
      if (input.driverId !== ctx.driver!.id) throw new TRPCError({ code: "FORBIDDEN" });
      const rows = await getDb().select().from(orders)
        .where(eq(orders.driverId, input.driverId))
        .orderBy(desc(orders.createdAt));
      return rows.map(orderForParticipants);
    }),

  // Fase 6: información previa a aceptar (sin exponer dirección exacta ni teléfono del cliente).
  getAvailableForDriver: driverQuery.query(async ({ ctx }) => {
    const db = getDb();
    const available = await db.select({
      id: orders.id,
      status: orders.status,
      subtotal: orders.subtotal,
      deliveryFee: orders.deliveryFee,
      total: orders.total,
      paymentMethod: orders.paymentMethod,
      transferRecipient: orders.transferRecipient,
      deliveryAddress: orders.deliveryAddress,
      createdAt: orders.createdAt,
    }).from(orders)
      .where(and(inArray(orders.status, ["ready_for_pickup"]), isNull(orders.driverId)))
      .orderBy(orders.createdAt);
    if (available.length === 0) return [];

    const ids = available.map((order) => order.id);
    const rows = await db.select({
      orderId: orderItems.orderId,
      commerceId: orderItems.commerceId,
      name: commerces.name,
      address: commerces.address,
      lat: commerces.lat,
      lng: commerces.lng,
      status: orderCommerceStatus.status,
    }).from(orderItems)
      .innerJoin(commerces, eq(commerces.id, orderItems.commerceId))
      .leftJoin(orderCommerceStatus, and(
        eq(orderCommerceStatus.orderId, orderItems.orderId),
        eq(orderCommerceStatus.commerceId, orderItems.commerceId),
      ))
      .where(and(inArray(orderItems.orderId, ids), isNull(orderItems.rejectedAt)));

    const driverRate = ctx.driver.commissionRate ?? "75.00";
    return available.map((order) => {
      const commerceMap = new Map<number, { commerceId: number; name: string; status: string; ready: boolean }>();
      for (const row of rows) {
        if (row.orderId !== order.id || commerceMap.has(row.commerceId)) continue;
        const status = row.status ?? "pending";
        commerceMap.set(row.commerceId, { commerceId: row.commerceId, name: row.name, status, ready: status === "ready_for_pickup" });
      }
      const firstRow = rows.find((row) => row.orderId === order.id);
      const commerceList = [...commerceMap.values()];
      const chargeableToDriver = order.paymentMethod === "cash" || order.transferRecipient === "driver";
      const collectCents = chargeableToDriver ? moneyToCents(order.total) : 0;
      const earningsCents = percentOfCents(moneyToCents(order.deliveryFee ?? "0"), driverRate);
      return {
        id: order.id,
        status: order.status,
        subtotal: order.subtotal,
        deliveryFee: order.deliveryFee,
        total: order.total,
        paymentMethod: order.paymentMethod,
        transferRecipient: order.transferRecipient,
        destinationZone: destinationZone(order.deliveryAddress),
        createdAt: order.createdAt,
        commerceName: commerceList.map((commerce) => commerce.name).join(", "),
        commerceCount: commerceList.length,
        commerces: commerceList,
        allReady: commerceList.every((commerce) => commerce.ready),
        lat: firstRow?.lat ?? null,
        lng: firstRow?.lng ?? null,
        estimatedEarningsCents: earningsCents,
        estimatedEarnings: (earningsCents / 100).toFixed(2),
        amountToCollectCents: collectCents,
        amountToCollect: (collectCents / 100).toFixed(2),
        isPrepaid: !chargeableToDriver,
        mustNotAdvance: true,
        commerceAddress: firstRow?.address ?? "",
        commerceLat: firstRow?.lat ?? null,
        commerceLng: firstRow?.lng ?? null,
      };
    });
  }),

  updateStatus: publicQuery
    .input(
      z.object({
        id: z.number(),
        status: z.enum([
          "pending_payment",
          "received",
          "accepted",
          "preparing",
          "ready_for_pickup",
          "driver_assigned",
          "picked_up",
          "on_the_way",
          "delivered",
          "cancelled",
        ]),
        driverId: z.number().optional(),
        notes: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!ctx.driver && !ctx.merchant) throw new TRPCError({ code: "UNAUTHORIZED" });
      const db = getDb();

      const result = await db.transaction(async (tx) => {
        const [order] = await tx.select().from(orders).where(eq(orders.id, input.id)).for("update");
        if (!order) throw new TRPCError({ code: "NOT_FOUND" });
        const driverTransition = ctx.driver && input.driverId === ctx.driver.id &&
          order.driverId === ctx.driver.id && (
            (order.status === "picked_up" && input.status === "on_the_way") ||
            (order.status === "on_the_way" && input.status === "delivered")
          );
        let merchantTransition = false;
        if (ctx.merchant && !input.driverId && order.status === "received" &&
          (input.status === "preparing" || input.status === "cancelled")) {
          const [managed] = await tx.select({ commerceId: orderItems.commerceId })
            .from(orderItems).innerJoin(commerces, eq(commerces.id, orderItems.commerceId))
            .where(and(eq(orderItems.orderId, input.id), eq(commerces.merchantUserId, ctx.merchant.id))).limit(1);
          merchantTransition = !!managed;
        }
        if (!driverTransition && !merchantTransition) throw new TRPCError({ code: "FORBIDDEN" });

        const frozenDriverRate = order.driverRateSnapshot ?? ctx.driver?.commissionRate ?? "75.00";
        const updateData: Partial<Order> = {
          status: input.status,
          updatedAt: new Date(),
          ...(input.status === "delivered" && input.driverId ? { driverRateSnapshot: frozenDriverRate } : {}),
        };

        if (input.status === "delivered" && input.driverId) {
          if (order.deliveryFee) {
            const driverShareCents = percentOfCents(
              moneyToCents(order.deliveryFee),
              frozenDriverRate,
            );

            const today = new Date().toISOString().split("T")[0];
            await tx.insert(driverEarnings).values({
              driverId: input.driverId,
              orderId: input.id,
              amount: (driverShareCents / 100).toFixed(2),
              type: "delivery_fee",
              date: today,
            });
            await tx.update(drivers)
              .set({ status: "online" })
              .where(eq(drivers.id, input.driverId));
          }
        }

        await tx.update(orders).set(updateData).where(eq(orders.id, input.id));

        await tx.insert(orderStatusHistory).values({
          orderId: input.id,
          status: input.status,
          notes: input.notes || `Estado actualizado a ${input.status}`,
        });

        const updated = await tx.select().from(orders).where(eq(orders.id, input.id));
        const transitionKey = `order:${input.id}:transition:${order.status}->${input.status}`;
        await emitInTx(tx, `order:${input.id}`, { type: "status_update", status: input.status, driverId: input.driverId }, { idempotencyKey: `${transitionKey}:order` });
        if (input.status === "delivered") {
          await emitInTx(tx, "admin:alerts", { type: "order_delivered", orderId: input.id, message: `Pedido #${input.id} entregado.` }, { idempotencyKey: `${transitionKey}:admin` });
          const deliveredShops = await tx.selectDistinct({ commerceId: orderItems.commerceId }).from(orderItems).where(eq(orderItems.orderId, input.id));
          for (const shop of deliveredShops) {
            await emitInTx(tx, `commerce:${shop.commerceId}`, { type: "order_delivered", orderId: input.id }, { idempotencyKey: `${transitionKey}:commerce:${shop.commerceId}` });
          }
        }
        if (input.status === "cancelled") {
          await emitInTx(tx, "admin:alerts", { type: "order_cancelled", orderId: input.id, message: `Pedido #${input.id} cancelado.` }, { idempotencyKey: `${transitionKey}:admin` });
          const cancelledShops = await tx.selectDistinct({ commerceId: orderItems.commerceId }).from(orderItems).where(eq(orderItems.orderId, input.id));
          for (const shop of cancelledShops) {
            await emitInTx(tx, `commerce:${shop.commerceId}`, { type: "order_cancelled", orderId: input.id }, { idempotencyKey: `${transitionKey}:commerce:${shop.commerceId}` });
          }
          if (order.driverId) {
            await emitInTx(tx, `driver:${order.driverId}`, { type: "order_cancelled", orderId: input.id }, { idempotencyKey: `${transitionKey}:driver` });
          }
        }
        await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `${transitionKey}:dashboard` });

        return updated[0];
      });

      return orderForParticipants(result);
    }),

  markCommerceReady: markOrderCommerceReady,

  getCommerceOrders: merchantQuery
    .input(z.object({ commerceId: z.number() }))
    .query(async ({ input, ctx }) => {
      const db = getDb();
      const [commerce] = await db.select().from(commerces)
        .where(and(eq(commerces.id, input.commerceId), eq(commerces.merchantUserId, ctx.merchant!.id)));
      if (!commerce) throw new TRPCError({ code: "FORBIDDEN" });
      const items = await db
        .select()
        .from(orderItems)
        .where(eq(orderItems.commerceId, input.commerceId))
        .orderBy(desc(orderItems.id));

      const orderIds = [...new Set(items.map(i => i.orderId))];
      const result = [];
      
      if (orderIds.length === 0) return [];
      const commissionRate = parseFloat(commerce.commissionRate || "10");

      // Get per-commerce statuses for these orders
      const commerceStatuses = await db
        .select()
        .from(orderCommerceStatus)
        .where(and(eq(orderCommerceStatus.commerceId, input.commerceId), inArray(orderCommerceStatus.orderId, orderIds)));

      for (const oid of orderIds) {
        const order = await db.select().from(orders).where(eq(orders.id, oid));
        if (order.length > 0 && !["pending_payment", "payment_rejected"].includes(order[0].status)) {
          const orderItemsForOrder = items.filter(i => i.orderId === oid);
          const commerceTotal = orderItemsForOrder.reduce((sum, i) => sum + parseFloat(i.total), 0);
          const commerceCommission = (commerceTotal * commissionRate / 100).toFixed(2);
          
          let customerName = "";
          if (order[0].customerId) {
            const cust = await db.select().from(customers).where(eq(customers.id, order[0].customerId));
            if (cust.length > 0) {
              customerName = `${cust[0].firstName} ${cust[0].lastName}`;
            }
          }
          // Find this commerce's status for this order
          const myCommerceStatus = commerceStatuses.find(cs => cs.orderId === oid && cs.commerceId === input.commerceId);
          const { deliveryLat: _lat, deliveryLng: _lng, ...merchantOrder } = order[0];
          result.push({ 
            ...merchantOrder,
            items: orderItemsForOrder, 
            customerName, 
            myCommerceStatus: myCommerceStatus?.status || (order[0].status === "received" ? "pending" : order[0].status),
            total: commerceTotal.toFixed(2),
            commerceCommission
          });
        }
      }
      return result;
    }),

  updatePaymentReceipt: customerQuery
    .input(z.object({ orderId: z.number(), receipt: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const result = await db.transaction(async (tx) => {
        const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update");
        if (!order || order.customerId !== ctx.customer!.id) throw new TRPCError({ code: "NOT_FOUND" });
        if (!needsLegacyTransferApproval(order) || order.status !== "payment_rejected") {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Este pedido no admite comprobantes." });
        }
        const updated = await tx.update(orders)
          .set({ 
            paymentReceipt: input.receipt, 
            status: "pending_payment", 
            updatedAt: new Date() 
          })
          .where(eq(orders.id, input.orderId))
          .returning();
          
        await tx.insert(orderStatusHistory).values({
          orderId: input.orderId,
          status: "pending_payment",
          notes: "Comprobante re-subido por el cliente",
        });
        const resubmitKey = `order:${input.orderId}:legacy_receipt:${Date.now()}`;
        await emitInTx(tx, `order:${input.orderId}`, { type: "status_update", status: "pending_payment" }, { idempotencyKey: `${resubmitKey}:order` });
        await emitInTx(tx, "admin:alerts", { type: "payment_receipt", orderId: input.orderId, message: `Nuevo comprobante para el pedido #${input.orderId}.` }, { idempotencyKey: `${resubmitKey}:alert` });
        await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `${resubmitKey}:dashboard` });

        return updated[0];
      });

      return orderForParticipants(result);
    }),

  // Confirmación adicional y opcional del cliente tras la entrega (T23–T25).
  // No bloquea ni modifica la entrega; un problema genera una incidencia administrativa.
  confirmDelivery: customerQuery
    .input(z.object({
      orderId: z.number().int().positive(),
      response: z.enum(["received", "problem"]),
      comment: z.string().trim().max(1000).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      try {
        return await db.transaction(async (tx) => {
          const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update");
          if (!order || order.customerId !== ctx.customer!.id) {
            throw new TRPCError({ code: "NOT_FOUND", message: "Pedido no encontrado." });
          }
          if (order.status !== "delivered") {
            throw new TRPCError({ code: "CONFLICT", message: "Solo puedes confirmar la recepción de un pedido entregado." });
          }
          const [existing] = await tx.select({ id: orderConfirmations.id }).from(orderConfirmations)
            .where(eq(orderConfirmations.orderId, order.id)).limit(1);
          if (existing) {
            throw new TRPCError({ code: "CONFLICT", message: "La recepción de este pedido ya fue registrada." });
          }

          let incidentId: number | null = null;
          const response = input.response;
          if (response === "problem") {
            const detail = input.comment?.trim() || "El cliente reportó un problema con el pedido entregado.";
            const [incident] = await tx.insert(incidents).values({
              orderId: order.id,
              reportedByType: "customer",
              reportedById: ctx.customer!.id,
              reportedByName: `${ctx.customer!.firstName} ${ctx.customer!.lastName}`.trim() || "Cliente",
              category: "order_issue",
              description: detail,
            }).returning({ id: incidents.id });
            incidentId = incident.id;
            await emitInTx(tx, "admin:alerts", {
              type: "incident", orderId: order.id,
              message: `Incidencia #${incident.id} en el pedido #${order.id}: problema reportado tras la entrega.`,
            }, { idempotencyKey: `order:${order.id}:confirmation:incident` });
          }

          await tx.insert(orderConfirmations).values({
            orderId: order.id, customerId: ctx.customer!.id, response, comment: input.comment?.trim() || null, incidentId,
          });
          await tx.insert(orderStatusHistory).values({
            orderId: order.id, status: "delivered",
            notes: response === "received"
              ? "Confirmación del cliente: recibió el pedido correctamente"
              : "Confirmación del cliente: reportó un problema tras la entrega",
          });
          await emitInTx(tx, `order:${order.id}`, { type: "delivery_confirmed", response }, { idempotencyKey: `order:${order.id}:confirmation` });
          await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `order:${order.id}:confirmation:dashboard` });
          return { success: true, response, incidentId };
        });
      } catch (error: unknown) {
        const code = (error as { code?: string; cause?: { code?: string } })?.cause?.code ?? (error as { code?: string })?.code;
        if (code === "23505") throw new TRPCError({ code: "CONFLICT", message: "La recepción de este pedido ya fue registrada." });
        throw error;
      }
    }),

  list: adminQuery.query(async () => {
    const db = getDb();
    return db.select().from(orders).orderBy(desc(orders.createdAt));
  }),
});
