import { sql } from "drizzle-orm";
import {
  pgTable,
  pgEnum,
  serial,
  varchar,
  text,
  timestamp,
  numeric,
  integer,
  bigint,
  boolean,
  jsonb,
  unique,
  uniqueIndex,
  index,
  check,
} from "drizzle-orm/pg-core";

export const roleEnum = pgEnum("role", ["user", "admin", "merchant"]);
export const driverStatusEnum = pgEnum("driver_status", ["online", "busy", "offline"]);
export const commerceStatusEnum = pgEnum("commerce_status", ["active", "inactive", "suspended", "pending"]);
export const openEnum = pgEnum("open_status", ["open", "closed"]);
export const orderStatusEnum = pgEnum("order_status", [
  "pending_payment",
  "payment_rejected",
  "received",
  "accepted",
  "preparing",
  "ready_for_pickup",
  "driver_assigned",
  "picked_up",
  "on_the_way",
  "delivered",
  "cancelled",
]);

export const orderCommerceStatusEnum = pgEnum("order_commerce_status_enum", [
  "pending",
  "accepted",
  "preparing",
  "ready_for_pickup",
  "picked_up",
  "rejected",
]);
export const paymentMethodEnum = pgEnum("payment_method", ["cash", "transfer"]);
export const senderTypeEnum = pgEnum("sender_type", ["customer", "commerce", "driver"]);
export const featuredEnum = pgEnum("featured_status", ["yes", "no"]);
export const availableEnum = pgEnum("available_status", ["yes", "no"]);
export const readEnum = pgEnum("read_status", ["yes", "no"]);
export const earningsTypeEnum = pgEnum("earnings_type", ["delivery_fee", "tip", "bonus"]);

// ============= USERS (OAuth admin/managers) =============
export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  unionId: varchar("unionId", { length: 255 }).notNull().unique(),
  name: varchar("name", { length: 255 }),
  email: varchar("email", { length: 320 }),
  passwordHash: varchar("password_hash", { length: 255 }),
  avatar: text("avatar"),
  role: roleEnum("role").default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt")
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
  lastSignInAt: timestamp("lastSignInAt").defaultNow().notNull(),
  fcmToken: text("fcm_token"),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

// Separate workforce accounts never enter owner/admin/merchant authentication.
export const commercialTeam = pgTable("commercial_team", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 150 }).notNull(),
  email: varchar("email", { length: 320 }).notNull().unique(),
  passwordHash: varchar("password_hash", { length: 255 }).notNull(),
  active: boolean("active").default(true).notNull(),
  sessionVersion: integer("session_version").default(0).notNull(),
  failedAttempts: integer("failed_attempts").default(0).notNull(),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// ============= CUSTOMERS (Phone-based auth) =============
export const customers = pgTable("customers", {
  id: serial("id").primaryKey(),
  firstName: varchar("first_name", { length: 100 }).notNull(),
  lastName: varchar("last_name", { length: 100 }).notNull(),
  phone: varchar("phone", { length: 20 }).notNull().unique(),
  address: text("address").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  fcmToken: text("fcm_token"),
});

export type Customer = typeof customers.$inferSelect;
export type InsertCustomer = typeof customers.$inferInsert;

// ============= DRIVERS =============
export const drivers = pgTable("drivers", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 200 }).notNull(),
  phone: varchar("phone", { length: 20 }).notNull(),
  passwordHash: varchar("password_hash", { length: 255 }),
  vehicle: varchar("vehicle", { length: 100 }),
  licensePlate: varchar("license_plate", { length: 20 }),
  status: driverStatusEnum("status").default("offline").notNull(),
  currentLat: numeric("current_lat", { precision: 10, scale: 8 }),
  currentLng: numeric("current_lng", { precision: 11, scale: 8 }),
  rating: numeric("rating", { precision: 2, scale: 1 }).default("4.5"),
  totalEarnings: numeric("total_earnings", { precision: 10, scale: 2 }).default("0.00"),
  commissionRate: numeric("commission_rate", { precision: 5, scale: 2 }).default("75.00"),
  active: boolean("active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  fcmToken: text("fcm_token"),
});

export type Driver = typeof drivers.$inferSelect;
export type InsertDriver = typeof drivers.$inferInsert;

