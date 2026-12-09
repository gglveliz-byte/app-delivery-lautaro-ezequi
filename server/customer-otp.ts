import { createHmac, randomUUID } from "node:crypto";
import { and, count, desc, eq, gt, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { customerOtpChallenges as challenges } from "@db/schema";
import { getDb } from "./queries/connection";
import { env } from "./lib/env";
import { ensureNeuroOtpConfigured, sendNeuroOtp, verifyNeuroOtp } from "./lib/neuro-otp";
import { getOtpSenderId } from "./neuro-connector-settings";

export const otpPurpose = z.enum(["login", "register"]);
type Purpose = z.infer<typeof otpPurpose>;

export const customerPhoneInput = z.string().trim().max(32).transform((value, ctx) => {
  const clean = value.replace(/[ .()-]/g, "");
  if (/^\+[1-9][0-9]{7,14}$/.test(clean) && (!clean.startsWith("+56") || /^\+56[0-9]{9}$/.test(clean))) return clean;
  ctx.addIssue({ code: "custom", message: "Ingresa un número válido con su código de país." });
  return z.NEVER;
});

export const otpProof = z.object({ phone: customerPhoneInput, challengeId: z.string().uuid(), code: z.string().regex(/^[0-9]{6}$/) });
type Proof = z.infer<typeof otpProof>;

const digest = (phone: string) => createHmac("sha256", env.appSecret).update("customer-otp:" + phone).digest("hex");
const sim = () => process.env.YA_SIMULATOR === "1" && env.appId === "ya-llega-simulator";
const COOLDOWN_SECONDS = 60;
const MAX_ATTEMPTS = 3;

function rejectLimit(): never {
  throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Por seguridad limitamos los envíos. Espera un momento antes de volver a pedir un código." });
}

function dailyLimit() {
  const configured = Number(process.env.NEUROAPI_OTP_DAILY_LIMIT ?? 20);
  return Number.isSafeInteger(configured) && configured > 0 && configured <= 10000 ? configured : 20;
}

export function guardOtpOrigin(req: Request) {
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  const host = req.headers.get("host") ?? new URL(req.url).host;
  if ((site && site !== "same-origin" && site !== "none") ||
      (origin && origin !== "https://" + host && origin !== "http://" + host)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Abre Ya Llega y vuelve a intentarlo." });
  }
}

export async function requestCustomerOtp(phone: string, purpose: Purpose) {
  ensureNeuroOtpConfigured();
  const db = getDb();
  const key = digest(phone);
  const id = randomUUID();
  const cooldown = sim() ? 0 : COOLDOWN_SECONDS;
  await db.transaction(async (tx) => {
    // Make issuance budgets durable across tabs and deploys without retaining raw phone numbers.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(623741087, 1)`);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(623741088, hashtext(${key}))`);
    await tx.delete(challenges).where(lt(challenges.createdAt, sql`now() - interval '2 days'`));
    if (!sim()) {
      const [[phoneHour], [siteDay], [siteMinute], [latest]] = await Promise.all([
        tx.select({ total: count() }).from(challenges).where(and(eq(challenges.phoneDigest, key),
          gt(challenges.createdAt, sql`now() - interval '1 hour'`))),
        tx.select({ total: count() }).from(challenges).where(gt(challenges.createdAt, sql`now() - interval '1 day'`)),
        tx.select({ total: count() }).from(challenges).where(gt(challenges.createdAt, sql`now() - interval '1 minute'`)),
        tx.select({ createdAt: challenges.createdAt }).from(challenges).where(eq(challenges.phoneDigest, key))
          .orderBy(desc(challenges.createdAt)).limit(1),
      ]);
      if (phoneHour.total >= 3 || siteDay.total >= dailyLimit() || siteMinute.total >= 10 ||
          (latest && Date.now() - latest.createdAt.getTime() < cooldown * 1000)) rejectLimit();
    }
    // Any previous code for this number must be treated as superseded by a resend.
    await tx.update(challenges).set({ used: true }).where(and(eq(challenges.phoneDigest, key), eq(challenges.used, false)));
    await tx.insert(challenges).values({ id, phoneDigest: key, purpose, expiresAt: new Date(Date.now() + 300_000) });
  });
  const providerOtpId = await sendNeuroOtp(phone, await getOtpSenderId());
  const [ready] = await db.update(challenges).set({ ready: true, providerOtpId })
    .where(and(eq(challenges.id, id), eq(challenges.used, false))).returning({ id: challenges.id });
  if (!ready) throw new TRPCError({ code: "CONFLICT", message: "Pide un código nuevo." });
  return { challengeId: id, retryAfterSeconds: cooldown };
}

export async function checkCustomerOtp({ phone, challengeId, code }: Proof, purpose: Purpose) {
  const key = digest(phone);
  const db = getDb();
  const valid = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(623741088, hashtext(${key}))`);
    const [challenge] = await tx.select({ id: challenges.id, attempts: challenges.attempts, providerOtpId: challenges.providerOtpId })
      .from(challenges).where(and(eq(challenges.id, challengeId), eq(challenges.phoneDigest, key),
        eq(challenges.purpose, purpose), eq(challenges.ready, true), eq(challenges.used, false),
        gt(challenges.expiresAt, sql`now()`), lt(challenges.attempts, MAX_ATTEMPTS)));
    if (!challenge) return false;
    // Commit the attempt even if the upstream service is temporarily unavailable.
    const verdict = await verifyNeuroOtp(phone, code, challenge.providerOtpId).then(value => ({ value, error: null })).catch((error: unknown) => ({ value: false, error }));
    await tx.update(challenges).set({ attempts: challenge.attempts + 1, used: verdict.value }).where(eq(challenges.id, challengeId));
    if (verdict.error) return { upstreamError: verdict.error };
    return verdict.value;
  });
  if (typeof valid === "object") throw valid.upstreamError;
  if (!valid) throw new TRPCError({ code: "BAD_REQUEST", message: "El código es incorrecto o venció. Revísalo o pide otro." });
}
