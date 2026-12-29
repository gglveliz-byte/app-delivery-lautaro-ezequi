import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, publicQuery } from "./middleware";
import type { TrpcContext } from "./context";
import { getDb } from "./queries/connection";
import { chatMessages, commerces, orderItems, orders } from "@db/schema";
import { and, eq, ne } from "drizzle-orm";
import { emit } from "./outbox";

type ChatActor = {
  senderType: "customer" | "driver" | "commerce";
  senderId: number;
  senderName: string;
} | {
  senderType: "admin";
  senderId: number;
  senderName: string;
};

/**
 * Resolve the chat identity from the signed session, never from request fields.
 * The order must exist and the signed-in actor must participate in it.
 */
async function resolveChatActor(ctx: TrpcContext, orderId: number): Promise<ChatActor> {
  if (!ctx.customer && !ctx.driver && !ctx.merchant && ctx.admin?.role !== "admin") {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Inicia sesión para acceder al chat." });
  }

  const db = getDb();
  const [order] = await db.select({
    customerId: orders.customerId,
    driverId: orders.driverId,
  }).from(orders).where(eq(orders.id, orderId)).limit(1);

  if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "Pedido no encontrado." });

  if (ctx.customer && order.customerId === ctx.customer.id) {
    const fullName = `${ctx.customer.firstName} ${ctx.customer.lastName}`.trim();
    return { senderType: "customer", senderId: ctx.customer.id, senderName: fullName || "Cliente" };
  }

  if (ctx.driver && order.driverId === ctx.driver.id) {
    return { senderType: "driver", senderId: ctx.driver.id, senderName: ctx.driver.name || "Repartidor" };
  }

  if (ctx.merchant) {
    const [commerce] = await db.select({ id: commerces.id, name: commerces.name })
      .from(orderItems)
      .innerJoin(commerces, eq(commerces.id, orderItems.commerceId))
      .where(and(eq(orderItems.orderId, orderId), eq(commerces.merchantUserId, ctx.merchant.id)))
      .limit(1);
    if (commerce) {
      return { senderType: "commerce", senderId: commerce.id, senderName: commerce.name || "Comercio" };
    }
  }

  if (ctx.admin?.role === "admin") {
    return { senderType: "admin", senderId: ctx.admin.id, senderName: ctx.admin.name || "Administración" };
  }

  throw new TRPCError({ code: "FORBIDDEN", message: "No participas en este pedido." });
}

export const chatRouter = createRouter({
  send: publicQuery
    .input(z.object({
      orderId: z.number().int().positive(),
      message: z.string().trim().min(1, "Escribe un mensaje.").max(2000, "El mensaje es demasiado largo."),
    }))
    .mutation(async ({ input, ctx }) => {
      const actor = await resolveChatActor(ctx, input.orderId);
      if (actor.senderType === "admin") {
        throw new TRPCError({ code: "FORBIDDEN", message: "La administración no envía mensajes en el chat." });
      }
      const db = getDb();
      const result = await db.insert(chatMessages).values({
        orderId: input.orderId,
        senderType: actor.senderType,
        senderId: actor.senderId,
        senderName: actor.senderName,
        message: input.message,
      }).returning();
      emit(`order:${input.orderId}`, {
        type: "chat_message", orderId: input.orderId,
        senderType: actor.senderType, senderId: actor.senderId,
      });
      return result[0];
    }),

  getByOrder: publicQuery
    .input(z.object({ orderId: z.number().int().positive() }))
    .query(async ({ input, ctx }) => {
      await resolveChatActor(ctx, input.orderId);
      ctx.resHeaders.set("Cache-Control", "no-store");
      return getDb()
        .select()
        .from(chatMessages)
        .where(eq(chatMessages.orderId, input.orderId))
        .orderBy(chatMessages.createdAt);
    }),

  markAsRead: publicQuery
    .input(z.object({ orderId: z.number().int().positive() }))
    .mutation(async ({ input, ctx }) => {
      const actor = await resolveChatActor(ctx, input.orderId);
      // Solo los participantes del pedido pueden cambiar el estado de lectura.
      if (actor.senderType === "admin") return { success: true };
      await getDb()
        .update(chatMessages)
        .set({ isRead: "yes" })
        .where(
          and(
            eq(chatMessages.orderId, input.orderId),
            ne(chatMessages.senderType, actor.senderType)
          )
        );
      return { success: true };
    }),
});
