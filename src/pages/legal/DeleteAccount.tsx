import { useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowLeft, CheckCircle2, ShieldCheck } from "lucide-react";
import { trpc } from "@/providers/trpc";

const roles = {
  customer: "Cliente",
  merchant: "Comercio",
  driver: "Repartidor",
  commercial: "Equipo comercial",
} as const;
const inputClass = "w-full min-h-11 rounded-lg border border-gray-300 bg-white px-3 text-sm";

export default function DeleteAccount() {
  const reference = useRef<string | null>(null);
  const submission = trpc.accountDeletion.submit.useMutation();
  const [params] = useSearchParams();
  const initialRole = params.get("tipo") ?? "";
  const [role, setRole] = useState<keyof typeof roles>(Object.hasOwn(roles, initialRole) ? initialRole as keyof typeof roles : "customer");
  const [contact, setContact] = useState("");
  const [confirmed, setConfirmed] = useState(false);

  return (
    <main className="mx-auto min-h-[100dvh] max-w-xl bg-gray-50 pb-8">
      <header className="bg-green-800 px-4 pb-8 pt-4 text-white">
        <Link to="/legal" className="inline-flex min-h-11 items-center gap-2 text-sm"><ArrowLeft size={18} /> Centro legal</Link>
        <h1 className="text-2xl font-bold">Eliminar cuenta y datos</h1>
      </header>
      <div className="mx-4 -mt-4 rounded-xl bg-white p-5 shadow-sm">
        {submission.data ? (
          <section role="status" className="space-y-3">
            <CheckCircle2 className="text-green-700" />
            <h2 className="font-bold">Solicitud registrada</h2>
            <p className="text-sm text-gray-700">Guarda este folio. El equipo de Ya Llega debe verificar tu identidad antes de procesarla. Tu cuenta aún no se ha eliminado.</p>
            <p className="select-all break-all rounded-lg bg-gray-100 p-3 font-mono text-sm">{submission.data.reference}</p>
            <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-green-800 underline" to="/legal">Volver al centro legal</Link>
          </section>
        ) : (
          <form className="space-y-4" onSubmit={(event) => {
            event.preventDefault();
            if (!confirmed || submission.isPending) return;
            const id = reference.current ??= crypto.randomUUID();
            submission.mutate({ reference: id, accountRole: role, accountContact: contact, confirm: true });
          }}>
            <p className="text-sm text-gray-700">No necesitas iniciar sesión. Envíanos un dato de contacto registrado para que el equipo de Ya Llega pueda verificar que la cuenta es tuya. No envíes contraseñas ni documentos en este formulario.</p>
            <label className="block text-sm font-semibold">Tipo de cuenta
              <select className={inputClass} value={role} disabled={submission.isPending} onChange={(event) => {
                reference.current = null; setRole(event.target.value as keyof typeof roles);
              }}>
                {Object.entries(roles).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="block text-sm font-semibold">Correo o teléfono registrado
              <input className={inputClass} required maxLength={254} autoCapitalize="none" autoCorrect="off" value={contact} disabled={submission.isPending}
                placeholder="Correo o teléfono con código de país"
                onChange={(event) => { reference.current = null; setContact(event.target.value); }} />
            </label>
            <label className="flex min-h-11 items-start gap-3 text-sm">
              <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" required checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} disabled={submission.isPending} />
              Quiero solicitar la eliminación de mi cuenta y los datos asociados.
            </label>
            {submission.isError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
              {submission.error.data?.code === "BAD_REQUEST"
                ? "Revisa el contacto: usa tu correo registrado o un teléfono con código de país, por ejemplo +56 o +593."
                : submission.error.data?.code === "TOO_MANY_REQUESTS"
                  ? "Se alcanzó el límite de solicitudes. Si ya tienes un folio consérvalo; si no, inténtalo mañana."
                  : "No pudimos confirmar el envío. Vuelve a intentarlo."}
            </p>}
            <button type="submit" disabled={submission.isPending} className="min-h-11 w-full rounded-lg bg-green-800 px-4 text-sm font-bold text-white disabled:opacity-60">
              {submission.isPending ? "Enviando…" : "Enviar solicitud"}
            </button>
          </form>
        )}
      </div>
      <p className="mx-4 mt-4 flex gap-2 text-xs leading-relaxed text-gray-600"><ShieldCheck size={16} className="shrink-0" /> Los registros que Ya Llega deba conservar por obligación legal no se eliminan durante el plazo aplicable.</p>
    </main>
  );
}
