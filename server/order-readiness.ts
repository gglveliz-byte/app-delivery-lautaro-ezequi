import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { commerces, drivers, orderCommerceStatus, orderItems, orders, orderStatusHistory } from "@db/schema";
import { emit } from "./events";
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
      if (shop.status !== "preparing" && shop.status !== "ready_for_pickup") {
        throw new TRPCError({ code: "CONFLICT", message: "El comercio no está en preparación." });
      }

      if (shop.status === "preparing") {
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

      return { allReady, becameReady, shopChanged: shop.status === "preparing", driverId: order.driverId };
    });

    if (result.shopChanged) {
      emit(`commerce:${commerceId}`, { type: "commerce_ready", orderId });
      emit(`order:${orderId}`, { type: "commerce_ready", commerceId });
      emit("admin:dashboard", { type: "dashboard_update" });
    }
    if (result.becameReady) {
      if (result.driverId !== null) {
        emit(`driver:${result.driverId}`, { type: "order_assigned", orderId });
      } else {
        const onlineDrivers = await db.select({ id: drivers.id }).from(drivers).where(eq(drivers.status, "online"));
        onlineDrivers.forEach(({ id }) => emit(`driver:${id}`, { type: "new_available", orderId }));
      }
      emit(`order:${orderId}`, { type: "status_update", status: "ready_for_pickup", driverId: result.driverId });
    }
    return { allReady: result.allReady };
  });
