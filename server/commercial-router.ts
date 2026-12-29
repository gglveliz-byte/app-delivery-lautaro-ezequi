import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, asc, eq, ilike, or, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { categories, commerces, commercialTeam, products, users } from "@db/schema";
import { clearAdminCookie } from "./admin-auth";
import { clearCustomerCookies } from "./customer-auth";
import { clearDriverCookies } from "./driver-auth";
import { clearMerchantCookie } from "./merchant-auth";
import { clearCommercialCookie, commercialSessionFields, setCommercialCookie } from "./commercial-auth";
import { adminQuery, commercialQuery, createRouter, publicQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { emit } from "./outbox";

const dummyHash = "$2b$12$kG2cxKVRI3J4cgMci6vZJuE4vpEaAq9grFojEv5kyf3utNsGAqiOm";
const email = (max: number) => z.string().trim().toLowerCase().email().max(max);
const loginPassword = z.string().min(1).max(72).refine((s) => Buffer.byteLength(s, "utf8") <= 72);
const newPassword = loginPassword.refine((s) => s.trim().length >= 10, "Usa al menos 10 caracteres.");
const id = z.number().int().positive().max(2147483647);
const phone = z.string().trim().min(6).max(20).regex(/^\+?[0-9() .-]+$/u).refine((s) => s.replace(/\D/g, "").length >= 6);
const page = z.number().int().min(1).max(10000).default(1);
const amount = 24;

async function safeDb<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    // Drizzle errors can contain query parameters, including password hashes.
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No pude completar la operación. Inténtalo nuevamente." });
  }
}

const safeShopFields = {
  id: commerces.id,
  name: commerces.name,
  ownerName: users.name,
  phone: commerces.phone,
  whatsapp: commerces.whatsapp,
  email: commerces.email,
  address: commerces.address,
  categoryId: commerces.categoryId,
  categoryName: categories.name,
  status: commerces.status,
  isOpen: commerces.isOpen,
  description: commerces.description,
  lat: commerces.lat,
  lng: commerces.lng,
  createdAt: commerces.createdAt,
};
const safeProductFields = {
  id: products.id,
  name: products.name,
  category: products.category,
  isAvailable: products.isAvailable,
};
const safeTeam = {
  ...commercialSessionFields,
  active: commercialTeam.active,
  createdAt: commercialTeam.createdAt,
};
const shopInput = z.strictObject({
  name: z.string().trim().min(2).max(200),
  ownerName: z.string().trim().min(2).max(255),
  email: email(200),
  password: newPassword,
  phone,
  whatsapp: phone.optional(),
  address: z.string().trim().min(3).max(500),
  categoryId: id,
  description: z.string().trim().max(1500).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
}).refine((v) => (v.lat === undefined) === (v.lng === undefined), "Completa ambas coordenadas o deja ambas en blanco.");

