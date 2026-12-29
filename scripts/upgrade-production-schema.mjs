import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { upgradeEntries, stripLeadingComments, statementKind, makeIdempotent, schemaObject } from "./upgrade-plan.mjs";

const migrations = new URL("../db/migrations/", import.meta.url);
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("[schema-upgrade] DATABASE_URL no está configurada");
  process.exit(1);
}

const base = {
  users: ["id", "role"],
  categories: ["id"],
  commerces: ["id", "name", "commission_rate", "merchant_user_id", "status", "is_open"],
  products: ["id", "commerce_id", "is_available", "unit_type"],
  customers: ["id", "phone"],
  drivers: ["id", "name", "commission_rate"],
  driver_earnings: ["id", "order_id", "driver_id", "amount", "type"],
  orders: ["id", "customer_id", "driver_id", "payment_method", "payment_receipt", "delivery_fee", "status", "created_at", "updated_at", "commerce_settled", "driver_settled"],
  order_items: ["id", "order_id", "commerce_id", "product_id", "total"],
  order_status_history: ["order_id", "status", "created_at"],
  order_commerce_status: ["order_id", "commerce_id", "status"],
  app_settings: ["key"],
};
const additions = {
  customer_otp_challenges: ["id", "phone_digest", "provider_otp_id", "purpose", "created_at", "expires_at", "ready", "attempts", "used"],
  account_deletion_requests: ["id", "reference", "account_role", "account_contact", "created_at", "verified_at", "verified_by", "closed_at", "closed_by", "outcome", "executed_at"],
  commerces: ["whatsapp"],
  orders: ["transfer_recipient", "delivery_lat", "delivery_lng", "original_total", "definitive_total", "driver_rate_snapshot", "client_reference"],
  order_confirmations: ["id", "order_id", "customer_id", "response", "comment", "incident_id", "created_at"],
  order_items: ["rejected_at", "rejection_reason"],
  payment_receipts: ["id", "order_id", "receipt", "mime_type", "size_bytes", "bank_reference", "amount_cents", "status", "review_note", "reviewed_by", "reviewed_at", "approved_amount_cents", "created_at"],
  order_collections: ["id", "order_id", "collector_type", "collector_id", "amount_cents", "method", "reference", "verified", "confirmed_at"],
  incidents: ["id", "order_id", "reported_by_type", "reported_by_id", "reported_by_name", "category", "description", "status", "resolution", "resolved_by", "created_at", "updated_at", "closed_at"],
  settlements: ["id", "reference", "periodicity", "period_start", "period_end", "timezone", "status", "total_cents", "entries_count", "confirmed_by", "confirmed_at", "cancelled_at", "created_at"],
  settlement_items: ["id", "settlement_id", "commission_entry_id", "party_type", "party_id", "party_name", "direction", "amount_cents"],
  reconciliation_runs: ["id", "ran_at", "ok", "checked_orders", "issues_count", "issues_json", "triggered_by", "alerts_created"],
  system_alerts: ["id", "type", "severity", "title", "message", "reference", "status", "created_at", "acknowledged_by", "acknowledged_at"],
  outbox_events: ["id", "idempotency_key", "channel", "payload", "status", "attempts", "max_attempts", "available_at", "locked_at", "processed_at", "last_error", "created_at"],
  auth_session_versions: ["id", "role", "subject_id", "version", "updated_at"],
  commercial_team: ["id", "name", "email", "password_hash", "active", "session_version", "failed_attempts", "locked_until", "created_at"],
  commission_entries: ["id", "order_id", "party_type", "party_id", "party_name", "direction", "amount", "delivered_at", "settled", "settled_at", "settled_by"],
  claims: ["id", "reference", "type", "status", "country", "reporter_name", "reporter_contact", "order_reference", "subject", "detail", "resolution", "handled_by", "created_at", "updated_at", "closed_at"],
  device_tokens: ["id", "role", "owner_id", "token", "platform", "created_at", "last_seen_at"],
  financial_movements: ["id", "reference", "order_id", "party_type", "party_id", "party_name", "category", "amount_cents", "currency", "reason", "legacy", "requires_reconciliation", "created_by", "created_at"],
  order_commerce_financials: ["id", "order_id", "commerce_id", "subtotal_cents", "commission_rate", "accepted_cents", "commission_cents", "created_at", "updated_at"],
  drivers: ["active"],
  products: ["archived_at"],
};
const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 10000 });
let phase = "connect";
async function columns() {
  const { rows } = await client.query(`select table_name, column_name from information_schema.columns
    where table_schema = 'public' and table_name = any($1::text[])`, [[...new Set([...Object.keys(base), ...Object.keys(additions)])]]);
  return new Set(rows.map(({ table_name, column_name }) => `${table_name}.${column_name}`));
}
const missing = (required, actual) => Object.entries(required).flatMap(([table, cols]) => cols.map(c => `${table}.${c}`)).filter(c => !actual.has(c));

