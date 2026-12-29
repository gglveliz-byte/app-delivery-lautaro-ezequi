import { describe, expect, it } from "vitest";
import { commerceOrderStatus } from "../src/lib/commerceOrderStatus";

describe("merchant order status", () => {
  it.each(["received", "pending_payment", "payment_rejected", "on_the_way", "picked_up", "delivered", "cancelled"])(
    "gives %s priority over a previously stored prep state",
    (status) => expect(commerceOrderStatus(status, "preparing")).toBe(status),
  );

  it("keeps individual pickup readiness while the rest of the order is preparing", () => {
    expect(commerceOrderStatus("preparing", "ready_for_pickup")).toBe("ready_for_pickup");
    expect(commerceOrderStatus("ready_for_pickup", "preparing")).toBe("preparing");
    expect(commerceOrderStatus("driver_assigned", "picked_up")).toBe("picked_up");
  });

  it("allows prep to continue when an accepted order lacks older per-store state", () => {
    expect(commerceOrderStatus("accepted", null)).toBe("preparing");
  });

  it("shows each store's own answer while the order is still waiting for other stores", () => {
    expect(commerceOrderStatus("received", "pending")).toBe("received");
    expect(commerceOrderStatus("received", "accepted")).toBe("accepted");
    expect(commerceOrderStatus("received", "rejected")).toBe("rejected");
    expect(commerceOrderStatus("accepted", "accepted")).toBe("accepted");
    expect(commerceOrderStatus("accepted", "rejected")).toBe("rejected");
  });
});
