import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, or } from "drizzle-orm";
import {
  authSessionVersions, categories, commerces, commercialTeam, customers, drivers, users,
} from "@db/schema";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Session persistence tests require an explicitly disposable loopback database.");

const suffix = () => randomUUID().replaceAll("-", "").slice(0, 10);
const phone = () => `+593${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const localPhone = () => String(Math.floor(Math.random() * 9e8) + 1e8);
const THIRTY_DAYS = 30 * 24 * 60 * 60;

function makeCtx(cookie?: string) {
  const resHeaders = new Headers();
  const req = new Request("http://localhost:3000/api/trpc/test", {
    method: "POST",
    headers: { host: "localhost:3000", ...(cookie ? { cookie } : {}) },
  });
  return { req, resHeaders };
}

function setCookies(headers: Headers, name: string): string[] {
  return headers.getSetCookie().filter((cookie) => cookie.startsWith(`${name}=`));
}

function readCookie(headers: Headers, name: string): string | undefined {
  const matches = setCookies(headers, name);
  for (let index = matches.length - 1; index >= 0; index--) {
    const value = matches[index].slice(name.length + 1).split(";")[0];
    if (value) return decodeURIComponent(value);
  }
  return undefined;
}

function maxAgeOf(headers: Headers, name: string): number | null {
  const matches = setCookies(headers, name);
  for (let index = matches.length - 1; index >= 0; index--) {
    const value = matches[index].slice(name.length + 1).split(";")[0];
    if (!value) continue;
    const match = /Max-Age=(\d+)/i.exec(matches[index]);
    return match ? Number(match[1]) : null;
  }
  return null;
}

describe.skipIf(!disposable)("Persistencia de sesiones: cookies deslizantes de 30 días y renovación por refresh", () => {
  let db: ReturnType<typeof import("../server/queries/connection")["getDb"]>;
  let appRouter: typeof import("../server/router")["appRouter"];
  let createRequestContext: typeof import("../server/context")["createRequestContext"];
  let customerAuth: typeof import("../server/customer-auth");

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("OUTBOX_WORKER_DISABLED", "1");
    vi.stubEnv("APP_SECRET", "session-persistence-test-secret-0123456789abcdef");
    const [connection, router, contextMod, cAuth] = await Promise.all([
      import("../server/queries/connection"),
      import("../server/router"),
      import("../server/context"),
      import("../server/customer-auth"),
    ]);
    db = connection.getDb();
    appRouter = router.appRouter;
    createRequestContext = contextMod.createRequestContext;
    customerAuth = cAuth;
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("admin, comercio, repartidor, cliente y equipo comercial renuevan sesión con refresh de 30 días", async () => {
    const s = suffix();
    const password = `Clave-${s}-Segura1`;
    const passwordHash = await bcrypt.hash(password, 4);
    const [category] = await db.insert(categories).values({ name: `Sesion ${s}` }).returning();
    const [admin] = await db.insert(users).values({
      unionId: `sess-admin-${s}`, name: "Admin Sesion", email: `sess-admin-${s}@test.local`,
      passwordHash, role: "admin",
    }).returning();
    const [merchant] = await db.insert(users).values({
      unionId: `sess-mer-${s}`, name: "Comercio Sesion", email: `sess-mer-${s}@test.local`,
      passwordHash, role: "merchant",
    }).returning();
    const [shop] = await db.insert(commerces).values({
      name: `Tienda Sesion ${s}`, categoryId: category.id, address: "Av. Sesion 1, Quito", phone: "0000000000",
      status: "active", isOpen: "open", commissionRate: "10.00", merchantUserId: merchant.id,
    }).returning();
    const [driver] = await db.insert(drivers).values({
      name: "Moto Sesion", phone: localPhone(), passwordHash, commissionRate: "75.00", status: "online",
    }).returning();
    const [customer] = await db.insert(customers).values({
      firstName: "Cliente", lastName: "Sesion", phone: phone(), address: "Calle Sesion 123",
    }).returning();
    const [commercial] = await db.insert(commercialTeam).values({
      name: "Asesor Sesion", email: `sess-com-${s}@test.local`, passwordHash,
    }).returning();

    try {
      // --- Admin: login → refresh cookie 30 días → checkAuth/refresh solo con refresh cookie ---
      const adminLoginCtx = makeCtx();
      const adminLogin = await appRouter.createCaller(adminLoginCtx).login.login({ email: admin.email!, password });
      expect(adminLogin).toMatchObject({ success: true, role: "admin" });
      const adminRefresh = readCookie(adminLoginCtx.resHeaders, "quickgo_admin_refresh")!;
      expect(adminRefresh).toBeTruthy();
      expect(readCookie(adminLoginCtx.resHeaders, "quickgo_admin_token")).toBeTruthy();
      expect(maxAgeOf(adminLoginCtx.resHeaders, "quickgo_admin_refresh")).toBe(THIRTY_DAYS);
      expect(maxAgeOf(adminLoginCtx.resHeaders, "quickgo_admin_token")).toBe(15 * 60);

      const adminResumeCookies = new Headers();
      const adminCtx = await createRequestContext(
        new Request("http://localhost:3000/api/trpc/login.checkAuth", { headers: { host: "localhost:3000", cookie: `quickgo_admin_refresh=${adminRefresh}` } }),
        adminResumeCookies,
      );
      expect(adminCtx.admin?.id).toBe(admin.id);
      expect(readCookie(adminResumeCookies, "quickgo_admin_token")).toBeTruthy();
      expect(maxAgeOf(adminResumeCookies, "quickgo_admin_refresh")).toBe(THIRTY_DAYS);
      expect(await appRouter.createCaller(adminCtx).login.checkAuth()).toMatchObject({ authenticated: true, role: "admin" });

      const adminRefreshCtx = makeCtx(`quickgo_admin_refresh=${adminRefresh}`);
      expect(await appRouter.createCaller(adminRefreshCtx).login.refresh()).toEqual({ success: true, role: "admin" });
      expect(maxAgeOf(adminRefreshCtx.resHeaders, "quickgo_admin_refresh")).toBe(THIRTY_DAYS);

      // --- Comercio: refresh 30 días y checkAuth devuelve commerceId para restaurar localStorage ---
      const merchantLoginCtx = makeCtx();
      const merchantLogin = await appRouter.createCaller(merchantLoginCtx).login.login({ email: merchant.email!, password });
      expect(merchantLogin).toMatchObject({ success: true, role: "merchant", commerceId: shop.id });
      const merchantRefresh = readCookie(merchantLoginCtx.resHeaders, "quickgo_merchant_refresh")!;
      expect(merchantRefresh).toBeTruthy();
      expect(maxAgeOf(merchantLoginCtx.resHeaders, "quickgo_merchant_refresh")).toBe(THIRTY_DAYS);

      const merchantResumeCookies = new Headers();
      const merchantCtx = await createRequestContext(
        new Request("http://localhost:3000/api/trpc/login.checkAuth", { headers: { host: "localhost:3000", cookie: `quickgo_merchant_refresh=${merchantRefresh}` } }),
        merchantResumeCookies,
      );
      expect(merchantCtx.merchant?.id).toBe(merchant.id);
      expect(await appRouter.createCaller(merchantCtx).login.checkAuth()).toMatchObject({
        authenticated: true, role: "merchant", user: { id: merchant.id, commerceId: shop.id },
      });
      expect(maxAgeOf(merchantResumeCookies, "quickgo_merchant_refresh")).toBe(THIRTY_DAYS);
      const merchantRefreshCtx = makeCtx(`quickgo_merchant_refresh=${merchantRefresh}`);
      expect(await appRouter.createCaller(merchantRefreshCtx).login.refresh()).toEqual({ success: true, role: "merchant" });
      expect(maxAgeOf(merchantRefreshCtx.resHeaders, "quickgo_merchant_refresh")).toBe(THIRTY_DAYS);

      // --- Repartidor: refresh 30 días; checkAuth con solo refresh renueva acceso ---
      const driverLoginCtx = makeCtx();
      const driverLogin = await appRouter.createCaller(driverLoginCtx).login.login({ phone: driver.phone, password });
      expect(driverLogin).toMatchObject({ success: true, role: "driver" });
      const driverRefresh = readCookie(driverLoginCtx.resHeaders, "quickgo_driver_refresh")!;
      expect(driverRefresh).toBeTruthy();
      expect(maxAgeOf(driverLoginCtx.resHeaders, "quickgo_driver_refresh")).toBe(THIRTY_DAYS);

      const driverResumeCookies = new Headers();
      const driverCtx = await createRequestContext(
        new Request("http://localhost:3000/api/trpc/login.checkAuth", { headers: { host: "localhost:3000", cookie: `quickgo_driver_refresh=${driverRefresh}` } }),
        driverResumeCookies,
      );
      expect(driverCtx.driver?.id).toBe(driver.id);
      expect(readCookie(driverResumeCookies, "quickgo_driver_token")).toBeTruthy();
      expect(maxAgeOf(driverResumeCookies, "quickgo_driver_refresh")).toBe(THIRTY_DAYS);
      expect(await appRouter.createCaller(driverCtx).login.checkAuth()).toMatchObject({
        authenticated: true, role: "driver", user: { id: driver.id },
      });
      const driverRefreshCtx = makeCtx(`quickgo_driver_refresh=${driverRefresh}`);
      expect(await appRouter.createCaller(driverRefreshCtx).login.refresh()).toEqual({ success: true, role: "driver" });

      // --- Cliente: refresh 30 días; customer.checkAuth/refresh solo con refresh cookie ---
      const customerCookies = new Headers();
      await customerAuth.setCustomerCookies(customerCookies, new Headers({ host: "localhost:3000" }), customer.id);
      const customerRefresh = readCookie(customerCookies, "refresh_token")!;
      expect(customerRefresh).toBeTruthy();
      expect(maxAgeOf(customerCookies, "refresh_token")).toBe(THIRTY_DAYS);

      const customerResumeCookies = new Headers();
      const customerCtx = await createRequestContext(
        new Request("http://localhost:3000/api/trpc/customer.checkAuth", { headers: { host: "localhost:3000", cookie: `refresh_token=${customerRefresh}` } }),
        customerResumeCookies,
      );
      expect(customerCtx.customer?.id).toBe(customer.id);
      expect(readCookie(customerResumeCookies, "quickgo_token")).toBeTruthy();
      expect(maxAgeOf(customerResumeCookies, "refresh_token")).toBe(THIRTY_DAYS);
      const customerAuthResult = await appRouter.createCaller(customerCtx).customer.checkAuth();
      expect(customerAuthResult.customer).toMatchObject({ id: customer.id, firstName: "Cliente" });
      const customerRefreshCtx = makeCtx(`refresh_token=${customerRefresh}`);
      expect(await appRouter.createCaller(customerRefreshCtx).customer.refresh()).toMatchObject({
        success: true, customer: { id: customer.id },
      });
      expect(maxAgeOf(customerRefreshCtx.resHeaders, "refresh_token")).toBe(THIRTY_DAYS);

      // --- Equipo comercial: cookie 30 días y renovación deslizante al consultar la sesión ---
      const commercialLoginCtx = makeCtx();
      const commercialLogin = await appRouter.createCaller(commercialLoginCtx).commercial.signIn({
        email: commercial.email, password,
      });
      expect(commercialLogin.user).toMatchObject({ id: commercial.id, email: commercial.email });
      const commercialCookie = readCookie(commercialLoginCtx.resHeaders, "yallega_commercial")!;
      expect(commercialCookie).toBeTruthy();
      expect(maxAgeOf(commercialLoginCtx.resHeaders, "yallega_commercial")).toBe(THIRTY_DAYS);

      const commercialResumeCookies = new Headers();
      const commercialCtx = await createRequestContext(
        new Request("http://localhost:3000/api/trpc/commercial.session", { headers: { host: "localhost:3000", cookie: `yallega_commercial=${commercialCookie}` } }),
        commercialResumeCookies,
      );
      const commercialSession = await appRouter.createCaller(commercialCtx).commercial.session();
      expect(commercialSession.user).toMatchObject({ id: commercial.id, email: commercial.email });
      expect(maxAgeOf(commercialResumeCookies, "yallega_commercial")).toBe(THIRTY_DAYS);
    } finally {
      await db.delete(authSessionVersions).where(or(
        and(eq(authSessionVersions.role, "admin"), eq(authSessionVersions.subjectId, admin.id)),
        and(eq(authSessionVersions.role, "merchant"), eq(authSessionVersions.subjectId, merchant.id)),
        and(eq(authSessionVersions.role, "driver"), eq(authSessionVersions.subjectId, driver.id)),
        and(eq(authSessionVersions.role, "customer"), eq(authSessionVersions.subjectId, customer.id)),
        and(eq(authSessionVersions.role, "commercial"), eq(authSessionVersions.subjectId, commercial.id)),
      )).catch(() => {});
      await db.delete(commercialTeam).where(eq(commercialTeam.id, commercial.id));
      await db.delete(commerces).where(eq(commerces.id, shop.id));
      await db.delete(drivers).where(eq(drivers.id, driver.id));
      await db.delete(customers).where(eq(customers.id, customer.id));
      await db.delete(users).where(inArray(users.id, [admin.id, merchant.id]));
      await db.delete(categories).where(eq(categories.id, category.id));
    }
  }, 60000);

  it("sin cookies o con refresh inválido no se restaura ninguna sesión", async () => {
    const anon = makeCtx();
    expect(await appRouter.createCaller(anon).login.checkAuth()).toMatchObject({ authenticated: false, role: null });
    expect(await appRouter.createCaller(anon).login.refresh()).toEqual({ success: false, role: null });

    const bogus = makeCtx("quickgo_admin_refresh=invalido; quickgo_merchant_refresh=invalido; quickgo_driver_refresh=invalido; refresh_token=invalido; yallega_commercial=invalido");
    expect(await appRouter.createCaller(bogus).login.checkAuth()).toMatchObject({ authenticated: false, role: null });
    expect(await appRouter.createCaller(bogus).login.refresh()).toEqual({ success: false, role: null });
    expect(await appRouter.createCaller(bogus).commercial.session()).toEqual({ user: null });
    expect(await appRouter.createCaller(bogus).customer.checkAuth()).toEqual({ customer: null });
  });
});
