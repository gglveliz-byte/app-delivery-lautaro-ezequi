/** A store's prep state must not override important order-wide states. */
export function commerceOrderStatus(
  orderStatus: string,
  prepStatus?: string | null,
): string {
  switch (orderStatus) {
    case "pending_payment":
    case "payment_rejected":
    case "cancelled":
    case "delivered":
    case "picked_up":
    case "on_the_way":
      return orderStatus;
    case "received":
      // La tienda que ya respondió conserva su propio estado mientras las demás no responden.
      return prepStatus === "accepted" || prepStatus === "rejected" ? prepStatus : "received";
    default:
      return prepStatus || (orderStatus === "accepted" ? "preparing" : orderStatus);
  }
}
