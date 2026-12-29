CREATE TABLE "reconciliation_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"ran_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ok" boolean NOT NULL,
	"checked_orders" integer NOT NULL,
	"issues_count" integer NOT NULL,
	"issues_json" text,
	"triggered_by" varchar(12) NOT NULL,
	"alerts_created" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "reconciliation_runs_trigger_check" CHECK ("reconciliation_runs"."triggered_by" IN ('manual', 'schedule'))
);
--> statement-breakpoint
CREATE TABLE "settlement_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"settlement_id" integer NOT NULL,
	"commission_entry_id" integer NOT NULL,
	"party_type" varchar(10) NOT NULL,
	"party_id" bigint NOT NULL,
	"party_name" varchar(255) NOT NULL,
	"direction" varchar(10) NOT NULL,
	"amount_cents" bigint NOT NULL,
	CONSTRAINT "settlement_items_commission_entry_id_unique" UNIQUE("commission_entry_id"),
	CONSTRAINT "settlement_items_amount_check" CHECK ("settlement_items"."amount_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "settlements" (
	"id" serial PRIMARY KEY NOT NULL,
	"reference" varchar(64) NOT NULL,
	"periodicity" varchar(12) NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"timezone" varchar(64) NOT NULL,
	"status" varchar(16) DEFAULT 'pending_review' NOT NULL,
	"total_cents" bigint NOT NULL,
	"entries_count" integer NOT NULL,
	"confirmed_by" integer,
	"confirmed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settlements_reference_unique" UNIQUE("reference"),
	CONSTRAINT "settlements_periodicity_check" CHECK ("settlements"."periodicity" IN ('daily', 'weekly', 'biweekly', 'monthly', 'manual')),
	CONSTRAINT "settlements_status_check" CHECK ("settlements"."status" IN ('pending_review', 'confirmed', 'cancelled')),
	CONSTRAINT "settlements_totals_check" CHECK ("settlements"."total_cents" >= 0 AND "settlements"."entries_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "system_alerts" (
	"id" serial PRIMARY KEY NOT NULL,
	"type" varchar(32) NOT NULL,
	"severity" varchar(10) NOT NULL,
	"title" varchar(200) NOT NULL,
	"message" text NOT NULL,
	"reference" varchar(120),
	"status" varchar(16) DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"acknowledged_by" integer,
	"acknowledged_at" timestamp with time zone,
	CONSTRAINT "system_alerts_type_check" CHECK ("system_alerts"."type" IN ('reconciliation_mismatch', 'settlement_ready')),
	CONSTRAINT "system_alerts_severity_check" CHECK ("system_alerts"."severity" IN ('warning', 'critical')),
	CONSTRAINT "system_alerts_status_check" CHECK ("system_alerts"."status" IN ('open', 'acknowledged'))
);
--> statement-breakpoint
ALTER TABLE "settlement_items" ADD CONSTRAINT "settlement_items_settlement_id_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."settlements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_items" ADD CONSTRAINT "settlement_items_commission_entry_id_commission_entries_id_fk" FOREIGN KEY ("commission_entry_id") REFERENCES "public"."commission_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_alerts" ADD CONSTRAINT "system_alerts_acknowledged_by_users_id_fk" FOREIGN KEY ("acknowledged_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reconciliation_runs_ran_at" ON "reconciliation_runs" USING btree ("ran_at");--> statement-breakpoint
CREATE INDEX "settlement_items_settlement" ON "settlement_items" USING btree ("settlement_id");--> statement-breakpoint
CREATE UNIQUE INDEX "settlements_period_unique" ON "settlements" USING btree ("periodicity","period_start","period_end") WHERE "settlements"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "settlements_status" ON "settlements" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "system_alerts_status_created" ON "system_alerts" USING btree ("status","created_at");
--> statement-breakpoint
-- Valores por defecto de configuración de liquidaciones (no pisa valores existentes).
INSERT INTO "app_settings" ("key", "value") VALUES ('settlement_periodicity', 'manual'), ('platform_timezone', 'America/Guayaquil') ON CONFLICT ("key") DO NOTHING;
