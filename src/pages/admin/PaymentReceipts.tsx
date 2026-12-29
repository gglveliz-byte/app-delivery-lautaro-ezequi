import { useState } from "react";
import AdminLayout from "@/components/AdminLayout";
import { trpc } from "@/providers/trpc";

type ReceiptStatus = "pending" | "approved" | "rejected";
const statusLabels: Record<string, string> = { pending: "Pendiente", approved: "Aprobado", rejected: "Rechazado" };
const button = "min-h-11 rounded-lg border px-3 text-sm font-semibold hover:bg-gray-50 disabled:opacity-50";
const stamp = (date: Date | string) => new Date(date).toLocaleString("es-EC", { dateStyle: "short", timeStyle: "short" });
const money = (cents: number) => `$${(Number(cents) / 100).toFixed(2)}`;

export default function PaymentReceipts() {
  const [status, setStatus] = useState<ReceiptStatus | "all">("pending");
  const [selected, setSelected] = useState<{ id: number; decision: "approve" | "reject" } | null>(null);
  const [verified, setVerified] = useState("");
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [preview, setPreview] = useState<{ id: number; mimeType: string; receipt: string } | null>(null);
  const [previewError, setPreviewError] = useState("");
  const utils = trpc.useUtils();
  const query = trpc.payment.listReceipts.useQuery({ status: status === "all" ? undefined : status });
  const review = trpc.payment.review.useMutation({
    onSuccess: async (_data, variables) => {
      setSelected(null);
      setVerified("");
      setReason("");
      setPreview(null);
      setActionError("");
      setNotice(variables.decision === "approve"
        ? "Pago aprobado; el pedido quedó disponible para los comercios."
        : "Comprobante rechazado; el cliente recibió el motivo y puede reenviar.");
      await Promise.all([utils.payment.listReceipts.invalidate(), utils.payment.receiptDetail.invalidate()]);
    },
    onError: (error) => setActionError(error.message || "No se pudo revisar el comprobante."),
  });
  const busy = review.isPending;

  const openPreview = async (id: number) => {
    setPreviewError("");
    try {
      const detail = await utils.payment.receiptDetail.fetch({ id });
      setPreview({ id, mimeType: detail.mimeType, receipt: detail.receipt });
    } catch {
      setPreviewError("No se pudo cargar el comprobante.");
    }
  };
  const select = (id: number, decision: "approve" | "reject", orderTotal: string | null | undefined) => {
    review.reset();
    setActionError("");
    setNotice("");
    setReason("");
    setVerified(decision === "approve" ? String(orderTotal ?? "") : "");
    setSelected({ id, decision });
  };

  return (
    <AdminLayout>
      <section className="mx-auto w-full max-w-4xl space-y-4 p-4 sm:p-6">
        <header>
          <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">Comprobantes de transferencia</h1>
          <p className="mt-1 text-sm text-gray-600">
            Verifica el ingreso en la cuenta antes de aprobar. Aprobar libera el pedido a los comercios; rechazar permite que el cliente reenvíe el comprobante.
          </p>
        </header>

        <div className="flex flex-wrap gap-2">
          {(["pending", "approved", "rejected", "all"] as const).map((item) => (
            <button
              type="button"
              key={item}
              aria-pressed={status === item}
              disabled={busy}
              onClick={() => { setStatus(item); setSelected(null); setNotice(""); setActionError(""); }}
              className={`${button} ${status === item ? "border-green-700 bg-green-50 text-green-900" : "bg-white text-gray-800"}`}
            >
              {item === "all" ? "Todos" : statusLabels[item]}
            </button>
          ))}
          <button type="button" className={button} disabled={query.isFetching || busy} onClick={() => void query.refetch()}>Actualizar</button>
        </div>

        {notice && <p role="status" className="text-sm font-semibold text-green-800">{notice}</p>}
        {previewError && <p role="alert" className="text-sm text-red-800">{previewError}</p>}

        {query.isPending ? (
          <p role="status" className="text-sm">Cargando comprobantes…</p>
        ) : query.isError ? (
          <p role="alert" className="text-sm text-red-800">No se pudieron cargar los comprobantes. Usa Actualizar para reintentar.</p>
        ) : !query.data.rows.length ? (
          <p className="rounded-lg border bg-white p-4 text-sm text-gray-700">No hay comprobantes para este filtro.</p>
        ) : (
          <ul className="space-y-3">
            {query.data.rows.map((row) => {
              const isPending = row.status === "pending";
              const isSelected = selected?.id === row.id;
              return (
                <li key={row.id} className="space-y-3 rounded-xl border bg-white p-4 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-bold">
                      Pedido #{row.orderId} <span className="ml-1 font-normal text-gray-600">· {row.customerName}</span>
                    </p>
                    <span className="rounded-full bg-gray-100 px-2 py-1 text-xs font-semibold">{statusLabels[row.status] ?? row.status}</span>
                  </div>
                  <p className="text-xs text-gray-600">
                    Recibido: {stamp(row.createdAt)} · Importe del pedido: <strong>{money(row.amountCents)}</strong>
                    {row.orderTotal ? ` · Total actual: $${Number(row.orderTotal).toFixed(2)}` : ""}
                  </p>
                  {row.bankReference && <p className="text-xs text-gray-700">Referencia bancaria: <span className="font-mono font-semibold">{row.bankReference}</span></p>}
                  {row.reviewedAt && <p className="text-xs text-gray-600">Revisado: {stamp(row.reviewedAt)}{row.reviewNote ? ` · ${row.reviewNote}` : ""}</p>}

                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={button} disabled={busy} onClick={() => void openPreview(row.id)}>
                      Ver comprobante
                    </button>
                    {isPending && (
                      <>
                        <button type="button" className={button} disabled={busy} onClick={() => select(row.id, "approve", row.orderTotal)}>
                          Aprobar pago
                        </button>
                        <button type="button" className={button} disabled={busy} onClick={() => select(row.id, "reject", row.orderTotal)}>
                          Rechazar
                        </button>
                      </>
                    )}
                  </div>

                  {preview?.id === row.id && (
                    <div className="space-y-2 rounded-lg border bg-gray-50 p-3">
                      {preview.mimeType.startsWith("image/") ? (
                        <img src={preview.receipt} alt="Comprobante de transferencia" className="max-h-72 rounded border bg-white object-contain" />
                      ) : (
                        <a href={preview.receipt} target="_blank" rel="noreferrer" className="text-sm font-semibold text-green-800 underline">
                          Abrir comprobante PDF
                        </a>
                      )}
                    </div>
                  )}

                  {isSelected && (
                    <div className="space-y-3 rounded-lg bg-gray-50 p-3">
                      {selected.decision === "approve" ? (
                        <label className="block text-sm">
                          <span className="mb-1 block font-semibold text-gray-800">Importe verificado en la cuenta (USD) *</span>
                          <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            value={verified}
                            onChange={(event) => setVerified(event.target.value)}
                            disabled={busy}
                            className="min-h-11 w-full rounded-lg border px-3 text-sm"
                          />
                          <span className="mt-1 block text-xs text-gray-600">Debe coincidir con el total del pedido; si no coincide, el servidor bloquea la aprobación.</span>
                        </label>
                      ) : (
                        <label className="block text-sm">
                          <span className="mb-1 block font-semibold text-gray-800">Motivo del rechazo (se muestra al cliente) *</span>
                          <textarea
                            rows={2}
                            value={reason}
                            onChange={(event) => setReason(event.target.value)}
                            disabled={busy}
                            placeholder="Ej. La transferencia no se refleja en la cuenta o el comprobante es ilegible."
                            className="w-full rounded-lg border p-2 text-sm"
                          />
                        </label>
                      )}
                      {actionError && <p role="alert" className="text-sm text-red-800">{actionError}</p>}
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className={button}
                          disabled={busy || (selected.decision === "reject" && reason.trim().length < 3) || (selected.decision === "approve" && !(Number(verified) > 0))}
                          onClick={() => review.mutate({
                            receiptId: row.id,
                            decision: selected.decision,
                            ...(selected.decision === "reject"
                              ? { reason: reason.trim() }
                              : { verifiedAmountCents: Math.round(Number(verified) * 100) }),
                          })}
                        >
                          {busy ? "Guardando…" : selected.decision === "approve" ? "Confirmar aprobación" : "Confirmar rechazo"}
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
