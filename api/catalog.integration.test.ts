import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { categories, commerces, products, users } from "@db/schema";

const localUrl = process.env.YALLEGA_CATALOG_TEST_DB_URL;
const isDisposable = !!localUrl && /^postgres(?:ql)?:\/\/ya_test@127\.0\.0\.1:\d{4,5}\/ya_sim_[a-zA-Z0-9_]+$/.test(localUrl);
if (localUrl && !isDisposable) throw new Error("Catalog test requires an explicitly disposable loopback database.");

describe.skipIf(!isDisposable)("public and managed catalogs", () => {
  it("lists only available products of active businesses publicly and leaves owners/admins their full catalog", async () => {
    vi.stubEnv("DATABASE_URL", localUrl);
    const [{ productRouter }, { getDb }] = await Promise.all([
      import("../server/product-router"),
      import("../server/queries/connection"),
    ]);
    const db = getDb();
    const id = randomUUID();
    const request = { req: new Request("http://localhost/api/trpc/product.list"), resHeaders: new Headers() };
    const shopIds: number[] = [];
    const userIds: number[] = [];
    const categoryIds: number[] = [];

    try {
      const [owner, admin] = await db.insert(users).values([
        { unionId: `merchant-test-${id}`, role: "merchant" },
        { unionId: `admin-test-${id}`, role: "admin" },
      ]).returning();
      userIds.push(owner.id, admin.id);
      const [category] = await db.insert(categories).values({ name: `Catalog test ${id}` }).returning({ id: categories.id });
      categoryIds.push(category.id);
      const shared = { categoryId: category.id, address: "Dirección ficticia", phone: "0000000000" };
      const [active, pending] = await db.insert(commerces).values([
        { ...shared, name: "Negocio publicado", status: "active", isOpen: "closed", merchantUserId: owner.id },
        { ...shared, name: "Negocio pendiente", status: "pending", merchantUserId: owner.id },
      ]).returning({ id: commerces.id });
      shopIds.push(active.id, pending.id);
      const name = `Producto ficticio ${id}`;
      const p = { price: "4.00", isFeatured: "yes" as const, name };
      const [available, unavailable, forPending] = await db.insert(products).values([
        { ...p, commerceId: active.id, isAvailable: "yes" },
        { ...p, commerceId: active.id, isAvailable: "no" },
        { ...p, commerceId: pending.id, isAvailable: "yes" },
      ]).returning({ id: products.id });

      const publicCatalog = productRouter.createCaller(request);
      expect((await publicCatalog.list()).filter(i => i.name === name).map(i => i.id)).toEqual([available.id]);
      expect((await publicCatalog.getFeatured()).filter(i => i.name === name).map(i => i.id)).toEqual([available.id]);
      expect((await publicCatalog.search({ query: id })).map(i => i.id)).toEqual([available.id]);
      expect(await publicCatalog.getById({ id: available.id })).toMatchObject({ name, commerceId: active.id });
      expect(await publicCatalog.getById({ id: unavailable.id })).toBeNull();
      expect(await publicCatalog.getByCommerce({ commerceId: pending.id })).toEqual([]);
      expect((await publicCatalog.getByCommerce({ commerceId: active.id })).map(i => i.id)).toEqual([available.id]);

      const ownerCatalog = productRouter.createCaller({ ...request, merchant: owner });
      const adminCatalog = productRouter.createCaller({ ...request, admin });
      expect((await ownerCatalog.getByCommerce({ commerceId: active.id })).map(i => i.id).sort()).toEqual([available.id, unavailable.id].sort());
      expect((await ownerCatalog.getByCommerce({ commerceId: pending.id })).map(i => i.id)).toEqual([forPending.id]);
      expect((await adminCatalog.getByCommerce({ commerceId: pending.id })).map(i => i.id)).toEqual([forPending.id]);
    } finally {
      if (shopIds.length) await db.delete(commerces).where(inArray(commerces.id, shopIds));
      if (categoryIds.length) await db.delete(categories).where(inArray(categories.id, categoryIds));
      if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
      vi.unstubAllEnvs();
    }
  }, 20_000);
});
