import { and, eq, sql } from "drizzle-orm";
import { authSessionVersions } from "@db/schema";
import { getDb } from "./queries/connection";

export type SessionRole = "customer" | "driver" | "merchant" | "admin" | "commercial";
export type SessionSubjectRole = SessionRole | "global";
export const GLOBAL_SESSION_ROLE = "global" as const;
export const GLOBAL_SESSION_SUBJECT = 0;

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;

function asDb(executor?: Executor): Db {
  return (executor ?? getDb()) as Db;
}

/** Versión de sesión vigente para un usuario/rol (0 si nunca se revocó). */
export async function getSessionVersion(role: SessionSubjectRole, subjectId: number, executor?: Executor): Promise<number> {
  const db = asDb(executor);
  const [row] = await db.select({ version: authSessionVersions.version }).from(authSessionVersions)
    .where(and(eq(authSessionVersions.role, role), eq(authSessionVersions.subjectId, subjectId)))
    .limit(1);
  return row?.version ?? 0;
}

/** Incrementa la versión: todos los tokens emitidos antes quedan revocados. */
export async function bumpSessionVersion(role: SessionSubjectRole, subjectId: number, executor?: Executor): Promise<number> {
  const db = asDb(executor);
  const [row] = await db.insert(authSessionVersions)
    .values({ role, subjectId, version: 1, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [authSessionVersions.role, authSessionVersions.subjectId],
      set: { version: sql`${authSessionVersions.version} + 1`, updatedAt: new Date() },
    })
    .returning({ version: authSessionVersions.version });
  return row.version;
}

export async function getGlobalSessionEpoch(executor?: Executor): Promise<number> {
  return getSessionVersion(GLOBAL_SESSION_ROLE, GLOBAL_SESSION_SUBJECT, executor);
}

export async function bumpGlobalSessionEpoch(executor?: Executor): Promise<number> {
  return bumpSessionVersion(GLOBAL_SESSION_ROLE, GLOBAL_SESSION_SUBJECT, executor);
}

export type TokenSessionClaims = Record<string, unknown>;

function claimVersion(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

/**
 * Comprueba época global (ge) y versión del sujeto (sv) incluidas en el token.
 * Falla cerrado: si la consulta a la tienda de sesiones falla, el token se considera inválido.
 */
export async function sessionClaimsValid(role: SessionRole, subjectId: number, claims: TokenSessionClaims, executor?: Executor): Promise<boolean> {
  try {
    const [currentEpoch, currentVersion] = await Promise.all([
      getGlobalSessionEpoch(executor),
      getSessionVersion(role, subjectId, executor),
    ]);
    return claimVersion(claims.ge) === currentEpoch && claimVersion(claims.sv) === currentVersion;
  } catch (error) {
    console.error("[session] No se pudo verificar la versión de sesión:", (error as Error)?.message);
    return false;
  }
}

/** Claims que se incrustan al firmar: versión del sujeto y época global de sesiones. */
export async function issueSessionClaims(role: SessionRole, subjectId: number, executor?: Executor): Promise<{ sv: number; ge: number }> {
  const [sv, ge] = await Promise.all([
    getSessionVersion(role, subjectId, executor),
    getGlobalSessionEpoch(executor),
  ]);
  return { sv, ge };
}
