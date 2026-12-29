import { describe, expect, it, vi, beforeEach } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import type { TrpcContext } from "../server/context";
import { commercialRouter } from "../server/commercial-router";
import { getCommercialSession, signCommercialToken, verifyCommercialToken } from "../server/commercial-auth";
import { signAdminToken, verifyAdminToken } from "../server/admin-auth";
import { verifyMerchantToken } from "../server/merchant-auth";
import { verifyDriverToken } from "../server/driver-auth";

const { mockGetDb } = vi.hoisted(() => ({ mockGetDb: vi.fn() }));
vi.mock("../server/queries/connection", () => ({ getDb: mockGetDb }));
vi.mock("../server/lib/env", () => ({ env: { appSecret: "fake-secret-for-commercial-tests-not-production" } }));

const person = { id: 9, name: "Operador ficticio", email: "operador@example.test" };
const shop = {
  id: 3, name: "Tienda ficticia", ownerName: "Responsable de prueba", phone: "0123456789",
  whatsapp: "0123456789", email: "shop@example.test", address: "Calle de prueba",
  categoryId: 4, categoryName: "Alimentos", status: "pending", isOpen: "open",
  description: null, lat: null, lng: null, createdAt: new Date(0),
};
function context(commercial?: TrpcContext["commercial"]) {
  return {
    req: new Request("http://localhost:3000", { headers: { host: "localhost:3000" } }),
    resHeaders: new Headers(), commercial,
  };
}

describe("commercial area permission boundaries", () => {
  beforeEach(() => mockGetDb.mockReset());

  it("only signed-in members can read or provision shops", async () => {
    const caller = commercialRouter.createCaller(context());
    expect(await caller.session()).toEqual({ user: null });
    await expect(caller.categories()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller.shops({ page: 1 })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller.shop({ id: 3 })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller.createShop({
      name: "Tienda ficticia", ownerName: "Responsable", email: "shop@example.test",
      phone: "0123456789", password: "NoEsReal!2026", address: "Calle ficticia", categoryId: 4,
    })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mockGetDb).not.toHaveBeenCalled();
  });

  it("members cannot list, add or reactivate team accounts", async () => {
    const caller = commercialRouter.createCaller(context(person));
    await expect(caller.team()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller.createTeamMember({
      name: "Ficticio", email: "fake@example.test", password: "NoEsReal!2026",
    })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(caller.setTeamMemberActive({ id: 2, active: true })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mockGetDb).not.toHaveBeenCalled();
  });

  it("role-specific tokens are not interchangeable", async () => {
    // La tienda de sesiones devuelve versión 0 por defecto para firmar el token de administrador.
    mockGetDb.mockReturnValue({
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    });
    const token = await signCommercialToken(person.id, 2);
    expect(await verifyCommercialToken(token)).toEqual({ id: person.id, version: 2 });
    expect(await verifyCommercialToken(await signAdminToken(person.id))).toBeNull();
    expect(await verifyAdminToken(token)).toBeNull();
    expect(await verifyMerchantToken(token)).toBeNull();
    expect(await verifyDriverToken(token)).toBeNull();
  });

  it("resolves sessions with active-and-current-version constraints and no secret fields", async () => {
    let active = true;
    let storedVersion = 2;
    const dbFields = vi.fn((_fields: unknown) => ({
      from: () => ({
        where: (filter: SQL) => {
          const { sql, params } = new PgDialect().sqlToQuery(filter);
          expect(sql).toContain('"commercial_team"."active"');
          expect(sql).toContain('"commercial_team"."session_version"');
          return { limit: async () => active && params[2] === storedVersion ? [person] : [] };
        },
      }),
    }));
    mockGetDb.mockReturnValue({ select: dbFields });
    const token = await signCommercialToken(person.id, 2);
    const headers = new Headers({ cookie: `yallega_commercial=${token}` });
    expect(await getCommercialSession(headers)).toEqual(person);
    expect(Object.keys(dbFields.mock.calls[0]?.[0] ?? {})).toEqual(["id", "name", "email"]);
    active = false;
    expect(await getCommercialSession(headers)).toBeUndefined();
    active = true;
    storedVersion = 3;
    expect(await getCommercialSession(headers)).toBeUndefined();
  });

  it("queries only an explicit set of shop and catalog fields", async () => {
    const shopProjection = vi.fn((_fields: unknown) => ({
      from: () => ({
        leftJoin: () => ({
          leftJoin: () => ({ where: () => ({ limit: async () => [shop] }) }),
        }),
      }),
    }));
    const productProjection = vi.fn((_fields: unknown) => ({
      from: () => ({ where: () => ({ orderBy: () => ({
        limit: () => ({ offset: async () => [{ id: 1, name: "Pan", category: "Panadería", isAvailable: "no" }] }),
      }) }) }),
    }));
    mockGetDb.mockReturnValue({ select: shopProjection });
    mockGetDb.mockReturnValueOnce({ select: vi.fn().mockImplementationOnce(shopProjection).mockImplementationOnce(productProjection) });
    const result = await commercialRouter.createCaller(context(person)).shop({ id: shop.id });
    expect(result.shop).toEqual(shop);
    expect(Object.keys(shopProjection.mock.calls[0][0] as object).sort()).toEqual(Object.keys(shop).sort());
    expect(Object.keys(productProjection.mock.calls[0][0] as object).sort()).toEqual(["category", "id", "isAvailable", "name"]);
  });

  it("rejects a shop record trying to set commission or activation fields", async () => {
    const invalid = {
      name: "Tienda ficticia", ownerName: "Responsable", email: "shop@example.test",
      phone: "0123456789", password: "NoEsReal!2026", address: "Calle ficticia", categoryId: 4,
      commissionRate: "0.00", status: "active",
    };
    await expect(commercialRouter.createCaller(context(person)).createShop(invalid))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mockGetDb).not.toHaveBeenCalled();
  });
});
