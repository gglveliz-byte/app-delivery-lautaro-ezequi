import type { Order } from "@db/schema";

export type PaymentChoice = Order["paymentMethod"] | "transfer_advance";

export function newOrderPayment(paymentMethod: PaymentChoice) {
  if (paymentMethod === "transfer_advance") {
    // Transferencia anticipada: la plataforma cobra primero y el pedido espera aprobación.
    return { status: "pending_payment" as const, paymentMethod: "transfer" as const, transferRecipient: null };
  }
  return {
    status: "received" as const,
    paymentMethod,
    transferRecipient: paymentMethod === "transfer" ? "driver" as const : null,
  };
}

export function needsLegacyTransferApproval(order: Pick<Order, "paymentMethod" | "transferRecipient">) {
  return order.paymentMethod === "transfer" && order.transferRecipient !== "driver";
}

export function orderForParticipants(order: Order) {
  return {
    id: order.id,
    customerId: order.customerId,
    driverId: order.driverId,
    pickedUpCommerceIds: order.pickedUpCommerceIds,
    status: order.status,
    subtotal: order.subtotal,
    deliveryFee: order.deliveryFee,
    total: order.total,
    paymentMethod: order.paymentMethod,
    transferRecipient: order.transferRecipient,
    deliveryAddress: order.deliveryAddress,
    deliveryLat: order.deliveryLat,
    deliveryLng: order.deliveryLng,
    customerPhone: order.customerPhone,
    notes: order.notes,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}
