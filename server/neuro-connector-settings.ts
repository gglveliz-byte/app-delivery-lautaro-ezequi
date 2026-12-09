import { eq } from "drizzle-orm";
import { appSettings } from "@db/schema";
import { getDb } from "./queries/connection";
import { z } from "zod";

export const otpSenderKey = "neuro_otp_sender_id";
export const otpSignupKey = "neuro_otp_pending_signup";
export const senderIdSchema = z.string().regex(/^\d{4,30}$/);
export const pendingSchema = z.object({
  nonce: z.string().uuid(), adminId: z.number().int(), baseline: z.array(senderIdSchema),
  expiresAt: z.number(),
});

export async function getSetting(key: string) {
  const [row] = await getDb().select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, key));
  return row?.value ?? null;
}
export async function getOtpSenderId() {
  const parsed = senderIdSchema.safeParse(await getSetting(otpSenderKey));
  return parsed.success ? parsed.data : null;
}
export function parsePending(value: string | null) {
  try { const parsed = pendingSchema.safeParse(JSON.parse(value ?? "null")); return parsed.success ? parsed.data : null; }
  catch { return null; }
}
