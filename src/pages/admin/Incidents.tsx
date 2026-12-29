import { useState } from "react";
import AdminLayout from "@/components/AdminLayout";
import { trpc } from "@/providers/trpc";

type IncidentStatus = "open" | "in_review" | "resolved";
const statusLabels: Record<string, string> = { open: "Abierta", in_review: "En revisión", resolved: "Resuelta" };
const categoryLabels: Record<string, string> = {
  customer_no_pay: "Cliente no paga",
  customer_no_show: "Cliente no aparece",
  delivery_rejected: "Entrega rechazada",
  commerce_issue: "Problema de comercio",
  order_issue: "Problema de pedido",
  other: "Otro",
};
const reporterLabels: Record<string, string> = { customer: "Cliente", driver: "Repartidor", commerce: "Comercio", admin: "Administración" };
const button = "min-h-11 rounded-lg border px-3 text-sm font-semibold hover:bg-gray-50 disabled:opacity-50";
const stamp = (date: Date | string) => new Date(date).toLocaleString("es-EC", { dateStyle: "short", timeStyle: "short" });

export default function Incidents() {
  const [status, setStatus] = useState<IncidentStatus | "all">("open");
  const [selected, setSelected] = useState<{ id: number; status: "in_review" | "resolved" } | null>(null);
  const [resolution, setResolution] = useState("");
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const utils = trpc.useUtils();
  const query = trpc.incident.list.useQuery({ status: status === "all" ? undefined : status });
  const update = trpc.incident.updateStatus.useMutation({
    onSuccess: async () => {
      setSelected(null);
      setResolution("");
      setActionError("");
      setNotice("Incidencia actualizada.");
      await utils.incident.list.invalidate();
    },
    onError: (error) => setActionError(error.message || "No se pudo actualizar la incidencia."),
  });
  const busy = update.isPending;
  const select = (id: number, next: "in_review" | "resolved") => {
    update.reset();
    setActionError("");
    setNotice("");
    setResolution("");
    setSelected({ id, status: next });
  };

  return (
    <AdminLayout>
      <section className="mx-auto w-full max-w-4xl space-y-4 p-4 sm:p-6">
        <header>
          <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">Incidencias de pedidos</h1>
          <p className="mt-1 text-sm text-gray-600">
            Reportes de clientes, comercios y repartidores (cliente no paga, no aparece, entrega rechazada u otros). La incidencia no marca la entrega como exitosa.
          </p>
        </header>

        <div className="flex flex-wrap gap-2">
          {(["open", "in_review", "resolved", "all"] as const).map((item) => (
            <button
              type="button"
              key={item}
              aria-pressed={status === item}
              disabled={busy}
              onClick={() => { setStatus(item); setSelected(null); setNotice(""); setActionError(""); }}
              className={`${button} ${status === item ? "border-green-700 bg-green-50 text-green-900" : "bg-white text-gray-800"}`}
            >
              {item === "all" ? "Todas" : statusLabels[item]}
            </button>
          ))}
          <button type="button" className={button} disabled={query.isFetching || busy} onClick={() => void query.refetch()}>Actualizar</button>
        </div>

        {notice && <p role="status" className="text-sm font-semibold text-green-800">{notice}</p>}

        {query.isPending ? (
          <p role="status" className="text-sm">Cargando incidencias…</p>
        ) : query.isError ? (
          <p role="alert" className="text-sm text-red-800">No se pudieron cargar las incidencias. Usa Actualizar para reintentar.</p>
        ) : !query.data.rows.length ? (
          <p className="rounded-lg border bg-white p-4 text-sm text-gray-700">No hay incidencias para este filtro.</p>
        ) : (
          <ul className="space-y-3">
            {query.data.rows.map((row) => {
              const isSelected = selected?.id === row.id;
              const closed = row.status === "resolved";
              return (
                <li key={row.id} className="space-y-2 rounded-xl border bg-white p-4 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-bold">
                      Incidencia #{row.id}{row.orderId ? ` · Pedido #${row.orderId}` : ""}
                    </p>
                    <span className="rounded-full bg-gray-100 px-2 py-1 text-xs font-semibold">{statusLabels[row.status] ?? row.status}</span>
                  </div>
                  <p className="text-xs text-gray-600">
                    {categoryLabels[row.category] ?? row.category} · Reportó: {reporterLabels[row.reportedByType] ?? row.reportedByType}{row.reportedByName ? ` (${row.reportedByName})` : ""} · {stamp(row.createdAt)}
                  </p>
                  <p className="whitespace-pre-wrap rounded-lg bg-gray-50 p-3 text-gray-800">{row.description}</p>
                  {row.resolution && <p className="whitespace-pre-wrap text-gray-700"><strong>Resolución:</strong> {row.resolution}</p>}
                  {row.closedAt && <p className="text-xs text-gray-600">Cerrada: {stamp(row.closedAt)}</p>}

                  {!closed && (
                    <div className="flex flex-wrap gap-2">
                      {row.status === "open" && (
                        <button type="button" className={button} disabled={busy} onClick={() => select(row.id, "in_review")}>
                          Tomar en revisión
                        </button>
                      )}
                      <button type="button" className={button} disabled={busy} onClick={() => select(row.id, "resolved")}>
                        Resolver
                      </button>
                    </div>
                  )}

                  {isSelected && (
                    <div className="space-y-3 rounded-lg bg-gray-50 p-3">
                      {selected.status === "resolved" && (
                        <label className="block text-sm">
                          <span className="mb-1 block font-semibold text-gray-800">Resolución *</span>
                          <textarea
                            rows={3}
                            value={resolution}
                            onChange={(event) => setResolution(event.target.value)}
                            disabled={busy}
                            placeholder="Describe cómo se resolvió la incidencia."
                            className="w-full rounded-lg border p-2 text-sm"
                          />
                        </label>
                      )}
                      {actionError && <p role="alert" className="text-sm text-red-800">{actionError}</p>}
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className={button}
                          disabled={busy || (selected.status === "resolved" && resolution.trim().length < 3)}
                          onClick={() => update.mutate({
                            id: row.id,
                            status: selected.status,
                            ...(selected.status === "resolved" ? { resolution: resolution.trim() } : {}),
                          })}
                        >
                          {busy ? "Guardando…" : "Confirmar"}
                        </button>
                        <button type="button" className={button} disabled={busy} onClick={() => setSelected(null)}>Cancelar</button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </AdminLayout>
  );
}
