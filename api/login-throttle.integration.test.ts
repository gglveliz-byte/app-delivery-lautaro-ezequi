import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { users } from "@db/schema";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Login throttle tests require an explicitly disposable loopback database.");

describe.skipIf(!disposable)("login endpoint throttling", () => {
  it("blocks repeated wrong passwords per identity and client IP, but not from another IP", async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    const [{ getDb }, { appRouter }, { resetLoginThrottleForTests }] = await Promise.all([
      import("../server/queries/connection"), import("../server/router"), import("../server/login-throttle"),
    ]);
    const db = getDb();
    const id = randomUUID();
    const email = `login-throttle-${id.slice(0, 8)}@example.test`;
    const password = "Audit-Password-2026!";
    const passwordHash = await bcrypt.hash(password, 6);
    const [user] = await db.insert(users).values({ unionId: `throttle-${id}`, name: "Prueba throttle", email, passwordHash, role: "admin" }).returning();
    try {
      const login = (candidate: string, ip: string) => appRouter.createCaller({
        req: new Request("http://localhost/", { headers: { "x-forwarded-for": ip } }), resHeaders: new Headers(),
      }).login.login({ email, password: candidate });

      for (let i = 0; i < 5; i++) expect(await login("wrong-password", "203.0.113.10")).toMatchObject({ success: false });
      await expect(login("wrong-password", "203.0.113.10")).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
      await expect(login(password, "203.0.113.10")).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
      expect(await login(password, "203.0.113.11")).toMatchObject({ success: true, role: "admin" });
    } finally {
      resetLoginThrottleForTests();
      await db.delete(users).where(eq(users.id, user.id));
      vi.unstubAllEnvs();
    }
  }, 30000);
});
