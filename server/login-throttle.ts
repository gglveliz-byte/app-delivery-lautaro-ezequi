// Best-effort, per-process throttling for the password-based admin/merchant/driver login.
// Keyed by normalized identity + client IP so one attacker cannot globally lock a real account.
const WINDOW_MS = 15 * 60 * 1000;
const BLOCK_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const MAX_BUCKETS = 5000;

type Bucket = { failures: number; windowStart: number; blockedUntil: number };
const buckets = new Map<string, Bucket>();

export function loginAttemptKey(email: string | undefined, phone: string | undefined, ip: string): string {
  const normalizedEmail = email?.trim().toLowerCase();
  const normalizedPhone = phone?.replace(/\D/g, "");
  const identity = normalizedEmail ? `email:${normalizedEmail}` : normalizedPhone ? `phone:${normalizedPhone}` : "unknown";
  return `${identity}|ip:${ip || "unknown"}`;
}

export function loginClientIp(req: Request): string {
  const direct = req.headers.get("cf-connecting-ip")?.trim()
    || req.headers.get("x-real-ip")?.trim()
    || req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || "unknown";
  return direct.slice(0, 64);
}

export function loginBlockSeconds(key: string, now = Date.now()): number {
  const bucket = buckets.get(key);
  if (!bucket) return 0;
  if (bucket.blockedUntil > now) return Math.ceil((bucket.blockedUntil - now) / 1000);
  if (bucket.windowStart + WINDOW_MS <= now) buckets.delete(key);
  return 0;
}

export function recordLoginFailure(key: string, now = Date.now()): void {
  let bucket = buckets.get(key);
  if (!bucket || bucket.windowStart + WINDOW_MS <= now) {
    bucket = { failures: 0, windowStart: now, blockedUntil: 0 };
    buckets.set(key, bucket);
  }
  if (bucket.blockedUntil > now) return;
  bucket.failures += 1;
  if (bucket.failures >= MAX_FAILURES) {
    bucket.failures = 0;
    bucket.windowStart = now;
    bucket.blockedUntil = now + BLOCK_MS;
  }
  if (buckets.size > MAX_BUCKETS) {
    for (const [candidateKey, candidate] of buckets) {
      const expired = candidate.windowStart + WINDOW_MS <= now && candidate.blockedUntil <= now;
      if (expired || buckets.size > MAX_BUCKETS) buckets.delete(candidateKey);
      if (buckets.size <= MAX_BUCKETS) break;
    }
  }
}

export function clearLoginFailures(key: string): void {
  buckets.delete(key);
}

/** Test-only helper; never exposed through the API. */
export function resetLoginThrottleForTests(): void {
  buckets.clear();
}
