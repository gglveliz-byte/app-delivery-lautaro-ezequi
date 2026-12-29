import { z } from "zod";
import { createRouter, publicQuery, merchantQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { products, commerces } from "@db/schema";
import { eq, ilike, and, or, isNull, getTableColumns } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { emit } from "./outbox";

const visibleInCatalog = and(eq(commerces.status, "active"), eq(products.isAvailable, "yes"), isNull(products.archivedAt));

export const productRouter = createRouter({
  list: publicQuery.query(async () => {
    const db = getDb();
    return db.select(getTableColumns(products)).from(products)
      .innerJoin(commerces, eq(products.commerceId, commerces.id))
      .where(visibleInCatalog);
  }),

  getById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db.select(getTableColumns(products)).from(products)
        .innerJoin(commerces, eq(products.commerceId, commerces.id))
        .where(and(eq(products.id, input.id), visibleInCatalog));
      return result[0] || null;
    }),

  getByCommerce: publicQuery
    .input(z.object({ commerceId: z.number() }))
    .query(async ({ input, ctx }) => {
      const db = getDb();
      const visibility = ctx.admin?.role === "admin"
        ? undefined
        : ctx.merchant
          ? or(visibleInCatalog, eq(commerces.merchantUserId, ctx.merchant.id))
          : visibleInCatalog;
      return db.select(getTableColumns(products)).from(products)
        .innerJoin(commerces, eq(products.commerceId, commerces.id))
        .where(and(eq(products.commerceId, input.commerceId), isNull(products.archivedAt), visibility));
    }),

  getFeatured: publicQuery.query(async () => {
    const db = getDb();
    const rows = await db
      .select({
        id: products.id,
        commerceId: products.commerceId,
        name: products.name,
        description: products.description,
        price: products.price,
        image: products.image,
        category: products.category,
        isFeatured: products.isFeatured,
        isAvailable: products.isAvailable,
        preparationTime: products.preparationTime,
        unitType: products.unitType,
        commerceName: commerces.name,
        commerceCategoryId: commerces.categoryId,
      })
      .from(products)
      .innerJoin(commerces, eq(products.commerceId, commerces.id))
      .where(and(eq(products.isFeatured, "yes"), visibleInCatalog));
    return rows;
  }),

  search: publicQuery
    .input(z.object({ query: z.string().trim().min(1).max(100) }))
    .query(async ({ input }) => {
      const db = getDb();
      const pattern = `%${input.query.replace(/[\\%_]/g, "\\$&")}%`;
      return db.select({
        ...getTableColumns(products),
        commerceName: commerces.name,
        commerceLogo: commerces.logo,
        commerceCategoryId: commerces.categoryId,
        commerceIsOpen: commerces.isOpen,
      }).from(products)
        .innerJoin(commerces, eq(products.commerceId, commerces.id))
        .where(and(ilike(products.name, pattern), visibleInCatalog))
        .limit(60);
    }),

  create: merchantQuery
    .input(
      z.object({
        commerceId: z.number(),
        name: z.string().min(1),
        description: z.string().optional(),
        price: z.string().refine((value) => Number.isFinite(Number(value)) && Number(value) > 0, "El precio debe ser mayor que cero"),
        image: z.string().optional(),
        category: z.string().optional(),
        isFeatured: z.enum(["yes", "no"]).default("no"),
        isAvailable: z.enum(["yes", "no"]).default("yes"),
        unitType: z.enum(["unit", "kg"]).default("unit"),
      })
    )
    .mutation(async ({ input, ctx }) => {
      if (!Number.isFinite(input.commerceId) || input.commerceId < 1) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "commerceId inválido" });
      }
      const db = getDb();
      try {
        const commerce = await db.select({ id: commerces.id }).from(commerces).where(and(eq(commerces.id, input.commerceId), eq(commerces.merchantUserId, ctx.merchant.id)));
        if (!commerce.length) throw new TRPCError({ code: "NOT_FOUND", message: "Comercio no encontrado" });
        const result = await db.insert(products).values(input).returning();

        emit(`commerce:${input.commerceId}`, { type: "products_update", action: "create" });
        emit("products:global", { type: "products_update", action: "create" });

        return result[0];
      } catch (err) {
        if (err instanceof TRPCError) throw err;
        console.error("[product.create] DB error:", err);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "No se pudo crear el producto",
          cause: err,
        });
      }
    }),

  update: merchantQuery
    .input(
      z.object({
        id: z.number(),
        name: z.string().optional(),
        description: z.string().optional(),
        price: z.string().refine((value) => Number.isFinite(Number(value)) && Number(value) > 0, "El precio debe ser mayor que cero").optional(),
        image: z.string().optional(),
        category: z.string().optional(),
        isFeatured: z.enum(["yes", "no"]).optional(),
        isAvailable: z.enum(["yes", "no"]).optional(),
        unitType: z.enum(["unit", "kg"]).optional(),
      })
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const { id, ...data } = input;

      try {
        const existing = await db.select({ id: products.id, commerceId: products.commerceId })
          .from(products).innerJoin(commerces, eq(commerces.id, products.commerceId))
          .where(and(eq(products.id, id), eq(commerces.merchantUserId, ctx.merchant.id), isNull(products.archivedAt)));
        if (!existing.length) throw new TRPCError({ code: "NOT_FOUND", message: "Producto no encontrado" });
        const commerceId = existing[0].commerceId;

        const updateData: Record<string, any> = {};
        for (const [key, val] of Object.entries(data)) {
          if (val !== undefined) updateData[key] = val;
        }

        if (Object.keys(updateData).length > 0) {
          await db.update(products).set(updateData).where(eq(products.id, id));
        }
        const result = await db.select().from(products).where(eq(products.id, id));

        emit(`commerce:${commerceId}`, { type: "products_update", action: "update", productId: id });
        emit("products:global", { type: "products_update", action: "update", productId: id });

        return result[0];
      } catch (err) {
        if (err instanceof TRPCError) throw err;
        console.error("[product.update] DB error:", err);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "No se pudo actualizar el producto",
          cause: err,
        });
      }
    }),

  delete: merchantQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      try {
        const existing = await db.select({ id: products.id, commerceId: products.commerceId })
          .from(products).innerJoin(commerces, eq(commerces.id, products.commerceId))
          .where(and(eq(products.id, input.id), eq(commerces.merchantUserId, ctx.merchant.id)));
        if (!existing.length) throw new TRPCError({ code: "NOT_FOUND", message: "Producto no encontrado" });
        const commerceId = existing[0].commerceId;

        // Archivado lógico: los pedidos históricos referencian el producto y deben seguir siendo auditables.
        await db.update(products)
          .set({ archivedAt: new Date(), isAvailable: "no" })
          .where(and(eq(products.id, input.id), isNull(products.archivedAt)));

        emit(`commerce:${commerceId}`, { type: "products_update", action: "delete", productId: input.id });
        emit("products:global", { type: "products_update", action: "delete", productId: input.id });

        return { success: true, archived: true };
      } catch (err: any) {
        if (err instanceof TRPCError) throw err;
        console.error("[product.delete] DB error:", err);
        
        if (err?.code === '23503' || err?.message?.includes('foreign key constraint')) {
          throw new TRPCError({
            code: "CONFLICT",
            message: "No se puede eliminar un producto con historial de pedidos. Por favor, márquelo como inactivo.",
          });
        }
        
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "No se pudo eliminar el producto",
          cause: err,
        });
      }
    }),
});
