import { useMemo, useState } from "react";
import AdminLayout from "@/components/AdminLayout";
import { trpc } from "@/providers/trpc";

const periodicityLabels: Record<string, string> = {
  manual: "Manual (solo liquidación desde Comisiones)",
  daily: "Diaria",
  weekly: "Semanal (lunes a lunes)",
  biweekly: "Quincenal (bloques de 14 días)",
  monthly: "Mensual (mes calendario)",
};
const statusLabels: Record<string, string> = { pending_review: "Pendiente de revisión", confirmed: "Confirmada", cancelled: "Cancelada" };
const button = "min-h-11 rounded-lg border px-3 text-sm font-semibold hover:bg-gray-50 disabled:opacity-50";
const stamp = (date: Date | string) => new Date(date).toLocaleString("es-EC", { dateStyle: "short", timeStyle: "short" });
const money = (cents: number) => `$${(Number(cents) / 100).toFixed(2)}`;
const TIMEZONES = ["America/Guayaquil", "America/Argentina/Buenos_Aires", "America/Santiago", "America/Bogota", "America/Lima", "America/Caracas", "UTC"];

export default function Settlements() {
  const utils = trpc.useUtils();
  const settings = trpc.admin.settings.useQuery();
  const settingsMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const row of settings.data ?? []) map[row.key] = row.value ?? "";
    return map;
  }, [settings.data]);
  const [periodicityOverride, setPeriodicityOverride] = useState<string | null>(null);
  const [timezoneOverride, setTimezoneOverride] = useState<string | null>(null);
  const periodicity = periodicityOverride ?? settingsMap.settlement_periodicity ?? "manual";
  const timezone = timezoneOverride ?? settingsMap.platform_timezone ?? "America/Guayaquil";
  const setPeriodicity = setPeriodicityOverride;
  const setTimezone = setTimezoneOverride;
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");

  const refreshAll = async () => {
    await Promise.all([
      utils.settlement.list.invalidate(),
      utils.settlement.alerts.invalidate(),
      utils.settlement.runs.invalidate(),
      utils.admin.settings.invalidate(),
    ]);
  };
  const saveConfig = trpc.admin.updateSettingsBulk.useMutation({
    onSuccess: async () => {
      setActionError("");
      setNotice("Configuración de liquidaciones guardada (periodicidad y zona horaria).");
      await refreshAll();
    },
    onError: (error) => { setNotice(""); setActionError(error.message || "No se pudo guardar la configuración."); },
  });
  const batches = trpc.settlement.list.useQuery();
  const alerts = trpc.settlement.alerts.useQuery({ status: "open" });
  const runs = trpc.settlement.runs.useQuery();
  const runReconciliation = trpc.settlement.runReconciliation.useMutation({
    onSuccess: async (result) => {
      setActionError("");
      setNotice(result.ok
        ? `Conciliación correcta: ${result.checkedOrders} pedido(s) revisados.`
        : `Conciliación con ${result.issues.length} pedido(s) con diferencias; se generaron ${result.alertsCreated} alerta(s) nueva(s).`);
      await refreshAll();
    },
    onError: (error) => { setNotice(""); setActionError(error.message || "No se pudo ejecutar la conciliación."); },
  });
  const runCycle = trpc.settlement.runCycle.useMutation({
    onSuccess: async (result) => {
      setActionError("");
      if (result.skipped) {
        setNotice(result.reason === "manual"
          ? "La periodicidad es manual: configura una automática para preparar liquidaciones por periodo."
          : result.reason === "already_exists"
            ? "El último periodo cerrado ya tiene una liquidación preparada."
            : "No hay asientos pendientes en el último periodo cerrado.");
      } else {
        setNotice(`Liquidación ${result.reference} lista para revisión: ${result.entriesCount} asiento(s), ${money(result.totalCents)}${result.blockedOrders.length ? ` · ${result.blockedOrders.length} pedido(s) excluidos por diferencias contables` : ""}.`);
      }
      await refreshAll();
    },
    onError: (error) => { setNotice(""); setActionError(error.message || "No se pudo preparar la liquidación."); },
  });
  const confirm = trpc.settlement.confirm.useMutation({
    onSuccess: async (result) => {
      setActionError("");
      setNotice(`Liquidación ${result.reference} confirmada: ${result.settledCount} asiento(s) saldados por ${money(result.totalCents)}.`);
      await refreshAll();
    },
    onError: (error) => { setNotice(""); setActionError(error.message || "No se pudo confirmar la liquidación."); },
  });
  const cancel = trpc.settlement.cancel.useMutation({
    onSuccess: async () => {
      setActionError("");
      setNotice("Liquidación cancelada; sus asientos quedan disponibles para el próximo ciclo.");
      await refreshAll();
    },
    onError: (error) => { setNotice(""); setActionError(error.message || "No se pudo cancelar la liquidación."); },
  });
  const acknowledge = trpc.settlement.acknowledgeAlert.useMutation({
    onSuccess: async () => { await refreshAll(); },
    onError: (error) => setActionError(error.message || "No se pudo reconocer la alerta."),
  });
  const busy = saveConfig.isPending || runReconciliation.isPending || runCycle.isPending || confirm.isPending || cancel.isPending || acknowledge.isPending;

  return (
    <AdminLayout>
      <section className="mx-auto w-full max-w-5xl space-y-5 p-4 sm:p-6">
        <header>
          <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">Liquidaciones y conciliación</h1>
          <p className="mt-1 text-sm text-gray-600">
            Los periodos automáticos preparan liquidaciones pendientes de revisión en la zona horaria configurada. Los asientos solo se marcan como saldados cuando administración confirma.
          </p>
        </header>

        {notice && <p role="status" className="text-sm font-semibold text-green-800">{notice}</p>}
        {actionError && <p role="alert" className="text-sm font-semibold text-red-800">{actionError}</p>}

        <div className="space-y-3 rounded-xl border bg-white p-4">
          <h2 className="text-sm font-bold text-gray-900">Configuración</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="mb-1 block font-semibold text-gray-700">Periodicidad</span>
              <select value={periodicity} onChange={(event) => setPeriodicity(event.target.value)} disabled={busy} className="min-h-11 w-full rounded-lg border px-3 text-sm">
                {Object.entries(periodicityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-semibold text-gray-700">Zona horaria de cortes (IANA)</span>
              <input list="settlement-timezones" value={timezone} onChange={(event) => setTimezone(event.target.value)} disabled={busy} className="min-h-11 w-full rounded-lg border px-3 text-sm" placeholder="America/Guayaquil" />
              <datalist id="settlement-timezones">
                {TIMEZONES.map((zone) => <option key={zone} value={zone} />)}
              </datalist>
            </label>
          </div>
          <button type="button" className={button} disabled={busy || !timezone.trim()} onClick={() => saveConfig.mutate({ settings: [
            { key: "settlement_periodicity", value: periodicity },
            { key: "platform_timezone", value: timezone.trim() },
          ] })}>
            {saveConfig.isPending ? "Guardando…" : "Guardar configuración"}
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} disabled={busy} onClick={() => runReconciliation.mutate()}>
            {runReconciliation.isPending ? "Conciliando…" : "Ejecutar conciliación ahora"}
          </button>
          <button type="button" className={button} disabled={busy} onClick={() => runCycle.mutate({})}>
            {runCycle.isPending ? "Preparando…" : "Preparar liquidación del último periodo"}
          </button>
          <button type="button" className={button} disabled={busy || batches.isFetching} onClick={() => void refreshAll()}>Actualizar</button>
        </div>

        <div className="space-y-2">
          <h2 className="text-sm font-bold text-gray-900">Alertas abiertas</h2>
          {alerts.isPending ? <p className="text-sm">Cargando alertas…</p> : !alerts.data?.length ? (
            <p className="rounded-lg border bg-white p-3 text-sm text-gray-700">Sin alertas abiertas.</p>
          ) : (
            <ul className="space-y-2">
              {alerts.data.map((alert) => (
                <li key={alert.id} className={`space-y-2 rounded-xl border p-3 text-sm ${alert.severity === "critical" ? "border-red-200 bg-red-50" : "border-amber-200 bg-amber-50"}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-bold">{alert.title}</p>
                    <span className="text-xs text-gray-600">{stamp(alert.createdAt)}</span>
                  </div>
                  <p className="whitespace-pre-wrap text-gray-800">{alert.message}</p>
                  <button type="button" className={button} disabled={busy} onClick={() => acknowledge.mutate({ id: alert.id })}>Reconocer alerta</button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-2">
          <h2 className="text-sm font-bold text-gray-900">Liquidaciones preparadas</h2>
          {batches.isPending ? <p className="text-sm">Cargando liquidaciones…</p> : !batches.data?.length ? (
            <p className="rounded-lg border bg-white p-3 text-sm text-gray-700">Todavía no hay liquidaciones.</p>
          ) : (
            <ul className="space-y-3">
              {batches.data.map((batch) => (
                <li key={batch.id} className="space-y-2 rounded-xl border bg-white p-4 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-bold">{batch.reference} <span className="ml-1 font-normal text-gray-600">· {batch.entriesCount} asiento(s) · {money(batch.totalCents)}</span></p>
                    <span className="rounded-full bg-gray-100 px-2 py-1 text-xs font-semibold">{statusLabels[batch.status] ?? batch.status}</span>
                  </div>
                  <p className="text-xs text-gray-600">
                    Periodo: {stamp(batch.periodStart)} → {stamp(batch.periodEnd)} ({batch.timezone}) · {periodicityLabels[batch.periodicity] ?? batch.periodicity}
                  </p>
                  {batch.confirmedAt && <p className="text-xs text-gray-600">Confirmada: {stamp(batch.confirmedAt)}</p>}
                  <ul className="divide-y divide-gray-100 rounded-lg border text-xs">
                    {batch.items.map((item) => (
                      <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                        <span>{item.partyType === "commerce" ? "Comercio" : "Repartidor"} · {item.partyName}</span>
                        <span className="text-gray-600">{item.direction === "collect" ? "Cobrar" : "Pagar"} · <strong className="text-gray-900">{money(item.amountCents)}</strong></span>
                      </li>
                    ))}
                  </ul>
                  {batch.status === "pending_review" && (
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={button} disabled={busy} onClick={() => confirm.mutate({ id: batch.id })}>Confirmar liquidación</button>
                      <button type="button" className={button} disabled={busy} onClick={() => cancel.mutate({ id: batch.id })}>Cancelar</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-2">
          <h2 className="text-sm font-bold text-gray-900">Últimas conciliaciones</h2>
          {runs.isPending ? <p className="text-sm">Cargando…</p> : !runs.data?.length ? (
            <p className="rounded-lg border bg-white p-3 text-sm text-gray-700">Sin ejecuciones registradas.</p>
          ) : (
            <ul className="space-y-1 rounded-xl border bg-white p-3 text-sm">
              {runs.data.map((run) => (
                <li key={run.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 py-1.5 last:border-0">
                  <span>{stamp(run.ranAt)} · {run.triggeredBy === "schedule" ? "Programada" : "Manual"} · {run.checkedOrders} pedido(s)</span>
                  <span className={run.ok ? "font-semibold text-green-800" : "font-semibold text-red-800"}>
                    {run.ok ? "OK" : `${run.issuesCount} diferencia(s) · ${run.alertsCreated} alerta(s)`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </AdminLayout>
  );
}
