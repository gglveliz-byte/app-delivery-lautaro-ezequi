/** A store's prep state must not override important order-wide states. */
export function commerceOrderStatus(
  orderStatus: string,
  prepStatus?: string | null,
): string {
  switch (orderStatus) {
    case "pending_payment":
    case "payment_rejected":
    case "received":
    case "cancelled":
    case "delivered":
    case "picked_up":
    case "on_the_way":
      return orderStatus;
    default:
      return prepStatus || (orderStatus === "accepted" ? "preparing" : orderStatus);
  }
}
