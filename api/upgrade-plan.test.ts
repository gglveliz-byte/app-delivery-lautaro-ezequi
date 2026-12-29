import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error mjs helper without type declarations
import { upgradeEntries, statementKind, makeIdempotent, schemaObject } from "../scripts/upgrade-plan.mjs";

describe("plan de actualización de esquema de producción", () => {
  it("incluye todas las entradas del diario desde la línea base, sin tope en 0013", () => {
    const journal = JSON.parse(readFileSync(path.resolve("db/migrations/meta/_journal.json"), "utf8"));
    const entries = upgradeEntries(journal.entries);
    expect(entries[0].idx).toBe(7);
    expect(entries.at(-1).idx).toBe(journal.entries.at(-1).idx);
    expect(entries.some((entry: { tag: string }) => entry.tag.startsWith("0014"))).toBe(true);
    // Una migración futura (posterior a 0014) también entra al plan.
    const future = upgradeEntries([{ idx: 6, tag: "base" }, { idx: 15, tag: "0015_futura" }]);
    expect(future.map((entry: { tag: string }) => entry.tag)).toEqual(["0015_futura"]);
  });

  it("clasifica las sentencias de la migración 0014 para ejecutarlas de forma idempotente", () => {
    const sql = readFileSync(path.resolve("db/migrations/0014_cooing_mach_iv.sql"), "utf8");
    const statements = sql.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
    expect(statements.map(statementKind)).toEqual([
      "create_type", "create_type", "create_type",
      "create_table", "create_table",
      "drop_constraint", "add_column", "add_column", "add_column", "add_constraint",
      "create_index", "create_index", "create_index", "create_index", "add_constraint",
    ]);
    const claimsTable = statements.find((s) => s.startsWith('CREATE TABLE "claims"'))!;
    expect(makeIdempotent(claimsTable)).toMatch(/^CREATE TABLE IF NOT EXISTS "claims"/);
    const addColumn = statements.find((s) => s.includes('ADD COLUMN "active"'))!;
    expect(makeIdempotent(addColumn)).toContain('ADD COLUMN IF NOT EXISTS "active"');
    const index = statements.find((s) => s.includes('CREATE INDEX "device_tokens_owner"'))!;
    expect(makeIdempotent(index)).toContain("CREATE INDEX IF NOT EXISTS");
  });

  it("reconoce tipos y restricciones por nombre para omitirlos si ya existen", () => {
    expect(schemaObject('CREATE TYPE "public"."claim_status" AS ENUM(\'pending\')', "create_type"))
      .toEqual({ schema: "public", name: "claim_status" });
    expect(schemaObject('ALTER TABLE "driver_earnings" ADD CONSTRAINT "driver_earnings_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id")', "add_constraint"))
      .toEqual({ table: "driver_earnings", name: "driver_earnings_driver_id_drivers_id_fk" });
    expect(statementKind('ALTER TABLE "driver_earnings" DROP CONSTRAINT "x"')).toBe("drop_constraint");
    expect(statementKind("SELECT 1")).toBe("other");
  });

  it("clasifica sentencias precedidas por comentarios (caso real de 0009)", () => {
    const commentedTable = '-- comentario\n-- otra línea\nCREATE TABLE "commission_entries" (\n  "id" serial\n);';
    expect(statementKind(commentedTable)).toBe("create_table");
    expect(makeIdempotent(commentedTable)).toMatch(/^CREATE TABLE IF NOT EXISTS "commission_entries"/);
    const commentedFn = '-- Prevent reassigning\nCREATE FUNCTION "record_commission_on_delivery"()\nRETURNS trigger';
    expect(statementKind(commentedFn)).toBe("create_function");
    expect(statementKind('-- nota\nSELECT 1')).toBe("other");
  });

  it("la migración 0015 entra al plan y las funciones se reemplazan siempre", () => {
    const journal = JSON.parse(readFileSync(path.resolve("db/migrations/meta/_journal.json"), "utf8"));
    const entries = upgradeEntries(journal.entries);
    const entry15 = entries.find((entry: { tag: string }) => entry.tag.startsWith("0015_"));
    expect(entry15).toBeDefined();
    const sql = readFileSync(path.resolve(`db/migrations/${entry15.tag}.sql`), "utf8");
    const statements: string[] = sql.split("--> statement-breakpoint").map((s: string) => s.trim()).filter(Boolean);
    const kinds: string[] = statements.map((statement) => statementKind(statement) as string);
    // El runner no debe omitir las funciones contables por "ya existir": son CREATE OR REPLACE.
    expect(kinds.filter((kind) => kind === "replace_function")).toHaveLength(2);
    expect(kinds.filter((kind) => kind === "create_function")).toHaveLength(0);
    expect(kinds).toContain("create_table");
    expect(kinds.filter((kind) => kind === "add_column")).toHaveLength(5);
  });

  it("la migración 0016 (pagos y estados por comercio) clasifica valores de enum idempotentes", () => {
    const journal = JSON.parse(readFileSync(path.resolve("db/migrations/meta/_journal.json"), "utf8"));
    const entries = upgradeEntries(journal.entries);
    const entry16 = entries.find((entry: { tag: string }) => entry.tag.startsWith("0016_"));
    expect(entry16).toBeDefined();
    const sql = readFileSync(path.resolve(`db/migrations/${entry16.tag}.sql`), "utf8");
    const statements: string[] = sql.split("--> statement-breakpoint").map((s: string) => s.trim()).filter(Boolean);
    const kinds: string[] = statements.map((statement) => statementKind(statement) as string);
    expect(kinds.filter((kind) => kind === "add_enum_value")).toHaveLength(3);
    expect(kinds.filter((kind) => kind === "create_table")).toHaveLength(3);
    expect(kinds.filter((kind) => kind === "create_index")).toHaveLength(5);
    const uniqueIndex = statements.find((statement) => statement.includes("orders_one_active_per_driver"))!;
    expect(makeIdempotent(uniqueIndex)).toContain("CREATE UNIQUE INDEX IF NOT EXISTS");
    const enumStatement = statements.find((statement) => statementKind(statement) === "add_enum_value")!;
    expect(schemaObject(enumStatement, "add_enum_value")).toEqual({ schema: "public", name: "order_commerce_status_enum", value: "pending" });
  });

  it("la migración 0017 (liquidaciones, conciliación y alertas) entra al plan con 4 tablas", () => {
    const journal = JSON.parse(readFileSync(path.resolve("db/migrations/meta/_journal.json"), "utf8"));
    const entries = upgradeEntries(journal.entries);
    const entry17 = entries.find((entry: { tag: string }) => entry.tag.startsWith("0017_"));
    expect(entry17).toBeDefined();
    const sql = readFileSync(path.resolve(`db/migrations/${entry17.tag}.sql`), "utf8");
    const statements: string[] = sql.split("--> statement-breakpoint").map((s: string) => s.trim()).filter(Boolean);
    const kinds: string[] = statements.map((statement) => statementKind(statement) as string);
    expect(kinds.filter((kind) => kind === "create_table")).toHaveLength(4);
    expect(kinds.filter((kind) => kind === "create_index")).toHaveLength(5);
    expect(statements.some((statement) => statement.includes("ON CONFLICT") && statement.includes("settlement_periodicity"))).toBe(true);
  });

  it("la migración 0018 (outbox) entra al plan con tabla, índices y reemplazo de restricción", () => {
    const journal = JSON.parse(readFileSync(path.resolve("db/migrations/meta/_journal.json"), "utf8"));
    const entries = upgradeEntries(journal.entries);
    const entry18 = entries.find((entry: { tag: string }) => entry.tag.startsWith("0018_"));
    expect(entry18).toBeDefined();
    const sql = readFileSync(path.resolve(`db/migrations/${entry18.tag}.sql`), "utf8");
    const statements: string[] = sql.split("--> statement-breakpoint").map((s: string) => s.trim()).filter(Boolean);
    const kinds: string[] = statements.map((statement) => statementKind(statement) as string);
    expect(kinds.filter((kind) => kind === "create_table")).toHaveLength(1);
    expect(kinds.filter((kind) => kind === "create_index")).toHaveLength(2);
    expect(kinds.filter((kind) => kind === "drop_constraint")).toHaveLength(1);
    expect(kinds.filter((kind) => kind === "add_constraint")).toHaveLength(1);
    expect(statements.some((statement) => statement.includes("outbox_events") && statement.includes("idempotency_key"))).toBe(true);
  });

  it("la migración 0019 (versiones de sesión) entra al plan", () => {
    const journal = JSON.parse(readFileSync(path.resolve("db/migrations/meta/_journal.json"), "utf8"));
    const entries = upgradeEntries(journal.entries);
    const entry19 = entries.find((entry: { tag: string }) => entry.tag.startsWith("0019_"));
    expect(entry19).toBeDefined();
    const sql = readFileSync(path.resolve(`db/migrations/${entry19.tag}.sql`), "utf8");
    const statements: string[] = sql.split("--> statement-breakpoint").map((s: string) => s.trim()).filter(Boolean);
    const kinds: string[] = statements.map((statement) => statementKind(statement) as string);
    expect(kinds.filter((kind) => kind === "create_table")).toHaveLength(1);
    expect(statements.some((statement) => statement.includes('CREATE TABLE "auth_session_versions"') && statement.includes("subject_id"))).toBe(true);
  });

  it("la migración 0020 (idempotencia de compra y confirmación del cliente) entra al plan", () => {
    const journal = JSON.parse(readFileSync(path.resolve("db/migrations/meta/_journal.json"), "utf8"));
    const entries = upgradeEntries(journal.entries);
    const entry20 = entries.find((entry: { tag: string }) => entry.tag.startsWith("0020_"));
    expect(entry20).toBeDefined();
    const sql = readFileSync(path.resolve(`db/migrations/${entry20.tag}.sql`), "utf8");
    const statements: string[] = sql.split("--> statement-breakpoint").map((s: string) => s.trim()).filter(Boolean);
    const kinds: string[] = statements.map((statement) => statementKind(statement) as string);
    expect(kinds.filter((kind) => kind === "create_table")).toHaveLength(1);
    expect(kinds.filter((kind) => kind === "add_column")).toHaveLength(1);
    expect(kinds.filter((kind) => kind === "create_index")).toHaveLength(1);
    expect(statements.some((statement) => statement.includes("orders_client_reference_unique"))).toBe(true);
  });
});
