import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { categories, commerces, users } from "@db/schema";

const testUrl = process.env.YALLEGA_COMMERCIAL_TEST_DB_URL;
const disposable = !!testUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:55439\/[a-zA-Z0-9_]+$/.test(testUrl);
if (testUrl && !disposable) throw new Error("Merchant status tests require an explicitly disposable loopback database.");

describe.skipIf(!disposable)("merchant commerce privilege boundary", () => {
  it("does not let a merchant self-activate a pending commerce, while still allowing normal profile edits", async () => {
    vi.stubEnv("DATABASE_URL", testUrl!);
    const [{ getDb }, { appRouter }] = await Promise.all([
      import("../server/queries/connection"), import("../server/router"),
    ]);
    const db = getDb();
    const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
    const [owner] = await db.insert(users).values({
      unionId: `merchant-status-${suffix}`, name: "Merchant Status", email: `status-${suffix}@example.test`, role: "merchant",
    }).returning();
    const [category] = await db.insert(categories).values({ name: `Status rubric ${suffix}` }).returning();
    const [store] = await db.insert(commerces).values({
      name: `Pending shop ${suffix}`, categoryId: category.id, address: "Dirección ficticia", phone: "0000000000",
      status: "pending", isOpen: "closed", merchantUserId: owner.id,
    }).returning();

    try {
      const merchant = appRouter.createCaller({
        req: new Request("http://localhost/"), resHeaders: new Headers(), merchant: owner,
      });
      const attemptedStatusChange = { id: store.id, status: "active", description: "Descripción válida" };
      const result = await merchant.commerce.update(attemptedStatusChange);
      expect(result).toMatchObject({ status: "pending", description: "Descripción válida" });
      const [stored] = await db.select({ status: commerces.status }).from(commerces).where(eq(commerces.id, store.id));
      expect(stored.status).toBe("pending");
      const toggled = await merchant.commerce.toggleStatus({ id: store.id });
      expect(toggled).toMatchObject({ isOpen: "open", status: "pending" });
    } finally {
      await db.delete(commerces).where(eq(commerces.id, store.id));
      await db.delete(categories).where(eq(categories.id, category.id));
      await db.delete(users).where(eq(users.id, owner.id));
      vi.unstubAllEnvs();
    }
  }, 30000);
});
