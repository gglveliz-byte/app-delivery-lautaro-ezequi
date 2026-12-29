import { useState } from "react";
import AdminLayout from "@/components/AdminLayout";
import { trpc } from "@/providers/trpc";

const statusLabels: Record<string, string> = {
  pending: "Pendiente",
  in_review: "En revisión",
  resolved: "Resuelto",
  rejected: "Rechazado",
};
const typeLabels: Record<string, string> = { claim: "Reclamo", regret: "Arrepentimiento" };
const button = "min-h-11 rounded-lg border px-3 text-sm font-semibold hover:bg-gray-50 disabled:opacity-50";
const stamp = (date: Date | string) => new Date(date).toLocaleString("es-EC", { dateStyle: "short", timeStyle: "short" });

type ClaimStatus = "pending" | "in_review" | "resolved" | "rejected";
type ClaimType = "claim" | "regret";

const statusTabs: Array<ClaimStatus | "all"> = ["pending", "in_review", "resolved", "rejected", "all"];

export default function Claims() {
  const [statusFilter, setStatusFilter] = useState<ClaimStatus | "all">("pending");
  const [typeFilter, setTypeFilter] = useState<ClaimType | "all">("all");
  const [selected, setSelected] = useState<{ id: number; status: ClaimStatus } | null>(null);
  const [resolution, setResolution] = useState("");
  const [notice, setNotice] = useState("");
  const utils = trpc.useUtils();
  const query = trpc.claim.list.useQuery({
    status: statusFilter === "all" ? undefined : statusFilter,
    type: typeFilter === "all" ? undefined : typeFilter,
  });
  const update = trpc.claim.updateStatus.useMutation({
    onSuccess: async () => {
      setSelected(null);
      setResolution("");
      setNotice("Solicitud actualizada.");
      await utils.claim.list.invalidate();
    },
  });
  const select = (id: number, status: ClaimStatus) => {
    update.reset();
    setNotice("");
    setResolution("");
    setSelected({ id, status });
  };
  const isClosing = selected?.status === "resolved" || selected?.status === "rejected";

  return (
    <AdminLayout>
      <section className="mx-auto w-full max-w-4xl space-y-4 p-4 sm:p-6">
        <header>
          <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">Reclamos y arrepentimientos</h1>
          <p className="mt-1 text-sm text-gray-600">
            Solicitudes reales enviadas desde el Libro de Reclamos Digital y el Botón de Arrepentimiento.
          </p>
        </header>

        <div className="flex flex-wrap gap-2">
          {statusTabs.map((item) => (
            <button
              type="button"
              key={item}
              aria-pressed={statusFilter === item}
              disabled={update.isPending}
              onClick={() => { setStatusFilter(item); setSelected(null); setNotice(""); }}
              className={`${button} ${statusFilter === item ? "border-green-700 bg-green-50 text-green-900" : "bg-white text-gray-800"}`}
            >
              {item === "all" ? "Todos" : statusLabels[item]}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2">
          {(["all", "claim", "regret"] as const).map((item) => (
            <button
              type="button"
              key={item}
              aria-pressed={typeFilter === item}
              disabled={update.isPending}
              onClick={() => { setTypeFilter(item); setSelected(null); setNotice(""); }}
              className={`${button} ${typeFilter === item ? "border-slate-700 bg-slate-100 text-slate-900" : "bg-white text-gray-800"}`}
            >
              {item === "all" ? "Todos los tipos" : typeLabels[item]}
            </button>
          ))}
          <button type="button" className={button} disabled={query.isFetching || update.isPending} onClick={() => void query.refetch()}>
            Actualizar
          </button>
        </div>

        {notice && <p role="status" className="text-sm font-semibold text-green-800">{notice}</p>}
        {query.isPending ? (
          <p role="status" className="text-sm">Cargando solicitudes…</p>
        ) : query.isError ? (
          <p role="alert" className="text-sm text-red-800">No se pudieron cargar las solicitudes. Usa Actualizar para reintentar.</p>
        ) : !query.data.rows.length ? (
          <p className="rounded-lg border bg-white p-4 text-sm text-gray-700">No hay solicitudes para este filtro.</p>
        ) : (
          <ul className="space-y-3">
            {query.data.rows.map((row) => (
              <li key={row.id} className="space-y-2 rounded-xl border bg-white p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold">
                    {typeLabels[row.type] ?? row.type}{" "}
                    <span className="ml-1 font-mono text-xs font-normal text-gray-600">{row.reference}</span>
                  </p>
                  <span className="rounded-full bg-gray-100 px-2 py-1 text-xs font-semibold">{statusLabels[row.status] ?? row.status}</span>
                </div>
                <p className="text-xs text-gray-600">Recibido: {stamp(row.createdAt)}{row.country ? ` · País: ${row.country.toUpperCase()}` : ""}</p>
                <p><strong>Solicitante:</strong> {row.reporterName} · {row.reporterContact}</p>
                {row.orderReference && <p><strong>Pedido / referencia:</strong> {row.orderReference}</p>}
                {row.subject && <p><strong>Asunto:</strong> {row.subject}</p>}
                <p className="whitespace-pre-wrap rounded-lg bg-gray-50 p-3 text-gray-800">{row.detail}</p>
                {row.resolution && <p className="whitespace-pre-wrap text-gray-700"><strong>Respuesta:</strong> {row.resolution}</p>}
                {row.closedAt && <p className="text-xs text-gray-600">Cierre: {stamp(row.closedAt)}</p>}

                {(row.status === "pending" || row.status === "in_review") && (
                  <div className="flex flex-wrap gap-2">
                    {row.status === "pending" && (
                      <button type="button" className={button} disabled={update.isPending} onClick={() => select(row.id, "in_review")}>
                        Tomar en revisión
                      </button>
                    )}
                    <button type="button" className={button} disabled={update.isPending} onClick={() => select(row.id, "resolved")}>
                      Resolver
                    </button>
                    <button type="button" className={button} disabled={update.isPending} onClick={() => select(row.id, "rejected")}>
                      Rechazar
                    </button>
                  </div>
                )}

                {selected?.id === row.id && (
                  <div className="space-y-3 rounded-lg bg-gray-50 p-3">
                    {isClosing && (
                      <label className="block text-sm">
                        <span className="mb-1 block font-semibold text-gray-800">Respuesta al solicitante *</span>
                        <textarea
                          rows={3}
                          value={resolution}
                          onChange={(event) => setResolution(event.target.value)}
                          disabled={update.isPending}
                          placeholder="Explica la resolución o el motivo del rechazo."
                          className="w-full rounded-lg border p-2 text-sm"
                        />
                      </label>
                    )}
                    {update.isError && (
                      <p role="alert" className="text-sm text-red-800">{update.error.message || "No se guardó el cambio."}</p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={button}
                        disabled={update.isPending || (isClosing && resolution.trim().length < 3)}
                        onClick={() => update.mutate({ id: row.id, status: selected.status, resolution: resolution.trim() || undefined })}
                      >
                        {update.isPending ? "Guardando…" : "Confirmar"}
                      </button>
                      <button type="button" className={button} disabled={update.isPending} onClick={() => setSelected(null)}>
                        Cancelar
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </AdminLayout>
  );
}
