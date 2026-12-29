CREATE TABLE "financial_movements" (
	"id" serial PRIMARY KEY NOT NULL,
	"reference" varchar(96) NOT NULL,
	"order_id" bigint NOT NULL,
	"party_type" varchar(10) NOT NULL,
	"party_id" bigint NOT NULL,
	"party_name" varchar(255) NOT NULL,
	"category" varchar(24) NOT NULL,
	"amount_cents" bigint NOT NULL,
	"currency" varchar(3) DEFAULT 'USD' NOT NULL,
	"reason" text NOT NULL,
	"legacy" boolean DEFAULT false NOT NULL,
	"requires_reconciliation" boolean DEFAULT false NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "financial_movements_reference_unique" UNIQUE("reference"),
	CONSTRAINT "financial_movements_party_check" CHECK ("financial_movements"."party_type" IN ('customer', 'commerce', 'driver', 'platform')),
	CONSTRAINT "financial_movements_category_check" CHECK ("financial_movements"."category" IN ('billing', 'sale', 'commission', 'shipping', 'driver_earning', 'refund', 'remittance', 'collection', 'adjustment')),
	CONSTRAINT "financial_movements_amount_check" CHECK ("financial_movements"."amount_cents" <> 0)
);
--> statement-breakpoint
CREATE TABLE "order_commerce_financials" (
	"id" serial PRIMARY KEY NOT NULL,
	"order_id" bigint NOT NULL,
	"commerce_id" bigint NOT NULL,
	"subtotal_cents" bigint NOT NULL,
	"commission_rate" numeric(5, 2) NOT NULL,
	"accepted_cents" bigint NOT NULL,
	"commission_cents" bigint NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "order_commerce_financials_order_commerce" UNIQUE("order_id","commerce_id"),
	CONSTRAINT "order_commerce_financials_non_negative" CHECK ("order_commerce_financials"."subtotal_cents" >= 0 AND "order_commerce_financials"."accepted_cents" >= 0 AND "order_commerce_financials"."commission_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "rejected_at" timestamp;--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "rejection_reason" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "original_total" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "definitive_total" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "driver_rate_snapshot" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "financial_movements" ADD CONSTRAINT "financial_movements_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_movements" ADD CONSTRAINT "financial_movements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_commerce_financials" ADD CONSTRAINT "order_commerce_financials_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_commerce_financials" ADD CONSTRAINT "order_commerce_financials_commerce_id_commerces_id_fk" FOREIGN KEY ("commerce_id") REFERENCES "public"."commerces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "financial_movements_order" ON "financial_movements" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "financial_movements_party" ON "financial_movements" USING btree ("party_type","party_id");--> statement-breakpoint
CREATE INDEX "financial_movements_category" ON "financial_movements" USING btree ("category");--> statement-breakpoint
CREATE INDEX "order_commerce_financials_order" ON "order_commerce_financials" USING btree ("order_id");
--> statement-breakpoint
-- Valores históricos: el importe original y definitivo parten del total existente.
UPDATE "orders" SET "original_total" = "total" WHERE "original_total" IS NULL;--> statement-breakpoint
UPDATE "orders" SET "definitive_total" = "total" WHERE "definitive_total" IS NULL;--> statement-breakpoint
-- Reemplazo del registro contable: el trigger deja de calcular con tasas vigentes y usa
-- el snapshot congelado por pedido (order_commerce_financials / orders.driver_rate_snapshot).
-- Escribe el libro autoritativo (financial_movements) y la proyección legada (commission_entries).
CREATE OR REPLACE FUNCTION "record_order_commissions"(order_record "orders", delivery_date timestamp)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  central_transfer boolean := order_record.payment_method = 'transfer' AND order_record.transfer_recipient IS DISTINCT FROM 'driver';
  v_total bigint := COALESCE(ROUND(COALESCE(order_record.definitive_total, order_record.total) * 100), 0)::bigint;
  v_fee bigint := COALESCE(ROUND(COALESCE(order_record.delivery_fee, 0) * 100), 0)::bigint;
  v_customer_name text;
  v_driver_name text;
  v_driver_rate numeric;
  v_driver_share bigint := 0;
  v_platform_shipping bigint := 0;
  v_remit bigint := 0;
  v_collector_type text;
  v_collector_id bigint;
  v_collector_name text;
  v_commission_entry_cents bigint;
  r record;
BEGIN
  SELECT COALESCE(NULLIF(TRIM(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')), ''), 'Cliente')
    INTO v_customer_name FROM customers c WHERE c.id = order_record.customer_id;
  IF v_customer_name IS NULL THEN v_customer_name := 'Cliente'; END IF;

  -- 1) Snapshot por comercio para pedidos legados que no lo tengan congelado todavía.
  INSERT INTO order_commerce_financials (order_id, commerce_id, subtotal_cents, commission_rate, accepted_cents, commission_cents)
  SELECT order_record.id, i.commerce_id,
    COALESCE(SUM(ROUND(i.total * 100)::bigint), 0),
    LEAST(100, GREATEST(0, COALESCE(c.commission_rate, 10))),
    COALESCE(SUM(ROUND(i.total * 100)::bigint) FILTER (WHERE i.rejected_at IS NULL), 0),
    FLOOR((COALESCE(SUM(ROUND(i.total * 100)::bigint) FILTER (WHERE i.rejected_at IS NULL), 0)
      * ROUND(LEAST(100, GREATEST(0, COALESCE(c.commission_rate, 10))) * 100) + 5000) / 10000)::bigint
  FROM order_items i JOIN commerces c ON c.id = i.commerce_id
  WHERE i.order_id = order_record.id
  GROUP BY i.commerce_id, c.commission_rate
  ON CONFLICT (order_id, commerce_id) DO NOTHING;

  -- 2) Parte del repartidor con tasa congelada al asignar (o la vigente para pedidos legados).
  IF order_record.driver_id IS NOT NULL THEN
    SELECT COALESCE(d.name, 'Repartidor'), LEAST(100, GREATEST(0, COALESCE(order_record.driver_rate_snapshot, d.commission_rate, 75.00)))
      INTO v_driver_name, v_driver_rate
      FROM drivers d WHERE d.id = order_record.driver_id;
    IF v_driver_rate IS NOT NULL THEN
      v_driver_share := LEAST(v_fee, FLOOR((v_fee * ROUND(v_driver_rate * 100) + 5000) / 10000))::bigint;
    END IF;
  END IF;
  IF v_driver_share < 0 THEN v_driver_share := 0; END IF;
  v_platform_shipping := GREATEST(v_fee - v_driver_share, 0);

  -- 3) Facturación al cliente, custodia del dinero y rendición si cobra el repartidor.
  IF v_total > 0 THEN
    INSERT INTO financial_movements (reference, order_id, party_type, party_id, party_name, category, amount_cents, reason)
    VALUES (order_record.id || ':billing', order_record.id, 'customer', order_record.customer_id, v_customer_name,
      'billing', -v_total, 'Importe definitivo del pedido')
    ON CONFLICT (reference) DO NOTHING;

    IF central_transfer OR order_record.driver_id IS NULL THEN
      v_collector_type := 'platform'; v_collector_id := 0; v_collector_name := 'Plataforma Ya Llega';
    ELSE
      v_collector_type := 'driver'; v_collector_id := order_record.driver_id; v_collector_name := COALESCE(v_driver_name, 'Repartidor');
    END IF;
    INSERT INTO financial_movements (reference, order_id, party_type, party_id, party_name, category, amount_cents, reason)
    VALUES (order_record.id || ':collection', order_record.id, v_collector_type, v_collector_id, v_collector_name,
      'collection', v_total,
      CASE WHEN v_collector_type = 'platform' THEN 'Cobro recibido por la plataforma' ELSE 'Dinero recaudado por el repartidor al entregar' END)
    ON CONFLICT (reference) DO NOTHING;

    v_remit := GREATEST(v_total - v_driver_share, 0);
    IF v_collector_type = 'driver' AND v_remit > 0 THEN
      INSERT INTO financial_movements (reference, order_id, party_type, party_id, party_name, category, amount_cents, reason)
      VALUES
        (order_record.id || ':remittance:driver', order_record.id, 'driver', order_record.driver_id, COALESCE(v_driver_name, 'Repartidor'),
          'remittance', -v_remit, 'Dinero recaudado pendiente de rendir a la plataforma'),
        (order_record.id || ':remittance:platform', order_record.id, 'platform', 0, 'Plataforma Ya Llega',
          'remittance', v_remit, 'Pendiente de recibir del repartidor')
      ON CONFLICT (reference) DO NOTHING;
    END IF;
  END IF;

  -- 4) Ventas y comisiones por comercio usando el snapshot (sin recalcular con tasas nuevas).
  FOR r IN
    SELECT f.commerce_id, f.accepted_cents, f.commission_cents, COALESCE(c.name, 'Comercio') AS commerce_name
    FROM order_commerce_financials f LEFT JOIN commerces c ON c.id = f.commerce_id
    WHERE f.order_id = order_record.id
    ORDER BY f.commerce_id
  LOOP
    IF r.accepted_cents > 0 THEN
      INSERT INTO financial_movements (reference, order_id, party_type, party_id, party_name, category, amount_cents, reason)
      VALUES (order_record.id || ':sale:' || r.commerce_id, order_record.id, 'commerce', r.commerce_id, r.commerce_name,
        'sale', r.accepted_cents, 'Venta de productos aceptados del comercio')
      ON CONFLICT (reference) DO NOTHING;
    END IF;
    IF r.commission_cents > 0 THEN
      INSERT INTO financial_movements (reference, order_id, party_type, party_id, party_name, category, amount_cents, reason)
      VALUES
        (order_record.id || ':commission:' || r.commerce_id || ':commerce', order_record.id, 'commerce', r.commerce_id, r.commerce_name,
          'commission', -r.commission_cents, 'Comisión descontada al comercio'),
        (order_record.id || ':commission:' || r.commerce_id || ':platform', order_record.id, 'platform', 0, 'Plataforma Ya Llega',
          'commission', r.commission_cents, 'Comisión ganada por la plataforma')
      ON CONFLICT (reference) DO NOTHING;
    END IF;

    -- Proyección legada para las pantallas de liquidación existentes.
    v_commission_entry_cents := CASE WHEN central_transfer THEN r.accepted_cents - r.commission_cents ELSE r.commission_cents END;
    IF v_commission_entry_cents > 0 THEN
      INSERT INTO commission_entries (order_id, party_type, party_id, party_name, direction, amount, delivered_at, settled)
      VALUES (order_record.id, 'commerce', r.commerce_id, r.commerce_name,
        CASE WHEN central_transfer THEN 'pay' ELSE 'collect' END,
        (v_commission_entry_cents / 100.0)::numeric(12, 2),
        delivery_date, order_record.commerce_settled)
      ON CONFLICT ON CONSTRAINT commission_entries_order_party DO NOTHING;
    END IF;
  END LOOP;

  -- 5) Ganancia del repartidor y del envío para la plataforma.
  IF v_driver_share > 0 AND order_record.driver_id IS NOT NULL THEN
    INSERT INTO financial_movements (reference, order_id, party_type, party_id, party_name, category, amount_cents, reason)
    VALUES (order_record.id || ':driver_earning', order_record.id, 'driver', order_record.driver_id, COALESCE(v_driver_name, 'Repartidor'),
      'driver_earning', v_driver_share, 'Ganancia del repartidor por el envío')
    ON CONFLICT (reference) DO NOTHING;
  END IF;
  IF v_platform_shipping > 0 THEN
    INSERT INTO financial_movements (reference, order_id, party_type, party_id, party_name, category, amount_cents, reason)
    VALUES (order_record.id || ':shipping:platform', order_record.id, 'platform', 0, 'Plataforma Ya Llega',
      'shipping', v_platform_shipping, 'Ganancia de la plataforma por el envío')
    ON CONFLICT (reference) DO NOTHING;
  END IF;

  -- 6) Proyección legada del repartidor.
  IF order_record.driver_id IS NOT NULL THEN
    v_commission_entry_cents := CASE WHEN central_transfer THEN v_driver_share ELSE v_fee - v_driver_share END;
    IF v_commission_entry_cents > 0 THEN
      INSERT INTO commission_entries (order_id, party_type, party_id, party_name, direction, amount, delivered_at, settled)
      VALUES (order_record.id, 'driver', order_record.driver_id, COALESCE(v_driver_name, 'Repartidor'),
        CASE WHEN central_transfer THEN 'pay' ELSE 'collect' END,
        (v_commission_entry_cents / 100.0)::numeric(12, 2),
        delivery_date, order_record.driver_settled)
      ON CONFLICT ON CONSTRAINT commission_entries_order_party DO NOTHING;
    END IF;
  END IF;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION "record_commission_on_delivery"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'delivered' AND (
    NEW.status IS DISTINCT FROM OLD.status OR
    (NEW.driver_id IS NOT NULL AND NEW.driver_id IS DISTINCT FROM OLD.driver_id)
  ) AND (
    EXISTS (SELECT 1 FROM commission_entries ce WHERE ce.order_id = OLD.id)
    OR EXISTS (SELECT 1 FROM financial_movements fm WHERE fm.order_id = OLD.id)
  ) THEN
    RAISE EXCEPTION 'El pedido entregado ya figura en el libro financiero y no puede reasignarse o reabrirse';
  END IF;

  IF OLD.status <> 'delivered' AND NEW.status = 'delivered' THEN
    PERFORM record_order_commissions(NEW, NEW.updated_at);
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint
DROP TRIGGER IF EXISTS "orders_record_commissions_on_delivery" ON "orders";--> statement-breakpoint
CREATE TRIGGER "orders_record_commissions_on_delivery"
AFTER UPDATE OF status, driver_id ON "orders"
FOR EACH ROW EXECUTE FUNCTION "record_commission_on_delivery"();
