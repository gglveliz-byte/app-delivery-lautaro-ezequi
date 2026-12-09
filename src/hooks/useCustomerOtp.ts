import { useState } from "react";
import { TRPCClientError } from "@trpc/client";
import { trpc } from "@/providers/trpc";

const safeCodes = new Set(["BAD_REQUEST", "CONFLICT", "TOO_MANY_REQUESTS", "SERVICE_UNAVAILABLE"]);
export function customerOtpError(error: unknown) {
  if (error instanceof TRPCClientError && safeCodes.has(error.data?.code ?? "") && !error.message.startsWith("[")) return error.message;
  return "No pudimos completar la verificación. Inténtalo de nuevo.";
}

export function useCustomerOtp(purpose: "login" | "register") {
  const [challenge, setChallenge] = useState<{ phone: string; challengeId: string; retryAt: number } | null>(null);
  const [code, setCode] = useState("");
  const request = trpc.customer.requestOtp.useMutation();

  async function send(phone: string) {
    const clean = phone.trim().replace(/[ .()-]/g, "");
    if (!/^\+[1-9][0-9]{7,14}$/.test(clean) || (clean.startsWith("+56") && !/^\+56[0-9]{9}$/.test(clean))) {
      return "Ingresa tu número completo con el código de país.";
    }
    try {
      const result = await request.mutateAsync({ phone: clean, purpose });
      setChallenge({ phone: clean, challengeId: result.challengeId, retryAt: Date.now() + 1000 * result.retryAfterSeconds });
      setCode("");
      return null;
    } catch (error) {
      return customerOtpError(error);
    }
  }
  return { challenge, code, setCode, send, reset: () => { setChallenge(null); setCode(""); } };
}
