import { TRPCError } from "@trpc/server";
import { z } from "zod";

const origin = "https://api.neurochat.com.ec";
const failure = () => new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "No pudimos conectar con la verificación de NeuroAPI. Inténtalo de nuevo." });
export const neuroOtpConfigured = () => !!process.env.NEUROAPI_KEY?.trim();

function settings() {
  const key = process.env.NEUROAPI_KEY?.trim();
  if (!key) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Falta configurar la clave OTP de NeuroAPI." });
  let base = origin;
  const simUrl = process.env.YA_SIM_OTP_URL;
  if (process.env.YA_SIMULATOR === "1" && process.env.APP_ID === "ya-llega-simulator" && simUrl) {
    const candidate = new URL(simUrl);
    if (candidate.protocol === "http:" && candidate.hostname === "127.0.0.1" &&
        !candidate.username && !candidate.password && candidate.pathname === "/" &&
        !candidate.search && !candidate.hash) base = candidate.origin;
  }
  return { base, key };
}

export function ensureNeuroOtpConfigured() { settings(); }

const responseObject = z.record(z.string(), z.unknown());
const uuid = z.string().uuid();
const phoneId = z.string().regex(/^\d{4,30}$/);

async function request(path: string, body?: object) {
  const { base, key } = settings();
  try {
    const response = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { "x-api-key": key, "Content-Type": "application/json", Accept: "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(7000),
    });
    const data = responseObject.safeParse(await response.json());
    return { status: response.status, ok: response.ok, result: data.success ? data.data : null };
  } catch { throw failure(); } // no code, credential or upstream payload logged
}

const number = z.object({
  phone_number_id: phoneId,
  phone_number: z.string().max(30),
  service_type: z.literal("otp"),
  token_status: z.string(),
  templates_approved: z.boolean(),
  is_own_number: z.boolean(),
  is_shared: z.boolean(),
  is_system_default: z.boolean().optional(),
});
export type NeuroOtpNumber = z.infer<typeof number>;
export function isOwnOtpNumber(n: NeuroOtpNumber) { return n.is_own_number && !n.is_shared && !n.is_system_default; }
export function isReadyOtpNumber(n: NeuroOtpNumber) { return n.token_status === "active" && n.templates_approved; }

export async function listNeuroOtpNumbers() {
  const { ok, result } = await request("/api/v1/otp/numbers");
  if (!ok || result?.success !== true || !Array.isArray(result.data)) throw failure();
  const rows = result.data.flatMap(n => { const r = number.safeParse(n); return r.success ? [r.data] : []; });
  // Do not interpret a completely unknown response format as an empty account.
  if (result.data.length && !rows.length) throw failure();
  return rows;
}

const sendRejections = {
  NO_PHONE_NUMBER: "NeuroAPI no encontró una línea activa para este envío.",
  TEMPLATES_NOT_APPROVED: "NeuroAPI indica que la plantilla de Meta aún no está aprobada.",
  SENDER_NOT_FOUND: "NeuroAPI no reconoce la línea solicitada para este envío.",
  OTP_API_KEY_MISSING: "Falta una clave OTP válida en Render.",
  OTP_API_KEY_INVALID: "NeuroAPI rechazó la clave OTP configurada.",
  SUBSCRIPTION_REQUIRED: "NeuroAPI solicita una suscripción OTP activa.",
  QUOTA_EXCEEDED: "NeuroAPI indica que no queda saldo de envíos.",
  RATE_LIMIT_OTP_SEND: "NeuroAPI frenó temporalmente los envíos.",
} as const;
type SendRejection = keyof typeof sendRejections;
const uncertain = "NeuroAPI no confirmó el envío. Revisa el historial del proveedor antes de intentar otra vez.";
function readProviderCode(result: Record<string, unknown> | null) {
  const nested = responseObject.safeParse(result?.error);
  return typeof result?.code === "string" ? result.code :
    result?.error_code ?? (nested.success ? nested.data.code : result?.error);
}
function isDocumentedRejection(code: unknown): code is SendRejection {
  return typeof code === "string" && Object.hasOwn(sendRejections, code);
}
function knownSenderFailure(code: unknown) {
  return code === "NO_PHONE_NUMBER" || code === "TEMPLATES_NOT_APPROVED" || code === "SENDER_NOT_FOUND";
}
export class NeuroOtpSendError extends TRPCError {
  readonly reason: SendRejection | "UNCONFIRMED";
  constructor(reason: SendRejection | "UNCONFIRMED") {
    super({ code: reason === "RATE_LIMIT_OTP_SEND" ? "TOO_MANY_REQUESTS" : "SERVICE_UNAVAILABLE",
      message: reason === "UNCONFIRMED" ? uncertain : sendRejections[reason] });
    this.reason = reason;
  }
}
export async function readNeuroOtpStatus(id: string) {
  if (!uuid.safeParse(id).success) return null;
  const { result, ok } = await request("/api/v1/otp/status/" + id);
  const data = responseObject.safeParse(result?.data);
  const state = z.enum(["sent", "pending", "delivered", "verified", "expired", "failed"]).safeParse(data.success ? data.data.status : null);
  return ok && result?.success === true && state.success ? state.data : null;
}

