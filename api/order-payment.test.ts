import { describe, expect, it } from "vitest";
import type { Order } from "../db/schema";
import { needsLegacyTransferApproval, newOrderPayment, orderForParticipants } from "../server/order-payment";

describe("pago de pedidos", () => {
  it("recibe de inmediato una transferencia directa sin marcarla pagada", () => {
    const transfer = newOrderPayment("transfer");
    expect(transfer).toEqual({
      status: "received",
      paymentMethod: "transfer",
      transferRecipient: "driver",
    });
    expect(needsLegacyTransferApproval(transfer)).toBe(false);
  });

  it("mantiene el efectivo contra entrega", () => {
    const cash = newOrderPayment("cash");
    expect(cash).toEqual({ status: "received", paymentMethod: "cash", transferRecipient: null });
    expect(needsLegacyTransferApproval(cash)).toBe(false);
  });

  it("diferencia las transferencias históricas a la administración", () => {
    expect(needsLegacyTransferApproval({ paymentMethod: "transfer", transferRecipient: null })).toBe(true);
  });

  it("no incluye importes ni estados internos de liquidación en el pedido visible", () => {
    const order: Order = {
      ...newOrderPayment("transfer"),
      id: 11,
      customerId: 22,
      driverId: null,
      pickedUpCommerceIds: [],
      subtotal: "40.00",
      deliveryFee: "7.00",
      total: "47.00",
      commission: "4.00",
      commerceSettled: true,
      driverSettled: false,
      paymentReceipt: "sensitive",
      deliveryAddress: "Test 123",
      deliveryLat: null,
      deliveryLng: null,
      customerPhone: null,
      notes: null,
      originalTotal: null,
      definitiveTotal: null,
      driverRateSnapshot: null,
      clientReference: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    const projected = orderForParticipants(order);
    expect(projected).toMatchObject({ subtotal: "40.00", deliveryFee: "7.00", total: "47.00" });
    for (const internalKey of ["commission", "commerceSettled", "driverSettled", "paymentReceipt"]) {
      expect(projected).not.toHaveProperty(internalKey);
    }
  });
});
