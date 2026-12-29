/**
 * ==============================================================================
 * ENRUTADOR DE PEDIDOS - PANEL ADMINISTRATIVO (ADMIN ORDERS ROUTER)
 * ==============================================================================
 * Maneja la gestión completa de pedidos para el administrador:
 * - Listado enriquecido con desglose contable dinámico multi-comercio
 * - Detalle exhaustivo de pedido (ítems, cliente, repartidor, comercios)
 * - Actualización de estado con soporte para "payment_rejected", liquidación
 *   automática de ganancias de repartidor al entregar y liberación de repartidores
 * - Asignación y reasignación forzosa segura de repartidores con emisión SSE
 * ==============================================================================
 */

import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { moneyToCents, percentOfCents } from "@contracts/money";
import { and, eq, desc, inArray, sql } from "drizzle-orm";
import { getDb } from "../queries/connection";
import {
  orders,
  orderItems,
  customers,
  drivers,
  commerces,
  orderStatusHistory,
  orderCommerceStatus,
  driverEarnings,
} from "@db/schema";
import { adminQuery } from "../middleware";
import { emit } from "../outbox";

export const adminOrdersProcedures = {
  // Listado enriquecido de pedidos (las liquidaciones se gestionan en Comisiones)
  orders: adminQuery.query(async () => {
    const db = getDb();
    const allOrders = await db.select().from(orders).orderBy(desc(orders.createdAt));

    const enrichedOrders = [];
    for (const order of allOrders) {
      const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      
      let customerName = "";
      let customerPhone = order.customerPhone || "";
      if (order.customerId) {
        const cust = await db.select().from(customers).where(eq(customers.id, order.customerId));
        if (cust.length > 0) {
          customerName = `${cust[0].firstName} ${cust[0].lastName}`.trim();
          if (!customerPhone) customerPhone = cust[0].phone;
        }
      }

      let driverName = "";
      if (order.driverId) {
        const [driver] = await db.select({ name: drivers.name })
          .from(drivers).where(eq(drivers.id, order.driverId));
        driverName = driver?.name ?? "";
      }

      const commerceIds = [...new Set(items.map((item) => item.commerceId))];
      const commerceNames = commerceIds.length
        ? await db.select({ name: commerces.name }).from(commerces).where(inArray(commerces.id, commerceIds))
        : [];

      enrichedOrders.push({
        ...order,
        items,
        customerName,
        customerPhone,
        driverName,
        commerceName: commerceNames.map((commerce) => commerce.name).join(", "),
      });
    }

    return enrichedOrders;
  }),

  // Detalle profundo de pedido para inspección del administrador
  orderDetail: adminQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const order = await db.select().from(orders).where(eq(orders.id, input.id));
      if (order.length === 0) return null;

      const items = await db.select().from(orderItems).where(eq(orderItems.orderId, input.id));
      let customer = null;
      if (order[0].customerId) {
        const cust = await db.select().from(customers).where(eq(customers.id, order[0].customerId));
        if (cust.length > 0) customer = cust[0];
      }
      let driver = null;
      if (order[0].driverId) {
        const drv = await db.select().from(drivers).where(eq(drivers.id, order[0].driverId));
        if (drv.length > 0) {
          const { passwordHash: _, fcmToken: __, ...safeDriver } = drv[0];
          driver = safeDriver;
        }
      }

      const commerceIds = [...new Set(items.map((i) => i.commerceId))];
      const coms =
        commerceIds.length > 0
          ? await db
              .select()
              .from(commerces)
              .where(inArray(commerces.id, commerceIds))
          : [];

      return { ...order[0], items, customer, driver, commerces: coms };
    }),

  // Actualización integral de estado de pedido con contabilidad y sincronización
  updateOrderStatus: adminQuery
    .input(
      z.object({
        id: z.number(),
        status: z.enum([
          "pending_payment",
          "payment_rejected",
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
    .mutation(async ({ input }) => {
      const db = getDb();

      const result = await db.transaction(async (tx) => {
        const existingOrder = await tx.select().from(orders).where(eq(orders.id, input.id)).for("update");
        if (!existingOrder[0]) throw new Error("Pedido no encontrado");
        if (existingOrder[0].transferRecipient === "driver" &&
          (input.status === "pending_payment" || input.status === "payment_rejected")) {
          throw new Error("La transferencia directa al repartidor no requiere aprobación.");
        }

        const updateData: Partial<typeof orders.$inferInsert> = {
          status: input.status,
          updatedAt: new Date(),
        };
        if (input.driverId !== undefined) {
          updateData.driverId = input.driverId;
          if (!existingOrder[0].driverRateSnapshot) {
            const [assignedDriver] = await tx.select({ rate: drivers.commissionRate }).from(drivers).where(eq(drivers.id, input.driverId));
            updateData.driverRateSnapshot = assignedDriver?.rate ?? "75.00";
          }
        }

        // Sincronizar estados de comercio
        if (["preparing", "ready_for_pickup", "picked_up"].includes(input.status)) {
          await tx
            .update(orderCommerceStatus)
            .set({ status: input.status as any, updatedAt: new Date() })
            .where(eq(orderCommerceStatus.orderId, input.id));
        }

        // Historial de auditoría de estados
        await tx.insert(orderStatusHistory).values({
          orderId: input.id,
          status: input.status,
          notes: input.notes || `Estado actualizado a ${input.status} por el administrador`,
        });

        // Al asignar repartidor marcar como ocupado
        if (input.driverId) {
          await tx.update(drivers).set({ status: "busy" }).where(eq(drivers.id, input.driverId));
        }

        // Si se entrega el pedido, liberar al repartidor y calcular ganancias oficiales
        const targetDriverId = input.driverId || existingOrder[0].driverId;
        if (input.status === "delivered" && targetDriverId) {
          await tx.update(drivers).set({ status: "online" }).where(eq(drivers.id, targetDriverId));

          // Verificar si ya existe registro en driverEarnings
          const existingEarnings = await tx
            .select()
            .from(driverEarnings)
            .where(and(eq(driverEarnings.orderId, input.id), eq(driverEarnings.type, "delivery_fee")));

          if (existingEarnings.length === 0) {
            const drv = await tx.select().from(drivers).where(eq(drivers.id, targetDriverId));
            const frozenRate = existingOrder[0].driverRateSnapshot ?? drv[0]?.commissionRate ?? "75.00";
            if (!updateData.driverRateSnapshot) updateData.driverRateSnapshot = frozenRate;
            const driverShareCents = percentOfCents(
              moneyToCents(existingOrder[0].deliveryFee || "0"),
              frozenRate,
            );
            const earnedAmount = (driverShareCents / 100).toFixed(2);

            await tx.insert(driverEarnings).values({
              driverId: targetDriverId,
              orderId: input.id,
              amount: earnedAmount,
              date: new Date().toISOString().slice(0, 10),
            });
          }
        }

        // Si se cancela el pedido, liberar al repartidor asignado
        if (input.status === "cancelled" && targetDriverId) {
          await tx.update(drivers).set({ status: "online" }).where(eq(drivers.id, targetDriverId));
        }

        // Captura contable: la entrega debe quedar después del registro del flete.
        await tx.update(orders).set(updateData).where(eq(orders.id, input.id));
        const updated = await tx.select().from(orders).where(eq(orders.id, input.id));
        return updated[0];
      });

      // Notificaciones reactivas en tiempo real (SSE)
      if (input.status === "received") {
        const orderItemsList = await db.select().from(orderItems).where(eq(orderItems.orderId, input.id));
        const cIds = [...new Set(orderItemsList.map((i) => i.commerceId))];
        cIds.forEach((cId) => {
          emit(`commerce:${cId}`, { type: "new_order", orderId: input.id });
        });
      }

      emit(`order:${input.id}`, { type: "status_update", status: input.status, driverId: input.driverId });
      const statusShops = await db.selectDistinct({ commerceId: orderItems.commerceId }).from(orderItems)
        .where(eq(orderItems.orderId, input.id));
      if (input.status === "cancelled") {
        emit("admin:alerts", { type: "order_cancelled", orderId: input.id, message: `Pedido #${input.id} cancelado por administración.` });
        for (const shop of statusShops) {
          emit(`commerce:${shop.commerceId}`, { type: "order_cancelled", orderId: input.id });
        }
        if (result.driverId) {
          emit(`driver:${result.driverId}`, { type: "order_cancelled", orderId: input.id });
        }
      } else if (input.status === "delivered") {
        emit("admin:alerts", { type: "order_delivered", orderId: input.id, message: `Pedido #${input.id} entregado.` });
        for (const shop of statusShops) {
          emit(`commerce:${shop.commerceId}`, { type: "order_delivered", orderId: input.id });
        }
      } else if (result.driverId) {
        emit(`driver:${result.driverId}`, { type: "order_assigned", orderId: input.id });
      }
      emit("admin:dashboard", { type: "dashboard_update" });
      return result;
    }),

  // Asignación y reasignación forzosa de repartidor
  assignDriver: adminQuery
    .input(
      z.object({
        orderId: z.number(),
        driverId: z.number(),
        forceReassign: z.boolean().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();

      let previousDriverId: number | null = null;
      const result = await db.transaction(async (tx) => {
        const orderResult = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, input.orderId))
          .for("update");
        const order = orderResult[0];
        if (!order) throw new Error("Pedido no encontrado");
        if (order.status === "delivered" || order.status === "cancelled") {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Un pedido entregado o cancelado no puede reasignarse." });
        }

        // Bloquea al repartidor destino y valida que esté activo y sin otro pedido activo.
        const [targetDriver] = await tx.select({ id: drivers.id, active: drivers.active, commissionRate: drivers.commissionRate }).from(drivers)
          .where(eq(drivers.id, input.driverId)).for("update");
        if (!targetDriver) throw new TRPCError({ code: "NOT_FOUND", message: "Repartidor no encontrado." });
        if (targetDriver.active === false) {
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "El repartidor está desactivado y no puede recibir pedidos." });
        }
        const otherActive = await tx.select({ id: orders.id }).from(orders).where(and(
          eq(orders.driverId, input.driverId),
          sql`${orders.status} NOT IN ('delivered', 'cancelled')`,
          sql`${orders.id} <> ${order.id}`,
        )).limit(1);
        if (otherActive.length > 0) {
          throw new TRPCError({ code: "CONFLICT", message: "El repartidor ya tiene un pedido activo." });
        }

        if (order.driverId && order.driverId !== input.driverId) {
          if (!input.forceReassign) {
            throw new Error("El pedido ya tiene un repartidor asignado. Utilice reasignación forzosa.");
          }
          previousDriverId = order.driverId;
          // Liberar repartidor anterior
          await tx.update(drivers).set({ status: "online" }).where(eq(drivers.id, previousDriverId));
        }

        await tx
          .update(orders)
          .set({
            driverId: input.driverId,
            status: "driver_assigned",
            // La tasa del repartidor queda congelada desde la primera asignación.
            driverRateSnapshot: order.driverRateSnapshot ?? targetDriver.commissionRate ?? "75.00",
            updatedAt: new Date(),
          })
          .where(eq(orders.id, input.orderId));

        await tx.insert(orderStatusHistory).values({
          orderId: input.orderId,
          status: "driver_assigned",
          notes: previousDriverId
            ? `Reasignado por admin de repartidor #${previousDriverId} a #${input.driverId}`
            : "Repartidor asignado por admin",
        });

        await tx.update(drivers).set({ status: "busy" }).where(eq(drivers.id, input.driverId));

        const updated = await tx.select().from(orders).where(eq(orders.id, input.orderId));
        return updated[0];
      }).catch((error: unknown) => {
        const code = (error as { code?: string; cause?: { code?: string } })?.cause?.code ?? (error as { code?: string })?.code;
        if (code === "23505") {
          throw new TRPCError({ code: "CONFLICT", message: "El repartidor ya tiene un pedido activo." });
        }
        throw error;
      });

      if (previousDriverId) {
        emit(`driver:${previousDriverId}`, { type: "order_unassigned", orderId: input.orderId });
      }
      emit(`driver:${input.driverId}`, { type: "order_assigned", orderId: input.orderId });
      emit(`order:${input.orderId}`, { type: "status_update", status: "driver_assigned", driverId: input.driverId });
      const orderShops = await getDb().selectDistinct({ commerceId: orderItems.commerceId }).from(orderItems)
        .where(eq(orderItems.orderId, input.orderId));
      for (const shop of orderShops) {
        emit(`commerce:${shop.commerceId}`, { type: "order_updated", orderId: input.orderId, driverAssigned: true });
      }
      emit("admin:dashboard", { type: "dashboard_update" });
      return result;
    }),
};
