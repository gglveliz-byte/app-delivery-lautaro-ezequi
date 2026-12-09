import { describe, it, expect } from "vitest";
import { chooseAndroidBack } from "../src/lib/androidBack";

describe("Android Back", () => {
  it.each(["/", "/home", "/driver", "/commerce", "/admin", "/comercial"])("exits only on an app home: %s", (home) => {
    expect(chooseAndroidBack(home, true, 3)).toEqual({ type: "exit" });
  });

  it("honors internal React Router history on an inner screen", () => {
    expect(chooseAndroidBack("/cart", true, 2)).toEqual({ type: "history" });
  });

  it.each([
    ["/order/47", "/home"], ["/chat/47", "/order/47"], ["/driver/chat/47", "/driver/order/47"],
    ["/driver/order/47", "/driver"], ["/commerce/1", "/home"], ["/commerce/orders", "/commerce"],
    ["/admin/commissions", "/admin"], ["/login", "/"],
  ])("stays inside the app when %s was opened without internal history", (path, to) => {
    expect(chooseAndroidBack(path, false, 0)).toEqual({ type: "route", to });
  });

  it("does not go back to an unrelated web history entry", () => {
    expect(chooseAndroidBack("/search", true, undefined)).toEqual({ type: "route", to: "/home" });
  });
});
