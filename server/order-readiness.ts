import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { commerces, drivers, orderCommerceStatus, orderItems, orders, orderStatusHistory } from "@db/schema";
import { emitInTx } from "./outbox";
import { merchantQuery } from "./middleware";
import { getDb } from "./queries/connection";

// The two historical tRPC paths use the same transition. Lock the parent order
// before changing a shop's row so the second shop sees the first one's result.
export const markOrderCommerceReady = merchantQuery
  .input(z.object({ orderId: z.number(), commerceId: z.number() }))
  .mutation(async ({ input, ctx }) => {
    const { orderId, commerceId } = input;
    const db = getDb();
    const result = await db.transaction(async (tx) => {
      const [order] = await tx.select({ status: orders.status, driverId: orders.driverId })
        .from(orders).where(eq(orders.id, orderId)).for("update");
      if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "Pedido no encontrado." });

      const shops = await tx.selectDistinct({
        commerceId: orderItems.commerceId,
        merchantUserId: commerces.merchantUserId,
        status: orderCommerceStatus.status,
      })
        .from(orderItems).innerJoin(commerces, eq(commerces.id, orderItems.commerceId))
        .leftJoin(orderCommerceStatus, and(
          eq(orderCommerceStatus.orderId, orderItems.orderId),
          eq(orderCommerceStatus.commerceId, orderItems.commerceId),
        ))
        .where(eq(orderItems.orderId, orderId));
      const shop = shops.find((row) => row.commerceId === commerceId && row.merchantUserId === ctx.merchant.id);
      if (!shop) throw new TRPCError({ code: "FORBIDDEN", message: "Este comercio no pertenece a tu cuenta o al pedido." });
      if (!["received", "accepted", "preparing", "driver_assigned", "ready_for_pickup"].includes(order.status)) {
        throw new TRPCError({ code: "CONFLICT", message: "El pedido no está en preparación." });
      }
      // "pending" y "accepted" se aceptan para no romper el flujo existente que marca listo directamente.
      const shopStatus = shop.status ?? "pending";
      if (!["pending", "accepted", "preparing", "ready_for_pickup"].includes(shopStatus)) {
        throw new TRPCError({ code: "CONFLICT", message: "El comercio no está en preparación." });
      }

      const shopChanged = shopStatus !== "ready_for_pickup";
      if (shopChanged) {
        await tx.update(orderCommerceStatus).set({ status: "ready_for_pickup", updatedAt: new Date() })
          .where(and(eq(orderCommerceStatus.orderId, orderId), eq(orderCommerceStatus.commerceId, commerceId)));
      }
      const allReady = shops.length > 0 && shops.every(
        (row) => row.commerceId === commerceId || row.status === "ready_for_pickup" || row.status === "picked_up",
      );
      const becameReady = allReady && order.status !== "ready_for_pickup";
      if (becameReady) {
        await tx.update(orders).set({ status: "ready_for_pickup", updatedAt: new Date() }).where(eq(orders.id, orderId));
        await tx.insert(orderStatusHistory).values({ orderId, status: "ready_for_pickup", notes: "Todos los comercios listos para retirar" });
      }

      // Eventos en el outbox, dentro de la misma transacción del cambio de estado.
      if (shopChanged) {
        const readyKey = `order:${orderId}:commerce_ready:${commerceId}`;
        await emitInTx(tx, `commerce:${commerceId}`, { type: "commerce_ready", orderId }, { idempotencyKey: `${readyKey}:commerce` });
        await emitInTx(tx, `order:${orderId}`, { type: "commerce_ready", commerceId }, { idempotencyKey: `${readyKey}:order` });
        await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `${readyKey}:dashboard` });
      }
      if (becameReady) {
        const readyKey = `order:${orderId}:ready_for_pickup:${commerceId}`;
        if (order.driverId !== null) {
          await emitInTx(tx, `driver:${order.driverId}`, { type: "order_assigned", orderId }, { idempotencyKey: `${readyKey}:driver:${order.driverId}` });
        } else {
          const onlineDrivers = await tx.select({ id: drivers.id }).from(drivers)
            .where(and(eq(drivers.status, "online"), eq(drivers.active, true)));
          for (const driver of onlineDrivers) {
            await emitInTx(tx, `driver:${driver.id}`, { type: "new_available", orderId }, { idempotencyKey: `${readyKey}:available:${driver.id}` });
          }
        }
        await emitInTx(tx, `order:${orderId}`, { type: "status_update", status: "ready_for_pickup", driverId: order.driverId }, { idempotencyKey: `${readyKey}:order` });
      }

      return { allReady, becameReady, shopChanged, driverId: order.driverId };
    });

    return { allReady: result.allReady };
  });
