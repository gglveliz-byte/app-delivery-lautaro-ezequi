import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, lt } from "drizzle-orm";
import { commerces, incidents, orderItems, orders } from "@db/schema";
import { getDb } from "./queries/connection";
import { adminQuery, createRouter, publicQuery } from "./middleware";
import { emit, emitInTx } from "./outbox";

const incidentCategory = z.enum([
  "customer_no_pay",
  "customer_no_show",
  "delivery_rejected",
  "commerce_issue",
  "order_issue",
  "other",
]);

export const incidentRouter = createRouter({
  // 2.4: cualquier participante del pedido reporta una incidencia; el pedido NO avanza solo.
  create: publicQuery
    .input(z.object({
      orderId: z.number().int().positive(),
      category: incidentCategory,
      description: z.string().trim().min(5, "Describe brevemente la incidencia.").max(2000),
    }))
    .mutation(async ({ input, ctx }) => {
      if (!ctx.customer && !ctx.driver && !ctx.merchant && ctx.admin?.role !== "admin") {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Inicia sesión para reportar una incidencia." });
      }
      const db = getDb();
      const [order] = await db.select().from(orders).where(eq(orders.id, input.orderId)).limit(1);
      if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "Pedido no encontrado." });

      let actor: { type: "customer" | "driver" | "commerce" | "admin"; id: number; name: string } | null = null;
      if (ctx.customer && order.customerId === ctx.customer.id) {
        actor = {
          type: "customer", id: ctx.customer.id,
          name: `${ctx.customer.firstName} ${ctx.customer.lastName}`.trim() || "Cliente",
        };
      } else if (ctx.driver && order.driverId === ctx.driver.id) {
        actor = { type: "driver", id: ctx.driver.id, name: ctx.driver.name || "Repartidor" };
      } else if (ctx.admin?.role === "admin") {
        actor = { type: "admin", id: ctx.admin.id, name: ctx.admin.name || "Administración" };
      } else if (ctx.merchant) {
        const [shop] = await db.select({ id: commerces.id, name: commerces.name }).from(orderItems)
          .innerJoin(commerces, eq(commerces.id, orderItems.commerceId))
          .where(and(eq(orderItems.orderId, order.id), eq(commerces.merchantUserId, ctx.merchant.id)))
          .limit(1);
        if (shop) actor = { type: "commerce", id: shop.id, name: shop.name || "Comercio" };
      }
      if (!actor) throw new TRPCError({ code: "FORBIDDEN", message: "No participas en este pedido." });

      const created = await db.transaction(async (tx) => {
        const [row] = await tx.insert(incidents).values({
          orderId: order.id,
          reportedByType: actor.type,
          reportedById: actor.id,
          reportedByName: actor.name,
          category: input.category,
          description: input.description,
        }).returning({ id: incidents.id, status: incidents.status, createdAt: incidents.createdAt });

        // La incidencia y sus avisos se confirman en la misma transacción (outbox).
        const incidentKey = `incident:${row.id}:created`;
        await emitInTx(tx, `order:${order.id}`, { type: "incident_created", incidentId: row.id, category: input.category }, { idempotencyKey: `${incidentKey}:order` });
        await emitInTx(tx, "admin:alerts", {
          type: "incident", orderId: order.id,
          message: `Incidencia #${row.id} en el pedido #${order.id}: ${input.category}.`,
        }, { idempotencyKey: `${incidentKey}:admin` });
        // Los demás participantes del pedido se enteran de la incidencia (sin avisar al autor).
        if (order.driverId && !(actor.type === "driver" && actor.id === order.driverId)) {
          await emitInTx(tx, `driver:${order.driverId}`, { type: "incident_created", orderId: order.id, incidentId: row.id }, { idempotencyKey: `${incidentKey}:driver` });
        }
        const incidentShops = await tx.selectDistinct({ commerceId: orderItems.commerceId }).from(orderItems)
          .where(eq(orderItems.orderId, order.id));
        for (const shop of incidentShops) {
          if (actor.type === "commerce" && actor.id === shop.commerceId) continue;
          await emitInTx(tx, `commerce:${shop.commerceId}`, { type: "incident_created", orderId: order.id, incidentId: row.id }, { idempotencyKey: `${incidentKey}:commerce:${shop.commerceId}` });
        }
        await emitInTx(tx, "admin:dashboard", { type: "dashboard_update" }, { idempotencyKey: `${incidentKey}:dashboard` });
        return row;
      });

      return { success: true, incidentId: created.id, status: created.status };
    }),

  list: adminQuery
    .input(z.object({
      status: z.enum(["open", "in_review", "resolved"]).optional(),
      before: z.number().int().positive().optional(),
    }))
    .query(async ({ ctx, input }) => {
      ctx.resHeaders.set("Cache-Control", "no-store");
      const rows = await getDb().select().from(incidents).where(and(
        input.status ? eq(incidents.status, input.status) : undefined,
        input.before ? lt(incidents.id, input.before) : undefined,
      )).orderBy(desc(incidents.id)).limit(51);
      return { rows: rows.slice(0, 50), next: rows.length > 50 ? rows[49].id : null };
    }),

  updateStatus: adminQuery
    .input(z.object({
      id: z.number().int().positive(),
      status: z.enum(["in_review", "resolved"]),
      resolution: z.string().trim().max(2000).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = getDb();
      const [current] = await db.select().from(incidents).where(eq(incidents.id, input.id)).limit(1);
      if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "Incidencia no encontrada." });
      if (current.status === "resolved") throw new TRPCError({ code: "CONFLICT", message: "La incidencia ya está resuelta." });
      if (input.status === "resolved" && (!input.resolution || input.resolution.length < 3)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Escribe la resolución para cerrar la incidencia." });
      }
      const [updated] = await db.update(incidents).set({
        status: input.status,
        resolution: input.resolution?.trim() || current.resolution,
        resolvedBy: input.status === "resolved" ? ctx.admin.id : null,
        updatedAt: new Date(),
        closedAt: input.status === "resolved" ? new Date() : null,
      }).where(eq(incidents.id, input.id)).returning({ id: incidents.id, status: incidents.status });
      emit("admin:dashboard", { type: "dashboard_update" });
      return { success: true, ...updated };
    }),
});
