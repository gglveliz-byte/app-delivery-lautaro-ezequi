#!/usr/bin/env node
// Backfill idempotente del libro financiero para pedidos entregados antes de 0015.
// Uso:
//   node scripts/backfill-financial-ledger.mjs            (dry-run: no guarda cambios)
//   node scripts/backfill-financial-ledger.mjs --apply    (aplica y confirma)
import pg from "pg";

const args = process.argv.slice(2);
if (args.includes("--help")) {
  console.log("node scripts/backfill-financial-ledger.mjs [--apply] [--limit N]");
  process.exit(0);
}
const apply = args.includes("--apply");
const limitIndex = args.indexOf("--limit");
const limit = limitIndex >= 0 ? Number(args[limitIndex + 1]) : null;
if (limitIndex >= 0 && (!Number.isInteger(limit) || limit < 1)) {
  console.error("[backfill] --limit requiere un entero positivo");
  process.exit(1);
}
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("[backfill] DATABASE_URL no está configurada");
  process.exit(1);
}

const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 10000 });

try {
  await client.connect();
  const readiness = await client.query(`
    SELECT to_regclass('public.financial_movements') IS NOT NULL AS movements,
           to_regclass('public.order_commerce_financials') IS NOT NULL AS snapshots,
           to_regprocedure('public.record_order_commissions(public.orders,timestamp without time zone)') IS NOT NULL AS writer`);
  const ready = readiness.rows[0];
  if (!ready.movements || !ready.snapshots || !ready.writer) {
    throw Object.assign(new Error("schema not ready"), { code: "SCHEMA_NOT_READY" });
  }

  await client.query("BEGIN");
  await client.query("SET LOCAL lock_timeout = '7s'");
  await client.query("SET LOCAL statement_timeout = '120s'");
  // Evita backfills simultáneos.
  await client.query("SELECT pg_advisory_xact_lock(624793113, 820269)");

  const delivered = await client.query("SELECT count(*)::int AS total FROM orders WHERE status = 'delivered'");
  const candidateSql = `
    SELECT o.id
    FROM orders o
    WHERE o.status = 'delivered'
      AND COALESCE(o.definitive_total, o.total) > 0
      AND (
        NOT EXISTS (SELECT 1 FROM financial_movements fm WHERE fm.order_id = o.id AND fm.category = 'billing')
        OR NOT EXISTS (SELECT 1 FROM financial_movements fm WHERE fm.order_id = o.id AND fm.category = 'collection')
      )
    ORDER BY o.id
    ${limit ? "LIMIT " + limit : ""}`;
  const candidates = (await client.query(candidateSql)).rows.map((row) => row.id);

  let insertedMovements = 0;
  let insertedCommissionEntries = 0;
  let legacyMarked = 0;
  let requiresReconciliation = 0;

  for (const orderId of candidates) {
    const beforeMovements = await client.query("SELECT COALESCE(MAX(id), 0)::int AS max_id FROM financial_movements WHERE order_id = $1", [orderId]);
    const beforeEntries = await client.query("SELECT COALESCE(MAX(id), 0)::int AS max_id FROM commission_entries WHERE order_id = $1", [orderId]);
    // Se usa la misma función del trigger: crea snapshot si falta y escribe de forma idempotente.
    await client.query(`
      SELECT record_order_commissions(o, COALESCE(h.delivered_at, o.updated_at, o.created_at))
      FROM orders o
      LEFT JOIN (
        SELECT order_id, MAX(created_at) AS delivered_at
        FROM order_status_history WHERE status = 'delivered' GROUP BY order_id
      ) h ON h.order_id = o.id
      WHERE o.id = $1`, [orderId]);
    // Los movimientos reconstruidos son legados; los saldos cerrados sin fecha/responsable
    // quedan marcados para conciliación administrativa (no se liquidan automáticamente).
    const marked = await client.query(`
      UPDATE financial_movements fm
      SET legacy = true,
          requires_reconciliation = true
      WHERE fm.order_id = $1
        AND fm.id > $2
        AND EXISTS (
          SELECT 1 FROM commission_entries ce
          WHERE ce.order_id = fm.order_id AND ce.settled = true AND ce.settled_at IS NULL
        )
      RETURNING id`, [orderId, beforeMovements.rows[0].max_id]);
    await client.query("UPDATE financial_movements SET legacy = true WHERE order_id = $1 AND id > $2", [orderId, beforeMovements.rows[0].max_id]);
    const inserted = await client.query("SELECT count(*)::int AS total FROM financial_movements WHERE order_id = $1 AND id > $2", [orderId, beforeMovements.rows[0].max_id]);
    const insertedEntries = await client.query("SELECT count(*)::int AS total FROM commission_entries WHERE order_id = $1 AND id > $2", [orderId, beforeEntries.rows[0].max_id]);
    const legacyRows = await client.query("SELECT count(*)::int AS total FROM financial_movements WHERE order_id = $1 AND id > $2 AND legacy = true", [orderId, beforeMovements.rows[0].max_id]);
    insertedMovements += inserted.rows[0].total;
    insertedCommissionEntries += insertedEntries.rows[0].total;
    legacyMarked += legacyRows.rows[0].total;
    requiresReconciliation += marked.rowCount ?? 0;
  }

  const totals = await client.query(`
    SELECT category, count(*)::int AS movements, COALESCE(SUM(amount_cents), 0)::bigint AS net_cents
    FROM financial_movements
    GROUP BY category ORDER BY category`);

  // En dry-run se revierte todo; en --apply se confirma.
  await client.query(apply ? "COMMIT" : "ROLLBACK");

  console.log(JSON.stringify({
    mode: apply ? "apply" : "dry-run",
    deliveredOrders: delivered.rows[0].total,
    ordersMissingLedger: candidates.length,
    processedOrders: candidates.length,
    insertedMovements,
    insertedCommissionEntries,
    legacyMarked,
    requiresReconciliation,
    totalsByCategory: totals.rows,
  }, null, 2));
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  const code = typeof error?.code === "string" && /^[A-Z0-9_]+$/.test(error.code) ? error.code : "BACKFILL_FAILED";
  console.error("[backfill] error:", code, error?.message ? String(error.message).slice(0, 200) : "");
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
