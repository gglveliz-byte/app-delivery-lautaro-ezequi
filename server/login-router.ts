import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, publicQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { users, drivers, commerces } from "@db/schema";
import { eq } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { clearCommercialCookie } from "./commercial-auth";
import { env } from "./lib/env";
import { setAdminCookie, clearAdminCookie, verifyAdminRefreshToken } from "./admin-auth";
import { setDriverCookies, clearDriverCookies, verifyDriverRefreshToken } from "./driver-auth";
import { setMerchantCookie, clearMerchantCookie, verifyMerchantRefreshToken } from "./merchant-auth";
import { clearCustomerCookies, setCustomerCookies, verifyRefreshToken } from "./customer-auth";
import { unlinkSessionDevices } from "./lib/device-tokens";
import {
  clearLoginFailures,
  loginAttemptKey,
  loginBlockSeconds,
  loginClientIp,
  recordLoginFailure,
} from "./login-throttle";

export async function seedAdminUser() {
  if (!env.adminEmail || !env.adminPassword) return;
  const db = getDb();
  const existing = await db.select().from(users).where(eq(users.email, env.adminEmail));
  if (existing.length > 0) return;
  const hash = await bcrypt.hash(env.adminPassword, 10);
  await db.insert(users).values({
    unionId: env.ownerUnionId || "admin-local",
    name: env.adminName,
    email: env.adminEmail,
    passwordHash: hash,
    role: "admin",
  });
  console.log("[seed] Admin user created:", env.adminEmail);
}

