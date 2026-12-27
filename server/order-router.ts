import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, publicQuery, customerQuery, merchantQuery, driverQuery, adminQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { orders, orderItems, orderStatusHistory, products, drivers, commerces, customers, driverEarnings, orderCommerceStatus, appSettings } from "@db/schema";
import type { Order } from "@db/schema";
import { eq, and, desc, sql, inArray } from "drizzle-orm";
import { emit } from "./events";
import { markOrderCommerceReady } from "./order-readiness";
import { orderForParticipants, newOrderPayment, needsLegacyTransferApproval } from "./order-payment";
import { lineTotalCents, moneyToCents, percentOfCents } from "@contracts/money";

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

      const result = await db.transaction(async (tx) => {
        const [newOrder] = await tx.insert(orders).values({
          customerId: input.customerId,
          ...payment,
          subtotal: (subtotalCents / 100).toFixed(2),
          deliveryFee: (deliveryFeeCents / 100).toFixed(2),
          commission: (commissionCents / 100).toFixed(2),
          total: ((subtotalCents + deliveryFeeCents) / 100).toFixed(2),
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
            const driverShareCents = percentOfCents(
              moneyToCents(order.deliveryFee),
              driver?.commissionRate || "75.00",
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

        return updated[0];
      });

      emit(`order:${input.id}`, { type: "status_update", status: input.status, driverId: input.driverId });
      emit("admin:dashboard", { type: "dashboard_update" });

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
            myCommerceStatus: order[0].status === "received"
              ? "received" : myCommerceStatus?.status || "preparing",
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