async function ledgerReady() {
  const { rows: [row] } = await client.query(`
    select exists (
      select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
      join pg_proc p on p.oid = t.tgfoid join pg_namespace pn on pn.oid = p.pronamespace
      where n.nspname = 'public' and c.relname = 'orders' and t.tgname = 'orders_record_commissions_on_delivery'
        and t.tgenabled in ('O', 'A') and not t.tgisinternal and pn.nspname = 'public' and p.proname = 'record_commission_on_delivery'
    ) as trigger_ok,
    to_regprocedure('public.record_order_commissions(public.orders,timestamp without time zone)') is not null as writer_ok`);
  return row.trigger_ok && row.writer_ok;
}

async function typeExists(schema, name) {
  const { rows: [row] } = await client.query(
    `select 1 as present from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname = $1 and t.typname = $2`,
    [schema, name],
  );
  return !!row;
}

async function enumValueExists(schema, type, value) {
  const { rows: [row] } = await client.query(
    `select 1 as present from pg_enum e join pg_type t on t.oid = e.enumtypid
     join pg_namespace n on n.oid = t.typnamespace where n.nspname = $1 and t.typname = $2 and e.enumlabel = $3`,
    [schema, type, value],
  );
  return !!row;
}

async function constraintExists(table, name) {
  const { rows: [row] } = await client.query(
    `select 1 as present from pg_constraint con join pg_class c on c.oid = con.conrelid
     join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = $1 and con.conname = $2`,
    [table, name],
  );
  return !!row;
}

async function functionExists(signatures) {
  for (const signature of signatures) {
    const { rows: [row] } = await client.query("SELECT to_regprocedure($1) IS NOT NULL AS present", [signature]);
    if (row.present) return true;
  }
  return false;
}