export const loginRouter = createRouter({
  login: publicQuery
    .input(z.object({
      email: z.string().trim().email("Escribe un correo válido.").optional(),
      phone: z.string().optional(),
      password: z.string().min(1, "Contraseña requerida"),
    }))
    .mutation(async ({ input, ctx }) => {
      const attemptKey = loginAttemptKey(input.email, input.phone, loginClientIp(ctx.req));
      const retryAfter = loginBlockSeconds(attemptKey);
      if (retryAfter > 0) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: `Demasiados intentos fallidos. Espera ${Math.ceil(retryAfter / 60)} minuto(s) o inténtalo más tarde.`,
        });
      }
      const db = getDb();
      clearCommercialCookie(ctx.resHeaders, ctx.req.headers);
      clearAdminCookie(ctx.resHeaders);
      clearDriverCookies(ctx.resHeaders);
      clearMerchantCookie(ctx.resHeaders);

      if (input.email) {
        const userResult = await db.select().from(users).where(eq(users.email, input.email));
        const user = userResult[0];
        if (user && user.passwordHash) {
          const valid = await bcrypt.compare(input.password, user.passwordHash);
          if (valid) {
            clearLoginFailures(attemptKey);
            await db.update(users).set({ lastSignInAt: new Date() }).where(eq(users.id, user.id));
            if (user.role === "admin") {
              await setAdminCookie(ctx.resHeaders, ctx.req.headers, user.id);
            } else if (user.role === "merchant") {
              await setMerchantCookie(ctx.resHeaders, ctx.req.headers, user.id);
            }
            const result: any = {
              success: true,
              role: user.role,
              user: { id: user.id, name: user.name, email: user.email, role: user.role },
            };
            if (user.role === "merchant") {
              const commerceResult = await db.select().from(commerces).where(eq(commerces.merchantUserId, user.id));
              if (commerceResult.length > 0) {
                result.commerceId = commerceResult[0].id;
                result.user.commerceId = commerceResult[0].id;
              }
            }
            return result;
          }
        }
      }

      if (input.phone) {
        const normalizedPhone = input.phone.replace(/\D/g, "");
        let driverResult = await db.select().from(drivers).where(eq(drivers.phone, normalizedPhone));

        // Fallback: buscar sin código de país (para drivers creados con input de texto plano)
        if (driverResult.length === 0 && normalizedPhone.length > 7) {
          const countryCodes = ["54", "591", "56", "57", "506", "53", "1809", "593", "503", "502", "504", "52", "505", "507", "595", "51", "1787", "598", "58", "34", "1", "44", "33", "39", "55"];
          for (const cc of countryCodes) {
            if (normalizedPhone.startsWith(cc)) {
              const withoutCC = normalizedPhone.slice(cc.length);
              driverResult = await db.select().from(drivers).where(eq(drivers.phone, withoutCC));
              if (driverResult.length > 0) break;
            }
          }
        }

        const driver = driverResult[0];
        if (driver && driver.passwordHash) {
          const valid = await bcrypt.compare(input.password, driver.passwordHash);
          if (valid) {
            clearLoginFailures(attemptKey);
            if (driver.active === false) {
              return { success: false, message: "Cuenta desactivada. Contacta con administración." };
            }
            await setDriverCookies(ctx.resHeaders, ctx.req.headers, driver.id);
            return {
              success: true,
              role: "driver",
              user: { id: driver.id, name: driver.name, phone: driver.phone, role: "driver" },
            };
          }
        }
      }

      recordLoginFailure(attemptKey);
      return { success: false, message: "Credenciales inválidas" };
    }),

  checkAuth: publicQuery.query(async ({ ctx }) => {
    if (ctx.admin) {
      return { authenticated: true, role: "admin", user: { id: ctx.admin.id, name: ctx.admin.name, email: ctx.admin.email, role: "admin" } };
    }
    if (ctx.merchant) {
      const [shop] = await getDb().select({ id: commerces.id }).from(commerces)
        .where(eq(commerces.merchantUserId, ctx.merchant.id)).limit(1);
      return {
        authenticated: true, role: "merchant",
        user: {
          id: ctx.merchant.id, name: ctx.merchant.name, email: ctx.merchant.email, role: "merchant",
          ...(shop ? { commerceId: shop.id } : {}),
        },
      };
    }
    if (ctx.driver) {
      return { authenticated: true, role: "driver", user: { id: ctx.driver.id, name: ctx.driver.name, phone: ctx.driver.phone, role: "driver" } };
    }
    if (ctx.customer) {
      return { authenticated: true, role: "customer", user: { id: ctx.customer.id, firstName: ctx.customer.firstName, lastName: ctx.customer.lastName, phone: ctx.customer.phone, role: "customer" } };
    }
    return { authenticated: false, role: null, user: null };
  }),

  logout: publicQuery
    .input(z.object({ token: z.string().max(4096).optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      try {
        await unlinkSessionDevices(ctx, input?.token);
      } catch (err) {
        console.error("[login.logout] No se pudieron desvincular dispositivos:", err);
      }
      clearAdminCookie(ctx.resHeaders);
      clearDriverCookies(ctx.resHeaders);
      clearMerchantCookie(ctx.resHeaders);
      clearCustomerCookies(ctx.resHeaders);
      clearCommercialCookie(ctx.resHeaders, ctx.req.headers);
      return { success: true };
    }),

  refresh: publicQuery.mutation(async ({ ctx }) => {
    const raw = ctx.req.headers.get("cookie") || "";
    const cookies = Object.fromEntries(
      raw.split(";").filter(Boolean).map(c => {
        const [k, ...v] = c.trim().split("=");
        return [decodeURIComponent(k), decodeURIComponent(v.join("="))];
      })
    );

    // Try admin refresh
    const adminRefresh = cookies["quickgo_admin_refresh"];
    if (adminRefresh) {
      const userId = await verifyAdminRefreshToken(adminRefresh);
      if (userId) {
        const saved = await setAdminCookie(ctx.resHeaders, ctx.req.headers, userId);
        if (saved) return { success: true, role: "admin" };
      }
    }

    // Try driver refresh
    const driverRefresh = cookies["quickgo_driver_refresh"];
    if (driverRefresh) {
      const driverId = await verifyDriverRefreshToken(driverRefresh);
      if (driverId) {
        const [driver] = await getDb().select({ active: drivers.active }).from(drivers).where(eq(drivers.id, driverId));
        if (driver && driver.active !== false) {
          const saved = await setDriverCookies(ctx.resHeaders, ctx.req.headers, driverId);
          if (saved) return { success: true, role: "driver" };
        }
      }
    }

    // Try merchant refresh
    const merchantRefresh = cookies["quickgo_merchant_refresh"];
    if (merchantRefresh) {
      const userId = await verifyMerchantRefreshToken(merchantRefresh);
      if (userId) {
        const saved = await setMerchantCookie(ctx.resHeaders, ctx.req.headers, userId);
        if (saved) return { success: true, role: "merchant" };
      }
    }

    // Try customer refresh
    const customerRefresh = cookies["refresh_token"];
    if (customerRefresh) {
      const customerId = await verifyRefreshToken(customerRefresh);
      if (customerId) {
        const saved = await setCustomerCookies(ctx.resHeaders, ctx.req.headers, customerId);
        if (saved) return { success: true, role: "customer" };
      }
    }

    return { success: false, role: null };
  }),
});
