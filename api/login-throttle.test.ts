import { afterEach, describe, expect, it } from "vitest";
import {
  clearLoginFailures,
  loginAttemptKey,
  loginBlockSeconds,
  recordLoginFailure,
  resetLoginThrottleForTests,
} from "../server/login-throttle";

afterEach(() => resetLoginThrottleForTests());

describe("login throttling", () => {
  it("normalizes email and phone identities and separates client IPs", () => {
    expect(loginAttemptKey("  Admin@Example.com ", undefined, "1.2.3.4")).toBe("email:admin@example.com|ip:1.2.3.4");
    expect(loginAttemptKey(undefined, "+593 98-765-4321", "1.2.3.4")).toBe("phone:593987654321|ip:1.2.3.4");
    expect(loginAttemptKey("admin@example.com", undefined, "5.6.7.8")).not.toBe(loginAttemptKey("admin@example.com", undefined, "1.2.3.4"));
  });

  it("blocks for 15 minutes after five failures and then releases the bucket", () => {
    const key = "email:admin@example.com|ip:1.2.3.4";
    const start = 1_700_000_000_000;
    for (let i = 0; i < 4; i++) recordLoginFailure(key, start + i);
    expect(loginBlockSeconds(key, start + 5)).toBe(0);
    recordLoginFailure(key, start + 5);
    expect(loginBlockSeconds(key, start + 6)).toBe(900);
    expect(loginBlockSeconds(key, start + 5 + 900_000)).toBe(0);
    expect(loginBlockSeconds(key, start + 5 + 900_001)).toBe(0);
  });

  it("clears failures after a successful login", () => {
    const key = "phone:593987654321|ip:1.2.3.4";
    for (let i = 0; i < 4; i++) recordLoginFailure(key, 1_700_000_000_000 + i);
    clearLoginFailures(key);
    recordLoginFailure(key, 1_700_000_000_010);
    expect(loginBlockSeconds(key, 1_700_000_000_011)).toBe(0);
  });
});
