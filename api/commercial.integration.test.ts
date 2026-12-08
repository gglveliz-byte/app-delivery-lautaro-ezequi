import { randomUUID } from "node:crypto";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { eq } from "drizzle-orm";
import superjson from "superjson";
import { describe, expect, it, vi } from "vitest";
import { categories, commercialTeam, commerces, products, users } from "@db/schema";

// Refuse to use the normal app DATABASE_URL. Only an explicitly disposable loopback DB is accepted.
const localUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const isLocalTestDatabase = !!localUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(localUrl);
if (localUrl && !isLocalTestDatabase) throw new Error("Test commercial DB must be the disposable loopback Postgres.");
const useLocalDb = describe.skipIf(!isLocalTestDatabase);

useLocalDb("commercial area over the tRPC HTTP entry point and disposable Postgres", () => {
  it("issues a scoped cookie, creates a usable merchant account, hides economic data, and revokes access", async () => {
    vi.stubEnv("APP_SECRET", "commercial-fake-secret-for-tests-only");
    vi.stubEnv("DATABASE_URL", localUrl);
    const { getDb } = await import("../server/queries/connection");
    const [{ createContext }, { appRouter }, { signAdminToken }] = await Promise.all([
      import("../server/context"), import("../server/router"), import("../server/admin-auth"),
    ]);
    const db = getDb();
    const uid = randomUUID();
    const employeeEmail = `employee-${uid}@example.test`;
    const merchantEmail = `merchant-${uid}@example.test`;
    const password = "Fake-only!2026";
    const [admin] = await db.insert(users).values({ unionId: `fake-${uid}`, name: "Administrador ficticio", role: "admin" }).returning({ id: users.id });
    const [category] = await db.insert(categories).values({ name: `Categoría ficticia ${uid}` }).returning({ id: categories.id });
    const adminCookie = `quickgo_admin_token=${await signAdminToken(admin.id)}`;
    let shopId: number | undefined;
    const query = async (path: string, cookie = "", input?: unknown, method = "GET") => {
      const url = new URL(`http://localhost:3000/api/trpc/${path}`);
      const headers = new Headers({ host: "localhost:3000", cookie });
      if (method === "GET" && input !== undefined) url.searchParams.set("input", JSON.stringify(superjson.serialize(input)));
      if (method !== "GET") headers.set("content-type", "application/json");
      const req = new Request(url, { method, headers, ...(method !== "GET" && { body: JSON.stringify(superjson.serialize(input)) }) });
      const response = await fetchRequestHandler({ endpoint: "/api/trpc", req, router: appRouter, createContext });
      const body = await response.json() as { result?: { data?: { json?: Record<string, any> } } };
      return { body, status: response.status, cookies: response.headers.getSetCookie(),
        data: body.result?.data?.json ?? {} };
    };

    try {
      const member = await query("commercial.createTeamMember", adminCookie, {
        name: "Comercial ficticia", email: employeeEmail, password,
      }, "POST");
      expect(member.status, JSON.stringify(member.body)).toBe(200);
      expect(Object.keys(member.data).sort()).toEqual(["active", "createdAt", "email", "id", "name"]);
      expect((await query("commercial.signIn", "", { email: employeeEmail, password: "mal" }, "POST")).status).toBe(400);
      const login = await query("commercial.signIn", "", { email: employeeEmail.toUpperCase(), password }, "POST");
      expect(login.status, JSON.stringify(login.body)).toBe(200);
      const setCookie = login.cookies.find((c) => c.startsWith("yallega_commercial="));
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Strict");
      const cookie = setCookie?.split(";")[0] ?? "";
      expect((await query("commercial.session", cookie)).data.user.email).toBe(employeeEmail);
      expect((await query("commercial.team", cookie)).status).toBe(401);
      expect((await query("admin.listCommerces", cookie)).status).toBe(401);
      expect((await query("commerce.getStats", cookie, { commerceId: 1 })).status).toBe(401);

      const shopInput = {
        name: "Comercio de prueba", ownerName: "Comerciante ficticio", email: merchantEmail, password,
        categoryId: category.id, phone: "+540000000000", whatsapp: "+540000000001",
        address: "Calle ficticia 12", lat: -34.5, lng: -58,
      };
      const shop = await query("commercial.createShop", cookie, shopInput, "POST");
      expect(shop.status, JSON.stringify(shop.body)).toBe(200);
      shopId = shop.data.id as number;
      expect(shop.data.status).toBe("pending");
      expect((await query("commercial.createShop", cookie, shopInput, "POST")).status).toBe(409);
      await db.insert(products).values({ commerceId: shopId, price: "9.99", name: "Pan de prueba", category: "Alimentos", isAvailable: "no" });
      const detail = await query("commercial.shop", cookie, { id: shopId });
      expect(detail.status, JSON.stringify(detail.body)).toBe(200);
      expect(detail.data.shop).toMatchObject({ ownerName: shopInput.ownerName, whatsapp: shopInput.whatsapp, lat: "-34.50000000" });
      expect(detail.data.shop).not.toHaveProperty("commissionRate");
      expect(detail.data.products[0]).toMatchObject({ name: "Pan de prueba", category: "Alimentos", isAvailable: "no" });
      expect(detail.data.products[0]).not.toHaveProperty("price");
      const merchant = await query("login.login", "", { email: merchantEmail, password }, "POST");
      expect(merchant.data).toMatchObject({ success: true, role: "merchant", commerceId: shopId });

      expect((await query("commercial.setTeamMemberActive", adminCookie, { id: member.data.id, active: false }, "POST")).status).toBe(200);
      expect((await query("commercial.session", cookie)).data.user).toBeNull();
      expect((await query("commercial.shop", cookie, { id: shopId })).status).toBe(401);
      expect((await query("commercial.setTeamMemberActive", adminCookie, { id: member.data.id, active: true }, "POST")).status).toBe(200);
      expect((await query("commercial.session", cookie)).data.user).toBeNull();
    } finally {
      if (shopId) await db.delete(commerces).where(eq(commerces.id, shopId));
      await db.delete(users).where(eq(users.email, merchantEmail));
      await db.delete(users).where(eq(users.id, admin.id));
      await db.delete(categories).where(eq(categories.id, category.id));
      await db.delete(commercialTeam).where(eq(commercialTeam.email, employeeEmail));
      vi.unstubAllEnvs();
    }
  }, 20_000);
});
