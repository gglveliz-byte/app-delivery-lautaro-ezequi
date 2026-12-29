import * as jose from "jose";
import { getDb } from "./queries/connection";
import { users } from "@db/schema";
import { eq } from "drizzle-orm";
import { getSessionCookieOptions } from "./lib/cookies";
import { getSigningKey, verifyJwtWithRotation } from "./lib/jwt-secrets";
import { issueSessionClaims, sessionClaimsValid } from "./session-store";

const JWT_ALG = "HS256";
const ACCESS_EXPIRY = "15 minutes";
// Sesión deslizante de 30 días: cada renovación de acceso renueva también el refresh.
const REFRESH_EXPIRY = "30 days";
const REFRESH_MAX_AGE = 30 * 24 * 60 * 60;

export async function signAdminToken(userId: number) {
  const session = await issueSessionClaims("admin", userId);
  return new jose.SignJWT({ userId, role: "admin", type: "access", ...session })
    .setProtectedHeader({ alg: JWT_ALG })
    .setIssuedAt()
    .setExpirationTime(ACCESS_EXPIRY)
    .sign(getSigningKey());
}

export async function signAdminRefreshToken(userId: number) {
  const session = await issueSessionClaims("admin", userId);
  return new jose.SignJWT({ userId, role: "admin", type: "refresh", jti: crypto.randomUUID(), ...session })
    .setProtectedHeader({ alg: JWT_ALG })
    .setIssuedAt()
    .setExpirationTime(REFRESH_EXPIRY)
    .sign(getSigningKey());
}

export async function verifyAdminToken(token: string): Promise<number | null> {
  const payload = await verifyJwtWithRotation(token);
  if (!payload || payload.type !== "access" || payload.role !== "admin") return null;
  const userId = payload.userId as number;
  if (!(await sessionClaimsValid("admin", userId, payload))) return null;
  return userId;
}

export async function verifyAdminRefreshToken(token: string): Promise<number | null> {
  const payload = await verifyJwtWithRotation(token);
  if (!payload || payload.type !== "refresh" || payload.role !== "admin") return null;
  const userId = payload.userId as number;
  if (!(await sessionClaimsValid("admin", userId, payload))) return null;
  return userId;
}

function serializeCookie(name: string, value: string, opts: Record<string, string | number | boolean | Date>): string {
  let str = `${encodeURIComponent(name)}=${encodeURIComponent(value)}`;
  if (opts.maxAge) str += `; Max-Age=${opts.maxAge}`;
  if (opts.path) str += `; Path=${opts.path}`;
  if (opts.httpOnly) str += "; HttpOnly";
  if (opts.secure) str += "; Secure";
  if (opts.sameSite) str += `; SameSite=${opts.sameSite}`;
  if (opts.expires) str += `; Expires=${(opts.expires as Date).toUTCString()}`;
  return str;
}

export async function setAdminCookie(resHeaders: Headers, reqHeaders: Headers, userId: number) {
  const db = getDb();
  const result = await db.select().from(users).where(eq(users.id, userId));
  if (result.length === 0 || result[0].role !== "admin") return null;
  const token = await signAdminToken(userId);
  const refreshToken = await signAdminRefreshToken(userId);
  const cookieOpts = getSessionCookieOptions(reqHeaders);
  resHeaders.append("Set-Cookie", serializeCookie("quickgo_admin_token", token, {
    ...cookieOpts,
    maxAge: 15 * 60,
    path: "/",
    httpOnly: true,
  }));
  resHeaders.append("Set-Cookie", serializeCookie("quickgo_admin_refresh", refreshToken, {
    ...cookieOpts,
    maxAge: REFRESH_MAX_AGE,
    path: "/",
    httpOnly: true,
  }));
  return result[0];
}

export async function clearAdminCookie(resHeaders: Headers) {
  resHeaders.append("Set-Cookie", `quickgo_admin_token=; Path=/; Max-Age=0; HttpOnly`);
  resHeaders.append("Set-Cookie", `quickgo_admin_refresh=; Path=/; Max-Age=0; HttpOnly`);
}

export async function clearAdminRefreshCookie(resHeaders: Headers) {
  resHeaders.append("Set-Cookie", `quickgo_admin_refresh=; Path=/; Max-Age=0; HttpOnly`);
}
