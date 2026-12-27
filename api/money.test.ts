import { describe, expect, it } from "vitest";
import { lineTotalCents, moneyToCents, percentOfCents, quantityForAmount, quantityToMillis } from "../contracts/money";

describe("money and quantity arithmetic", () => {
  it("rounds half a cent up instead of losing it to binary floating point", () => {
    expect(lineTotalCents("19.99", 2.5)).toBe(4998);
    expect(lineTotalCents("3.33", 0.3)).toBe(100);
    expect(lineTotalCents("7.77", 1.333)).toBe(1036);
    expect((lineTotalCents("19.99", 2.5) + lineTotalCents("3.33", 0.3) + lineTotalCents("7.77", 1.333))).toBe(6134);
  });

  it("converts DB numeric strings and quantity inputs without multiplying floats", () => {
    expect(moneyToCents("19.99")).toBe(1999);
    expect(moneyToCents(2.5)).toBe(250);
    expect(quantityToMillis("1.333")).toBe(1333);
    expect(quantityToMillis(2.5)).toBe(2500);
    expect(quantityToMillis(0.1 + 0.2)).toBe(300);
  });

  it("computes commissions with half-up rounding", () => {
    expect(percentOfCents(5098, "10.00")).toBe(510);
    expect(percentOfCents(1036, "7.50")).toBe(78);
    expect(percentOfCents(5, "10.00")).toBe(1);
  });

  it("converts an amount spent into a three-decimal kg quantity", () => {
    expect(quantityForAmount("1000.00", "19.99")).toBe(50.025);
    expect(quantityForAmount("0.01", "19.99")).toBe(0.001);
    expect(quantityForAmount("0", "19.99")).toBe(0);
  });
});