export const commercialRouter = createRouter({
  session: publicQuery.query(async ({ ctx }) => {
    // Sesión deslizante: cada consulta de sesión renueva la cookie 30 días si la cuenta sigue activa.
    if (ctx.commercial) {
      const [row] = await getDb().select({ sessionVersion: commercialTeam.sessionVersion }).from(commercialTeam)
        .where(and(eq(commercialTeam.id, ctx.commercial.id), eq(commercialTeam.active, true))).limit(1);
      if (row) await setCommercialCookie(ctx.resHeaders, ctx.req.headers, ctx.commercial.id, row.sessionVersion);
    }
    return { user: ctx.commercial ?? null };
  }),

  signIn: publicQuery
    .input(z.strictObject({ email: email(320), password: loginPassword }))
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const authenticated = await safeDb(() => db.transaction(async (tx) => {
        const [row] = await tx.select({
          ...commercialSessionFields,
          passwordHash: commercialTeam.passwordHash,
          active: commercialTeam.active,
          sessionVersion: commercialTeam.sessionVersion,
          failedAttempts: commercialTeam.failedAttempts,
          lockedUntil: commercialTeam.lockedUntil,
        }).from(commercialTeam).where(eq(commercialTeam.email, input.email)).limit(1).for("update");
        const now = new Date();
        const allowed = row?.active && (!row.lockedUntil || row.lockedUntil <= now);
        const matches = await bcrypt.compare(input.password, allowed ? row.passwordHash : dummyHash);
        if (!allowed) return null;
        if (!matches) {
          const tries = (row.lockedUntil ? 0 : row.failedAttempts) + 1;
          await tx.update(commercialTeam).set({
            failedAttempts: tries,
            lockedUntil: tries >= 7 ? new Date(now.getTime() + 15 * 60_000) : null,
          }).where(eq(commercialTeam.id, row.id));
          return null;
        }
        await tx.update(commercialTeam).set({ failedAttempts: 0, lockedUntil: null })
          .where(eq(commercialTeam.id, row.id));
        return { id: row.id, name: row.name, email: row.email, version: row.sessionVersion };
      }));
      if (!authenticated) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Credenciales inválidas o acceso temporalmente no disponible." });
      }
      const { version, ...user } = authenticated;
      clearAdminCookie(ctx.resHeaders);
      clearDriverCookies(ctx.resHeaders);
      clearMerchantCookie(ctx.resHeaders);
      clearCustomerCookies(ctx.resHeaders);
      await setCommercialCookie(ctx.resHeaders, ctx.req.headers, user.id, version);
      return { user };
    }),

  signOut: publicQuery.mutation(({ ctx }) => {
    clearCommercialCookie(ctx.resHeaders, ctx.req.headers);
    return { success: true };
  }),

  categories: commercialQuery.query(() => getDb().select({
    id: categories.id, name: categories.name,
  }).from(categories).orderBy(asc(categories.sortOrder), asc(categories.name))),

  shops: commercialQuery.input(z.strictObject({
    page, search: z.string().trim().max(100).default(""),
  })).query(async ({ input }) => {
    const term = input.search.replace(/[\\%_]/g, "\\$&");
    const matches = input.search
      ? or(ilike(commerces.name, `%${term}%`), ilike(users.name, `%${term}%`))
      : undefined;
    const rows = await getDb().select(safeShopFields).from(commerces)
      .leftJoin(users, eq(commerces.merchantUserId, users.id))
      .leftJoin(categories, eq(commerces.categoryId, categories.id))
      .where(matches).orderBy(asc(commerces.name), asc(commerces.id))
      .limit(amount + 1).offset((input.page - 1) * amount);
    return { items: rows.slice(0, amount), hasMore: rows.length > amount };
  }),

  shop: commercialQuery.input(z.strictObject({ id, page })).query(async ({ input }) => {
    const db = getDb();
    const [shop] = await db.select(safeShopFields).from(commerces)
      .leftJoin(users, eq(commerces.merchantUserId, users.id))
      .leftJoin(categories, eq(commerces.categoryId, categories.id))
      .where(eq(commerces.id, input.id)).limit(1);
    if (!shop) throw new TRPCError({ code: "NOT_FOUND", message: "Comercio no encontrado." });
    const catalog = await db.select(safeProductFields).from(products)
      .where(eq(products.commerceId, input.id))
      .orderBy(asc(products.category), asc(products.name), asc(products.id))
      .limit(amount + 1).offset((input.page - 1) * amount);
    return { shop, products: catalog.slice(0, amount), hasMore: catalog.length > amount };
  }),

  createShop: commercialQuery.input(shopInput).mutation(async ({ input }) => {
    const passwordHash = await bcrypt.hash(input.password, 12);
    const shop = await safeDb(() => getDb().transaction(async (tx) => {
      // Serialize sales onboarding requests for the same normalized email.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.email}, 20261208))`);
      const [account] = await tx.select({ id: users.id }).from(users)
        .where(eq(sql`lower(${users.email})`, input.email)).limit(1);
      if (account) throw new TRPCError({ code: "CONFLICT", message: "Este correo ya tiene una cuenta de Ya Llega." });
      const [category] = await tx.select({ id: categories.id }).from(categories)
        .where(eq(categories.id, input.categoryId)).limit(1);
      if (!category) throw new TRPCError({ code: "BAD_REQUEST", message: "El rubro seleccionado ya no existe." });
      const [merchant] = await tx.insert(users).values({
        unionId: `merchant-${randomUUID()}`, email: input.email, name: input.ownerName, passwordHash, role: "merchant",
      }).returning({ id: users.id });
      const [created] = await tx.insert(commerces).values({
        merchantUserId: merchant.id, name: input.name, phone: input.phone, whatsapp: input.whatsapp,
        email: input.email, address: input.address, description: input.description,
        categoryId: input.categoryId, lat: input.lat?.toFixed(8), lng: input.lng?.toFixed(8),
        status: "pending",
      }).returning({ id: commerces.id, name: commerces.name, status: commerces.status });
      return created;
    }));
    emit("admin:dashboard", { type: "dashboard_update" });
    emit("commerces:global", { type: "commerce_update" });
    return shop;
  }),

  team: adminQuery.query(() => getDb().select(safeTeam).from(commercialTeam).orderBy(asc(commercialTeam.name))),

  createTeamMember: adminQuery.input(z.strictObject({
    name: z.string().trim().min(2).max(150), email: email(320), password: newPassword,
  })).mutation(async ({ input }) => {
    const passwordHash = await bcrypt.hash(input.password, 12);
    const [member] = await safeDb(() => getDb().insert(commercialTeam).values({
      name: input.name, email: input.email, passwordHash,
    }).onConflictDoNothing({ target: commercialTeam.email }).returning(safeTeam));
    if (!member) throw new TRPCError({ code: "CONFLICT", message: "Este correo ya tiene acceso comercial." });
    return member;
  }),

  setTeamMemberActive: adminQuery.input(z.strictObject({ id, active: z.boolean() }))
    .mutation(async ({ input }) => {
      const [member] = await getDb().update(commercialTeam).set({
        active: input.active, sessionVersion: sql`${commercialTeam.sessionVersion} + 1`,
        failedAttempts: 0, lockedUntil: null,
      }).where(eq(commercialTeam.id, input.id)).returning(safeTeam);
      if (!member) throw new TRPCError({ code: "NOT_FOUND", message: "Integrante no encontrado." });
      return member;
    }),
});
