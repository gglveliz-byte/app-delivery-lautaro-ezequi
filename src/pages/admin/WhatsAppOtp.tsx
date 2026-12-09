import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { MessageCircle, ExternalLink } from "lucide-react";
import AdminLayout from "@/components/AdminLayout";
import { trpc } from "@/providers/trpc";

const button = "inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 text-sm font-semibold disabled:opacity-50";
const finishCopy = {
  expired: "La sesión de conexión venció. Inicia otra o elige una línea ya vinculada.",
  waiting: "NeuroAPI aún no muestra una línea nueva. Actualiza en unos segundos.",
  choose: "Apareció más de una línea. Elige cuál quieres usar para Ya Llega.",
} as const;

export default function WhatsAppOtp() {
  const [params, setParams] = useSearchParams();
  const nonce = params.get("intento");
  const readCallback = useRef<string | null>(null);
  const [notice, setNotice] = useState("");
  const utils = trpc.useUtils();
  const status = trpc.neuroConnector.status.useQuery();
  const start = trpc.neuroConnector.start.useMutation();
  const select = trpc.neuroConnector.select.useMutation();
  const finish = trpc.neuroConnector.finish.useMutation();
  const busy = start.isPending || select.isPending || finish.isPending;
  const clearAttempt = () => {
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.delete("intento");
      return next;
    }, { replace: true });
  };
  const { mutateAsync: finishNow } = finish;

  useEffect(() => {
    if (!nonce || readCallback.current === nonce) return;
    readCallback.current = nonce;
    void finishNow({ nonce }).then(result => {
      if (result.state === "connected") {
        setNotice(result.ready ? "La línea propia quedó activa." : "Línea vinculada. Se usa el respaldo hasta que esté lista para OTP.");
      } else setNotice(finishCopy[result.state]);
      if (result.state !== "waiting") setParams(previous => {
        const next = new URLSearchParams(previous);
        next.delete("intento");
        return next;
      }, { replace: true });
      void utils.neuroConnector.status.invalidate();
    }).catch(() => setNotice("No se pudo verificar la conexión. Usa Actualizar."));
  }, [nonce, finishNow, setParams, utils.neuroConnector.status]);

  async function refresh() {
    if (!nonce) { await status.refetch(); return; }
    try {
      const result = await finishNow({ nonce });
      setNotice(result.state === "connected"
        ? result.ready ? "La línea propia quedó activa." : "Línea vinculada. El respaldo sigue activo hasta que la tuya esté lista."
        : finishCopy[result.state]);
      if (result.state !== "waiting") clearAttempt();
      await status.refetch();
    } catch { setNotice("No se pudo confirmar la conexión. Vuelve a intentar."); }
  }

  async function connect() {
    setNotice("");
    try {
      const result = await start.mutateAsync();
      window.location.assign(result.url); // allowlisted server-side
    } catch { setNotice("No pudimos abrir la conexión de Meta. Si ya la iniciaste, espera un minuto y actualiza."); }
  }

  async function choose(id: string | null) {
    setNotice("");
    try {
      await select.mutateAsync({ id });
      if (nonce) clearAttempt();
      setNotice(id ? "Remitente guardado." : "Ya Llega enviará los códigos desde la línea oficial de Neuro.");
      await status.refetch();
    } catch { setNotice("No se pudo guardar el remitente. Vuelve a intentar."); }
  }

  return <AdminLayout>
    <section className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
      <header className="flex items-start gap-3">
        <MessageCircle size={24} className="mt-0.5 shrink-0 text-emerald-700" />
        <div><h1 className="text-xl font-bold text-gray-900">WhatsApp para códigos</h1>
          <p className="text-sm text-gray-600">Configura quién envía los códigos de acceso a los clientes de Ya Llega.</p></div>
      </header>
      {notice && <p role="status" className="rounded-lg bg-slate-100 p-3 text-sm">{notice}</p>}
      {status.isPending && <p role="status" className="text-sm">Consultando líneas…</p>}
      {status.isError && <p role="alert" className="text-sm text-red-800">No pudimos consultar los remitentes de NeuroAPI.</p>}
      {status.data && !status.data.configured && <p role="alert" className="rounded-xl border bg-white p-4 text-sm">Falta configurar la clave de NeuroAPI con permiso OTP en el servidor.</p>}
      {status.data?.configured && <>
        <section aria-label="Remitente activo" className="space-y-2 rounded-xl border bg-white p-4 text-sm">
          <p><strong>Envío actual:</strong> {status.data.active ?? "Sin remitente listo"}</p>
          <p><strong>Respaldo oficial:</strong> {status.data.shared ?? "No disponible según NeuroAPI"}</p>
          <p className="text-xs text-gray-600">Si tu línea todavía no está activa o Meta no ha aprobado la plantilla, se usa el respaldo oficial.</p>
        </section>
        <section className="space-y-3 rounded-xl border bg-white p-4">
          <h2 className="font-bold">Tu línea</h2>
          {status.data.own.length === 0 && <p className="text-sm text-gray-600">Todavía no hay un número propio conectado.</p>}
          {status.data.own.map(n => <div key={n.id} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 text-sm">
            <div><p className="font-semibold">{n.number}</p><p className="text-xs text-gray-600">{n.ready ? "Lista para OTP" : "Pendiente de activación o plantilla"}</p></div>
            {status.data.selectedId === n.id ? <span className="rounded bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-800">Seleccionada</span>
              : <button type="button" disabled={busy} className={button} onClick={() => void choose(n.id)}>Usar este número</button>}
          </div>)}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className={button + " border-emerald-700 bg-emerald-700 text-white"} onClick={() => void connect()}>
              Conectar mi WhatsApp <ExternalLink size={15} aria-hidden />
            </button>
            {status.data.selectedId && <button type="button" className={button} disabled={busy} onClick={() => void choose(null)}>Usar solo línea Neuro</button>}
          </div>
          <p className="text-xs text-gray-600">El titular autoriza el número en Meta. Al volver, Ya Llega comprueba la vinculación en NeuroAPI.</p>
        </section>
      </>}
      <button type="button" className={button} disabled={busy || status.isFetching} onClick={() => void refresh()}>Actualizar</button>
    </section>
  </AdminLayout>;
}
