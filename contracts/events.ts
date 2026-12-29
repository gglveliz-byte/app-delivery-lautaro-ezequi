// Matriz única de eventos de negocio (Fase 10). Compartida por backend, pruebas y documentación.
// `types` = payload.type emitidos por el flujo; `channels` = canales del outbox; `recipients` = perfiles notificados.
// La entrega push por canal/tipo vive en server/events.ts (deliverPushForEvent).

export const EVENT_MATRIX = {
  transfer_pending: {
    types: ["pending_transfer"],
    channels: ["admin:alerts"],
    recipients: ["admin"],
  },
  payment_receipt: {
    types: ["payment_receipt"],
    channels: ["admin:alerts"],
    recipients: ["admin"],
  },
  transfer_approved: {
    types: ["new_order", "status_update:received"],
    channels: ["commerce:<id>", "order:<id>"],
    recipients: ["commerces", "customer"],
  },
  transfer_rejected: {
    types: ["status_update:payment_rejected"],
    channels: ["order:<id>"],
    recipients: ["customer"],
  },
  order_new: {
    types: ["new_order"],
    channels: ["commerce:<id>", "admin:alerts"],
    recipients: ["commerces", "admin"],
  },
  commerce_accepted: {
    types: ["commerce_accepted", "status_update:accepted"],
    channels: ["order:<id>"],
    recipients: ["customer"],
  },
  commerce_rejected: {
    types: ["commerce_rejected", "order_cancelled", "refund_registered"],
    channels: ["order:<id>", "admin:alerts"],
    recipients: ["customer", "admin"],
  },
  total_modified: {
    types: ["total_modified", "refund_registered", "order_updated"],
    channels: ["order:<id>", "commerce:<id>"],
    recipients: ["customer", "commerces"],
  },
  driver_assigned: {
    types: ["status_update:driver_assigned", "status_update:ready_for_pickup", "order_assigned", "order_updated"],
    channels: ["order:<id>", "driver:<id>", "commerce:<id>"],
    recipients: ["customer", "driver", "commerces"],
  },
  commerce_ready: {
    types: ["commerce_ready"],
    channels: ["order:<id>", "commerce:<id>", "driver:<id>"],
    recipients: ["customer", "commerce", "driver"],
  },
  commerce_pickup: {
    types: ["commerce_pickup", "status_update:picked_up", "order_picked_up"],
    channels: ["order:<id>", "driver:<id>", "commerce:<id>"],
    recipients: ["customer", "driver", "commerce"],
  },
  on_the_way: {
    types: ["status_update:on_the_way"],
    channels: ["order:<id>"],
    recipients: ["customer"],
  },
  collection_confirmed: {
    types: ["collection", "collection_confirmed"],
    channels: ["admin:alerts", "driver:<id>"],
    recipients: ["admin", "driver"],
  },
  order_delivered: {
    types: ["status_update:delivered", "order_delivered"],
    channels: ["order:<id>", "commerce:<id>", "admin:alerts"],
    recipients: ["customer", "commerces", "admin"],
  },
  incident: {
    types: ["incident_created", "incident"],
    channels: ["order:<id>", "driver:<id>", "commerce:<id>", "admin:alerts"],
    recipients: ["customer", "driver", "commerces", "admin"],
  },
  order_cancelled: {
    types: ["order_cancelled", "status_update:cancelled"],
    channels: ["order:<id>", "commerce:<id>", "driver:<id>", "admin:alerts"],
    recipients: ["customer", "commerces", "driver", "admin"],
  },
  chat_message: {
    types: ["chat_message"],
    channels: ["order:<id>"],
    recipients: ["participants_except_sender"],
  },
  settlement_confirmed: {
    types: ["settlement_confirmed", "commission_settled"],
    channels: ["commerce:<id>", "driver:<id>"],
    recipients: ["beneficiary"],
  },
  refund_registered: {
    types: ["refund_registered"],
    channels: ["order:<id>"],
    recipients: ["customer"],
  },
} as const;

export const PUSH_STATUS_LABELS: Record<string, string> = {
  pending_payment: "Pago pendiente",
  payment_rejected: "Pago rechazado",
  received: "Recibido por el comercio",
  accepted: "Aceptado por los comercios",
  preparing: "En preparación",
  ready_for_pickup: "Listo para retirar",
  driver_assigned: "Repartidor asignado",
  picked_up: "Retirado de los comercios",
  on_the_way: "En camino",
  delivered: "Entregado",
  cancelled: "Cancelado",
};

export function translateOrderStatus(status: unknown): string {
  return typeof status === "string" ? (PUSH_STATUS_LABELS[status] ?? status) : "Actualizado";
}
