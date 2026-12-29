import { randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import {
  appSettings,
  commissionEntries,
  reconciliationRuns,
  settlementItems,
  settlements,
  systemAlerts,
} from "@db/schema";
import { moneyToCents } from "@contracts/money";
import { getDb } from "./queries/connection";
import { assertOrdersReconciledInTx, reconcileOrderInTx } from "./financials";
import { emit } from "./outbox";

export type SettlementPeriodicity = "manual" | "daily" | "weekly" | "biweekly" | "monthly";
export type LocalDate = { y: number; m: number; d: number };
export const DEFAULT_TIMEZONE = "America/Guayaquil";

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function isValidPeriodicity(value: string): value is SettlementPeriodicity {
  return ["manual", "daily", "weekly", "biweekly", "monthly"].includes(value);
}

export function localDateInZone(date: Date, timeZone: string): LocalDate {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return { y: read("year"), m: read("month"), d: read("day") };
}

function offsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(date);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(read("year"), read("month") - 1, read("day"), read("hour") % 24, read("minute"), read("second"));
  return asUtc - date.getTime();
}

/** Instante UTC de la medianoche local (00:00) de una fecha en la zona horaria indicada. */
export function localMidnightToUtc(date: LocalDate, timeZone: string): Date {
  const target = Date.UTC(date.y, date.m - 1, date.d, 0, 0, 0);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const offset = offsetMs(new Date(guess), timeZone);
    const next = target - offset;
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

function addDays(date: LocalDate, days: number): LocalDate {
  const dt = new Date(Date.UTC(date.y, date.m - 1, date.d + days));
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

function daysBetween(a: LocalDate, b: LocalDate): number {
  return Math.floor((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86_400_000);
}

/** 0 = domingo … 6 = sábado */
export function localWeekday(date: LocalDate): number {
  return new Date(Date.UTC(date.y, date.m - 1, date.d)).getUTCDay();
}

/**
 * Periodo inmediatamente anterior ya cerrado, calculado en la zona horaria configurada:
 * - daily: día local anterior (00:00 a 00:00 local)
 * - weekly: semana anterior de lunes a lunes (hora local)
 * - biweekly: bloques de 14 días alineados a lunes desde 1970-01-05 (hora local)
 * - monthly: mes calendario anterior (hora local)
 */
export function previousPeriodBounds(
  periodicity: Exclude<SettlementPeriodicity, "manual">,
  now: Date,
  timeZone: string,
): { start: Date; end: Date } {
  const today = localDateInZone(now, timeZone);
  let startDate: LocalDate;
  let endDate: LocalDate;
  if (periodicity === "daily") {
    endDate = today;
    startDate = addDays(today, -1);
  } else if (periodicity === "weekly") {
    const daysSinceMonday = (localWeekday(today) + 6) % 7;
    const currentStart = addDays(today, -daysSinceMonday);
    endDate = currentStart;
    startDate = addDays(currentStart, -7);
  } else if (periodicity === "biweekly") {
    const anchor: LocalDate = { y: 1970, m: 1, d: 5 }; // lunes
    const index = Math.floor(daysBetween(anchor, today) / 14);
    const currentStart = addDays(anchor, index * 14);
    endDate = currentStart;
    startDate = addDays(currentStart, -14);
  } else {
    endDate = { y: today.y, m: today.m, d: 1 };
    const previousMonth = new Date(Date.UTC(today.y, today.m - 2, 1));
    startDate = { y: previousMonth.getUTCFullYear(), m: previousMonth.getUTCMonth() + 1, d: 1 };
  }
  return { start: localMidnightToUtc(startDate, timeZone), end: localMidnightToUtc(endDate, timeZone) };
}

export async function getSettlementConfig(): Promise<{ periodicity: SettlementPeriodicity; timezone: string }> {
  const rows = await getDb().select().from(appSettings)
    .where(sql`${appSettings.key} IN ('settlement_periodicity', 'platform_timezone')`);
  const map = new Map(rows.map((row) => [row.key, row.value ?? ""]));
  const rawPeriodicity = map.get("settlement_periodicity") ?? "manual";
  const periodicity: SettlementPeriodicity = isValidPeriodicity(rawPeriodicity) ? rawPeriodicity : "manual";
  const rawTimezone = map.get("platform_timezone") ?? DEFAULT_TIMEZONE;
  const timezone = isValidTimeZone(rawTimezone) ? rawTimezone : DEFAULT_TIMEZONE;
  return { periodicity, timezone };
}

async function createMismatchAlertIfMissing(orderId: number, issues: string[]): Promise<boolean> {
  const db = getDb();
  const reference = `order:${orderId}`;
  const existing = await db.select({ id: systemAlerts.id }).from(systemAlerts).where(and(
    eq(systemAlerts.type, "reconciliation_mismatch"),
    eq(systemAlerts.reference, reference),
    eq(systemAlerts.status, "open"),
  )).limit(1);
  if (existing.length > 0) return false;
  await db.insert(systemAlerts).values({
    type: "reconciliation_mismatch",
    severity: "critical",
    title: `Diferencia contable en el pedido #${orderId}`,
    message: issues.join(" "),
    reference,
  });
  return true;
}

export type ReconciliationSummary = {
  runId: number;
  ok: boolean;
  checkedOrders: number;
  issues: Array<{ orderId: number; issues: string[] }>;
  alertsCreated: number;
};

/** Concilia los pedidos con asientos pendientes de liquidar y crea alertas persistentes (sin duplicados). */
export async function runReconciliation(opts: { triggeredBy?: "manual" | "schedule" } = {}): Promise<ReconciliationSummary> {
  const db = getDb();
  const triggeredBy = opts.triggeredBy ?? "manual";
  const checked = await db.transaction(async (tx) => {
    const rows = await tx.selectDistinct({ orderId: commissionEntries.orderId }).from(commissionEntries)
      .where(eq(commissionEntries.settled, false));
    const issues: Array<{ orderId: number; issues: string[] }> = [];
    for (const row of rows) {
      const result = await reconcileOrderInTx(tx, row.orderId);
      if (!result) {
        issues.push({ orderId: row.orderId, issues: ["El pedido no existe."] });
      } else if (result.status !== "delivered") {
        issues.push({ orderId: row.orderId, issues: [`El pedido no está entregado (${result.status}).`] });
      } else if (!result.ok) {
        issues.push({ orderId: row.orderId, issues: result.issues });
      }
    }
    return { checkedOrders: rows.length, issues };
  });

  let alertsCreated = 0;
  for (const issue of checked.issues) {
    if (await createMismatchAlertIfMissing(issue.orderId, issue.issues)) alertsCreated++;
  }
  const [run] = await db.insert(reconciliationRuns).values({
    ok: checked.issues.length === 0,
    checkedOrders: checked.checkedOrders,
    issuesCount: checked.issues.length,
    issuesJson: checked.issues.length ? JSON.stringify(checked.issues.slice(0, 100)) : null,
    triggeredBy,
    alertsCreated,
  }).returning({ id: reconciliationRuns.id });

  if (checked.issues.length > 0) {
    emit("admin:alerts", {
      type: "admin_alert",
      message: `Conciliación contable: ${checked.issues.length} pedido(s) con diferencias pendientes de resolver.`,
      orderId: checked.issues[0]?.orderId,
    });
  }
  return { runId: run.id, ok: checked.issues.length === 0, checkedOrders: checked.checkedOrders, issues: checked.issues, alertsCreated };
}

export type SettlementCycleResult =
  | { skipped: true; reason: "manual" | "already_exists" | "no_entries"; settlementId?: number; periodStart: string; periodEnd: string; blockedOrders?: number[] }
  | {
      skipped: false;
      settlementId: number;
      reference: string;
      periodicity: Exclude<SettlementPeriodicity, "manual">;
      timezone: string;
      periodStart: string;
      periodEnd: string;
      entriesCount: number;
      totalCents: number;
      blockedOrders: number[];
    };

/**
 * Prepara (no confirma) la liquidación del último periodo cerrado según la periodicidad y zona horaria
 * configuradas en app_settings. Es idempotente por periodo y excluye asientos de pedidos que no cuadran.
 */
export async function runSettlementCycle(opts: { now?: Date } = {}): Promise<SettlementCycleResult> {
  const now = opts.now ?? new Date();
  const db = getDb();
  const config = await getSettlementConfig();
  if (config.periodicity === "manual") {
    return { skipped: true, reason: "manual", periodStart: "", periodEnd: "" };
  }
  const periodicity = config.periodicity;
  const bounds = previousPeriodBounds(periodicity, now, config.timezone);
  const periodStart = bounds.start.toISOString();
  const periodEnd = bounds.end.toISOString();

  const created = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(624793113, 820270)`);
    const duplicate = await tx.select({ id: settlements.id }).from(settlements).where(and(
      eq(settlements.periodicity, periodicity),
      eq(settlements.periodStart, bounds.start),
      eq(settlements.periodEnd, bounds.end),
      sql`${settlements.status} <> 'cancelled'`,
    )).limit(1);
    if (duplicate.length > 0) return { state: "already_exists" as const, settlementId: duplicate[0].id };

    const candidates = await tx.select().from(commissionEntries).where(and(
      eq(commissionEntries.settled, false),
      gte(commissionEntries.deliveredAt, bounds.start),
      lt(commissionEntries.deliveredAt, bounds.end),
      sql`NOT EXISTS (SELECT 1 FROM settlement_items si WHERE si.commission_entry_id = ${commissionEntries.id})`,
    ));
    const orderCache = new Map<number, { ok: boolean; issues: string[] }>();
    const accepted: typeof candidates = [];
    const blocked: Array<{ orderId: number; issues: string[] }> = [];
    for (const entry of candidates) {
      if (!orderCache.has(entry.orderId)) {
        const result = await reconcileOrderInTx(tx, entry.orderId);
        if (!result) orderCache.set(entry.orderId, { ok: false, issues: ["El pedido no existe."] });
        else if (result.status !== "delivered") orderCache.set(entry.orderId, { ok: false, issues: [`El pedido no está entregado (${result.status}).`] });
        else orderCache.set(entry.orderId, { ok: result.ok, issues: result.issues });
      }
      const state = orderCache.get(entry.orderId)!;
      if (state.ok) accepted.push(entry);
      else if (!blocked.some((item) => item.orderId === entry.orderId)) blocked.push({ orderId: entry.orderId, issues: state.issues });
    }
    if (accepted.length === 0) return { state: "no_entries" as const, blocked };

    const totalCents = accepted.reduce((sum, entry) => sum + moneyToCents(entry.amount), 0);
    const reference = `LIQ-${periodicity.toUpperCase()}-${periodStart.slice(0, 10)}-${randomBytes(3).toString("hex").toUpperCase()}`;
    const [batch] = await tx.insert(settlements).values({
      reference,
      periodicity,
      periodStart: bounds.start,
      periodEnd: bounds.end,
      timezone: config.timezone,
      totalCents,
      entriesCount: accepted.length,
    }).returning({ id: settlements.id });
    for (const entry of accepted) {
      await tx.insert(settlementItems).values({
        settlementId: batch.id,
        commissionEntryId: entry.id,
        partyType: entry.partyType,
        partyId: entry.partyId,
        partyName: entry.partyName,
        direction: entry.direction,
        amountCents: moneyToCents(entry.amount),
      });
    }
    return { state: "created" as const, settlementId: batch.id, reference, totalCents, entriesCount: accepted.length, blocked };
  });

  if (created.state === "already_exists") {
    return { skipped: true, reason: "already_exists", settlementId: created.settlementId, periodStart, periodEnd };
  }
  if (created.state === "no_entries") {
    for (const issue of created.blocked) await createMismatchAlertIfMissing(issue.orderId, issue.issues);
    return { skipped: true, reason: "no_entries", periodStart, periodEnd, blockedOrders: created.blocked.map((item) => item.orderId) };
  }

  const blockedOrders = created.blocked.map((item) => item.orderId);
  for (const issue of created.blocked) await createMismatchAlertIfMissing(issue.orderId, issue.issues);
  const message = `Liquidación ${created.reference} lista para revisión: ${created.entriesCount} asiento(s), $${(created.totalCents / 100).toFixed(2)} (${periodicity}, ${config.timezone}).`;
  await db.insert(systemAlerts).values({
    type: "settlement_ready",
    severity: "warning",
    title: `Liquidación pendiente de revisión: ${created.reference}`,
    message: blockedOrders.length > 0 ? `${message} ${blockedOrders.length} pedido(s) excluidos por diferencias contables.` : message,
    reference: `settlement:${created.settlementId}`,
  });
  emit("admin:alerts", { type: "admin_alert", message });
  return {
    skipped: false,
    settlementId: created.settlementId,
    reference: created.reference,
    periodicity,
    timezone: config.timezone,
    periodStart,
    periodEnd,
    entriesCount: created.entriesCount,
    totalCents: created.totalCents,
    blockedOrders,
  };
}

/** Confirma una liquidación pendiente: vuelve a conciliar y marca los asientos como saldados. */
export async function confirmSettlementRecord(id: number, adminId: number) {
  return getDb().transaction(async (tx) => {
    const [batch] = await tx.select().from(settlements).where(eq(settlements.id, id)).for("update");
    if (!batch) throw new TRPCError({ code: "NOT_FOUND", message: "Liquidación no encontrada." });
    if (batch.status !== "pending_review") {
      throw new TRPCError({ code: "CONFLICT", message: "La liquidación ya fue confirmada o cancelada." });
    }
    const items = await tx.select().from(settlementItems).where(eq(settlementItems.settlementId, id));
    if (items.length === 0) throw new TRPCError({ code: "BAD_REQUEST", message: "La liquidación no tiene asientos." });
    const entryIds = items.map((item) => item.commissionEntryId);
    // Reconciliación obligatoria antes de confirmar (bloquea si hay diferencias).
    await assertOrdersReconciledInTx(tx, entryIds);
    const entries = await tx.select().from(commissionEntries).where(inArray(commissionEntries.id, entryIds)).for("update");
    if (entries.length !== entryIds.length) {
      throw new TRPCError({ code: "CONFLICT", message: "Faltan asientos de la liquidación." });
    }
    if (entries.some((entry) => entry.settled)) {
      throw new TRPCError({ code: "CONFLICT", message: "Algunos asientos de la liquidación ya fueron saldados por otro medio." });
    }
    const now = new Date();
    await tx.update(commissionEntries).set({ settled: true, settledAt: now, settledBy: adminId })
      .where(inArray(commissionEntries.id, entryIds));
    await tx.update(settlements).set({ status: "confirmed", confirmedBy: adminId, confirmedAt: now }).where(eq(settlements.id, id));
    await tx.update(systemAlerts).set({ status: "acknowledged", acknowledgedBy: adminId, acknowledgedAt: now })
      .where(and(eq(systemAlerts.type, "settlement_ready"), eq(systemAlerts.reference, `settlement:${id}`), eq(systemAlerts.status, "open")));
    return { id, reference: batch.reference, settledCount: entries.length, totalCents: batch.totalCents };
  });
}

/** Cancela una liquidación pendiente y libera sus asientos para el siguiente ciclo. */
export async function cancelSettlementRecord(id: number) {
  return getDb().transaction(async (tx) => {
    const [batch] = await tx.select().from(settlements).where(eq(settlements.id, id)).for("update");
    if (!batch) throw new TRPCError({ code: "NOT_FOUND", message: "Liquidación no encontrada." });
    if (batch.status !== "pending_review") {
      throw new TRPCError({ code: "CONFLICT", message: "Solo se puede cancelar una liquidación pendiente de revisión." });
    }
    await tx.delete(settlementItems).where(eq(settlementItems.settlementId, id));
    const now = new Date();
    await tx.update(settlements).set({ status: "cancelled", cancelledAt: now }).where(eq(settlements.id, id));
    await tx.update(systemAlerts).set({ status: "acknowledged", acknowledgedAt: now })
      .where(and(eq(systemAlerts.type, "settlement_ready"), eq(systemAlerts.reference, `settlement:${id}`), eq(systemAlerts.status, "open")));
    return { id, reference: batch.reference, cancelled: true as const };
  });
}
