import { useState } from "react";
import AdminLayout from "@/components/AdminLayout";
import { trpc } from "@/providers/trpc";

const roleNames: Record<string, string> = { customer: "Cliente", merchant: "Comercio", driver: "Repartidor", commercial: "Equipo comercial" };
const button = "min-h-11 rounded-lg border px-3 text-sm font-semibold hover:bg-gray-50 disabled:opacity-50";
const stamp = (date: Date) => date.toLocaleString("es-EC", { dateStyle: "short", timeStyle: "short" });
type Action = "verify" | "processed" | "rejected";
const attestations: Record<Action, string> = {
  verify: "Comprobé que esta persona controla el contacto registrado en la cuenta. No me basé solo en el dato de este formulario.",
  processed: "Confirmo la baja del titular. Al confirmar, el sistema despersonaliza la cuenta, desactiva sus accesos y dispositivos, y conserva pedidos y movimientos contables.",
  rejected: "La solicitud no pudo verificarse o no corresponde. La cuenta no se modificará al cerrar el folio.",
};

export default function AccountDeletion() {
  const [closed, setClosed] = useState(false);
  const [cursors, setCursors] = useState<number[]>([]);
  const [selected, setSelected] = useState<{ id: number; action: Action } | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [notice, setNotice] = useState("");
  const utils = trpc.useUtils();
  const query = trpc.accountDeletion.list.useQuery({ closed, before: cursors.at(-1) });
  const success = async () => {
    setSelected(null); setConfirmed(false); setNotice("Estado actualizado.");
    await utils.accountDeletion.list.invalidate();
  };
  const verify = trpc.accountDeletion.verify.useMutation({ onSuccess: success });
  const close = trpc.accountDeletion.close.useMutation({ onSuccess: success });
  const busy = verify.isPending || close.isPending;
  const failed = verify.isError || close.isError;
  const select = (id: number, action: Action) => {
    verify.reset(); close.reset(); setNotice(""); setConfirmed(false); setSelected({ id, action });
  };

  return <AdminLayout>
    <section className="mx-auto w-full max-w-4xl space-y-4 p-4 sm:p-6">
      <header>
        <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">Solicitudes de baja</h1>
        <p className="mt-1 text-sm text-gray-600">Verifica la identidad con el contacto registrado antes de procesar una baja. Al marcar una solicitud como procesada se ejecuta la baja real: la cuenta se despersonaliza y se cierran sus accesos; los pedidos y movimientos contables se conservan.</p>
      </header>
      <div className="flex flex-wrap gap-2">
        {[false, true].map((item) => <button type="button" key={String(item)} aria-pressed={closed === item} disabled={busy}
          onClick={() => { setClosed(item); setCursors([]); setSelected(null); setNotice(""); }}
          className={`${button} ${closed === item ? "border-green-700 bg-green-50 text-green-900" : "bg-white text-gray-800"}`}>{item ? "Cerradas" : "Pendientes"}</button>)}
        <button type="button" className={button} disabled={query.isFetching || busy} onClick={() => void query.refetch()}>Actualizar</button>
      </div>
      {notice && <p role="status" className="text-sm font-semibold text-green-800">{notice}</p>}
      {query.isPending ? <p role="status" className="text-sm">Cargando solicitudes…</p>
        : query.isError ? <p role="alert" className="text-sm text-red-800">No se pudo cargar la bandeja. Usa Actualizar para reintentar.</p>
        : !query.data.rows.length ? <p className="rounded-lg border bg-white p-4 text-sm text-gray-700">{closed ? "No hay solicitudes cerradas." : "No hay solicitudes pendientes."}</p>
        : <ul className="space-y-3">
          {query.data.rows.map((row) => <li key={row.id} className="space-y-3 rounded-xl border bg-white p-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-bold">{roleNames[row.accountRole] ?? row.accountRole} <span className="ml-1 font-normal text-gray-600">· {stamp(row.createdAt)}</span></p>
              <span className="rounded-full bg-gray-100 px-2 py-1 text-xs font-semibold">{row.outcome === "processed" ? (row.executedAt ? "Procesada · cuenta dada de baja" : "Procesada · baja pendiente de ejecución") : row.outcome === "rejected" ? "Cerrada sin borrar" : row.verifiedAt ? "Identidad verificada" : "Por verificar"}</span>
            </div>
            <p className="break-all font-mono text-xs text-gray-600">Folio: {row.reference}</p>
            {row.accountContact && <p className="break-all"><strong>Contacto declarado:</strong> {row.accountContact}</p>}
            {row.closedAt && <p className="text-xs text-gray-600">Cierre: {stamp(row.closedAt)}</p>}
            {!row.closedAt && <div className="flex flex-wrap gap-2">
              {row.verifiedAt
                ? <button type="button" className={button} disabled={busy} onClick={() => select(row.id, "processed")}>Ejecutar baja</button>
                : <button type="button" className={button} disabled={busy} onClick={() => select(row.id, "verify")}>Registrar verificación</button>}
              <button type="button" className={button} disabled={busy} onClick={() => select(row.id, "rejected")}>Cerrar sin borrar</button>
            </div>}
            {!row.closedAt && selected?.id === row.id && <div className="space-y-3 rounded-lg bg-gray-50 p-3">
              <label className="flex items-start gap-2"><input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} disabled={busy} />{attestations[selected.action]}</label>
              {failed && <p role="alert" className="text-sm text-red-800">No se guardó el cambio. Actualiza la bandeja y vuelve a intentarlo.</p>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={button} disabled={!confirmed || busy} onClick={() => selected.action === "verify"
                  ? verify.mutate({ id: row.id, verifiedUsingRegisteredContact: true })
                  : close.mutate({ id: row.id, outcome: selected.action, confirmed: true })}>Confirmar</button>
                <button type="button" className={button} disabled={busy} onClick={() => setSelected(null)}>Cancelar</button>
              </div>
            </div>}
          </li>)}
        </ul>}
      {(cursors.length > 0 || query.data?.next != null) && <div className="flex gap-2">
        <button type="button" className={button} disabled={!cursors.length || busy} onClick={() => { setCursors(cursors.slice(0, -1)); setSelected(null); }}>Anterior</button>
        <button type="button" className={button} disabled={query.data?.next == null || busy} onClick={() => { if (query.data?.next != null) setCursors([...cursors, query.data.next]); setSelected(null); }}>Siguiente</button>
      </div>}
    </section>
  </AdminLayout>;
}
