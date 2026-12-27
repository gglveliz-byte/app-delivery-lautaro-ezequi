import http2 from "node:http2";
import { importPKCS8, SignJWT } from "jose";

type ApnsConfig = {
  keyId: string;
  teamId: string;
  keyP8: string;
  bundleId: string;
  host: string;
};

const configured = () => {
  const keyId = process.env.APNS_KEY_ID?.trim();
  const teamId = process.env.APNS_TEAM_ID?.trim();
  const keyP8 = process.env.APNS_KEY_P8?.replace(/\\n/g, "\n").trim();
  if (!keyId || !teamId || !keyP8) return null;
  const bundleId = process.env.APNS_BUNDLE_ID?.trim() || "com.yallega.app";
  const host = process.env.APNS_USE_SANDBOX === "1" ? "api.sandbox.push.apple.com" : "api.push.apple.com";
  return { keyId, teamId, keyP8, bundleId, host } satisfies ApnsConfig;
};

/** Un token APNs tiene 32 bytes en hexadecimal; un token FCM es más largo y suele tener ':'. */
export function isApnsToken(token: string | null | undefined): token is string {
  return !!token && /^[0-9a-fA-F]{64}$/.test(token);
}

let cachedToken: { value: string; createdAt: number } | null = null;

export async function buildApnsProviderToken(
  config: Pick<ApnsConfig, "keyId" | "teamId" | "keyP8">,
  now = Math.floor(Date.now() / 1000),
): Promise<string> {
  const privateKey = await importPKCS8(config.keyP8, "ES256");
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: config.keyId })
    .setIssuer(config.teamId)
    .setIssuedAt(now)
    .sign(privateKey);
}

export function buildApnsPayload(title: string, body: string, data?: Record<string, string>): string {
  return JSON.stringify({
    aps: {
      alert: { title, body },
      sound: "default",
    },
    ...(data ?? {}),
  });
}

async function getProviderToken(config: ApnsConfig, now = Date.now()): Promise<string> {
  // Apple acepta el token hasta por una hora; se renueva a los 50 minutos.
  if (!cachedToken || now - cachedToken.createdAt > 50 * 60 * 1000) {
    cachedToken = {
      value: await buildApnsProviderToken(config, Math.floor(now / 1000)),
      createdAt: now,
    };
  }
  return cachedToken.value;
}

/**
 * Envía una notificación de alerta por APNs (iOS). Requiere:
 * APNS_KEY_ID, APNS_TEAM_ID, APNS_KEY_P8 y, opcionalmente, APNS_BUNDLE_ID.
 * Devuelve false si todavía no está configurado, sin interrumpir el resto de la app.
 */
export async function sendApnsPush(
  token: string,
  title: string,
  body: string,
  data?: Record<string, string>,
): Promise<boolean> {
  const config = configured();
  if (!config) {
    console.warn("[APNs] Notificaciones iOS omitidas: faltan variables APNS_* en el entorno.");
    return false;
  }

  const jwt = await getProviderToken(config);
  const payload = buildApnsPayload(title, body, data);

  return new Promise<boolean>((resolve, reject) => {
    const client = http2.connect(`https://${config.host}`);
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      try { client.close(); } catch {}
      fn();
    };

    client.on("error", (error) => finish(() => reject(error)));
    client.setTimeout(8000, () => finish(() => reject(new Error("APNs no respondió a tiempo."))));

    const request = client.request({
      ":method": "POST",
      ":path": `/3/device/${encodeURIComponent(token)}`,
      authorization: `bearer ${jwt}`,
      "apns-topic": config.bundleId,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "content-type": "application/json",
    });

    let raw = "";
    request.setEncoding("utf8");
    request.on("response", (headers) => {
      const status = Number(headers[":status"]);
      request.on("data", (chunk) => { raw += chunk; });
      request.on("end", () => {
        if (status === 200) finish(() => resolve(true));
        else finish(() => reject(new Error(`APNs respondió ${status}: ${raw.slice(0, 300)}`)));
      });
    });
    request.on("error", (error) => finish(() => reject(error)));
    request.end(payload);
  });
}
