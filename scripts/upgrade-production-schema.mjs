import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";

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
  account_deletion_requests: ["id", "reference", "account_role", "account_contact", "created_at", "verified_at", "verified_by", "closed_at", "closed_by", "outcome"],
  commerces: ["whatsapp"],
  orders: ["transfer_recipient", "delivery_lat", "delivery_lng"],
  commercial_team: ["id", "name", "email", "password_hash", "active", "session_version", "failed_attempts", "locked_until", "created_at"],
  commission_entries: ["id", "order_id", "party_type", "party_id", "party_name", "direction", "amount", "delivered_at", "settled", "settled_at", "settled_by"],
};
const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 10000 });
let phase = "connect";
async function columns() {
  const { rows } = await client.query(`select table_name, column_name from information_schema.columns
    where table_schema = 'public' and table_name = any($1::text[])`, [[...new Set([...Object.keys(base), ...Object.keys(additions)])]]);
  return new Set(rows.map(({table_name, column_name}) => `${table_name}.${column_name}`));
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
  if (!pending.length && ready) {
    await client.query("COMMIT");
    console.info("[schema-upgrade] esquema compatible; no se cambiaron datos");
  } else {
    console.info("[schema-upgrade] completando esquema:", pending.join(", ") || "trigger de comisiones");
    const journal = JSON.parse(await readFile(new URL("meta/_journal.json", migrations), "utf8"));
    const { rows: [registry] } = await client.query("SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS exists");
    const previous = registry.exists
      ? (await client.query("SELECT MAX(created_at) AS latest FROM drizzle.__drizzle_migrations")).rows[0].latest
      : null;

    for (const entry of journal.entries.filter(entry => entry.idx >= 7 && entry.idx <= 13)) {
      phase = entry.tag;
      const original = await readFile(new URL(entry.tag + ".sql", migrations), "utf8");
      for (let statement of original.split("--> statement-breakpoint")) {
        if (!statement.trim()) continue;
        // A deploy that previously used db:push may have columns/tables but no trigger.
        statement = statement.replace(/\bCREATE TABLE "(commercial_team|commission_entries|account_deletion_requests|customer_otp_challenges)"/, 'CREATE TABLE IF NOT EXISTS "$1"')
          .replace(/\bADD COLUMN "(whatsapp|delivery_lat|delivery_lng|provider_otp_id)"/, 'ADD COLUMN IF NOT EXISTS "$1"')
          .replace(/\bCREATE INDEX "(commission_entries_[a-z_]+|account_deletion_contact_idx|customer_otp_[a-z_]+)"/, 'CREATE INDEX IF NOT EXISTS "$1"');
        if (statement.includes("CREATE FUNCTION")) {
          const fn = statement.includes('CREATE FUNCTION "record_order_commissions"')
            ? "public.record_order_commissions(public.orders,timestamp without time zone)"
            : "public.record_commission_on_delivery()";
          const { rows: [row] } = await client.query("SELECT to_regprocedure($1) IS NOT NULL AS exists", [fn]);
          if (row.exists) continue;
        }
        if (statement.includes("CREATE TRIGGER") && await ledgerReady()) continue;
        await client.query(statement);
      }
      if (previous != null && Number(previous) >= journal.entries[6].when) {
        await client.query(`INSERT INTO drizzle.__drizzle_migrations (hash,created_at)
          SELECT $1,$2 WHERE NOT EXISTS (SELECT 1 FROM drizzle.__drizzle_migrations WHERE created_at=$2)`,
        [createHash("sha256").update(original).digest("hex"), entry.when]);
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
