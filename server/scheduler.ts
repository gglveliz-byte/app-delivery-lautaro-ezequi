import { runReconciliation, runSettlementCycle } from "./settlements";
import { processOutbox } from "./outbox";

let timer: ReturnType<typeof setInterval> | null = null;
let outboxTimer: ReturnType<typeof setInterval> | null = null;
let running = false;

/** Ejecuta la conciliación programada y, si corresponde, prepara la liquidación del último periodo cerrado. */
export async function runScheduledMaintenance() {
  if (running) return { skipped: true as const };
  running = true;
  try {
    const reconciliation = await runReconciliation({ triggeredBy: "schedule" });
    const settlement = await runSettlementCycle();
    return { skipped: false as const, reconciliation, settlement };
  } catch (error) {
    console.error("[scheduler] maintenance failed:", (error as Error)?.message);
    return { skipped: false as const, error: "maintenance_failed" as const };
  } finally {
    running = false;
  }
}

/** Programador en proceso: cada 15 minutos por defecto (SCHEDULER_INTERVAL_MS, mínimo 60 s). */
export function startScheduler(intervalMs?: number) {
  if (timer) return;
  const configured = intervalMs ?? Number(process.env.SCHEDULER_INTERVAL_MS);
  const milliseconds = Number.isFinite(configured) && configured > 0 ? Math.max(configured, 60_000) : 15 * 60 * 1000;
  const tick = () => {
    void runScheduledMaintenance();
  };
  timer = setInterval(tick, milliseconds);
  timer.unref?.();
  const initial = setTimeout(tick, 10_000);
  initial.unref?.();

  // Worker del outbox: entrega SSE/push y reintenta fallos (por defecto cada 5 s).
  const configuredOutbox = Number(process.env.OUTBOX_INTERVAL_MS);
  const outboxMs = Number.isFinite(configuredOutbox) && configuredOutbox > 0 ? Math.max(configuredOutbox, 500) : 5_000;
  outboxTimer = setInterval(() => {
    void processOutbox().catch((error: unknown) => console.error("[outbox] worker error:", (error as Error)?.message));
  }, outboxMs);
  outboxTimer.unref?.();
}

export function stopScheduler() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (outboxTimer) {
    clearInterval(outboxTimer);
    outboxTimer = null;
  }
}
