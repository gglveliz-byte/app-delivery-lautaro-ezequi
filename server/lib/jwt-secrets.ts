import * as jose from "jose";
import { env } from "./env";

const encoder = new TextEncoder();

// Se lee dinámicamente para permitir rotación controlada y pruebas; en producción el valor viene del entorno.
function currentSecret(): string {
  return process.env.APP_SECRET?.trim() || env.appSecret;
}

export function getSigningKey(): Uint8Array {
  return encoder.encode(currentSecret());
}

export type PreviousSecretStatus = { configured: boolean; active: boolean; expiresAt: string | null };

function previousSecretConfig(now: Date): { secret: string; expiresAt: string | null; active: boolean } {
  const previous = process.env.APP_SECRET_PREVIOUS?.trim() || "";
  const expiresAtRaw = process.env.APP_SECRET_PREVIOUS_EXPIRES_AT?.trim() || "";
  if (!previous || previous === currentSecret()) return { secret: "", expiresAt: null, active: false };
  const expiresAtMs = Date.parse(expiresAtRaw);
  const active = Boolean(expiresAtRaw) && Number.isFinite(expiresAtMs) && expiresAtMs > now.getTime();
  return {
    secret: previous,
    expiresAt: Number.isFinite(expiresAtMs) ? new Date(expiresAtMs).toISOString() : null,
    active,
  };
}

/**
 * Estado del secreto anterior durante una rotación de APP_SECRET: solo se acepta si
 * APP_SECRET_PREVIOUS y APP_SECRET_PREVIOUS_EXPIRES_AT (futuro) están configurados.
 */
export function previousSecretStatus(now: Date = new Date()): PreviousSecretStatus {
  const config = previousSecretConfig(now);
  return { configured: Boolean(config.secret), active: config.active, expiresAt: config.expiresAt };
}

export function getVerificationKeys(now: Date = new Date()): Uint8Array[] {
  const keys = [getSigningKey()];
  const previous = previousSecretConfig(now);
  if (previous.active && previous.secret) keys.push(encoder.encode(previous.secret));
  return keys;
}

/** Verifica el JWT con el secreto actual y, dentro de la ventana configurada, con el anterior. */
export async function verifyJwtWithRotation(token: string, opts: { audience?: string } = {}): Promise<jose.JWTPayload | null> {
  for (const key of getVerificationKeys()) {
    try {
      const { payload } = await jose.jwtVerify(token, key, {
        algorithms: ["HS256"],
        ...(opts.audience ? { audience: opts.audience } : {}),
      });
      return payload;
    } catch {
      // Intentar con la siguiente clave de la ventana de rotación.
    }
  }
  return null;
}
