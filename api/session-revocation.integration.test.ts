import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import {
  accountDeletionRequests, appSettings, authSessionVersions, commercialTeam, customers, drivers, outboxEvents, users,
} from "@db/schema";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Session tests require an explicitly disposable loopback database.");

const suffix = () => randomUUID().replaceAll("-", "").slice(0, 10);
const phone = () => `+593${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;
const localPhone = () => String(Math.floor(Math.random() * 9e8) + 1e8);

function baseReq(headers: Record<string, string> = {}) {
  return new Request("http://localhost:3000/api/trpc/test", { method: "POST", headers: { host: "localhost:3000", ...headers } });
}

function readCookie(headers: Headers, name: string): string | undefined {
  // login.logout previo limpia cookies con valores vacíos; se toma la última coincidencia no vacía.
  const matches = headers.getSetCookie().filter((cookie) => cookie.startsWith(`${name}=`));
  for (let index = matches.length - 1; index >= 0; index--) {
    const value = matches[index].slice(name.length + 1).split(";")[0];
    if (value) return decodeURIComponent(value);
  }
  return undefined;
}

function baseCtx(extra: Record<string, unknown> = {}) {
  return { req: baseReq(), resHeaders: new Headers(), ...extra };
}

describe.skipIf(!disposable)("Fase 12: tienda de revocación de sesiones y rotación de APP_SECRET", () => {
  let db: ReturnType<typeof import("../server/queries/connection")["getDb"]>;
  let appRouter: typeof import("../server/router")["appRouter"];
  let createRequestContext: typeof import("../server/context")["createRequestContext"];
  let adminAuth: typeof import("../server/admin-auth");
  let customerAuth: typeof import("../server/customer-auth");
  let driverAuth: typeof import("../server/driver-auth");
  let merchantAuth: typeof import("../server/merchant-auth");
  let commercialAuth: typeof import("../server/commercial-auth");
  let sessionStore: typeof import("../server/session-store");
  let jwtSecrets: typeof import("../server/lib/jwt-secrets");

  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("OUTBOX_WORKER_DISABLED", "1");
    vi.stubEnv("APP_SECRET", "session-test-secret-one-0123456789abcdef");
    const [connection, router, contextMod, aAuth, cAuth, dAuth, mAuth, commerceAuth, store, secrets] = await Promise.all([
      import("../server/queries/connection"),
      import("../server/router"),
      import("../server/context"),
      import("../server/admin-auth"),
      import("../server/customer-auth"),
      import("../server/driver-auth"),
      import("../server/merchant-auth"),
      import("../server/commercial-auth"),
      import("../server/session-store"),
      import("../server/lib/jwt-secrets"),
    ]);
    db = connection.getDb();
    appRouter = router.appRouter;
    createRequestContext = contextMod.createRequestContext;
    adminAuth = aAuth;
    customerAuth = cAuth;
    driverAuth = dAuth;
    merchantAuth = mAuth;
    commercialAuth = commerceAuth;
    sessionStore = store;
    jwtSecrets = secrets;
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  async function seedAccount(role: "admin" | "merchant" | "driver" | "customer", password = "Clave-Test-2026") {
    const s = suffix();
    if (role === "admin" || role === "merchant") {
      const [user] = await db.insert(users).values({
        unionId: `${role}-${s}`, name: `Usuario ${role}`, email: `${role}-${s}@test.local`,
        passwordHash: await bcrypt.hash(password, 4), role,
      }).returning();
      return { user, password, id: user.id };
    }
    if (role === "driver") {
      const phoneValue = localPhone();
      const [driver] = await db.insert(drivers).values({
        name: `Moto ${s}`, phone: phoneValue, passwordHash: await bcrypt.hash(password, 4), commissionRate: "75.00",
      }).returning();
      return { driver, password, phone: phoneValue, id: driver.id };
    }
    const [customer] = await db.insert(customers).values({
      firstName: "Cliente", lastName: `Sesión ${s}`, phone: phone(), address: "Dir",
    }).returning();
    return { customer, password, id: customer.id, phone: customer.phone };
  }

  async function login(input: { email?: string; phone?: string; password: string }) {
    const resHeaders = new Headers();
    const caller = appRouter.createCaller({
      req: new Request("http://localhost:3000/api/trpc/login.login", { method: "POST", headers: { host: "localhost:3000" } }),
      resHeaders,
    });
    const result = await caller.login.login(input);
    return { result, resHeaders };
  }

  async function cleanup(target: { users?: number[]; drivers?: number[]; customers?: number[]; commercial?: number[]; subjectIds: number[] }) {
    const { users: userIds = [], drivers: driverIds = [], customers: customerIds = [], commercial: commercialIds = [], subjectIds } = target;
    if (subjectIds.length) {
      await db.delete(authSessionVersions).where(or(eq(authSessionVersions.role, "global"), inArray(authSessionVersions.subjectId, subjectIds)));
    } else {
      await db.delete(authSessionVersions).where(eq(authSessionVersions.role, "global"));
    }
    // Cada tabla se limpia solo con sus propios ids (los ids numéricos se repiten entre tablas).
    if (driverIds.length) await db.delete(drivers).where(inArray(drivers.id, driverIds));
    if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
    if (customerIds.length) await db.delete(customers).where(inArray(customers.id, customerIds));
    if (commercialIds.length) await db.delete(commercialTeam).where(inArray(commercialTeam.id, commercialIds));
    await db.delete(accountDeletionRequests).where(sql`${accountDeletionRequests.id} > 0`);
    await db.delete(outboxEvents);
    await db.delete(appSettings).where(inArray(appSettings.key, ["app_secret_rotated_at", "sessions_revoked_at"]));
  }

  it("cada rol emite tokens con versión de sesión y el bump los revoca (access, refresh y contexto)", async () => {
    const admin = await seedAccount("admin");
    const merchant = await seedAccount("merchant");
    const driver = await seedAccount("driver");
    const customer = await seedAccount("customer");
    const ids = [admin.id, merchant.id, driver.id, customer.id];
    try {
      // Admin
      const adminLogin = await login({ email: admin.user!.email!, password: admin.password });
      expect(adminLogin.result.success).toBe(true);
      const adminAccess = readCookie(adminLogin.resHeaders, "quickgo_admin_token")!;
      const adminRefresh = readCookie(adminLogin.resHeaders, "quickgo_admin_refresh")!;
      expect(await adminAuth.verifyAdminToken(adminAccess)).toBe(admin.id);
      expect(await adminAuth.verifyAdminRefreshToken(adminRefresh)).toBe(admin.id);
      const adminCtx = await createRequestContext(baseReq({ cookie: `quickgo_admin_token=${adminAccess}` }), new Headers());
      expect(adminCtx.admin?.id).toBe(admin.id);
      expect(await sessionStore.bumpSessionVersion("admin", admin.id)).toBe(1);
      expect(await adminAuth.verifyAdminToken(adminAccess)).toBeNull();
      expect(await adminAuth.verifyAdminRefreshToken(adminRefresh)).toBeNull();
      expect((await createRequestContext(baseReq({ cookie: `quickgo_admin_token=${adminAccess}` }), new Headers())).admin).toBeUndefined();
      const adminRelogin = await login({ email: admin.user!.email!, password: admin.password });
      expect(await adminAuth.verifyAdminToken(readCookie(adminRelogin.resHeaders, "quickgo_admin_token")!)).toBe(admin.id);

      // Merchant
      const merchantLogin = await login({ email: merchant.user!.email!, password: merchant.password });
      const merchantAccess = readCookie(merchantLogin.resHeaders, "quickgo_merchant_token")!;
      const merchantRefresh = readCookie(merchantLogin.resHeaders, "quickgo_merchant_refresh")!;
      expect(await merchantAuth.verifyMerchantToken(merchantAccess)).toBe(merchant.id);
      expect(await merchantAuth.verifyMerchantRefreshToken(merchantRefresh)).toBe(merchant.id);
      expect((await createRequestContext(baseReq({ cookie: `quickgo_merchant_token=${merchantAccess}` }), new Headers())).merchant?.id).toBe(merchant.id);
      await sessionStore.bumpSessionVersion("merchant", merchant.id);
      expect(await merchantAuth.verifyMerchantToken(merchantAccess)).toBeNull();
      expect(await merchantAuth.verifyMerchantRefreshToken(merchantRefresh)).toBeNull();
      expect((await createRequestContext(baseReq({ cookie: `quickgo_merchant_token=${merchantAccess}` }), new Headers())).merchant).toBeUndefined();

      // Driver
      const driverLogin = await login({ phone: driver.phone, password: driver.password });
      expect(driverLogin.result.success).toBe(true);
      const driverAccess = readCookie(driverLogin.resHeaders, "quickgo_driver_token")!;
      const driverRefresh = readCookie(driverLogin.resHeaders, "quickgo_driver_refresh")!;
      expect(await driverAuth.verifyDriverToken(driverAccess)).toBe(driver.id);
      expect(await driverAuth.verifyDriverRefreshToken(driverRefresh)).toBe(driver.id);
      expect((await createRequestContext(baseReq({ cookie: `quickgo_driver_token=${driverAccess}` }), new Headers())).driver?.id).toBe(driver.id);
      await sessionStore.bumpSessionVersion("driver", driver.id);
      expect(await driverAuth.verifyDriverToken(driverAccess)).toBeNull();
      expect(await driverAuth.verifyDriverRefreshToken(driverRefresh)).toBeNull();
      expect((await createRequestContext(baseReq({ cookie: `quickgo_driver_token=${driverAccess}` }), new Headers())).driver).toBeUndefined();
      const driverRelogin = await login({ phone: driver.phone, password: driver.password });
      expect(await driverAuth.verifyDriverToken(readCookie(driverRelogin.resHeaders, "quickgo_driver_token")!)).toBe(driver.id);

      // Customer (tokens emitidos por el helper de cookies de sesión)
      const customerRes = new Headers();
      await customerAuth.setCustomerCookies(customerRes, new Headers({ host: "localhost:3000" }), customer.id);
      const custAccess = readCookie(customerRes, "quickgo_token")!;
      const custRefresh = readCookie(customerRes, "refresh_token")!;
      expect(await customerAuth.verifyAccessToken(custAccess)).toBe(customer.id);
      expect(await customerAuth.verifyRefreshToken(custRefresh)).toBe(customer.id);
      expect((await createRequestContext(baseReq({ cookie: `quickgo_token=${custAccess}` }), new Headers())).customer?.id).toBe(customer.id);
      await sessionStore.bumpSessionVersion("customer", customer.id);
      expect(await customerAuth.verifyAccessToken(custAccess)).toBeNull();
      expect(await customerAuth.verifyRefreshToken(custRefresh)).toBeNull();
      expect((await createRequestContext(baseReq({ cookie: `quickgo_token=${custAccess}` }), new Headers())).customer).toBeUndefined();
      // El refresh token revocado no permite renovar la sesión.
      const refreshCaller = appRouter.createCaller(baseCtx({ req: baseReq({ cookie: `refresh_token=${custRefresh}` }) }));
      expect(await refreshCaller.customer.refresh()).toEqual({ success: false, customer: null });
    } finally {
      await cleanup({ users: [admin.id, merchant.id], drivers: [driver.id], customers: [customer.id], subjectIds: ids });
    }
  }, 60000);

  it("rotar la contraseña o desactivar al repartidor cierra sus sesiones; la baja de cuenta revoca al cliente", async () => {
    const admin = await seedAccount("admin");
    const driver = await seedAccount("driver", "clave-vieja");
    const customer = await seedAccount("customer");
    const ids = [admin.id, driver.id, customer.id];
    try {
      const adminApi = appRouter.createCaller(baseCtx({ admin: admin.user! }));

      const driverLogin = await login({ phone: driver.phone, password: "clave-vieja" });
      expect(driverLogin.result.success).toBe(true);
      const oldAccess = readCookie(driverLogin.resHeaders, "quickgo_driver_token")!;
      const oldRefresh = readCookie(driverLogin.resHeaders, "quickgo_driver_refresh")!;
      expect(await driverAuth.verifyDriverToken(oldAccess)).toBe(driver.id);

      // Cambio de contraseña: las sesiones previas mueren y la contraseña vieja ya no entra.
      await adminApi.admin.updateDriver({ id: driver.id, password: "clave-nueva" });
      expect(await driverAuth.verifyDriverToken(oldAccess)).toBeNull();
      expect(await driverAuth.verifyDriverRefreshToken(oldRefresh)).toBeNull();
      expect((await createRequestContext(baseReq({ cookie: `quickgo_driver_token=${oldAccess}` }), new Headers())).driver).toBeUndefined();
      expect((await login({ phone: driver.phone, password: "clave-vieja" })).result.success).toBe(false);
      const newLogin = await login({ phone: driver.phone, password: "clave-nueva" });
      expect(newLogin.result.success).toBe(true);
      const newAccess = readCookie(newLogin.resHeaders, "quickgo_driver_token")!;
      expect(await driverAuth.verifyDriverToken(newAccess)).toBe(driver.id);

      // Desactivación: revoca la sesión vigente y bloquea el login.
      await adminApi.admin.updateDriver({ id: driver.id, active: false });
      expect(await driverAuth.verifyDriverToken(newAccess)).toBeNull();
      const inactiveLogin = await login({ phone: driver.phone, password: "clave-nueva" });
      expect(inactiveLogin.result).toMatchObject({ success: false, message: "Cuenta desactivada. Contacta con administración." });
      await adminApi.admin.updateDriver({ id: driver.id, active: true });
      const reactivated = await login({ phone: driver.phone, password: "clave-nueva" });
      expect(reactivated.result.success).toBe(true);

      // Baja de cuenta de cliente: los tokens previos quedan revocados.
      const customerRes = new Headers();
      await customerAuth.setCustomerCookies(customerRes, new Headers({ host: "localhost:3000" }), customer.id);
      const custAccess = readCookie(customerRes, "quickgo_token")!;
      expect(await customerAuth.verifyAccessToken(custAccess)).toBe(customer.id);
      const ref = randomUUID();
      const publicCaller = appRouter.createCaller(baseCtx());
      await publicCaller.accountDeletion.submit({ reference: ref, accountRole: "customer", accountContact: customer.phone!, confirm: true });
      const [request] = await db.select().from(accountDeletionRequests).where(eq(accountDeletionRequests.reference, ref));
      await adminApi.accountDeletion.verify({ id: request.id, verifiedUsingRegisteredContact: true });
      await adminApi.accountDeletion.close({ id: request.id, outcome: "processed", confirmed: true });
      expect(await customerAuth.verifyAccessToken(custAccess)).toBeNull();
      expect((await createRequestContext(baseReq({ cookie: `quickgo_token=${custAccess}` }), new Headers())).customer).toBeUndefined();
      const [versionRow] = await db.select().from(authSessionVersions).where(and(
        eq(authSessionVersions.role, "customer"), eq(authSessionVersions.subjectId, customer.id),
      ));
      expect(versionRow.version).toBeGreaterThanOrEqual(1);
    } finally {
      await cleanup({ users: [admin.id], drivers: [driver.id], customers: [customer.id], subjectIds: ids });
    }
  }, 60000);

  it("revoke individual, revokeAll global (incluido equipo comercial) y estado de sesiones", async () => {
    const admin = await seedAccount("admin");
    const merchant = await seedAccount("merchant");
    const driver = await seedAccount("driver");
    const customer = await seedAccount("customer");
    const s = suffix();
    const [member] = await db.insert(commercialTeam).values({
      name: `Comercial ${s}`, email: `comercial-${s}@test.local`, passwordHash: await bcrypt.hash("x", 4),
    }).returning();
    const ids = [admin.id, merchant.id, driver.id, customer.id, member.id];
    try {
      const adminLogin = await login({ email: admin.user!.email!, password: admin.password });
      const adminAccess = readCookie(adminLogin.resHeaders, "quickgo_admin_token")!;
      const merchantLogin = await login({ email: merchant.user!.email!, password: merchant.password });
      const merchantAccess = readCookie(merchantLogin.resHeaders, "quickgo_merchant_token")!;
      const driverLogin = await login({ phone: driver.phone, password: driver.password });
      const driverAccess = readCookie(driverLogin.resHeaders, "quickgo_driver_token")!;
      const custRes = new Headers();
      await customerAuth.setCustomerCookies(custRes, new Headers({ host: "localhost:3000" }), customer.id);
      const custAccess = readCookie(custRes, "quickgo_token")!;
      const commercialToken = await commercialAuth.signCommercialToken(member.id, member.sessionVersion);
      expect(await commercialAuth.getCommercialSession(new Headers({ cookie: `yallega_commercial=${commercialToken}` }))).toMatchObject({ id: member.id });

      const adminApi = appRouter.createCaller(baseCtx({ admin: admin.user! }));
      // Revocación individual: solo el repartidor pierde la sesión.
      const revoked = await adminApi.session.revoke({ role: "driver", subjectId: driver.id });
      expect(revoked).toMatchObject({ success: true, role: "driver", subjectId: driver.id, version: 1 });
      expect(await adminApi.session.version({ role: "driver", subjectId: driver.id })).toEqual({ role: "driver", subjectId: driver.id, version: 1 });
      expect(await driverAuth.verifyDriverToken(driverAccess)).toBeNull();
      expect(await adminAuth.verifyAdminToken(adminAccess)).toBe(admin.id);
      expect(await merchantAuth.verifyMerchantToken(merchantAccess)).toBe(merchant.id);
      expect(await customerAuth.verifyAccessToken(custAccess)).toBe(customer.id);

      // Un cliente no puede invocar procedimientos de sesión.
      const customerCaller = appRouter.createCaller(baseCtx({ customer: customer.customer }));
      await expect(customerCaller.session.revokeAll()).rejects.toThrow(/Admin authentication|UNAUTHORIZED/);

      // revokeAll: época global invalida todos los tokens y sube la versión del equipo comercial.
      const revokeAll = await adminApi.session.revokeAll();
      expect(revokeAll.success).toBe(true);
      expect(revokeAll.globalEpoch).toBeGreaterThanOrEqual(1);
      expect(await adminAuth.verifyAdminToken(adminAccess)).toBeNull();
      expect(await merchantAuth.verifyMerchantToken(merchantAccess)).toBeNull();
      expect(await customerAuth.verifyAccessToken(custAccess)).toBeNull();
      expect(await commercialAuth.getCommercialSession(new Headers({ cookie: `yallega_commercial=${commercialToken}` }))).toBeUndefined();
      const [memberAfter] = await db.select().from(commercialTeam).where(eq(commercialTeam.id, member.id));
      expect(memberAfter.sessionVersion).toBe(member.sessionVersion + 1);
      expect(memberAfter.active).toBe(true);

      const status = await adminApi.session.status();
      expect(status.globalEpoch).toBe(revokeAll.globalEpoch);
      expect(status.sessionsRevokedAt).toBeTruthy();
      expect(status.previousSecret).toEqual({ configured: false, active: false, expiresAt: null });

      // Tras la revocación global, un login nuevo emite tokens válidos con la época actual.
      const relogin = await login({ email: admin.user!.email!, password: admin.password });
      const freshAdmin = readCookie(relogin.resHeaders, "quickgo_admin_token")!;
      expect(await adminAuth.verifyAdminToken(freshAdmin)).toBe(admin.id);
      const freshCustRes = new Headers();
      await customerAuth.setCustomerCookies(freshCustRes, new Headers({ host: "localhost:3000" }), customer.id);
      expect(await customerAuth.verifyAccessToken(readCookie(freshCustRes, "quickgo_token")!)).toBe(customer.id);
    } finally {
      await cleanup({ users: [admin.id, merchant.id], drivers: [driver.id], customers: [customer.id], commercial: [member.id], subjectIds: ids });
    }
  }, 60000);

  it("rotación controlada de APP_SECRET: ventana de gracia con expiración y cierre global previo", async () => {
    const admin = await seedAccount("admin");
    const ids = [admin.id];
    const original = {
      secret: process.env.APP_SECRET,
      previous: process.env.APP_SECRET_PREVIOUS,
      expires: process.env.APP_SECRET_PREVIOUS_EXPIRES_AT,
    };
    try {
      // Secreto A vigente.
      process.env.APP_SECRET = "rotation-secret-A-0123456789abcdef";
      delete process.env.APP_SECRET_PREVIOUS;
      delete process.env.APP_SECRET_PREVIOUS_EXPIRES_AT;
      const tokenA = await adminAuth.signAdminToken(admin.id);
      expect(await adminAuth.verifyAdminToken(tokenA)).toBe(admin.id);
      expect(jwtSecrets.previousSecretStatus()).toEqual({ configured: false, active: false, expiresAt: null });

      // Rotación a B con gracia para A: ambos verifican durante la ventana.
      process.env.APP_SECRET = "rotation-secret-B-0123456789abcdef";
      process.env.APP_SECRET_PREVIOUS = "rotation-secret-A-0123456789abcdef";
      const future = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      process.env.APP_SECRET_PREVIOUS_EXPIRES_AT = future;
      expect(jwtSecrets.previousSecretStatus()).toEqual({ configured: true, active: true, expiresAt: future });
      expect(await adminAuth.verifyAdminToken(tokenA)).toBe(admin.id);
      const tokenB = await adminAuth.signAdminToken(admin.id);
      expect(await adminAuth.verifyAdminToken(tokenB)).toBe(admin.id);
      // Un token firmado con un tercer secreto nunca es válido.
      process.env.APP_SECRET = "rotation-secret-C-0123456789abcdef";
      expect(await adminAuth.verifyAdminToken(tokenB)).toBeNull();
      process.env.APP_SECRET = "rotation-secret-B-0123456789abcdef";

      // Sin ventana configurada o expirada, el secreto anterior deja de aceptarse.
      delete process.env.APP_SECRET_PREVIOUS_EXPIRES_AT;
      expect(jwtSecrets.previousSecretStatus().active).toBe(false);
      expect(await adminAuth.verifyAdminToken(tokenA)).toBeNull();
      expect(await adminAuth.verifyAdminToken(tokenB)).toBe(admin.id);
      process.env.APP_SECRET_PREVIOUS_EXPIRES_AT = new Date(Date.now() - 60_000).toISOString();
      expect(jwtSecrets.previousSecretStatus().active).toBe(false);
      expect(await adminAuth.verifyAdminToken(tokenA)).toBeNull();

      // Paso administrativo previo al cambio de secreto: cierra todas las sesiones (época global).
      const adminApi = appRouter.createCaller(baseCtx({ admin: admin.user! }));
      const prepared = await adminApi.session.prepareAppSecretRotation();
      expect(prepared.success).toBe(true);
      expect(prepared.globalEpoch).toBeGreaterThanOrEqual(1);
      expect(prepared.instructions).toHaveLength(4);
      expect(prepared.instructions.join(" ")).toContain("APP_SECRET_PREVIOUS_EXPIRES_AT");
      expect(await adminAuth.verifyAdminToken(tokenB)).toBeNull(); // época anterior inválida aunque la firma sirva

      // Tras rotar, un token nuevo firmado con el secreto actual (C) y época nueva es válido.
      process.env.APP_SECRET = "rotation-secret-C-0123456789abcdef";
      process.env.APP_SECRET_PREVIOUS = "rotation-secret-B-0123456789abcdef";
      process.env.APP_SECRET_PREVIOUS_EXPIRES_AT = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      const tokenC = await adminAuth.signAdminToken(admin.id);
      expect(await adminAuth.verifyAdminToken(tokenC)).toBe(admin.id);
      // Un token viejo firmado con B sigue teniendo época vieja → rechazado igualmente.
      expect(await adminAuth.verifyAdminToken(tokenB)).toBeNull();

      const status = await adminApi.session.status();
      expect(status.globalEpoch).toBe(prepared.globalEpoch);
      expect(status.appSecretRotatedAt).toBe(prepared.rotatedAt);
      expect(status.previousSecret.configured).toBe(true);
      expect(status.previousSecret.active).toBe(true);
    } finally {
      if (original.secret === undefined) delete process.env.APP_SECRET; else process.env.APP_SECRET = original.secret;
      if (original.previous === undefined) delete process.env.APP_SECRET_PREVIOUS; else process.env.APP_SECRET_PREVIOUS = original.previous;
      if (original.expires === undefined) delete process.env.APP_SECRET_PREVIOUS_EXPIRES_AT; else process.env.APP_SECRET_PREVIOUS_EXPIRES_AT = original.expires;
      await cleanup({ users: [admin.id], subjectIds: ids });
    }
  }, 60000);
});
