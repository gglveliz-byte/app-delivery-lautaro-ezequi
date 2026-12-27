import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { drivers, users } from "@db/schema";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Dashboard tests require an explicitly disposable loopback database.");

describe.skipIf(!disposable)("admin dashboard counters", () => {
  it("returns numeric counts even though PostgreSQL COUNT(*) arrives as text", async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    const [{ getDb }, { appRouter }] = await Promise.all([
      import("../server/queries/connection"), import("../server/router"),
    ]);
    const db = getDb();
    const id = randomUUID();
    const [admin] = await db.insert(users).values({ unionId: `dash-${id}`, name: "Admin dashboard", role: "admin" }).returning();
    const [driver] = await db.insert(drivers).values({ name: "Repartidor dashboard", phone: `593${String(Date.now()).slice(-8)}9`, status: "online" }).returning();
    try {
      const dashboard = await appRouter.createCaller({
        req: new Request("http://localhost/"), resHeaders: new Headers(), admin,
      }).admin.dashboard();
      for (const key of ["totalOrders", "activeCommerces", "totalCommerces", "onlineDrivers", "busyDrivers", "totalDrivers", "totalCustomers", "pendingOrders", "deliveredOrders"] as const) {
        expect(typeof dashboard[key], key).toBe("number");
      }
      expect(dashboard.totalDrivers).toBeGreaterThanOrEqual(1);
      expect(dashboard.onlineDrivers).toBeGreaterThanOrEqual(1);
    } finally {
      await db.delete(drivers).where(eq(drivers.id, driver.id));
      await db.delete(users).where(eq(users.id, admin.id));
      vi.unstubAllEnvs();
    }
  }, 30000);
});