async function sendOnce(phone: string, from: string) {
  const { ok, status, result } = await request("/api/v1/otp/send", { to: phone.slice(1), from, length: 6, expiry: 5 })
    .catch(() => { throw new NeuroOtpSendError("UNCONFIRMED"); });
  const code = readProviderCode(result);
  if ([400, 404].includes(status) && isDocumentedRejection(code) && knownSenderFailure(code)) {
    return { unavailable: true as const, code };
  }
  if (status >= 400 && status < 500 && isDocumentedRejection(code)) throw new NeuroOtpSendError(code);
  const data = responseObject.safeParse(result?.data);
  if (!ok || result?.success !== true || !data.success) throw new NeuroOtpSendError("UNCONFIRMED");
  const modern = uuid.safeParse(data.data.otp_id);
  if (modern.success && (data.data.status === "sent" || data.data.status === undefined)) {
    return { unavailable: false as const, providerOtpId: modern.data };
  }
  const legacy = uuid.safeParse(data.data.id);
  if (legacy.success && typeof data.data.expires_in_minutes === "number") {
    return { unavailable: false as const, providerOtpId: null };
  }
  throw new NeuroOtpSendError("UNCONFIRMED");
}

export async function sendNeuroOtp(phone: string, ownId: string | null) {
  let candidate = ownId;
  if (ownId) {
    const numbers = await listNeuroOtpNumbers().catch(() => null);
    const sharedDigits = new Set(numbers?.filter(n => n.is_shared || n.is_system_default)
      .map(n => n.phone_number.replace(/\D/g, "")));
    if (numbers && !numbers.some(n => n.phone_number_id === ownId && isOwnOtpNumber(n) &&
        isReadyOtpNumber(n) && !sharedDigits.has(n.phone_number.replace(/\D/g, "")))) candidate = null;
  }
  const first = await sendOnce(phone, candidate ?? "system");
  if (!first.unavailable) return first.providerOtpId;
  // Never retry another sender after timeout, rate limit, quota failure or ambiguous delivery.
  if (candidate) {
    const shared = await sendOnce(phone, "system");
    if (!shared.unavailable) return shared.providerOtpId;
    throw new NeuroOtpSendError(shared.code);
  }
  throw new NeuroOtpSendError(first.code);
}

export async function verifyNeuroOtp(phone: string, code: string, providerOtpId: string | null) {
  const useId = providerOtpId !== null;
  const { result, ok, status } = await request("/api/v1/otp/verify", useId ? { otp_id: providerOtpId, code } : { to: phone.slice(1), code });
  if ([400, 404, 410, 422].includes(status)) return false;
  if (!ok) throw failure();
  if (result?.success !== true) return false;
  if (!useId) return result.verified === true;
  const data = responseObject.safeParse(result.data);
  return data.success && data.data.valid === true;
}

export async function createNeuroOtpSession(returnUrl: string) {
  const { ok, result } = await request("/api/v1/neuroapi/connect/sessions", { service_type: "otp", return_url: returnUrl });
  const data = z.object({ session_id: uuid, url: z.string().url(), expires_at: z.string().datetime({ offset: true }) }).safeParse(result?.data);
  if (!ok || result?.success !== true || !data.success) throw failure();
  const url = new URL(data.data.url);
  if (url.protocol !== "https:" || !["neurochat.com.ec", "www.neurochat.com.ec"].includes(url.host) ||
      !/^\/connect\/session\/?$/.test(url.pathname) || url.username || url.password) throw failure();
  return data.data;
}
