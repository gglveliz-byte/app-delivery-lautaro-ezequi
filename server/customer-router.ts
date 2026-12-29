import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, publicQuery, customerQuery, adminQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { customers } from "@db/schema";
import { eq, sql } from "drizzle-orm";
import { setCustomerCookies, clearCustomerCookies, verifyRefreshToken } from "./customer-auth";
import { checkCustomerOtp, customerPhoneInput, guardOtpOrigin, otpProof, otpPurpose, requestCustomerOtp } from "./customer-otp";
import { registerDeviceTokenFor, unlinkSessionDevices } from "./lib/device-tokens";


const contactFields = {
  id: customers.id,
  firstName: customers.firstName,
  lastName: customers.lastName,
  phone: customers.phone,
  address: customers.address,
};

// Match only the complete international number (including historical spacing).
function exactInternationalPhone(phone: string) {
  return sql`REGEXP_REPLACE(${customers.phone}, '[^0-9]', '', 'g') = ${phone.slice(1)}`;
}

export const customerRouter = createRouter({
  requestOtp: publicQuery.input(z.object({ phone: customerPhoneInput, purpose: otpPurpose }))
    .mutation(async ({ input, ctx }) => {
      guardOtpOrigin(ctx.req);
      ctx.resHeaders.set("Cache-Control", "no-store");
      return requestCustomerOtp(input.phone, input.purpose);
    }),

  register: publicQuery.input(otpProof.extend({
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    address: z.string().trim().min(1).max(500),
  })).mutation(async ({ input, ctx }) => {
    guardOtpOrigin(ctx.req);
    ctx.resHeaders.set("Cache-Control", "no-store");
    await checkCustomerOtp(input, "register");
    const { phone, firstName, lastName, address } = input;
    const customer = await getDb().transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(623741089, hashtext(${phone}))`);
      const existing = await tx.select({ id: customers.id }).from(customers).where(exactInternationalPhone(phone)).limit(1);
      if (existing.length) return null;
      const [created] = await tx.insert(customers).values({ firstName, lastName, phone, address }).returning(contactFields);
      return created;
    });
    if (!customer) throw new TRPCError({ code: "CONFLICT", message: "Ya hay una cuenta con ese número. Inicia sesión." });
    await setCustomerCookies(ctx.resHeaders, ctx.req.headers, customer.id);
    return { success: true, customer };
  }),

  login: publicQuery.input(otpProof).mutation(async ({ input, ctx }) => {
    guardOtpOrigin(ctx.req);
    ctx.resHeaders.set("Cache-Control", "no-store");
    await checkCustomerOtp(input, "login");
    const entries = await getDb().select(contactFields).from(customers).where(exactInternationalPhone(input.phone)).limit(2);
    if (entries.length > 1) throw new TRPCError({ code: "CONFLICT", message: "El número necesita revisión. Contacta con soporte de Ya Llega." });
    if (!entries.length) return { success: false, customer: null };
    const customer = entries[0];
    await setCustomerCookies(ctx.resHeaders, ctx.req.headers, customer.id);
    return { success: true, customer };
  }),

  checkAuth: publicQuery.query(async ({ ctx }) => {
    const customer = ctx.customer || null;
    return { customer };
  }),

  refresh: publicQuery.mutation(async ({ ctx }) => {
    const cookieHeader = ctx.req?.headers?.get?.("cookie") || "";
    const tokenMatch = cookieHeader.match(/refresh_token=([^;]+)/);
    if (!tokenMatch) return { success: false, customer: null };

    const customerId = await verifyRefreshToken(tokenMatch[1]);
    if (!customerId) return { success: false, customer: null };

    const db = getDb();
    const result = await db.select().from(customers).where(eq(customers.id, customerId));
    if (result.length === 0) return { success: false, customer: null };

    const customer = result[0];
    await setCustomerCookies(ctx.resHeaders, ctx.req.headers, customer.id);
    return { success: true, customer: { id: customer.id, firstName: customer.firstName, lastName: customer.lastName, phone: customer.phone, address: customer.address } };
  }),

  logout: publicQuery
    .input(z.object({ token: z.string().max(4096).optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      try {
        await unlinkSessionDevices({ customer: ctx.customer }, input?.token);
      } catch (err) {
        console.error("[customer.logout] No se pudieron desvincular dispositivos:", err);
      }
      await clearCustomerCookies(ctx.resHeaders);
      return { success: true };
    }),

  getById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input, ctx }) => {
      if (!ctx.admin && ctx.customer?.id !== input.id) throw new TRPCError({ code: "UNAUTHORIZED" });
      const db = getDb();
      const result = await db.select(contactFields).from(customers).where(eq(customers.id, input.id));
      return result[0] || null;
    }),

  update: customerQuery
    .input(
      z.object({
        firstName: z.string().optional(),
        lastName: z.string().optional(),
        address: z.string().optional(),
      }).strict()
    )
    .mutation(async ({ input, ctx }) => {
      const db = getDb();
      const customerId = ctx.customer?.id;
      if (!customerId) return null;
      await db.update(customers).set(input).where(eq(customers.id, customerId));
      const result = await db.select(contactFields).from(customers).where(eq(customers.id, customerId));
      return result[0];
    }),

  list: adminQuery.query(async () => {
    const db = getDb();
    return db.select(contactFields).from(customers);
  }),

  registerDeviceToken: customerQuery
    .input(z.object({ token: z.string().min(1).max(4096), platform: z.string().max(20).optional() }))
    .mutation(async ({ input, ctx }) => {
      if (!ctx.customer?.id) return { success: false };
      await registerDeviceTokenFor("customer", ctx.customer.id, input.token, input.platform);
      return { success: true };
    }),
});