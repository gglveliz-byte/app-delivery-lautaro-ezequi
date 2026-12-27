import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import {
  categories, chatMessages, commerces, customers, drivers, orderItems, orders, products, users,
} from "@db/schema";

const testUrl = process.env.YALLEGA_CHAT_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/ya_sim_[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Chat tests require an explicitly disposable loopback database.");

describe.skipIf(!disposable)("chat authorization and identity", () => {
  it("derives the sender from the session and only allows order participants", async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    const [{ getDb }, { appRouter }] = await Promise.all([
      import("../server/queries/connection"), import("../server/router"),
    ]);
    const db = getDb();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
    const phoneDigits = String(Date.now()).slice(-8);

    const [category] = await db.insert(categories).values({ name: `Chat rubric ${suffix}` }).returning();
    const [owner, otherOwner, admin] = await db.insert(users).values([
      { unionId: `chat-owner-${suffix}`, name: "Dueño Chat", role: "merchant" },
      { unionId: `chat-other-owner-${suffix}`, name: "Ajeno Chat", role: "merchant" },
      { unionId: `chat-admin-${suffix}`, name: "Admin Chat", role: "admin" },
    ]).returning();
    const [buyer, otherBuyer] = await db.insert(customers).values([
      { firstName: "Ana", lastName: "Compradora", phone: `593${phoneDigits}1`, address: "Dirección ficticia 1" },
      { firstName: "Otto", lastName: "Ajeno", phone: `593${phoneDigits}2`, address: "Dirección ficticia 2" },
    ]).returning();
    const [driver, otherDriver] = await db.insert(drivers).values([
      { name: "Repartidor Asignado", phone: `593${phoneDigits}3` },
      { name: "Repartidor Ajeno", phone: `593${phoneDigits}4` },
    ]).returning();
    const [store, otherStore] = await db.insert(commerces).values([
      { name: `Tienda Chat ${suffix}`, categoryId: category.id, address: "Dirección ficticia", phone: "0000000000", merchantUserId: owner.id, status: "active" },
      { name: `Tienda Ajena ${suffix}`, categoryId: category.id, address: "Dirección ficticia", phone: "0000000000", merchantUserId: otherOwner.id, status: "active" },
    ]).returning();
    const [product] = await db.insert(products).values({ commerceId: store.id, name: `Producto Chat ${suffix}`, price: "4.00" }).returning();
    const [order] = await db.insert(orders).values({
      customerId: buyer.id, driverId: driver.id, status: "on_the_way", subtotal: "4.00", total: "6.50",
      deliveryAddress: "Dirección ficticia 1", customerPhone: buyer.phone,
    }).returning();
    await db.insert(orderItems).values({
      orderId: order.id, productId: product.id, commerceId: store.id, productName: product.name,
      quantity: "1.000", unitPrice: "4.00", total: "4.00",
    });

    try {
      const request = { req: new Request("http://localhost/"), resHeaders: new Headers() };
      const caller = (identity: Record<string, unknown>) => appRouter.createCaller({ ...request, ...identity });
      const api = {
        anonymous: caller({}), buyer: caller({ customer: buyer }), otherBuyer: caller({ customer: otherBuyer }),
        driver: caller({ driver }), otherDriver: caller({ driver: otherDriver }), owner: caller({ merchant: owner }),
        otherOwner: caller({ merchant: otherOwner }), admin: caller({ admin }),
      };

      await expect(api.anonymous.chat.getByOrder({ orderId: order.id })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      await expect(api.otherBuyer.chat.getByOrder({ orderId: order.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(api.otherDriver.chat.getByOrder({ orderId: order.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(api.otherOwner.chat.getByOrder({ orderId: order.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(api.anonymous.chat.send({ orderId: order.id, message: "intruso" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      await expect(api.otherBuyer.chat.send({ orderId: order.id, message: "intruso" })).rejects.toMatchObject({ code: "FORBIDDEN" });

      const spoofedInput = {
        orderId: order.id, message: "  ¿Ya salió mi pedido?  ",
        // Un cliente viejo todavía podría mandar estos campos; deben ignorarse.
        senderType: "commerce", senderId: 999999, senderName: "Suplantado",
      };
      const buyerMessage = await api.buyer.chat.send(spoofedInput);
      expect(buyerMessage).toMatchObject({
        orderId: order.id, senderType: "customer", senderId: buyer.id, senderName: "Ana Compradora", message: "¿Ya salió mi pedido?",
      });

      const driverMessage = await api.driver.chat.send({ orderId: order.id, message: "Voy en camino." });
      expect(driverMessage).toMatchObject({ senderType: "driver", senderId: driver.id, senderName: "Repartidor Asignado" });

      const merchantMessage = await api.owner.chat.send({ orderId: order.id, message: "Pedido listo." });
      expect(merchantMessage).toMatchObject({ senderType: "commerce", senderId: store.id, senderName: store.name });

      await expect(api.admin.chat.send({ orderId: order.id, message: "Soporte" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const adminView = await api.admin.chat.getByOrder({ orderId: order.id });
      expect(adminView.map((m) => m.message)).toEqual(["¿Ya salió mi pedido?", "Voy en camino.", "Pedido listo."]);

      await api.buyer.chat.markAsRead({ orderId: order.id });
      const messages = await api.buyer.chat.getByOrder({ orderId: order.id });
      expect(messages.find((m) => m.senderType === "driver")?.isRead).toBe("yes");
      expect(messages.find((m) => m.senderType === "commerce")?.isRead).toBe("yes");
      expect(messages.find((m) => m.senderType === "customer")?.isRead).toBe("no");

      await expect(api.otherBuyer.chat.markAsRead({ orderId: order.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      await db.delete(chatMessages).where(eq(chatMessages.orderId, order.id));
      await db.delete(orderItems).where(eq(orderItems.orderId, order.id));
      await db.delete(orders).where(eq(orders.id, order.id));
      await db.delete(products).where(eq(products.id, product.id));
      await db.delete(commerces).where(inArray(commerces.id, [store.id, otherStore.id]));
      await db.delete(drivers).where(inArray(drivers.id, [driver.id, otherDriver.id]));
      await db.delete(customers).where(inArray(customers.id, [buyer.id, otherBuyer.id]));
      await db.delete(users).where(inArray(users.id, [owner.id, otherOwner.id, admin.id]));
      await db.delete(categories).where(eq(categories.id, category.id));
      vi.unstubAllEnvs();
    }
  }, 30000);
});
