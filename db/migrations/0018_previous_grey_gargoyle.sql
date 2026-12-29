CREATE TABLE "outbox_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"idempotency_key" varchar(160) NOT NULL,
	"channel" varchar(80) NOT NULL,
	"payload" jsonb NOT NULL,
	"status" varchar(12) DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_at" timestamp with time zone,
	"processed_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outbox_events_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "outbox_events_status_check" CHECK ("outbox_events"."status" IN ('pending', 'processing', 'processed', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "system_alerts" DROP CONSTRAINT "system_alerts_type_check";--> statement-breakpoint
CREATE INDEX "outbox_events_pending" ON "outbox_events" USING btree ("status","available_at");--> statement-breakpoint
CREATE INDEX "outbox_events_channel" ON "outbox_events" USING btree ("channel");--> statement-breakpoint
ALTER TABLE "system_alerts" ADD CONSTRAINT "system_alerts_type_check" CHECK ("system_alerts"."type" IN ('reconciliation_mismatch', 'settlement_ready', 'outbox_failure'));