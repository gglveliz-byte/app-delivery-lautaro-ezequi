-- Keep each amount fixed at delivery. The order-level legacy flags cannot settle
-- individual merchants in a multi-merchant order, so they are read only at import.
CREATE TABLE "commission_entries" (
    "id" serial PRIMARY KEY,
    "order_id" bigint NOT NULL CONSTRAINT "commission_entries_order_id_orders_id_fk" REFERENCES "orders"("id") ON DELETE RESTRICT,
    "party_type" varchar(10) NOT NULL CHECK ("party_type" IN ('commerce', 'driver')),
    "party_id" bigint NOT NULL,
    "party_name" varchar(255) NOT NULL,
    "direction" varchar(10) NOT NULL CHECK ("direction" IN ('collect', 'pay')),
    "amount" numeric(12, 2) NOT NULL CHECK ("amount" > 0),
    "delivered_at" timestamp NOT NULL,
    "settled" boolean NOT NULL DEFAULT false,
    "settled_at" timestamp,
    "settled_by" bigint CONSTRAINT "commission_entries_settled_by_users_id_fk" REFERENCES "users"("id") ON DELETE SET NULL,
    CONSTRAINT "commission_entries_order_party" UNIQUE ("order_id", "party_type", "party_id")
);--> statement-breakpoint
CREATE INDEX "commission_entries_party_balance" ON "commission_entries" ("party_type", "party_id", "settled");--> statement-breakpoint
CREATE INDEX "commission_entries_delivered_at" ON "commission_entries" ("delivered_at");--> statement-breakpoint

CREATE FUNCTION "record_order_commissions"(order_record "orders", delivery_date timestamp)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  central_transfer boolean := order_record.payment_method = 'transfer' AND order_record.transfer_recipient IS DISTINCT FROM 'driver';
BEGIN
  INSERT INTO commission_entries (order_id, party_type, party_id, party_name, direction, amount, delivered_at, settled)
  SELECT order_record.id, 'commerce', rows.commerce_id, rows.name,
      CASE WHEN central_transfer THEN 'pay' ELSE 'collect' END,
      CASE WHEN central_transfer THEN rows.subtotal - rows.commission ELSE rows.commission END,
      delivery_date, order_record.commerce_settled
  FROM (
    SELECT i.commerce_id, c.name, SUM(i.total) AS subtotal,
      ROUND(SUM(i.total) * LEAST(100, GREATEST(0, COALESCE(c.commission_rate, 10))) / 100, 2) AS commission
    FROM order_items i JOIN commerces c ON c.id = i.commerce_id
    WHERE i.order_id = order_record.id
    GROUP BY i.commerce_id, c.name, c.commission_rate
  ) rows
  WHERE (CASE WHEN central_transfer THEN rows.subtotal - rows.commission ELSE rows.commission END) > 0
  ON CONFLICT ON CONSTRAINT commission_entries_order_party DO NOTHING;

  IF order_record.driver_id IS NOT NULL THEN
    INSERT INTO commission_entries (order_id, party_type, party_id, party_name, direction, amount, delivered_at, settled)
    SELECT order_record.id, 'driver', rows.id, rows.name,
      CASE WHEN central_transfer THEN 'pay' ELSE 'collect' END,
      CASE WHEN central_transfer THEN rows.driver_share ELSE rows.fee - rows.driver_share END,
      delivery_date, order_record.driver_settled
    FROM (
      SELECT d.id, d.name, COALESCE(order_record.delivery_fee, 0) AS fee,
        LEAST(COALESCE(order_record.delivery_fee, 0),
          GREATEST(0, COALESCE(
            (SELECT e.amount FROM driver_earnings e
             WHERE e.order_id = order_record.id AND e.driver_id = d.id AND e.type = 'delivery_fee'
             ORDER BY e.id LIMIT 1),
            ROUND(COALESCE(order_record.delivery_fee, 0) * LEAST(100, GREATEST(0, COALESCE(d.commission_rate, 75))) / 100, 2)
          ))) AS driver_share
      FROM drivers d WHERE d.id = order_record.driver_id
    ) rows
    WHERE (CASE WHEN central_transfer THEN rows.driver_share ELSE rows.fee - rows.driver_share END) > 0
    ON CONFLICT ON CONSTRAINT commission_entries_order_party DO NOTHING;
  END IF;
END;
$$;--> statement-breakpoint

-- Prevent reassigning, cancelling or reopening a booked delivery from silently
-- rewriting an existing ledger. Adjustments would require an explicit accounting flow.
CREATE FUNCTION "record_commission_on_delivery"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'delivered' AND (
    NEW.status IS DISTINCT FROM OLD.status OR
    (NEW.driver_id IS NOT NULL AND NEW.driver_id IS DISTINCT FROM OLD.driver_id)
  ) AND EXISTS (SELECT 1 FROM commission_entries ce WHERE ce.order_id = OLD.id) THEN
    RAISE EXCEPTION 'El pedido entregado ya figura en Comisiones y no puede reasignarse o reabrirse';
  END IF;

  IF OLD.status <> 'delivered' AND NEW.status = 'delivered' THEN
    PERFORM record_order_commissions(NEW, NEW.updated_at);
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "orders_record_commissions_on_delivery"
AFTER UPDATE OF status, driver_id ON "orders"
FOR EACH ROW EXECUTE FUNCTION "record_commission_on_delivery"();--> statement-breakpoint

-- Old settled flags are preserved without inventing a settlement date or actor.
-- Historic merchant rates were not stored per order; import the current configured
-- rate on legacy orders once, and snapshot future deliveries at their delivery time.
SELECT record_order_commissions(o, COALESCE(h.delivered_at, o.updated_at, o.created_at))
FROM orders o
LEFT JOIN (
  SELECT order_id, MAX(created_at) AS delivered_at
  FROM order_status_history WHERE status = 'delivered' GROUP BY order_id
) h ON h.order_id = o.id
WHERE o.status = 'delivered';
