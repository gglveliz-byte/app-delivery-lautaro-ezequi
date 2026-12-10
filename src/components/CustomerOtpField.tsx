import { useEffect, useId, useState } from "react";

type Props = {
  phone: string;
  retryAt: number;
  code: string;
  onCode: (code: string) => void;
  onResend: () => void;
  onChangeNumber: () => void;
  busy: boolean;
};

export default function CustomerOtpField({ phone, retryAt, code, onCode, onResend, onChangeNumber, busy }: Props) {
  const id = useId();
  const secondsLeft = () => Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
  const [seconds, setSeconds] = useState(secondsLeft);
  useEffect(() => {
    const tick = () => setSeconds(Math.max(0, Math.ceil((retryAt - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [retryAt]);
  return <div className="space-y-3 rounded-xl bg-green-50 p-3 text-sm text-gray-800">
    <p>Si el número <strong>{phone}</strong> recibe WhatsApp, allí te llegará el código. No lo compartas.</p>
    <label htmlFor={id} className="block font-semibold">Código de WhatsApp</label>
    <input id={id} type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required
      value={code} maxLength={6} disabled={busy} autoFocus onChange={e => onCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
      className="w-full rounded-lg border border-gray-300 bg-white p-3 text-lg tracking-widest outline-green-700" />
    <div className="flex flex-wrap gap-x-3">
      <button type="button" disabled={busy || seconds > 0} onClick={onResend} className="min-h-11 font-semibold text-green-800 underline disabled:text-gray-500">
        {seconds > 0 ? `Reenviar en ${seconds}s` : "Reenviar código"}
      </button>
      <button type="button" disabled={busy} onClick={onChangeNumber} className="min-h-11 font-semibold text-green-800 underline">Cambiar número</button>
    </div>
  </div>;
}
