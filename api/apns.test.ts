import { describe, expect, it } from "vitest";
import { exportPKCS8, generateKeyPair, jwtVerify } from "jose";
import { buildApnsPayload, buildApnsProviderToken, isApnsToken } from "../server/lib/apns";

describe("APNs provider support", () => {
  it("recognizes only 64-hex APNs device tokens and leaves FCM tokens alone", () => {
    expect(isApnsToken("a".repeat(64))).toBe(true);
    expect(isApnsToken("A1".repeat(32))).toBe(true);
    expect(isApnsToken("f".repeat(63))).toBe(false);
    expect(isApnsToken("f".repeat(65))).toBe(false);
    expect(isApnsToken("fcm-token-with:colon-and-more-characters".padEnd(140, "x"))).toBe(false);
  });

  it("signs a short-lived ES256 provider token with the APNs key id and team issuer", async () => {
    const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true });
    const keyP8 = await exportPKCS8(privateKey);
    const now = 1_800_000_000;
    const token = await buildApnsProviderToken({ keyId: "TESTKEY123", teamId: "TEAM123456", keyP8 }, now);
    const verified = await jwtVerify(token, publicKey, { algorithms: ["ES256"] });
    expect(verified.protectedHeader).toMatchObject({ alg: "ES256", kid: "TESTKEY123" });
    expect(verified.payload.iss).toBe("TEAM123456");
    expect(verified.payload.iat).toBe(now);
    expect(verified.payload.exp).toBeUndefined();
  });

  it("builds an alert payload and keeps custom order data as strings", () => {
    const payload = JSON.parse(buildApnsPayload("Nuevo pedido", "Pedido #42 listo", { type: "new_order", orderId: "42" }));
    expect(payload).toMatchObject({
      aps: { alert: { title: "Nuevo pedido", body: "Pedido #42 listo" }, sound: "default" },
      type: "new_order", orderId: "42",
    });
  });
});
