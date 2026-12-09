import { TRPCError } from "@trpc/server";

const origin = "https://api.neurochat.com.ec";

function settings() {
  const key = process.env.NEUROAPI_KEY?.trim();
  if (!key) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "La verificación por WhatsApp no está disponible por ahora." });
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

export function ensureNeuroOtpConfigured() {
  settings();
}

async function callNeuroOtp(path: "send" | "verify", data: object) {
  const { base, key } = settings();
  try {
    const response = await fetch(base + "/api/v1/otp/" + path, {
      method: "POST",
      headers: { "x-api-key": key, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(data),
      redirect: "error",
      signal: AbortSignal.timeout(7000),
    });
    if ([400, 404, 410, 422].includes(response.status) && path === "verify") return null;
    if (!response.ok) throw new Error("Upstream OTP service unavailable");
    const value: unknown = await response.json();
    if (!value || typeof value !== "object") throw new Error("Invalid OTP service response");
    return value as Record<string, unknown>;
  } catch {
    // No phone, key, code or raw vendor payload in errors or logs.
    throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "No pudimos conectar con la verificación por WhatsApp. Inténtalo de nuevo." });
  }
}

export async function sendNeuroOtp(phone: string) {
  // Omit sender fields: NeuroAPI resolves its configured default/system line.
  const result = await callNeuroOtp("send", { to: phone.slice(1), length: 6, expiry: 5 });
  if (result?.success !== true || !result.data || typeof result.data !== "object" ||
      typeof (result.data as Record<string, unknown>).id !== "string") {
    throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "No pudimos enviar el código por WhatsApp. Inténtalo de nuevo." });
  }
}

export async function verifyNeuroOtp(phone: string, code: string) {
  const result = await callNeuroOtp("verify", { to: phone.slice(1), code });
  return result?.success === true && result?.verified === true;
}
