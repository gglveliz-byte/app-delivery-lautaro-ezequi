CREATE TYPE "public"."payment_receipt_status" AS ENUM('pending', 'approved', 'rejected');--> statement-breakpoint
ALTER TYPE "public"."order_commerce_status_enum" ADD VALUE 'pending' BEFORE 'preparing';--> statement-breakpoint
ALTER TYPE "public"."order_commerce_status_enum" ADD VALUE 'accepted' BEFORE 'preparing';--> statement-breakpoint
ALTER TYPE "public"."order_commerce_status_enum" ADD VALUE 'rejected';--> statement-breakpoint
CREATE TABLE "incidents" (
	"id" serial PRIMARY KEY NOT NULL,
	"order_id" bigint,
	"reported_by_type" varchar(10) NOT NULL,
	"reported_by_id" bigint NOT NULL,
	"reported_by_name" varchar(200),
	"category" varchar(24) NOT NULL,
	"description" text NOT NULL,
	"status" varchar(12) DEFAULT 'open' NOT NULL,
	"resolution" text,
	"resolved_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "incidents_reporter_check" CHECK ("incidents"."reported_by_type" IN ('customer', 'driver', 'commerce', 'admin')),
	CONSTRAINT "incidents_category_check" CHECK ("incidents"."category" IN ('customer_no_pay', 'customer_no_show', 'delivery_rejected', 'commerce_issue', 'order_issue', 'other')),
	CONSTRAINT "incidents_status_check" CHECK ("incidents"."status" IN ('open', 'in_review', 'resolved'))
);
--> statement-breakpoint
CREATE TABLE "order_collections" (
	"id" serial PRIMARY KEY NOT NULL,
	"order_id" bigint NOT NULL,
	"collector_type" varchar(10) NOT NULL,
	"collector_id" bigint NOT NULL,
	"amount_cents" bigint NOT NULL,
	"method" varchar(10) NOT NULL,
	"reference" varchar(120),
	"verified" boolean DEFAULT false NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_collections_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "order_collections_collector_check" CHECK ("order_collections"."collector_type" IN ('driver', 'platform')),
	CONSTRAINT "order_collections_method_check" CHECK ("order_collections"."method" IN ('cash', 'transfer')),
	CONSTRAINT "order_collections_amount_check" CHECK ("order_collections"."amount_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "payment_receipts" (
	"id" serial PRIMARY KEY NOT NULL,
	"order_id" bigint NOT NULL,
	"receipt" text NOT NULL,
	"mime_type" varchar(64) NOT NULL,
	"size_bytes" integer NOT NULL,
	"bank_reference" varchar(120),
	"amount_cents" bigint NOT NULL,
	"status" "payment_receipt_status" DEFAULT 'pending' NOT NULL,
	"review_note" text,
	"reviewed_by" integer,
	"reviewed_at" timestamp with time zone,
	"approved_amount_cents" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_receipts_size_check" CHECK ("payment_receipts"."size_bytes" > 0)
);
--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_collections" ADD CONSTRAINT "order_collections_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_receipts" ADD CONSTRAINT "payment_receipts_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_receipts" ADD CONSTRAINT "payment_receipts_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "incidents_status_created" ON "incidents" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "incidents_order" ON "incidents" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "payment_receipts_order" ON "payment_receipts" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_receipts_bank_reference_unique" ON "payment_receipts" USING btree ("bank_reference") WHERE "payment_receipts"."bank_reference" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_one_active_per_driver" ON "orders" USING btree ("driver_id") WHERE "orders"."driver_id" IS NOT NULL AND "orders"."status" NOT IN ('delivered', 'cancelled');