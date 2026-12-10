import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readNeuroOtpStatus, sendNeuroOtp } from "../server/lib/neuro-otp";

const phone = "+56900000102";
const id = "43926588-4bb9-4b2a-8ce8-c51d9e2db34a";
const reply = (status: number, data: unknown) => new Response(JSON.stringify(data), { status });
beforeEach(() => vi.stubEnv("NEUROAPI_KEY", "purely-simulated-key"));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("NeuroAPI OTP", () => {
  it("reports a documented quota rejection without sending a second OTP", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply(403, { success: false, error: { code: "QUOTA_EXCEEDED", message: "private debug" } }));
    vi.stubGlobal("fetch", fetch);
    await expect(sendNeuroOtp(phone, null)).rejects.toMatchObject({ reason: "QUOTA_EXCEEDED", message: "NeuroAPI indica que no queda saldo de envíos." });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ from: "system", to: phone.slice(1) });
  });
  it("does not resend when the provider response is ambiguous", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply(502, { error: "private debug" }));
    vi.stubGlobal("fetch", fetch);
    await expect(sendNeuroOtp(phone, null)).rejects.toMatchObject({ reason: "UNCONFIRMED" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("reads provider status without issuing a code", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply(200, { success: true, data: { status: "sent", privateValue: "hidden" } }));
    vi.stubGlobal("fetch", fetch);
    await expect(readNeuroOtpStatus(id)).resolves.toBe("sent");
    expect(fetch.mock.calls[0][1].method).toBe("GET");
  });
});