// ============= CATEGORIES =============
export const categories = pgTable("categories", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 100 }).notNull(),
  icon: varchar("icon", { length: 100 }),
  color: varchar("color", { length: 7 }),
  sortOrder: integer("sort_order").default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type Category = typeof categories.$inferSelect;

// ============= COMMERCES =============
export const commerces = pgTable("commerces", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 200 }).notNull(),
  description: text("description"),
  logo: text("logo"),
  coverImage: text("cover_image"),
  categoryId: bigint("category_id", { mode: "number" }).notNull().references(() => categories.id),
  address: text("address").notNull(),
  phone: varchar("phone", { length: 20 }).notNull(),
  whatsapp: varchar("whatsapp", { length: 20 }),
  email: varchar("email", { length: 200 }),
  minOrder: numeric("min_order", { precision: 10, scale: 2 }).default("0.00"),
  deliveryTime: varchar("delivery_time", { length: 50 }),
  rating: numeric("rating", { precision: 2, scale: 1 }).default("4.0"),
  status: commerceStatusEnum("status").default("pending").notNull(),
  isOpen: openEnum("is_open").default("open").notNull(),
  openHours: text("open_hours"),
  commissionRate: numeric("commission_rate", { precision: 5, scale: 2 }).default("10.00"),
  lat: numeric("lat", { precision: 10, scale: 8 }),
  lng: numeric("lng", { precision: 11, scale: 8 }),
  merchantUserId: integer("merchant_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type Commerce = typeof commerces.$inferSelect;
export type InsertCommerce = typeof commerces.$inferInsert;

// ============= PRODUCTS =============
export const products = pgTable("products", {
  id: serial("id").primaryKey(),
  commerceId: bigint("commerce_id", { mode: "number" }).notNull().references(() => commerces.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 200 }).notNull(),
  description: text("description"),
  price: numeric("price", { precision: 10, scale: 2 }).notNull(),
  image: text("image"),
  category: varchar("category", { length: 100 }),
  unitType: varchar("unit_type", { length: 20 }).default("unit").notNull(),
  isFeatured: featuredEnum("is_featured").default("no").notNull(),
  isAvailable: availableEnum("is_available").default("yes").notNull(),
  preparationTime: integer("preparation_time"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  archivedAt: timestamp("archived_at"),
});

export type Product = typeof products.$inferSelect;
export type InsertProduct = typeof products.$inferInsert;

// ============= ORDERS =============
export const orders = pgTable("orders", {
  id: serial("id").primaryKey(),
  customerId: bigint("customer_id", { mode: "number" }).notNull().references(() => customers.id),
  driverId: bigint("driver_id", { mode: "number" }).references(() => drivers.id, { onDelete: "set null" }),
  pickedUpCommerceIds: integer("picked_up_commerce_ids").array().default([]).notNull(),
  status: orderStatusEnum("status").default("received").notNull(),
  subtotal: numeric("subtotal", { precision: 10, scale: 2 }).notNull(),
  deliveryFee: numeric("delivery_fee", { precision: 10, scale: 2 }).default("2.50"),
  commission: numeric("commission", { precision: 10, scale: 2 }).default("0.00"),
  total: numeric("total", { precision: 10, scale: 2 }).notNull(),
  paymentMethod: paymentMethodEnum("payment_method").default("cash").notNull(),
  transferRecipient: varchar("transfer_recipient", { length: 12 }).$type<"driver">(),
  paymentReceipt: text("payment_receipt"),
  deliveryAddress: text("delivery_address").notNull(),
  deliveryLat: numeric("delivery_lat", { precision: 10, scale: 8 }),
  deliveryLng: numeric("delivery_lng", { precision: 11, scale: 8 }),
  customerPhone: varchar("customer_phone", { length: 20 }),
  notes: text("notes"),
  commerceSettled: boolean("commerce_settled").default(false).notNull(),
  driverSettled: boolean("driver_settled").default(false).notNull(),
  originalTotal: numeric("original_total", { precision: 10, scale: 2 }),
  definitiveTotal: numeric("definitive_total", { precision: 10, scale: 2 }),
  driverRateSnapshot: numeric("driver_rate_snapshot", { precision: 5, scale: 2 }),
  clientReference: varchar("client_reference", { length: 80 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // Un motociclista solo puede tener un pedido activo (los terminales quedan libres).
  uniqueIndex("orders_one_active_per_driver")
    .on(t.driverId)
    .where(sql`${t.driverId} IS NOT NULL AND ${t.status} NOT IN ('delivered', 'cancelled')`),
  // Idempotencia de compra: una referencia de intento solo puede generar un pedido.
  uniqueIndex("orders_client_reference_unique")
    .on(t.clientReference)
    .where(sql`${t.clientReference} IS NOT NULL`),
]);

export type Order = typeof orders.$inferSelect;
export type InsertOrder = typeof orders.$inferInsert;

// ============= ORDER ITEMS =============
export const orderItems = pgTable("order_items", {
  id: serial("id").primaryKey(),
  orderId: bigint("order_id", { mode: "number" }).notNull().references(() => orders.id, { onDelete: "cascade" }),
  productId: bigint("product_id", { mode: "number" }).notNull().references(() => products.id),
  commerceId: bigint("commerce_id", { mode: "number" }).notNull().references(() => commerces.id),
  productName: varchar("product_name", { length: 200 }).notNull(),
  quantity: numeric("quantity", { precision: 10, scale: 3 }).notNull(),
  unitPrice: numeric("unit_price", { precision: 10, scale: 2 }).notNull(),
  total: numeric("total", { precision: 10, scale: 2 }).notNull(),
  rejectedAt: timestamp("rejected_at"),
  rejectionReason: text("rejection_reason"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ============= FROZEN FINANCIAL SNAPSHOT PER ORDER / COMMERCE =============
export const orderCommerceFinancials = pgTable("order_commerce_financials", {
  id: serial("id").primaryKey(),
  orderId: bigint("order_id", { mode: "number" }).notNull().references(() => orders.id, { onDelete: "restrict" }),
  commerceId: bigint("commerce_id", { mode: "number" }).notNull().references(() => commerces.id, { onDelete: "restrict" }),
  subtotalCents: bigint("subtotal_cents", { mode: "number" }).notNull(),
  commissionRate: numeric("commission_rate", { precision: 5, scale: 2 }).notNull(),
  acceptedCents: bigint("accepted_cents", { mode: "number" }).notNull(),
  commissionCents: bigint("commission_cents", { mode: "number" }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  unique("order_commerce_financials_order_commerce").on(t.orderId, t.commerceId),
  index("order_commerce_financials_order").on(t.orderId),
  check("order_commerce_financials_non_negative", sql`${t.subtotalCents} >= 0 AND ${t.acceptedCents} >= 0 AND ${t.commissionCents} >= 0`),
]);

// ============= FINANCIAL LEDGER (append-only, amounts in cents) =============
// Convención: amount_cents positivo = ingreso/ganancia del participante; negativo = lo que debe/paga.
// Suma de todas las categorías excepto 'collection' (custodia de efectivo) = 0 por pedido.
export const financialMovements = pgTable("financial_movements", {
  id: serial("id").primaryKey(),
  reference: varchar("reference", { length: 96 }).notNull().unique(),
  orderId: bigint("order_id", { mode: "number" }).notNull().references(() => orders.id, { onDelete: "restrict" }),
  partyType: varchar("party_type", { length: 10 }).$type<"customer" | "commerce" | "driver" | "platform">().notNull(),
  partyId: bigint("party_id", { mode: "number" }).notNull(),
  partyName: varchar("party_name", { length: 255 }).notNull(),
  category: varchar("category", { length: 24 }).notNull(),
  amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
  currency: varchar("currency", { length: 3 }).default("USD").notNull(),
  reason: text("reason").notNull(),
  legacy: boolean("legacy").default(false).notNull(),
  requiresReconciliation: boolean("requires_reconciliation").default(false).notNull(),
  createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("financial_movements_order").on(t.orderId),
  index("financial_movements_party").on(t.partyType, t.partyId),
  index("financial_movements_category").on(t.category),
  check("financial_movements_party_check", sql`${t.partyType} IN ('customer', 'commerce', 'driver', 'platform')`),
  check("financial_movements_category_check", sql`${t.category} IN ('billing', 'sale', 'commission', 'shipping', 'driver_earning', 'refund', 'remittance', 'collection', 'adjustment')`),
  check("financial_movements_amount_check", sql`${t.amountCents} <> 0`),
]);

export type FinancialMovement = typeof financialMovements.$inferSelect;
export type OrderCommerceFinancial = typeof orderCommerceFinancials.$inferSelect;

// ============= PAYMENT RECEIPTS (transferencia anticipada) =============
export const paymentReceiptStatusEnum = pgEnum("payment_receipt_status", ["pending", "approved", "rejected"]);

export const paymentReceipts = pgTable("payment_receipts", {
  id: serial("id").primaryKey(),
  orderId: bigint("order_id", { mode: "number" }).notNull().references(() => orders.id, { onDelete: "restrict" }),
  receipt: text("receipt").notNull(),
  mimeType: varchar("mime_type", { length: 64 }).notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  bankReference: varchar("bank_reference", { length: 120 }),
  amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
  status: paymentReceiptStatusEnum("status").default("pending").notNull(),
  reviewNote: text("review_note"),
  reviewedBy: integer("reviewed_by").references(() => users.id, { onDelete: "set null" }),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  approvedAmountCents: bigint("approved_amount_cents", { mode: "number" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("payment_receipts_order").on(t.orderId),
  uniqueIndex("payment_receipts_bank_reference_unique").on(t.bankReference).where(sql`${t.bankReference} IS NOT NULL`),
  check("payment_receipts_size_check", sql`${t.sizeBytes} > 0`),
]);

export type PaymentReceipt = typeof paymentReceipts.$inferSelect;

// ============= COLLECTION CONFIRMATION (cobro al entregar) =============
export const orderCollections = pgTable("order_collections", {
  id: serial("id").primaryKey(),
  orderId: bigint("order_id", { mode: "number" }).notNull().unique().references(() => orders.id, { onDelete: "restrict" }),
  collectorType: varchar("collector_type", { length: 10 }).notNull(),
  collectorId: bigint("collector_id", { mode: "number" }).notNull(),
  amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
  method: varchar("method", { length: 10 }).notNull(),
  reference: varchar("reference", { length: 120 }),
  verified: boolean("verified").default(false).notNull(),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  check("order_collections_collector_check", sql`${t.collectorType} IN ('driver', 'platform')`),
  check("order_collections_method_check", sql`${t.method} IN ('cash', 'transfer')`),
  check("order_collections_amount_check", sql`${t.amountCents} > 0`),
]);

export type OrderCollection = typeof orderCollections.$inferSelect;

// ============= INCIDENTS =============
export const incidents = pgTable("incidents", {
  id: serial("id").primaryKey(),
  orderId: bigint("order_id", { mode: "number" }).references(() => orders.id, { onDelete: "restrict" }),
  reportedByType: varchar("reported_by_type", { length: 10 }).notNull(),
  reportedById: bigint("reported_by_id", { mode: "number" }).notNull(),
  reportedByName: varchar("reported_by_name", { length: 200 }),
  category: varchar("category", { length: 24 }).notNull(),
  description: text("description").notNull(),
  status: varchar("status", { length: 12 }).default("open").notNull(),
  resolution: text("resolution"),
  resolvedBy: integer("resolved_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
}, (t) => [
  index("incidents_status_created").on(t.status, t.createdAt),
  index("incidents_order").on(t.orderId),
  check("incidents_reporter_check", sql`${t.reportedByType} IN ('customer', 'driver', 'commerce', 'admin')`),
  check("incidents_category_check", sql`${t.category} IN ('customer_no_pay', 'customer_no_show', 'delivery_rejected', 'commerce_issue', 'order_issue', 'other')`),
  check("incidents_status_check", sql`${t.status} IN ('open', 'in_review', 'resolved')`),
]);

export type Incident = typeof incidents.$inferSelect;

// ============= CONFIRMACIÓN ADICIONAL DEL CLIENTE (T23–T25) =============
export const orderConfirmations = pgTable("order_confirmations", {
  id: serial("id").primaryKey(),
  orderId: bigint("order_id", { mode: "number" }).notNull().unique().references(() => orders.id, { onDelete: "restrict" }),
  customerId: bigint("customer_id", { mode: "number" }).notNull().references(() => customers.id, { onDelete: "restrict" }),
  response: varchar("response", { length: 12 }).notNull(),
  comment: text("comment"),
  incidentId: bigint("incident_id", { mode: "number" }).references(() => incidents.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  check("order_confirmations_response_check", sql`${t.response} IN ('received', 'problem')`),
]);

export type OrderConfirmation = typeof orderConfirmations.$inferSelect;

// ============= SETTLEMENTS (liquidaciones periódicas) =============
export const settlements = pgTable("settlements", {
  id: serial("id").primaryKey(),
  reference: varchar("reference", { length: 64 }).notNull().unique(),
  periodicity: varchar("periodicity", { length: 12 }).notNull(),
  periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
  periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
  timezone: varchar("timezone", { length: 64 }).notNull(),
  status: varchar("status", { length: 16 }).default("pending_review").notNull(),
  totalCents: bigint("total_cents", { mode: "number" }).notNull(),
  entriesCount: integer("entries_count").notNull(),
  confirmedBy: integer("confirmed_by").references(() => users.id, { onDelete: "set null" }),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex("settlements_period_unique").on(t.periodicity, t.periodStart, t.periodEnd).where(sql`${t.status} <> 'cancelled'`),
  index("settlements_status").on(t.status, t.createdAt),
  check("settlements_periodicity_check", sql`${t.periodicity} IN ('daily', 'weekly', 'biweekly', 'monthly', 'manual')`),
  check("settlements_status_check", sql`${t.status} IN ('pending_review', 'confirmed', 'cancelled')`),
  check("settlements_totals_check", sql`${t.totalCents} >= 0 AND ${t.entriesCount} >= 0`),
]);

export type Settlement = typeof settlements.$inferSelect;

export const settlementItems = pgTable("settlement_items", {
  id: serial("id").primaryKey(),
  settlementId: integer("settlement_id").notNull().references(() => settlements.id, { onDelete: "cascade" }),
  commissionEntryId: integer("commission_entry_id").notNull().unique().references(() => commissionEntries.id, { onDelete: "restrict" }),
  partyType: varchar("party_type", { length: 10 }).notNull(),
  partyId: bigint("party_id", { mode: "number" }).notNull(),
  partyName: varchar("party_name", { length: 255 }).notNull(),
  direction: varchar("direction", { length: 10 }).notNull(),
  amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
}, (t) => [
  index("settlement_items_settlement").on(t.settlementId),
  check("settlement_items_amount_check", sql`${t.amountCents} > 0`),
]);

export type SettlementItem = typeof settlementItems.$inferSelect;

// ============= RECONCILIATION RUNS & SYSTEM ALERTS =============
export const reconciliationRuns = pgTable("reconciliation_runs", {
  id: serial("id").primaryKey(),
  ranAt: timestamp("ran_at", { withTimezone: true }).defaultNow().notNull(),
  ok: boolean("ok").notNull(),
  checkedOrders: integer("checked_orders").notNull(),
  issuesCount: integer("issues_count").notNull(),
  issuesJson: text("issues_json"),
  triggeredBy: varchar("triggered_by", { length: 12 }).notNull(),
  alertsCreated: integer("alerts_created").default(0).notNull(),
}, (t) => [
  index("reconciliation_runs_ran_at").on(t.ranAt),
  check("reconciliation_runs_trigger_check", sql`${t.triggeredBy} IN ('manual', 'schedule')`),
]);

export const systemAlerts = pgTable("system_alerts", {
  id: serial("id").primaryKey(),
  type: varchar("type", { length: 32 }).notNull(),
  severity: varchar("severity", { length: 10 }).notNull(),
  title: varchar("title", { length: 200 }).notNull(),
  message: text("message").notNull(),
  reference: varchar("reference", { length: 120 }),
  status: varchar("status", { length: 16 }).default("open").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  acknowledgedBy: integer("acknowledged_by").references(() => users.id, { onDelete: "set null" }),
  acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
}, (t) => [
  index("system_alerts_status_created").on(t.status, t.createdAt),
  check("system_alerts_type_check", sql`${t.type} IN ('reconciliation_mismatch', 'settlement_ready', 'outbox_failure')`),
  check("system_alerts_severity_check", sql`${t.severity} IN ('warning', 'critical')`),
  check("system_alerts_status_check", sql`${t.status} IN ('open', 'acknowledged')`),
]);

export type SystemAlert = typeof systemAlerts.$inferSelect;

// ============= TRANSACTIONAL OUTBOX (eventos pendientes de notificación) =============
export const outboxEvents = pgTable("outbox_events", {
  id: serial("id").primaryKey(),
  idempotencyKey: varchar("idempotency_key", { length: 160 }).notNull().unique(),
  channel: varchar("channel", { length: 80 }).notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  status: varchar("status", { length: 12 }).default("pending").notNull(),
  attempts: integer("attempts").default(0).notNull(),
  maxAttempts: integer("max_attempts").default(5).notNull(),
  availableAt: timestamp("available_at", { withTimezone: true }).defaultNow().notNull(),
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("outbox_events_pending").on(t.status, t.availableAt),
  index("outbox_events_channel").on(t.channel),
  check("outbox_events_status_check", sql`${t.status} IN ('pending', 'processing', 'processed', 'failed')`),
]);

export type OutboxEvent = typeof outboxEvents.$inferSelect;

// ============= SESSION VERSIONS (revocación de tokens por usuario/rol y época global) =============
export const authSessionVersions = pgTable("auth_session_versions", {
  id: serial("id").primaryKey(),
  role: varchar("role", { length: 16 }).notNull(),
  subjectId: bigint("subject_id", { mode: "number" }).notNull(),
  version: integer("version").default(0).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  unique("auth_session_versions_role_subject").on(t.role, t.subjectId),
  check("auth_session_versions_role_check", sql`${t.role} IN ('customer', 'driver', 'merchant', 'admin', 'commercial', 'global')`),
  check("auth_session_versions_version_check", sql`${t.version} >= 0`),
]);

export type AuthSessionVersion = typeof authSessionVersions.$inferSelect;

export type OrderItem = typeof orderItems.$inferSelect;

export type OrderCommerceStatus = typeof orderCommerceStatus.$inferSelect;
export type InsertOrderCommerceStatus = typeof orderCommerceStatus.$inferInsert;

// ============= ORDER STATUS HISTORY =============
export const orderStatusHistory = pgTable("order_status_history", {
  id: serial("id").primaryKey(),
  orderId: bigint("order_id", { mode: "number" }).notNull().references(() => orders.id, { onDelete: "cascade" }),
  status: varchar("status", { length: 50 }).notNull(),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ============= ORDER COMMERCE STATUS =============
export const orderCommerceStatus = pgTable("order_commerce_status", {
  id: serial("id").primaryKey(),
  orderId: bigint("order_id", { mode: "number" }).notNull().references(() => orders.id, { onDelete: "cascade" }),
  commerceId: bigint("commerce_id", { mode: "number" }).notNull().references(() => commerces.id, { onDelete: "cascade" }),
  status: orderCommerceStatusEnum("status").default("preparing").notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// ============= CHAT MESSAGES =============
export const chatMessages = pgTable("chat_messages", {
  id: serial("id").primaryKey(),
  orderId: bigint("order_id", { mode: "number" }).notNull().references(() => orders.id, { onDelete: "cascade" }),
  senderType: senderTypeEnum("sender_type").notNull(),
  senderId: bigint("sender_id", { mode: "number" }).notNull(),
  senderName: varchar("sender_name", { length: 200 }),
  message: text("message").notNull(),
  isRead: readEnum("is_read").default("no").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type ChatMessage = typeof chatMessages.$inferSelect;

// ============= DRIVER EARNINGS =============
export const driverEarnings = pgTable("driver_earnings", {
  id: serial("id").primaryKey(),
  driverId: bigint("driver_id", { mode: "number" }).notNull().references(() => drivers.id, { onDelete: "restrict" }),
  orderId: bigint("order_id", { mode: "number" }).notNull().references(() => orders.id),
  amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
  type: earningsTypeEnum("type").default("delivery_fee").notNull(),
  date: varchar("date", { length: 10 }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// ============= COMMISSIONS LEDGER =============
export const commissionEntries = pgTable("commission_entries", {
  id: serial("id").primaryKey(),
  orderId: bigint("order_id", { mode: "number" }).notNull().references(() => orders.id, { onDelete: "restrict" }),
  partyType: varchar("party_type", { length: 10 }).$type<"commerce" | "driver">().notNull(),
  partyId: bigint("party_id", { mode: "number" }).notNull(),
  partyName: varchar("party_name", { length: 255 }).notNull(),
  direction: varchar("direction", { length: 10 }).$type<"collect" | "pay">().notNull(),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  deliveredAt: timestamp("delivered_at").notNull(),
  settled: boolean("settled").default(false).notNull(),
  settledAt: timestamp("settled_at"),
  settledBy: bigint("settled_by", { mode: "number" }).references(() => users.id, { onDelete: "set null" }),
}, (table) => [
  unique("commission_entries_order_party").on(table.orderId, table.partyType, table.partyId),
  check("commission_entries_party_type_check", sql`${table.partyType} IN ('commerce', 'driver')`),
  check("commission_entries_direction_check", sql`${table.direction} IN ('collect', 'pay')`),
  check("commission_entries_amount_check", sql`${table.amount} > 0`),
  index("commission_entries_party_balance").on(table.partyType, table.partyId, table.settled),
  index("commission_entries_delivered_at").on(table.deliveredAt),
]);

// ============= APP SETTINGS =============
export const appSettings = pgTable("app_settings", {
  id: serial("id").primaryKey(),
  key: varchar("key", { length: 100 }).notNull().unique(),
  value: text("value"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const accountDeletionRequests = pgTable("account_deletion_requests", {
  id: serial().primaryKey(),
  reference: varchar("reference", { length: 36 }).notNull().unique(),
  accountRole: varchar("account_role", { length: 16 }).notNull(),
  accountContact: varchar("account_contact", { length: 254 }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  verifiedBy: integer("verified_by"),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closedBy: integer("closed_by"),
  outcome: varchar("outcome", { length: 16 }),
  executedAt: timestamp("executed_at", { withTimezone: true }),
}, (t) => [
  check("account_deletion_role_check", sql`${t.accountRole} IN ('customer', 'merchant', 'driver', 'commercial')`),
  check("account_deletion_outcome_check", sql`${t.outcome} IN ('processed', 'rejected')`),
  index("account_deletion_contact_idx").on(t.accountRole, t.accountContact, t.createdAt),
]);

export const customerOtpChallenges = pgTable("customer_otp_challenges", {
  id: varchar("id", { length: 36 }).primaryKey(),
  phoneDigest: varchar("phone_digest", { length: 64 }).notNull(),
  providerOtpId: varchar("provider_otp_id", { length: 36 }),
  purpose: varchar("purpose", { length: 8 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ready: boolean("ready").notNull().default(false),
  attempts: integer("attempts").notNull().default(0),
  used: boolean("used").notNull().default(false),
}, (t) => [
  index("customer_otp_phone_time_idx").on(t.phoneDigest, t.createdAt),
  index("customer_otp_time_idx").on(t.createdAt),
  check("customer_otp_purpose_check", sql`${t.purpose} IN ('login', 'register')`),
]);

export const deviceRoleEnum = pgEnum("device_role", ["customer", "driver", "merchant", "admin"]);

export const deviceTokens = pgTable("device_tokens", {
  id: serial("id").primaryKey(),
  role: deviceRoleEnum("role").notNull(),
  ownerId: bigint("owner_id", { mode: "number" }).notNull(),
  token: text("token").notNull(),
  platform: varchar("platform", { length: 20 }).default("unknown").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  unique("device_tokens_role_owner_token").on(t.role, t.ownerId, t.token),
  index("device_tokens_owner").on(t.role, t.ownerId),
  index("device_tokens_token").on(t.token),
]);

export type DeviceToken = typeof deviceTokens.$inferSelect;

export const claimTypeEnum = pgEnum("claim_type", ["claim", "regret"]);
export const claimStatusEnum = pgEnum("claim_status", ["pending", "in_review", "resolved", "rejected"]);

export const claims = pgTable("claims", {
  id: serial("id").primaryKey(),
  reference: varchar("reference", { length: 36 }).notNull().unique(),
  type: claimTypeEnum("type").notNull(),
  status: claimStatusEnum("status").default("pending").notNull(),
  country: varchar("country", { length: 2 }),
  reporterName: varchar("reporter_name", { length: 200 }).notNull(),
  reporterContact: varchar("reporter_contact", { length: 254 }).notNull(),
  orderReference: varchar("order_reference", { length: 120 }),
  subject: varchar("subject", { length: 200 }),
  detail: text("detail").notNull(),
  resolution: text("resolution"),
  handledBy: integer("handled_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
}, (t) => [
  index("claims_status_created").on(t.status, t.createdAt),
  index("claims_type_created").on(t.type, t.createdAt),
  check("claims_type_check", sql`${t.type} IN ('claim', 'regret')`),
  check("claims_status_check", sql`${t.status} IN ('pending', 'in_review', 'resolved', 'rejected')`),
]);

export type Claim = typeof claims.$inferSelect;