try {
  await client.connect();
  await client.query("BEGIN");
  await client.query("SET LOCAL search_path = public, pg_catalog");
  await client.query("SET LOCAL lock_timeout = '7s'");
  await client.query("SET LOCAL statement_timeout = '75s'");
  // Serialize upgrades across rollouts; do not update or delete legacy rows.
  await client.query("SELECT pg_advisory_xact_lock(624793113, 820268)");
  phase = "inspect";
  const already = await columns();
  const missingBase = missing(base, already);
  if (missingBase.length) {
    console.error("[schema-upgrade] faltan columnas de la versión anterior:", missingBase.join(", "));
    throw new Error("BASELINE_MISMATCH");
  }
  phase = "customer-otp-preflight";
  if (!process.env.NEUROAPI_KEY?.trim()) {
    throw Object.assign(new Error("Missing OTP key"), { code: "NEUROAPI_KEY_MISSING" });
  }
  // Before making OTP mandatory, reject an ambiguous legacy account set. This is
  // read-only: never guess the country or merge accounts from matching suffixes.
  const { rows: [audit] } = await client.query(`
    WITH phones AS (
      SELECT regexp_replace(btrim(coalesce(phone, '')), '[ .()-]', '', 'g') AS canonical FROM customers
    ), duplicates AS (
      SELECT canonical FROM phones WHERE canonical ~ '^[+][1-9][0-9]{7,14}$'
      GROUP BY canonical HAVING count(*) > 1
    )
    SELECT count(*) FILTER (WHERE NOT (
      canonical ~ '^[+][1-9][0-9]{7,14}$'
      AND (canonical NOT LIKE '+56%' OR canonical ~ '^[+]56[0-9]{9}$')
    ))::int AS incompatible, (SELECT count(*)::int FROM duplicates) AS duplicate_groups
    FROM phones
  `);
  if (audit.incompatible || audit.duplicate_groups) {
    console.warn("[customer-otp-preflight] requires review:", JSON.stringify(audit));
    throw Object.assign(new Error("Legacy phone audit requires review"), { code: "CUSTOMER_PHONES_NEED_REVIEW" });
  }
  console.info("[customer-otp-preflight] compatible phone formats and no duplicates");
  phase = "inspect";
  const pending = missing(additions, already);
  const ready = await ledgerReady();
  const journal = JSON.parse(await readFile(new URL("meta/_journal.json", migrations), "utf8"));
  const registry = await client.query("SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS exists");
  // Migraciones del journal todavía no registradas (p. ej. datos como la purga 0021) aunque el
  // esquema de columnas ya esté completo: deben ejecutarse igual.
  let unregistered = [];
  if (registry.rows[0]?.exists) {
    const appliedRows = await client.query("SELECT created_at FROM drizzle.__drizzle_migrations");
    const appliedWhen = new Set(appliedRows.rows.map((row) => String(row.created_at)));
    unregistered = upgradeEntries(journal.entries).filter((entry) => !appliedWhen.has(String(entry.when)));
  }
  if (!pending.length && ready && unregistered.length === 0) {
    await client.query("COMMIT");
    console.info("[schema-upgrade] esquema compatible; no se cambiaron datos");
  } else {
    console.info("[schema-upgrade] completando esquema:", pending.join(", ") || "trigger de comisiones",
      unregistered.length ? `(migraciones pendientes: ${unregistered.map((entry) => entry.tag).join(", ")})` : "");
    // Every journal entry from the baseline onwards is applied. Each statement is
    // checked against the catalog first so a base upgraded with db:push (no
    // migration registry) and a base upgraded by this script converge.
    for (const entry of upgradeEntries(journal.entries)) {
      phase = entry.tag;
      const original = await readFile(new URL(entry.tag + ".sql", migrations), "utf8");
      for (let statement of original.split("--> statement-breakpoint")) {
        statement = stripLeadingComments(statement);
        if (!statement) continue;
        const kind = statementKind(statement);
        if (kind === "create_type") {
          const target = schemaObject(statement, kind);
          if (target && await typeExists(target.schema, target.name)) continue;
          await client.query(statement);
          continue;
        }
        if (kind === "replace_function") {
          // CREATE OR REPLACE debe ejecutarse siempre: actualiza funciones contables existentes.
          await client.query(statement);
          continue;
        }
        if (kind === "add_enum_value") {
          const target = schemaObject(statement, kind);
          if (target && await enumValueExists(target.schema, target.name, target.value)) continue;
          await client.query(statement);
          continue;
        }
        if (kind === "create_function") {
          const isCommissions = statement.includes('CREATE FUNCTION "record_order_commissions"');
          const signatures = isCommissions
            ? ["public.record_order_commissions(public.orders,timestamp without time zone)", "public.record_order_commissions(orders,timestamp without time zone)"]
            : ["public.record_commission_on_delivery()"];
          if (await functionExists(signatures)) continue;
          await client.query(statement);
          continue;
        }
        if (kind === "create_trigger") {
          if (await ledgerReady()) continue;
          await client.query(statement);
          continue;
        }
        if (kind === "drop_constraint") {
          const target = schemaObject(statement, kind);
          if (target && !(await constraintExists(target.table, target.name))) continue;
          await client.query(statement);
          continue;
        }
        if (kind === "add_constraint") {
          const target = schemaObject(statement, kind);
          if (target && await constraintExists(target.table, target.name)) continue;
          await client.query(statement);
          continue;
        }
        await client.query(makeIdempotent(statement));
      }
      if (registry.rows[0]?.exists) {
        await client.query(`INSERT INTO drizzle.__drizzle_migrations (hash,created_at)
          SELECT $1,$2 WHERE NOT EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at=$2)`,
        [createHash("sha256").update(original).digest("hex"), entry.when]);
      }
    }
    // La 0006 quedó fuera de la ventana de upgrade porque su esquema suele estar aplicado por
    // db:push en instalaciones base. Si sus objetos ya existen, se registra en el historial para
    // que drizzle.__drizzle_migrations coincida con el journal completo (0000–0020).
    if (registry.rows[0]?.exists) {
      const baseline = journal.entries.find((entry) => entry.idx === 6);
      if (baseline) {
        const markers = await client.query(`
          SELECT
            (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND column_name='fcm_token' AND table_name IN ('customers','drivers','users')) AS fcm,
            (SELECT count(*) FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='order_status' AND e.enumlabel IN ('pending_payment','payment_rejected')) AS enums,
            (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='order_items' AND column_name='quantity' AND data_type='numeric' AND numeric_scale=3) AS qty,
            (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='orders' AND column_name IN ('payment_receipt','commerce_settled','driver_settled')) AS orders,
            (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='products' AND column_name='unit_type') AS unit
        `);
        const m = markers.rows[0];
        if (m && Number(m.fcm) === 3 && Number(m.enums) === 2 && Number(m.qty) === 1 && Number(m.orders) === 3 && Number(m.unit) === 1) {
          const original = await readFile(new URL(baseline.tag + ".sql", migrations), "utf8");
          await client.query(`INSERT INTO drizzle.__drizzle_migrations (hash,created_at)
            SELECT $1,$2 WHERE NOT EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at=$2)`,
          [createHash("sha256").update(original).digest("hex"), baseline.when]);
        }
      }
    }
    phase = "verify";
    const remaining = missing(additions, await columns());
    if (remaining.length || !await ledgerReady()) throw new Error("SCHEMA_INCOMPLETE");
    await client.query("COMMIT");
    console.info("[schema-upgrade] actualizado; comercios y pedidos existentes conservados");
  }
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  const code = typeof error?.code === "string" && /^[A-Z0-9_]+$/.test(error.code) ? error.code : "UPGRADE_FAILED";
  // Do not log raw connection errors, SQL parameters or customer data.
  console.error("[schema-upgrade] no se inició la app:", phase, code);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
