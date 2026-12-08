import { SignJWT, jwtVerify } from "jose";
import { parse, serialize } from "cookie";
import { and, eq } from "drizzle-orm";
import { commercialTeam } from "@db/schema";
import { env } from "./lib/env";
import { getSessionCookieOptions } from "./lib/cookies";
import { getDb } from "./queries/connection";

const COOKIE = "yallega_commercial";
const AUDIENCE = "yallega:commercial";
const MAX_AGE = 12 * 60 * 60;
const secret = () => new TextEncoder().encode(env.appSecret);

export const commercialSessionFields = {
  id: commercialTeam.id,
  name: commercialTeam.name,
  email: commercialTeam.email,
};

export type CommercialSession = { id: number; name: string; email: string };

export async function signCommercialToken(id: number, version: number) {
  return new SignJWT({ version, role: "commercial" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(id))
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${MAX_AGE}s`)
    .sign(secret());
}

export async function verifyCommercialToken(token: string) {
  try {
    const { payload } = await jwtVerify(token, secret(), {
      algorithms: ["HS256"],
      audience: AUDIENCE,
    });
    const id = Number(payload.sub);
    if (payload.role !== "commercial" || !Number.isSafeInteger(id) || id <= 0
      || typeof payload.version !== "number" || !Number.isSafeInteger(payload.version)) return null;
    return { id, version: payload.version };
  } catch {
    return null;
  }
}

export async function getCommercialSession(headers: Headers): Promise<CommercialSession | undefined> {
  const token = parse(headers.get("cookie") || "")[COOKIE];
  if (!token) return undefined;
  const claims = await verifyCommercialToken(token);
  if (!claims) return undefined;
  const [session] = await getDb().select(commercialSessionFields).from(commercialTeam).where(and(
    eq(commercialTeam.id, claims.id),
    eq(commercialTeam.active, true),
    eq(commercialTeam.sessionVersion, claims.version),
  )).limit(1);
  return session;
}

export async function setCommercialCookie(response: Headers, headers: Headers, id: number, version: number) {
  response.append("Set-Cookie", serialize(COOKIE, await signCommercialToken(id, version), {
    secure: getSessionCookieOptions(headers).secure,
    httpOnly: true, sameSite: "strict", path: "/", maxAge: MAX_AGE,
  }));
}

export function clearCommercialCookie(response: Headers, headers: Headers) {
  response.append("Set-Cookie", serialize(COOKIE, "", {
    secure: getSessionCookieOptions(headers).secure,
    httpOnly: true, sameSite: "strict", path: "/", maxAge: 0,
  }));
}
