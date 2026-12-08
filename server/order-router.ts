import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, publicQuery, customerQuery, merchantQuery, driverQuery, adminQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { orders, orderItems, orderStatusHistory, products, drivers, commerces, customers, driverEarnings, orderCommerceStatus, appSettings } from "@db/schema";
import type { Order } from "@db/schema";
import { eq, and, desc, sql, inArray } from "drizzle-orm";
import { emit } from "./events";
import { orderForParticipants, newOrderPayment, needsLegacyTransferApproval } from "./order-payment";

export const orderRouter = createRouter({
  create: customerQuery
    .input(
      z.object({
        customerId: z.number(),
        items: z.array(
          z.object({
            productId: z.number(),
            commerceId: z.number(),
            quantity: z.number().positive(),
          })
        ).min(1),
        deliveryAddress: z.string(),
        customerPhone: z.string(),
        paymentMethod: z.enum(["cash", "transfer"]),
        notes: z.string().optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (input.customerId !== ctx.customer!.id) {
        throw new Error("No puedes crear pedidos para otro cliente");
      }
      const db = getDb();

      let subtotalCents = 0;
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
        const unitPrice = parseFloat(product[0].price);
        const lineCents = Math.round(unitPrice * item.quantity * 100);
        subtotalCents += lineCents;
        itemsData.push({
          productId: item.productId,
          commerceId: item.commerceId,
          productName: product[0].name,
          quantity: item.quantity,
          unitPrice: product[0].price,
          total: (lineCents / 100).toFixed(2),
        });
      }

      const commissionRows = await db.select({ id: commerces.id, rate: commerces.commissionRate })
        .from(commerces).where(inArray(commerces.id, commerceIds));
      const commerceSubtotals = new Map<number, number>();
      for (const item of itemsData) {
        commerceSubtotals.set(item.commerceId, (commerceSubtotals.get(item.commerceId) ?? 0) +
          Math.round(Number(item.total) * 100));
      }
      const commissionCents = commissionRows.reduce((sum, commerce) => sum +
        Math.round((commerceSubtotals.get(commerce.id) ?? 0) * Number(commerce.rate ?? "10") / 100), 0);
      const [feeSetting] = await db.select({ value: appSettings.value }).from(appSettings)
        .where(eq(appSettings.key, "delivery_fee")).limit(1);
      const configuredFee = Number.parseFloat(feeSetting?.value ?? "");
      const deliveryFeeCents = Number.isFinite(configuredFee) && configuredFee >= 0
        ? Math.round(configuredFee * 100)
        : 250;
      const payment = newOrderPayment(input.paymentMethod);

      const result = await db.transaction(async (tx) => {
        const [newOrder] = await tx.insert(orders).values({
          customerId: input.customerId,
          ...payment,
          subtotal: (subtotalCents / 100).toFixed(2),
          deliveryFee: (deliveryFeeCents / 100).toFixed(2),
          commission: (commissionCents / 100).toFixed(2),
          total: ((subtotalCents + deliveryFeeCents) / 100).toFixed(2),
          deliveryAddress: input.deliveryAddress,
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

        // Create per-commerce status rows (preparing by default)
        for (const cId of commerceIds) {
          await tx.insert(orderCommerceStatus).values({
            orderId,
            commerceId: cId,
            status: "preparing",
          });
        }

        return newOrder;
      });

      // Emit SSE events to notify commerces about new order
      commerceIds.forEach(cId => {
        emit(`commerce:${cId}`, { type: "new_order", orderId: result.id });
      });

      emit("admin:dashboard", { type: "dashboard_update" });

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
        if (driverResult.length > 0) driver = driverResult[0];
      }

      const commerceIds = [...new Set(items.map((i) => i.commerceId))];
      const commerceList = commerceIds.length > 0
        ? await db
            .select({ id: commerces.id, name: commerces.name, logo: commerces.logo, lat: commerces.lat, lng: commerces.lng })
            .from(commerces)
            .where(sql`${commerces.id} IN (${sql.join(commerceIds, sql`, `)})`)
        : [];

      // Attach commerce status to each commerce
      const commercesWithStatus = commerceList.map(c => ({
        ...c,
        status: commerceStatuses.find(cs => cs.commerceId === c.id)?.status || "preparing",
      }));

      return { ...orderForParticipants(current), items, history, driver, commerces: commercesWithStatus, commerceStatuses };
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

  getAvailableForDriver: driverQuery.query(async () => {
    const db = getDb();
    const availableOrders = await db
      .select({
        id: orders.id,
        customerId: orders.customerId,
        status: orders.status,
        subtotal: orders.subtotal,
        deliveryFee: orders.deliveryFee,
        total: orders.total,
        paymentMethod: orders.paymentMethod,
        transferRecipient: orders.transferRecipient,
        deliveryAddress: orders.deliveryAddress,
        customerPhone: orders.customerPhone,
        notes: orders.notes,
        createdAt: orders.createdAt,
        commerceName: commerces.name,
        commerceAddress: commerces.address,
        commerceLat: commerces.lat,
        commerceLng: commerces.lng,
      })
      .from(orders)
      .leftJoin(orderItems, eq(orderItems.orderId, orders.id))
      .leftJoin(commerces, eq(commerces.id, orderItems.commerceId))
      .where(
        and(
          inArray(orders.status, ["ready_for_pickup"]),
          sql`${orders.driverId} IS NULL`
        )
      )
      .orderBy(orders.createdAt);

    const grouped = availableOrders.reduce((acc: any, o: any) => {
      if (!acc[o.id]) {
        acc[o.id] = { ...o, lat: o.commerceLat, lng: o.commerceLng };
      }
      return acc;
    }, {});

    return Object.values(grouped);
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

        const updateData: Partial<Order> = { status: input.status, updatedAt: new Date() };

        if (input.status === "delivered" && input.driverId) {
          if (order.deliveryFee) {
            const driver = ctx.driver;
            const commissionRate = parseFloat(driver?.commissionRate || "80.00");
            const driverShare = parseFloat(order.deliveryFee) * (commissionRate / 100);

            const today = new Date().toISOString().split("T")[0];
            await tx.insert(driverEarnings).values({
              driverId: input.driverId,
              orderId: input.id,
              amount: driverShare.toFixed(2),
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

        return updated[0];
      });

      emit(`order:${input.id}`, { type: "status_update", status: input.status, driverId: input.driverId });
      emit("admin:dashboard", { type: "dashboard_update" });

      return orderForParticipants(result);
    }),

  markCommerceReady: merchantQuery
    .input(z.object({ orderId: z.number(), commerceId: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();

      const [managed] = await db.select({ id: commerces.id }).from(commerces)
        .where(and(eq(commerces.id, input.commerceId), eq(commerces.merchantUserId, ctx.merchant!.id)));
      if (!managed) throw new TRPCError({ code: "FORBIDDEN" });
      // Verify the commerce owns items in this order
      const orderItemsResult = await db
        .select()
        .from(orderItems)
        .where(and(eq(orderItems.orderId, input.orderId), eq(orderItems.commerceId, input.commerceId)));

      if (orderItemsResult.length === 0) {
        throw new Error("Este comercio no tiene items en este pedido");
      }

      // Update the commerce status to ready_for_pickup
      const result = await db.transaction(async (tx) => {
        const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update");
        if (!order || !["received", "accepted", "preparing", "ready_for_pickup"].includes(order.status)) {
          throw new TRPCError({ code: "FORBIDDEN", message: "El pedido no está en preparación." });
        }
        await tx
          .update(orderCommerceStatus)
          .set({ status: "ready_for_pickup", updatedAt: new Date() })
          .where(and(eq(orderCommerceStatus.orderId, input.orderId), eq(orderCommerceStatus.commerceId, input.commerceId)));

        // Check if all commerces for this order are ready
        const allStatuses = await tx
          .select()
          .from(orderCommerceStatus)
          .where(eq(orderCommerceStatus.orderId, input.orderId));

        const allReady = allStatuses.every(s => s.status === "ready_for_pickup");

        if (allReady) {
          // Update order status to ready_for_pickup
          await tx
            .update(orders)
            .set({ status: "ready_for_pickup", updatedAt: new Date() })
            .where(eq(orders.id, input.orderId));

          await tx.insert(orderStatusHistory).values({
            orderId: input.orderId,
            status: "ready_for_pickup",
            notes: "Todos los comercios listos para retirar",
          });
        }

        return { allReady };
      });

      if (result.allReady) {
        // Notify online drivers
        const onlineDrivers = await db.select({ id: drivers.id }).from(drivers).where(eq(drivers.status, "online"));
        onlineDrivers.forEach((driver) => {
          emit(`driver:${driver.id}`, { type: "new_available", orderId: input.orderId });
        });

        emit(`order:${input.orderId}`, { type: "status_update", status: "ready_for_pickup" });
      }

      // Emit commerce ready event
      emit(`commerce:${input.commerceId}`, { type: "commerce_ready", orderId: input.orderId });
      emit(`order:${input.orderId}`, { type: "commerce_ready", commerceId: input.commerceId });

      return result;
    }),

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
        if (order.length > 0 && order[0].status !== "pending_payment") {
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
          result.push({ 
            ...order[0], 
            items: orderItemsForOrder, 
            customerName, 
            myCommerceStatus: myCommerceStatus?.status || "preparing",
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
        
        return updated[0];
      });
      
      emit(`order:${input.orderId}`, { type: "status_update", status: "pending_payment" });
      emit("admin:dashboard", { type: "dashboard_update" });
      
      return orderForParticipants(result);
    }),

  list: adminQuery.query(async () => {
    const db = getDb();
    return db.select().from(orders).orderBy(desc(orders.createdAt));
  }),
});
