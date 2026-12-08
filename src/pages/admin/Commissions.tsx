import { useMemo, useState } from "react";
import { CalendarDays, CircleDollarSign } from "lucide-react";
import AdminLayout from "@/components/AdminLayout";
import { useAdminSSE } from "@/hooks/useAdminSSE";
import { trpc } from "@/providers/trpc";

type PartyType = "commerce" | "driver";
type Direction = "collect" | "pay";
type Entry = {
  id: number;
  orderId: number;
  partyId: number;
  partyName: string;
  partyType: PartyType;
  direction: Direction;
  amount: string;
  deliveredAt: Date;
  settled: boolean;
  settledAt: Date | null;
};

const money = (cents: number) => `$${(cents / 100).toLocaleString("es", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const inCents = (amount: string) => Math.round(Number(amount) * 100);
const total = (entries: Entry[]) => entries.reduce((sum, entry) => sum + inCents(entry.amount), 0);
const partyLabel = { commerce: "Comercio", driver: "Repartidor" };
const inputStyle = "min-h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:outline-emerald-700";
const settleStyle = "min-h-10 rounded-lg border border-emerald-200 bg-emerald-50 px-3 text-sm font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50";
const dateLabel = (value: Date) => new Date(value).toLocaleString("es", {
  day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
});
const dateKey = (value: Date) => {
  const day = new Date(value);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
};

export default function AdminCommissions() {
  const utils = trpc.useUtils();
  const list = trpc.admin.commissions.useQuery(undefined, { refetchInterval: 20_000 });
  const [kind, setKind] = useState<PartyType | "both">("both");
  const [status, setStatus] = useState<"pending" | "settled" | "all">("pending");
  const [search, setSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [result, setResult] = useState<{ message: string; error?: boolean } | null>(null);
  useAdminSSE(() => { void utils.admin.commissions.invalidate(); });

  const settle = trpc.admin.settleCommissions.useMutation({
    async onSuccess(stats) {
      await utils.admin.commissions.invalidate();
      setResult({ message: stats.settledCount
        ? `Se saldaron ${stats.settledCount} movimientos.`
        : "Estos movimientos ya estaban saldados." });
    },
    onError() {
      setResult({ message: "No se pudo registrar la liquidación. Actualiza y vuelve a intentar.", error: true });
    },
  });

  const entries: Entry[] = list.data ?? [];
  const pendingMerchants = total(entries.filter((entry) => !entry.settled && entry.partyType === "commerce" && entry.direction === "collect"));
  const pendingDrivers = total(entries.filter((entry) => !entry.settled && entry.partyType === "driver" && entry.direction === "collect"));
  const legacyPayouts = total(entries.filter((entry) => !entry.settled && entry.direction === "pay"));

  const groups = useMemo(() => {
    const byParty = new Map<string, Entry[]>();
    const q = search.trim().toLowerCase();
    for (const entry of list.data ?? []) {
      if (kind !== "both" && kind !== entry.partyType) continue;
      if (status === "pending" && entry.settled) continue;
      if (status === "settled" && !entry.settled) continue;
      if (q && !entry.partyName.toLowerCase().includes(q) && !String(entry.orderId).includes(q.replace(/^#/, ""))) continue;
      const date = dateKey(entry.deliveredAt);
      if ((from && date < from) || (to && date > to)) continue;
      const key = `${entry.partyType}:${entry.partyId}:${entry.direction}`;
      const group = byParty.get(key);
      if (group) group.push(entry);
      else byParty.set(key, [entry]);
    }
    return [...byParty.entries()];
  }, [list.data, kind, status, search, from, to]);

  function markSettled(selection: Entry[]) {
    const pending = selection.filter((row) => !row.settled);
    if (!pending.length || settle.isPending) return;
    const [row] = pending;
    const action = row.direction === "collect" ? "cobro" : "pago";
    if (!window.confirm(`¿Registrar ${action} de ${money(total(pending))} para ${row.partyName} (${pending.length} movimientos)? Esto solo registra un saldo ya pagado; no mueve dinero.`)) return;
    setResult(null);
    settle.mutate({
      partyType: row.partyType,
      partyId: row.partyId,
      direction: row.direction,
      entryIds: pending.map((entry) => entry.id),
    });
  }

  return (
    <AdminLayout>
      <main className="mx-auto w-full max-w-6xl space-y-4 px-3 py-4 sm:px-6 sm:py-6">
        <header className="space-y-1">
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-900">
            <CircleDollarSign className="h-5 w-5 text-emerald-700" /> Comisiones
          </h1>
          <p className="max-w-2xl text-sm text-slate-600">Consulta los saldos de pedidos entregados y registra los cobros ya realizados. Los movimientos saldados quedan en el historial.</p>
        </header>

        {list.data && <section aria-label="Saldos pendientes" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {([
            ["Por cobrar a comercios", pendingMerchants],
            ["Por cobrar a repartidores", pendingDrivers],
            ["Por pagar · transferencias anteriores", legacyPayouts],
          ] as const).map(([title, amount]) => (
            <div key={title} className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-sm text-slate-600">{title}</p>
              <p className="mt-1 text-xl font-bold text-slate-900">{money(amount)}</p>
            </div>
          ))}
        </section>}

        <section aria-label="Filtrar comisiones" className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-5">
          <label className="col-span-2 flex flex-col gap-1 text-xs text-slate-600 sm:col-span-1">
            Buscar
            <input className={inputStyle} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Entidad o pedido" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-600">
            Tipo
            <select className={inputStyle} value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
              <option value="both">Todos</option><option value="commerce">Comercios</option><option value="driver">Repartidores</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-600">
            Estado
            <select className={inputStyle} value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>
              <option value="pending">Pendiente</option><option value="settled">Saldado</option><option value="all">Todos</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-600">
            Entregados desde
            <input type="date" className={inputStyle} value={from} onChange={(event) => setFrom(event.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-slate-600">
            Entregados hasta
            <input type="date" className={inputStyle} value={to} onChange={(event) => setTo(event.target.value)} />
          </label>
        </section>

        {result && <p role={result.error ? "alert" : "status"} className={result.error ? "text-sm text-red-700" : "text-sm text-emerald-800"}>{result.message}</p>}
        {list.isPending && <p role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">Cargando movimientos…</p>}
        {list.isError && <p role="alert" className="rounded-xl border border-red-200 bg-white p-4 text-sm text-red-800">
          No se pudieron cargar las comisiones. <button className="underline" onClick={() => void list.refetch()}>Reintentar</button>
        </p>}
        {!list.isPending && !list.isError && !groups.length && <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">No hay movimientos para estos filtros.</p>}

        {!list.isError && groups.map(([key, rows]) => {
          const [entry] = rows;
          const pending = rows.filter((row) => !row.settled);
          return (
            <section key={key} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 p-3 sm:p-4">
                <div>
                  <p className="text-xs text-slate-500">{partyLabel[entry.partyType]} · {entry.direction === "collect" ? "Por cobrar" : "Pago de transferencias anteriores"}</p>
                  <h2 className="font-semibold text-slate-900">{entry.partyName}</h2>
                  <p className="text-sm text-slate-600">{money(total(rows))} en {rows.length} movimientos visibles</p>
                </div>
                {pending.length > 0 && pending.length <= 2000 && <button type="button" className={settleStyle} disabled={settle.isPending} onClick={() => markSettled(pending)}>Saldar visibles · {money(total(pending))}</button>}
                {pending.length > 2000 && <p className="text-xs text-slate-600">Selecciona un período más corto para saldar en bloque.</p>}
              </header>
              <ul className="divide-y divide-slate-100">
                {rows.map((row) => (
                  <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 sm:px-4">
                    <div>
                      <p className="text-sm font-medium text-slate-800">Pedido #{row.orderId}</p>
                      <p className="flex items-center gap-1 text-xs text-slate-500"><CalendarDays aria-hidden="true" className="size-3" /> Entregado: {dateLabel(row.deliveredAt)}</p>
                      {row.settled && <p className="mt-0.5 text-xs text-emerald-800">{row.settledAt ? `Saldado: ${dateLabel(row.settledAt)}` : "Saldado en sistema anterior · sin fecha registrada"}</p>}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold tabular-nums text-slate-900">{money(inCents(row.amount))}</span>
                      {!row.settled && <button type="button" className={settleStyle} disabled={settle.isPending} onClick={() => markSettled([row])}>Marcar saldado</button>}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </main>
    </AdminLayout>
  );
}
