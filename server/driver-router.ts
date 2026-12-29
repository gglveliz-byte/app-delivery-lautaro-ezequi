import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, publicQuery, driverQuery, adminQuery } from "./middleware";
import { getDb } from "./queries/connection";
import {
  drivers, driverEarnings, orders, orderItems, orderStatusHistory, orderCommerceStatus, orderCollections,
  financialMovements, commissionEntries, settlements, settlementItems,
} from "@db/schema";
import { eq, and, ne, inArray, desc, sql } from "drizzle-orm";
import { emit, emitInTx } from "./outbox";
import { moneyToCents, percentOfCents } from "@contracts/money";
import { orderForParticipants } from "./order-payment";
import { readCommissionBalance } from "./queries/commission-balance";
import { verifyDriverRefreshToken, clearDriverCookies, setDriverCookies } from "./driver-auth";
import { registerDeviceTokenFor, unlinkSessionDevices } from "./lib/device-tokens";

export const driverRouter = createRouter({
  list: adminQuery.query(async () => {
    const db = getDb();
    return db
      .select({
        id: drivers.id,
        name: drivers.name,
        phone: drivers.phone,
        vehicle: drivers.vehicle,
        licensePlate: drivers.licensePlate,
        status: drivers.status,
        rating: drivers.rating,
        currentLat: drivers.currentLat,
        currentLng: drivers.currentLng,
        commissionRate: drivers.commissionRate,
        active: drivers.active,
      })
      .from(drivers);
  }),

  getById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input, ctx }) => {
      if (!ctx.admin && ctx.driver?.id !== input.id) throw new TRPCError({ code: "UNAUTHORIZED" });
      const db = getDb();
      const result = await db.select().from(drivers).where(eq(drivers.id, input.id));
      if (!result[0]) return null;
      const { passwordHash: _, fcmToken: __, ...safeDriver } = result[0];
      return safeDriver;
    }),

  getProfile: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input, ctx }) => {
      if (ctx.admin?.role !== "admin" && ctx.driver?.id !== input.id) {
        throw new TRPCError({ code: "FORBIDDEN", message: "No puedes consultar ese perfil de repartidor" });
      }
      const db = getDb();
      const driver = await db.select().from(drivers).where(eq(drivers.id, input.id));
      if (driver.length === 0) return null;

      const earnings = await db.select().from(driverEarnings).where(eq(driverEarnings.driverId, input.id));
      const totalEarnings = earnings.reduce((acc, e) => acc + parseFloat(String(e.amount)), 0);

      const { passwordHash: _, fcmToken: __, ...safeDriver } = driver[0];
      return {
        ...safeDriver,
        totalEarnings: totalEarnings.toFixed(2),
      };
    }),

  updateStatus: driverQuery
    .input(
      z.object({
        id: z.number(),
        status: z.enum(["online", "busy", "offline"]),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (ctx.driver.id !== input.id) {
        throw new Error("No tienes autorización para modificar el estado de otro repartidor");
      }
      const db = getDb();
      await db.update(drivers).set({ status: input.status }).where(eq(drivers.id, input.id));
      const result = await db.select().from(drivers).where(eq(drivers.id, input.id));
      emit("admin:dashboard", { type: "dashboard_update" });
      const { passwordHash: _, fcmToken: __, ...safeDriver } = result[0];
      return safeDriver;
    }),

  updateLocation: driverQuery
    .input(
      z.object({
        id: z.number(),
        lat: z.string().trim().min(1).refine((v) => Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 90),
        lng: z.string().trim().min(1).refine((v) => Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 180),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (ctx.driver.id !== input.id) {
        throw new Error("No tienes autorización para modificar la ubicación de otro repartidor");
      }
      if (ctx.driver.status !== "online" && ctx.driver.status !== "busy") {
        throw new TRPCError({ code: "FORBIDDEN", message: "El repartidor no tiene una sesión de reparto activa." });
      }
      const db = getDb();
      const lat = Number(input.lat).toFixed(8);
      const lng = Number(input.lng).toFixed(8);
      await db
        .update(drivers)
        .set({ currentLat: lat, currentLng: lng })
        .where(eq(drivers.id, input.id));

      emit(`driver:${input.id}`, { type: "location_update", lat, lng, ts: Date.now() });

      return { success: true };
    }),

  updateProfile: driverQuery
    .input(
      z.object({
        id: z.number(),
        name: z.string().optional(),
        vehicle: z.string().optional(),
        licensePlate: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (ctx.driver.id !== input.id) {
        throw new Error("No tienes autorización para modificar el perfil de otro repartidor");
      }
      const db = getDb();
      const { id, ...data } = input;
      const updateData: any = {};
      if (data.name !== undefined) updateData.name = data.name;
      if (data.vehicle !== undefined) updateData.vehicle = data.vehicle;
      if (data.licensePlate !== undefined) updateData.licensePlate = data.licensePlate;
      if (Object.keys(updateData).length > 0) {
        await db.update(drivers).set(updateData).where(eq(drivers.id, id));
      }
      const result = await db.select().from(drivers).where(eq(drivers.id, id));
      emit("admin:dashboard", { type: "dashboard_update" });
      const { passwordHash: _, fcmToken: __, ...safeDriver } = result[0];
      return safeDriver;
    }),

  commissionBalance: driverQuery.query(async ({ ctx }) => {
    return readCommissionBalance("driver", ctx.driver.id);
  }),

  getEarnings: driverQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input, ctx }) => {
      if (ctx.driver.id !== input.id) {
        throw new Error("No tienes autorización para ver las ganancias de otro repartidor");
      }
      const db = getDb();
      return db.select().from(driverEarnings).where(eq(driverEarnings.driverId, input.id));
    }),

  // Fase 6: conceptos separados (recaudado, ganancias propias, pendiente de rendir/rendido,
  // pendientes de recibir/recibidas) y historial de liquidaciones del repartidor.
  earningsSummary: driverQuery.query(async ({ ctx }) => {
    const db = getDb();
    const driverId = ctx.driver.id;
    const [ledger] = await db.select({
      collectedCents: sql<string>`COALESCE(SUM(CASE WHEN ${financialMovements.category} = 'collection' AND ${financialMovements.partyType} = 'driver' THEN ${financialMovements.amountCents} ELSE 0 END), 0)`,
      earningsCents: sql<string>`COALESCE(SUM(CASE WHEN ${financialMovements.category} = 'driver_earning' THEN ${financialMovements.amountCents} ELSE 0 END), 0)`,
      remittanceOwedCents: sql<string>`COALESCE(SUM(CASE WHEN ${financialMovements.category} = 'remittance' THEN -${financialMovements.amountCents} ELSE 0 END), 0)`,
    }).from(financialMovements).where(and(
      eq(financialMovements.partyType, "driver"),
      eq(financialMovements.partyId, driverId),
    ));

    const entries = await db.select({
      amount: commissionEntries.amount,
      direction: commissionEntries.direction,
      settled: commissionEntries.settled,
    }).from(commissionEntries).where(and(
      eq(commissionEntries.partyType, "driver"),
      eq(commissionEntries.partyId, driverId),
    ));
    let remittedCents = 0;
    let pendingToReceiveCents = 0;
    let receivedCents = 0;
    for (const entry of entries) {
      const cents = moneyToCents(entry.amount);
      if (entry.direction === "collect" && entry.settled) remittedCents += cents;
      if (entry.direction === "pay" && entry.settled) receivedCents += cents;
      if (entry.direction === "pay" && !entry.settled) pendingToReceiveCents += cents;
    }
    const remittanceOwedCents = Number(ledger?.remittanceOwedCents ?? 0);

    const settlementRows = await db.select({
      id: settlements.id,
      reference: settlements.reference,
      periodicity: settlements.periodicity,
      periodStart: settlements.periodStart,
      periodEnd: settlements.periodEnd,
      status: settlements.status,
      confirmedAt: settlements.confirmedAt,
      amountCents: settlementItems.amountCents,
      direction: settlementItems.direction,
    }).from(settlementItems)
      .innerJoin(settlements, eq(settlements.id, settlementItems.settlementId))
      .where(and(eq(settlementItems.partyType, "driver"), eq(settlementItems.partyId, driverId)))
      .orderBy(desc(settlements.createdAt), desc(settlements.id))
      .limit(200);
    // Un lote puede agrupar varios asientos del mismo repartidor: se muestra una fila por liquidación.
    const grouped = new Map<number, { id: number; reference: string; periodicity: string; periodStart: Date; periodEnd: Date; status: string; confirmedAt: Date | null; amountCents: number; direction: string }>();
    for (const row of settlementRows) {
      const current = grouped.get(row.id);
      if (current) {
        current.amountCents += row.amountCents;
        if (current.direction !== row.direction) current.direction = "mixed";
      } else {
        grouped.set(row.id, { ...row });
      }
    }
    const settlementHistory = [...grouped.values()].slice(0, 50);

    return {
      collectedCents: Number(ledger?.collectedCents ?? 0),
      earningsCents: Number(ledger?.earningsCents ?? 0),
      remittanceOwedCents,
      remittedCents,
      remittancePendingCents: Math.max(0, remittanceOwedCents - remittedCents),
      pendingToReceiveCents,
      receivedCents,
      settlements: settlementHistory,
    };
  }),

  getActiveOrders: driverQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input, ctx }) => {
      if (ctx.driver.id !== input.id) {
        throw new Error("No tienes autorización para ver los pedidos de otro repartidor");
      }
      const db = getDb();
      return db
        .select({
          id: orders.id,
          status: orders.status,
          total: orders.total,
          paymentMethod: orders.paymentMethod,
          transferRecipient: orders.transferRecipient,
          deliveryFee: orders.deliveryFee,
          deliveryAddress: orders.deliveryAddress,
          customerPhone: orders.customerPhone,
          createdAt: orders.createdAt,
          pickedUpCommerceIds: orders.pickedUpCommerceIds,
        })
        .from(orders)
        .where(
          and(
            eq(orders.driverId, input.id),
            inArray(orders.status, ["driver_assigned", "ready_for_pickup", "picked_up", "on_the_way"])
          )
        )
        .orderBy(desc(orders.createdAt));
    }),

  getOrderHistory: driverQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input, ctx }) => {
      if (ctx.driver.id !== input.id) throw new TRPCError({ code: "FORBIDDEN" });
      const db = getDb();
      return db
        .select({
          id: orders.id,
          status: orders.status,
          total: orders.total,
          paymentMethod: orders.paymentMethod,
          transferRecipient: orders.transferRecipient,
          deliveryFee: orders.deliveryFee,
          deliveryAddress: orders.deliveryAddress,
          customerPhone: orders.customerPhone,
          createdAt: orders.createdAt,
          updatedAt: orders.updatedAt,
        })
        .from(orders)
        .where(
          and(
            eq(orders.driverId, input.id),
            inArray(orders.status, ["delivered", "cancelled"])
          )
        )
        .orderBy(desc(orders.updatedAt));
    }),

  refreshToken: publicQuery.mutation(async ({ ctx }) => {
    const raw = ctx.req.headers.get("cookie") || "";
    const cookies = Object.fromEntries(
      raw.split(";").filter(Boolean).map(c => {
        const [k, ...v] = c.trim().split("=");
        return [decodeURIComponent(k), decodeURIComponent(v.join("="))];
      })
    );
    const refreshToken = cookies["quickgo_driver_refresh"];
    if (!refreshToken) return { success: false };
    const driverId = await verifyDriverRefreshToken(refreshToken);
    if (!driverId) return { success: false };
    const [driver] = await getDb().select({ active: drivers.active }).from(drivers).where(eq(drivers.id, driverId));
    if (!driver || driver.active === false) return { success: false };
    await setDriverCookies(ctx.resHeaders, ctx.req.headers, driverId);
    return { success: true };
  }),

  logout: publicQuery
    .input(z.object({ token: z.string().max(4096).optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      try {
        await unlinkSessionDevices({ driver: ctx.driver }, input?.token);
      } catch (err) {
        console.error("[driver.logout] No se pudieron desvincular dispositivos:", err);
      }
      clearDriverCookies(ctx.resHeaders);
      return { success: true };
    }),

  acceptOrder: driverQuery
    .input(z.object({ driverId: z.number(), orderId: z.number() }))
    .mutation(async ({ input, ctx }) => {
      if (ctx.driver.id !== input.driverId) throw new TRPCError({ code: "FORBIDDEN" });
      const db = getDb();

      const result = await db.transaction(async (tx) => {
        const orderResult = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, input.orderId))
          .for("update");
        const order = orderResult[0];
        if (!order) throw new Error("Pedido no encontrado");
        if (order.driverId) throw new Error("Pedido ya asignado");
        if (order.status !== "ready_for_pickup") {
          throw new Error("Pedido no está disponible para aceptar");
        }

        // Different offers lock different orders. Lock this driver before checking
        // active assignments so concurrent accepts cannot bypass the limit.
        const [driver] = await tx.select({ id: drivers.id, commissionRate: drivers.commissionRate, active: drivers.active }).from(drivers)
          .where(eq(drivers.id, input.driverId)).for("update");
        if (!driver) throw new TRPCError({ code: "NOT_FOUND", message: "Repartidor no encontrado." });
        if (driver.active === false) throw new TRPCError({ code: "FORBIDDEN", message: "El repartidor está desactivado." });

        // Driver must not have any other active order
        const activeOrders = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(
            and(
              eq(orders.driverId, input.driverId),
              ne(orders.status, "delivered"),
              ne(orders.status, "cancelled"),
            )
          )
          .limit(1);
        if (activeOrders.length > 0) {
          throw new Error("Ya tienes un pedido activo. Finalízalo antes de aceptar otro.");
        }

        await tx
          .update(orders)
          .set({
            driverId: input.driverId,
            status: "ready_for_pickup",
            // Congela la tasa del repartidor en la primera asignación del pedido.
            driverRateSnapshot: order.driverRateSnapshot ?? driver.commissionRate ?? "75.00",
            updatedAt: new Date()
          })
          .where(eq(orders.id, input.orderId));

        await tx.insert(orderStatusHistory).values({
          orderId: input.orderId,
          status: "ready_for_pickup",
          notes: "Repartidor asignado",
        });

        await tx.update(drivers).set({ status: "busy" }).where(eq(drivers.id, input.driverId));

        const updated = await tx.select().from(orders).where(eq(orders.id, input.orderId));

        // Eventos en el outbox dentro de la misma transacción de la asignación.
        const assignKey = `order:${input.orderId}:driver_assigned:${input.driverId}`;
        await emitInTx(tx, `order:${input.orderId}`, { type: "status_update", status: "ready_for_pickup", driverId: input.driverId }, { idempotencyKey: `${assignKey}:order` });
        await emitInTx(tx, `driver:${input.driverId}`, { type: "order_assigned", orderId: input.orderId }, { idempotencyKey: `${assignKey}:driver` });
        const orderShops = await tx.selectDistinct({ commerceId: orderItems.commerceId }).from(orderItems)
          .where(eq(orderItems.orderId, input.orderId));
        for (const shop of orderShops) {
          await emitInTx(tx, `commerce:${shop.commerceId}`, { type: "order_updated", orderId: input.orderId, driverAssigned: true }, { idempotencyKey: `${assignKey}:commerce:${shop.commerceId}` });
        }
        await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `${assignKey}:dashboard` });

        return updated[0];
      }).catch((error: unknown) => {
        const code = (error as { code?: string; cause?: { code?: string } })?.cause?.code ?? (error as { code?: string })?.code;
        if (code === "23505") {
          throw new TRPCError({ code: "CONFLICT", message: "Ya tienes un pedido activo. Finalízalo antes de aceptar otro." });
        }
        throw error;
      });

      return result;
    }),

  // Fase 2: completa la entrega solo si el pedido fue retirado y (si corresponde) el cobro está confirmado.
  completeDelivery: driverQuery
    .input(z.object({ orderId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const result = await db.transaction(async (tx) => {
        const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update");
        if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "Pedido no encontrado." });
        if (order.driverId !== ctx.driver.id) throw new TRPCError({ code: "FORBIDDEN", message: "El pedido no está asignado a tu cuenta." });
        if (order.status === "delivered") throw new TRPCError({ code: "CONFLICT", message: "El pedido ya fue entregado." });
        if (order.status !== "picked_up" && order.status !== "on_the_way") {
          throw new TRPCError({ code: "CONFLICT", message: "El pedido aún no fue retirado de los comercios." });
        }
        const itemRows = await tx.select({ commerceId: orderItems.commerceId }).from(orderItems)
          .where(eq(orderItems.orderId, input.orderId));
        const commerceIds = [...new Set(itemRows.map((row) => row.commerceId))];
        const picked = new Set(order.pickedUpCommerceIds || []);
        if (!commerceIds.every((id) => picked.has(id))) {
          throw new TRPCError({ code: "CONFLICT", message: "Retira todos los productos de los comercios antes de completar la entrega." });
        }
        const advance = order.paymentMethod === "transfer" && order.transferRecipient !== "driver";
        if (!advance) {
          const [collection] = await tx.select({ id: orderCollections.id }).from(orderCollections)
            .where(eq(orderCollections.orderId, input.orderId)).limit(1);
          if (!collection) {
            throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Primero registra la confirmación del cobro (payment.confirmCollection)." });
          }
        }
        const frozenRate = order.driverRateSnapshot ?? ctx.driver.commissionRate ?? "75.00";
        if (order.deliveryFee) {
          const existingEarnings = await tx.select({ id: driverEarnings.id }).from(driverEarnings)
            .where(and(eq(driverEarnings.orderId, input.orderId), eq(driverEarnings.type, "delivery_fee")));
          if (existingEarnings.length === 0) {
            const share = percentOfCents(moneyToCents(order.deliveryFee), frozenRate);
            await tx.insert(driverEarnings).values({
              driverId: ctx.driver.id,
              orderId: input.orderId,
              amount: (share / 100).toFixed(2),
              type: "delivery_fee",
              date: new Date().toISOString().slice(0, 10),
            });
          }
        }
        await tx.update(orders).set({ status: "delivered", driverRateSnapshot: frozenRate, updatedAt: new Date() })
          .where(eq(orders.id, input.orderId));
        await tx.insert(orderStatusHistory).values({
          orderId: input.orderId, status: "delivered", notes: "Entrega completada por el repartidor",
        });
        await tx.update(drivers).set({ status: "online" }).where(eq(drivers.id, ctx.driver.id));
        const [updated] = await tx.select().from(orders).where(eq(orders.id, input.orderId));
        const deliveredKey = `order:${input.orderId}:delivered:${ctx.driver.id}`;
        await emitInTx(tx, `order:${input.orderId}`, { type: "status_update", status: "delivered", driverId: ctx.driver.id }, { idempotencyKey: `${deliveredKey}:order` });
        await emitInTx(tx, "admin:alerts", { type: "order_delivered", orderId: input.orderId, message: `Pedido #${input.orderId} entregado por el repartidor.` }, { idempotencyKey: `${deliveredKey}:admin` });
        const deliverShops = await tx.selectDistinct({ commerceId: orderItems.commerceId }).from(orderItems)
          .where(eq(orderItems.orderId, input.orderId));
        for (const shop of deliverShops) {
          await emitInTx(tx, `commerce:${shop.commerceId}`, { type: "order_delivered", orderId: input.orderId }, { idempotencyKey: `${deliveredKey}:commerce:${shop.commerceId}` });
        }
        await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `${deliveredKey}:dashboard` });
        return updated;
      });
      return { success: true, order: orderForParticipants(result) };
    }),

  markCommercePickup: driverQuery
    .input(z.object({ driverId: z.number(), orderId: z.number(), commerceId: z.number() }))
    .mutation(async ({ input, ctx }) => {
      if (ctx.driver.id !== input.driverId) throw new TRPCError({ code: "FORBIDDEN" });
      const db = getDb();

      const result = await db.transaction(async (tx) => {
        const orderResult = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, input.orderId))
          .for("update");
        const order = orderResult[0];
        if (!order) throw new Error("Pedido no encontrado");
        if (order.driverId !== input.driverId) throw new Error("No tienes este pedido asignado");

        // Check commerce status - must be ready_for_pickup
        const commerceStatus = await tx
          .select()
          .from(orderCommerceStatus)
          .where(and(eq(orderCommerceStatus.orderId, input.orderId), eq(orderCommerceStatus.commerceId, input.commerceId)));
        if (commerceStatus.length === 0) throw new Error("Comercio no encontrado en este pedido");
        const cs = commerceStatus[0].status;
        if (cs !== "ready_for_pickup") {
          if (cs === "picked_up") throw new Error("Este comercio ya fue marcado como recogido");
          throw new Error("Este comercio aún no está listo para retirar");
        }

        const currentPicked = order.pickedUpCommerceIds || [];
        if (currentPicked.includes(input.commerceId)) {
          throw new Error("Este comercio ya fue marcado como recogido");
        }

        // Get all unique commerce IDs in this order
        const orderItemsResult = await tx
          .select({ commerceId: orderItems.commerceId })
          .from(orderItems)
          .where(eq(orderItems.orderId, input.orderId));
        const allCommerceIds = [...new Set(orderItemsResult.map(i => i.commerceId))];

        const newPicked = [...currentPicked, input.commerceId];
        const allPicked = allCommerceIds.every(id => newPicked.includes(id));

        // Update order commerce status to picked_up
        await tx
          .update(orderCommerceStatus)
          .set({ status: "picked_up", updatedAt: new Date() })
          .where(and(eq(orderCommerceStatus.orderId, input.orderId), eq(orderCommerceStatus.commerceId, input.commerceId)));

        await tx
          .update(orders)
          .set({
            pickedUpCommerceIds: newPicked,
            status: allPicked ? "picked_up" : order.status,
            updatedAt: new Date()
          })
          .where(eq(orders.id, input.orderId));

        const pickupKey = `order:${input.orderId}:pickup:${input.commerceId}:${newPicked.join(",")}`;
        if (allPicked) {
          await tx.insert(orderStatusHistory).values({
            orderId: input.orderId,
            status: "picked_up",
            notes: "Todos los comercios recogidos",
          });

          await emitInTx(tx, `order:${input.orderId}`, { type: "status_update", status: "picked_up", pickedUpCommerceIds: newPicked }, { idempotencyKey: `${pickupKey}:order` });
        } else {
          await emitInTx(tx, `order:${input.orderId}`, { type: "commerce_pickup", commerceId: input.commerceId, pickedUpCommerceIds: newPicked }, { idempotencyKey: `${pickupKey}:order` });
        }
        await emitInTx(tx, `driver:${input.driverId}`, { type: "commerce_pickup", orderId: input.orderId, commerceId: input.commerceId, pickedUpCommerceIds: newPicked }, { idempotencyKey: `${pickupKey}:driver` });
        await emitInTx(tx, `commerce:${input.commerceId}`, { type: "order_picked_up", orderId: input.orderId }, { idempotencyKey: `${pickupKey}:commerce:${input.commerceId}` });
        await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `${pickupKey}:dashboard` });

        const updated = await tx.select().from(orders).where(eq(orders.id, input.orderId));
        return updated[0];
      });

      return result;
    }),

  registerDeviceToken: driverQuery
    .input(z.object({ token: z.string().min(1).max(4096), platform: z.string().max(20).optional() }))
    .mutation(async ({ input, ctx }) => {
      if (!ctx.driver?.id) return { success: false };
      await registerDeviceTokenFor("driver", ctx.driver.id, input.token, input.platform);
      return { success: true };
    }),
});
