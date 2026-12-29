import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, publicQuery, merchantQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { commerces, products, orderItems, orderCommerceStatus, orderCommerceFinancials, orderStatusHistory, orders, commissionEntries } from "@db/schema";
import { eq, and, ilike, isNull, inArray } from "drizzle-orm";
import { moneyToCents } from "@contracts/money";
import { emit, emitInTx } from "./outbox";
import { registerDeviceTokenFor } from "./lib/device-tokens";
import { markOrderCommerceReady } from "./order-readiness";
import { rejectOrderItemsInTx } from "./financials";
import { readCommissionBalance } from "./queries/commission-balance";

const publicCommerce = {
  id: commerces.id,
  name: commerces.name,
  description: commerces.description,
  logo: commerces.logo,
  coverImage: commerces.coverImage,
  categoryId: commerces.categoryId,
  address: commerces.address,
  phone: commerces.phone,
  minOrder: commerces.minOrder,
  deliveryTime: commerces.deliveryTime,
  rating: commerces.rating,
  status: commerces.status,
  isOpen: commerces.isOpen,
  openHours: commerces.openHours,
  lat: commerces.lat,
  lng: commerces.lng,
};

export const commerceRouter = createRouter({
  list: publicQuery.query(async () => {
    const db = getDb();
    return db.select(publicCommerce).from(commerces).where(eq(commerces.status, "active"));
  }),

  // Returns the commerce owned by the currently authenticated merchant
  me: merchantQuery.query(async ({ ctx }) => {
    const db = getDb();
    const rows = await db.select().from(commerces).where(eq(commerces.merchantUserId, ctx.merchant.id));
    return rows[0] || null;
  }),

  getById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input, ctx }) => {
      const db = getDb();
      const own = ctx.merchant
        ? and(eq(commerces.id, input.id), eq(commerces.merchantUserId, ctx.merchant.id))
        : undefined;
      const privileged = ctx.admin || own
        ? (await db.select().from(commerces).where(ctx.admin ? eq(commerces.id, input.id) : own))[0]
        : undefined;
      const shop = privileged ?? (await db.select(publicCommerce).from(commerces)
        .where(and(eq(commerces.id, input.id), eq(commerces.status, "active"))))[0];
      if (!shop) return null;
      const prods = await db.select().from(products).where(privileged
        ? and(eq(products.commerceId, input.id), isNull(products.archivedAt))
        : and(eq(products.commerceId, input.id), eq(products.isAvailable, "yes"), isNull(products.archivedAt)));
      return { ...shop, products: prods };
    }),

  getByCategory: publicQuery
    .input(z.object({ categoryId: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db.select(publicCommerce).from(commerces).where(
        and(eq(commerces.categoryId, input.categoryId), eq(commerces.status, "active"))
      );
    }),

  search: publicQuery
    .input(z.object({ query: z.string().trim().min(1).max(100) }))
    .query(async ({ input }) => {
      const db = getDb();
      const pattern = `%${input.query.replace(/[\\%_]/g, "\\$&")}%`;
      return db.select(publicCommerce).from(commerces).where(
        and(ilike(commerces.name, pattern), eq(commerces.status, "active"))
      ).limit(60);
    }),

  update: merchantQuery
    .input(
      z.object({
        id: z.number(),
        name: z.string().optional(),
        description: z.string().optional(),
        address: z.string().optional(),
        phone: z.string().optional(),
        email: z.string().optional(),
        logo: z.string().optional(),
        coverImage: z.string().optional(),
        minOrder: z.string().optional(),
        deliveryTime: z.string().optional(),
        isOpen: z.enum(["open", "closed"]).optional(),
        openHours: z.string().optional(),
        lat: z.string().optional(),
        lng: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const { id, ...data } = input;

      // Verificación estricta de propiedad anti-IDOR
      const existing = await db.select().from(commerces).where(eq(commerces.id, id));
      if (!existing[0] || existing[0].merchantUserId !== ctx.merchant.id) {
        throw new TRPCError({ code: "FORBIDDEN", message: "No tienes autorización para modificar este comercio" });
      }

      const updateData: Record<string, any> = {};
      for (const [key, val] of Object.entries(data)) {
        if (val !== undefined) updateData[key] = val;
      }
      if (Object.keys(updateData).length > 0) {
        await db.update(commerces).set(updateData).where(eq(commerces.id, id));
      }
      const result = await db.select().from(commerces).where(eq(commerces.id, id));
      emit("admin:dashboard", { type: "dashboard_update" });
      return result[0];
    }),

  toggleStatus: merchantQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const commerce = await db.select().from(commerces).where(eq(commerces.id, input.id));
      if (commerce.length === 0) return null;

      // Verificación estricta de propiedad anti-IDOR
      if (commerce[0].merchantUserId !== ctx.merchant.id) {
        throw new TRPCError({ code: "FORBIDDEN", message: "No tienes autorización para alterar el estado de este comercio" });
      }

      const newStatus = commerce[0].isOpen === "open" ? "closed" : "open";
      await db.update(commerces).set({ isOpen: newStatus }).where(eq(commerces.id, input.id));
      emit("admin:dashboard", { type: "dashboard_update" });
      return { ...commerce[0], isOpen: newStatus };
    }),

  commissionBalance: merchantQuery
    .input(z.object({ id: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      const [commerce] = await getDb().select({ id: commerces.id }).from(commerces)
        .where(and(eq(commerces.id, input.id), eq(commerces.merchantUserId, ctx.merchant.id)));
      if (!commerce) throw new TRPCError({ code: "FORBIDDEN", message: "No puedes consultar ese comercio" });
      return readCommissionBalance("commerce", input.id);
    }),

  getStats: merchantQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input, ctx }) => {
      const db = getDb();
      const [commerce] = await db.select().from(commerces)
        .where(and(eq(commerces.id, input.id), eq(commerces.merchantUserId, ctx.merchant.id)));
      if (!commerce) throw new TRPCError({ code: "FORBIDDEN", message: "No puedes consultar ese comercio" });

      const prods = await db.select().from(products)
        .where(and(eq(products.commerceId, input.id), isNull(products.archivedAt)));

      // Estadísticas históricas: snapshot congelado por pedido (order_commerce_financials),
      // nunca la tasa de comisión vigente. Solo pedidos entregados.
      const snapshotRows = await db.select({
        orderId: orderCommerceFinancials.orderId,
        acceptedCents: orderCommerceFinancials.acceptedCents,
        commissionCents: orderCommerceFinancials.commissionCents,
        createdAt: orders.createdAt,
      }).from(orderCommerceFinancials)
        .innerJoin(orders, eq(orders.id, orderCommerceFinancials.orderId))
        .where(and(eq(orderCommerceFinancials.commerceId, input.id), eq(orders.status, "delivered")));

      const dayKeys = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];
      let totalSalesCents = 0;
      let totalCommissionCents = 0;
      const dailyCents: Record<string, number> = {};
      for (const row of snapshotRows) {
        const accepted = Number(row.acceptedCents);
        totalSalesCents += accepted;
        totalCommissionCents += Number(row.commissionCents);
        const weekday = new Date(row.createdAt).getDay();
        const dayKey = dayKeys[(weekday + 6) % 7];
        dailyCents[dayKey] = (dailyCents[dayKey] ?? 0) + accepted;
      }
      const totalOrders = snapshotRows.length;

      // Productos vendidos: solo ítems aceptados (los rechazados no cuentan) de pedidos entregados.
      const soldItems = await db.select({
        productId: orderItems.productId,
        productName: orderItems.productName,
        quantity: orderItems.quantity,
        total: orderItems.total,
      }).from(orderItems)
        .innerJoin(orders, eq(orders.id, orderItems.orderId))
        .where(and(
          eq(orderItems.commerceId, input.id),
          eq(orders.status, "delivered"),
          isNull(orderItems.rejectedAt),
        ));
      const productSales: Record<number, { name: string; qty: number; revenueCents: number }> = {};
      for (const item of soldItems) {
        if (!productSales[item.productId]) productSales[item.productId] = { name: item.productName, qty: 0, revenueCents: 0 };
        productSales[item.productId].qty += Number(item.quantity);
        productSales[item.productId].revenueCents += moneyToCents(item.total);
      }
      const topProducts = Object.entries(productSales)
        .map(([productId, value]) => ({
          productId: Number(productId),
          name: value.name,
          sales: Number(value.qty.toFixed(3)),
          revenue: (value.revenueCents / 100).toFixed(2),
        }))
        .sort((a, b) => parseFloat(b.revenue) - parseFloat(a.revenue))
        .slice(0, 10);

      const dailySales = dayKeys.map((day) => ({
        day: day.charAt(0).toUpperCase() + day.slice(1),
        sales: Math.round((dailyCents[day] ?? 0) / 100),
      }));

      // Estado de liquidación (proyección commission_entries) para mostrar pendiente vs. liquidado.
      const entries = await db.select({
        amount: commissionEntries.amount,
        direction: commissionEntries.direction,
        settled: commissionEntries.settled,
      }).from(commissionEntries)
        .where(and(eq(commissionEntries.partyType, "commerce"), eq(commissionEntries.partyId, input.id)));
      let settledCents = 0;
      let pendingCents = 0;
      for (const entry of entries) {
        const cents = moneyToCents(entry.amount);
        if (entry.settled) settledCents += cents;
        else pendingCents += cents;
      }

      const totalSales = totalSalesCents / 100;
      const avgTicket = totalOrders > 0 ? totalSales / totalOrders : 0;
      return {
        totalProducts: prods.length,
        featuredProducts: prods.filter((p) => p.isFeatured === "yes").length,
        totalSales: Number(totalSales.toFixed(2)),
        totalOrders,
        avgTicket: Number(avgTicket.toFixed(2)),
        totalCommission: Number((totalCommissionCents / 100).toFixed(2)),
        netSales: Number(((totalSalesCents - totalCommissionCents) / 100).toFixed(2)),
        pendingSettlement: Number((pendingCents / 100).toFixed(2)),
        settledSettlement: Number((settledCents / 100).toFixed(2)),
        topProducts,
        dailySales,
      };
    }),

  // Fase 3: aceptación o rechazo independiente de la parte de un comercio en el pedido.
  respondToOrder: merchantQuery
    .input(z.object({
      orderId: z.number().int().positive(),
      commerceId: z.number().int().positive().optional(),
      decision: z.enum(["accept", "reject"]),
      reason: z.string().trim().max(500).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const outcome = await db.transaction(async (tx) => {
        const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update");
        if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "Pedido no encontrado." });
        if (order.status === "pending_payment" || order.status === "payment_rejected") {
          throw new TRPCError({ code: "CONFLICT", message: "El pedido aún no tiene el pago aprobado." });
        }
        if (order.status === "delivered" || order.status === "cancelled") {
          throw new TRPCError({ code: "CONFLICT", message: "El pedido ya está cerrado." });
        }
        if (order.status !== "received" && order.status !== "accepted") {
          throw new TRPCError({ code: "CONFLICT", message: "El pedido ya no está esperando respuesta del comercio." });
        }
        const ownedShops = await tx.selectDistinct({ commerceId: orderItems.commerceId }).from(orderItems)
          .innerJoin(commerces, eq(commerces.id, orderItems.commerceId))
          .where(and(eq(orderItems.orderId, input.orderId), eq(commerces.merchantUserId, ctx.merchant.id)));
        const ownedIds = ownedShops.map((row) => row.commerceId);
        if (ownedIds.length === 0) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Este pedido no incluye productos de tu comercio." });
        }
        let commerceId = input.commerceId;
        if (commerceId === undefined) {
          if (ownedIds.length > 1) throw new TRPCError({ code: "BAD_REQUEST", message: "Indica el comercio que responde." });
          commerceId = ownedIds[0];
        } else if (!ownedIds.includes(commerceId)) {
          throw new TRPCError({ code: "FORBIDDEN", message: "El comercio no pertenece a tu cuenta en este pedido." });
        }
        const [shopRow] = await tx.select().from(orderCommerceStatus)
          .where(and(eq(orderCommerceStatus.orderId, input.orderId), eq(orderCommerceStatus.commerceId, commerceId)))
          .for("update");
        if (!shopRow) throw new TRPCError({ code: "NOT_FOUND", message: "El comercio no tiene estado en este pedido." });

        if (input.decision === "accept") {
          if (shopRow.status !== "pending" && shopRow.status !== "accepted") {
            throw new TRPCError({ code: "CONFLICT", message: "Tu parte del pedido ya no está pendiente de aceptación." });
          }
          if (shopRow.status === "pending") {
            await tx.update(orderCommerceStatus).set({ status: "accepted", updatedAt: new Date() }).where(eq(orderCommerceStatus.id, shopRow.id));
          }
          const rows = await tx.select({ status: orderCommerceStatus.status }).from(orderCommerceStatus)
            .where(eq(orderCommerceStatus.orderId, input.orderId));
          const remaining = rows.filter((row) => row.status !== "rejected");
          const allAccepted = remaining.length > 0 && remaining.every((row) =>
            ["accepted", "preparing", "ready_for_pickup", "picked_up"].includes(row.status));
          let orderAccepted = false;
          if (allAccepted && order.status === "received") {
            await tx.update(orders).set({ status: "accepted", updatedAt: new Date() }).where(eq(orders.id, input.orderId));
            await tx.insert(orderStatusHistory).values({
              orderId: input.orderId, status: "accepted", notes: "Todos los comercios restantes aceptaron el pedido",
            });
            orderAccepted = true;
          }
          const acceptKey = `order:${input.orderId}:commerce:${commerceId}:accept`;
          await emitInTx(tx, `order:${input.orderId}`, orderAccepted
            ? { type: "status_update", status: "accepted", orderId: input.orderId, commerceId }
            : { type: "commerce_accepted", orderId: input.orderId, commerceId, allAccepted }, { idempotencyKey: `${acceptKey}:order` });
          await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `${acceptKey}:dashboard` });
          return { decision: "accept" as const, commerceId, allAccepted, orderAccepted };
        }

        if (shopRow.status === "rejected") {
          throw new TRPCError({ code: "CONFLICT", message: "Ya rechazaste tu parte de este pedido." });
        }
        const items = await tx.select({ id: orderItems.id, rejectedAt: orderItems.rejectedAt }).from(orderItems)
          .where(and(eq(orderItems.orderId, input.orderId), eq(orderItems.commerceId, commerceId)));
        const pendingIds = items.filter((item) => !item.rejectedAt).map((item) => item.id);
        if (pendingIds.length === 0) throw new TRPCError({ code: "CONFLICT", message: "Ya rechazaste tu parte de este pedido." });
        const reason = input.reason?.trim() || "Rechazado por el comercio";
        const summary = await rejectOrderItemsInTx(tx, input.orderId, pendingIds, reason, { actorId: ctx.merchant.id });
        const rejectKey = `order:${input.orderId}:commerce:${commerceId}:reject`;
        await emitInTx(tx, `order:${input.orderId}`, {
          type: "commerce_rejected", orderId: input.orderId, commerceId, allRejected: summary.allRejected,
          definitiveTotal: summary.definitiveTotal, status: summary.cancelled ? "cancelled" : undefined,
        }, { idempotencyKey: `${rejectKey}:order` });
        if (summary.refundCents > 0) {
          await emitInTx(tx, `order:${input.orderId}`, {
            type: "refund_registered", orderId: input.orderId, refundCents: summary.refundCents,
          }, { idempotencyKey: `${rejectKey}:refund` });
          await emitInTx(tx, "admin:alerts", {
            type: "refund_registered", orderId: input.orderId, refundCents: summary.refundCents,
            message: `Devolución de $${(summary.refundCents / 100).toFixed(2)} pendiente para el pedido #${input.orderId}.`,
          }, { idempotencyKey: `${rejectKey}:admin:refund` });
        }
        await emitInTx(tx, "admin:alerts", {
          type: summary.cancelled ? "order_cancelled" : "commerce_rejected", orderId: input.orderId,
          message: summary.cancelled
            ? `El pedido #${input.orderId} fue cancelado: todos los comercios rechazaron su parte.`
            : `El comercio #${commerceId} rechazó su parte del pedido #${input.orderId}. Nuevo total: $${summary.definitiveTotal}.`,
        }, { idempotencyKey: `${rejectKey}:admin` });
        const otherShops = await tx.selectDistinct({ commerceId: orderItems.commerceId }).from(orderItems)
          .where(and(eq(orderItems.orderId, input.orderId), isNull(orderItems.rejectedAt)));
        for (const shop of otherShops) {
          if (shop.commerceId === commerceId) continue;
          await emitInTx(tx, `commerce:${shop.commerceId}`, { type: "order_updated", orderId: input.orderId, definitiveTotal: summary.definitiveTotal }, { idempotencyKey: `${rejectKey}:commerce:${shop.commerceId}` });
        }
        await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `${rejectKey}:dashboard` });
        return { decision: "reject" as const, commerceId, summary };
      });

      if (outcome.decision === "accept") {
        return { success: true, commerceId: outcome.commerceId, allAccepted: outcome.allAccepted, orderAccepted: outcome.orderAccepted };
      }
      return {
        success: true,
        commerceId: outcome.commerceId,
        allRejected: outcome.summary.allRejected,
        cancelled: outcome.summary.cancelled,
        definitiveTotal: outcome.summary.definitiveTotal,
        subtotal: outcome.summary.subtotal,
        refundCents: outcome.summary.refundCents,
      };
    }),

  // Fase 3: rechazo de productos individuales del propio comercio (el resto del pedido sigue).
  rejectItems: merchantQuery
    .input(z.object({
      orderId: z.number().int().positive(),
      itemIds: z.array(z.number().int().positive()).min(1).max(200),
      reason: z.string().trim().min(3, "Indica el motivo del rechazo.").max(500),
    }))
    .mutation(async ({ input, ctx }) => {
      const ids = [...new Set(input.itemIds)];
      const summary = await getDb().transaction(async (tx) => {
        const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update");
        if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "Pedido no encontrado." });
        if (order.status === "pending_payment" || order.status === "payment_rejected") {
          throw new TRPCError({ code: "CONFLICT", message: "El pedido aún no tiene el pago aprobado." });
        }
        if (order.status === "delivered" || order.status === "cancelled") {
          throw new TRPCError({ code: "CONFLICT", message: "El pedido ya está cerrado." });
        }
        const items = await tx.select({ id: orderItems.id, commerceId: orderItems.commerceId }).from(orderItems)
          .where(and(eq(orderItems.orderId, input.orderId), inArray(orderItems.id, ids)));
        if (items.length !== ids.length) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Uno de los productos no pertenece al pedido." });
        }
        const commerceIds = [...new Set(items.map((item) => item.commerceId))];
        const owned = await tx.select({ id: commerces.id }).from(commerces)
          .where(and(inArray(commerces.id, commerceIds), eq(commerces.merchantUserId, ctx.merchant.id)));
        const ownedSet = new Set(owned.map((row) => row.id));
        if (!items.every((item) => ownedSet.has(item.commerceId))) {
          throw new TRPCError({ code: "FORBIDDEN", message: "Solo puedes rechazar productos de tu comercio." });
        }
        const rejection = await rejectOrderItemsInTx(tx, input.orderId, ids, input.reason, { actorId: ctx.merchant.id });
        const itemsKey = `order:${input.orderId}:reject_items:${[...ids].sort((a, b) => a - b).join(",")}`;
        await emitInTx(tx, `order:${input.orderId}`, {
          type: rejection.cancelled ? "order_cancelled" : "total_modified", orderId: input.orderId,
          status: rejection.cancelled ? "cancelled" : undefined, definitiveTotal: rejection.definitiveTotal,
          refundCents: rejection.refundCents,
        }, { idempotencyKey: `${itemsKey}:order` });
        if (rejection.refundCents > 0) {
          await emitInTx(tx, `order:${input.orderId}`, {
            type: "refund_registered", orderId: input.orderId, refundCents: rejection.refundCents,
          }, { idempotencyKey: `${itemsKey}:refund` });
          await emitInTx(tx, "admin:alerts", {
            type: "refund_registered", orderId: input.orderId, refundCents: rejection.refundCents,
            message: `Devolución de $${(rejection.refundCents / 100).toFixed(2)} pendiente para el pedido #${input.orderId}.`,
          }, { idempotencyKey: `${itemsKey}:admin:refund` });
        }
        await emitInTx(tx, "admin:alerts", {
          type: rejection.cancelled ? "order_cancelled" : "commerce_rejected", orderId: input.orderId,
          message: rejection.cancelled
            ? `El pedido #${input.orderId} fue cancelado: todos los productos fueron rechazados.`
            : `Se rechazaron productos del pedido #${input.orderId}. Nuevo total: $${rejection.definitiveTotal}.`,
        }, { idempotencyKey: `${itemsKey}:admin` });
        // Participantes afectados: los demás comercios del pedido se enteran del cambio de total.
        const remainingShops = await tx.selectDistinct({ commerceId: orderItems.commerceId }).from(orderItems)
          .where(and(eq(orderItems.orderId, input.orderId), isNull(orderItems.rejectedAt)));
        for (const shop of remainingShops) {
          await emitInTx(tx, `commerce:${shop.commerceId}`, { type: "order_updated", orderId: input.orderId, definitiveTotal: rejection.definitiveTotal }, { idempotencyKey: `${itemsKey}:commerce:${shop.commerceId}` });
        }
        await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `${itemsKey}:dashboard` });
        return rejection;
      });
      return { success: true, ...summary };
    }),

  markReady: markOrderCommerceReady,

  registerDeviceToken: merchantQuery
    .input(z.object({ token: z.string().min(1).max(4096), platform: z.string().max(20).optional() }))
    .mutation(async ({ input, ctx }) => {
      if (!ctx.merchant?.id) return { success: false };
      await registerDeviceTokenFor("merchant", ctx.merchant.id, input.token, input.platform);
      return { success: true };
    }),
});
