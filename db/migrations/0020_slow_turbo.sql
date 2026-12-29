CREATE TABLE "order_confirmations" (
	"id" serial PRIMARY KEY NOT NULL,
	"order_id" bigint NOT NULL,
	"customer_id" bigint NOT NULL,
	"response" varchar(12) NOT NULL,
	"comment" text,
	"incident_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_confirmations_order_id_unique" UNIQUE("order_id"),
	CONSTRAINT "order_confirmations_response_check" CHECK ("order_confirmations"."response" IN ('received', 'problem'))
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "client_reference" varchar(80);--> statement-breakpoint
ALTER TABLE "order_confirmations" ADD CONSTRAINT "order_confirmations_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_confirmations" ADD CONSTRAINT "order_confirmations_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_confirmations" ADD CONSTRAINT "order_confirmations_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_client_reference_unique" ON "orders" USING btree ("client_reference") WHERE "orders"."client_reference" IS NOT NULL;