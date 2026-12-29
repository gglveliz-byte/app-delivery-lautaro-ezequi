CREATE TYPE "public"."claim_status" AS ENUM('pending', 'in_review', 'resolved', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."claim_type" AS ENUM('claim', 'regret');--> statement-breakpoint
CREATE TYPE "public"."device_role" AS ENUM('customer', 'driver', 'merchant', 'admin');--> statement-breakpoint
CREATE TABLE "claims" (
	"id" serial PRIMARY KEY NOT NULL,
	"reference" varchar(36) NOT NULL,
	"type" "claim_type" NOT NULL,
	"status" "claim_status" DEFAULT 'pending' NOT NULL,
	"country" varchar(2),
	"reporter_name" varchar(200) NOT NULL,
	"reporter_contact" varchar(254) NOT NULL,
	"order_reference" varchar(120),
	"subject" varchar(200),
	"detail" text NOT NULL,
	"resolution" text,
	"handled_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "claims_reference_unique" UNIQUE("reference"),
	CONSTRAINT "claims_type_check" CHECK ("claims"."type" IN ('claim', 'regret')),
	CONSTRAINT "claims_status_check" CHECK ("claims"."status" IN ('pending', 'in_review', 'resolved', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "device_tokens" (
	"id" serial PRIMARY KEY NOT NULL,
	"role" "device_role" NOT NULL,
	"owner_id" bigint NOT NULL,
	"token" text NOT NULL,
	"platform" varchar(20) DEFAULT 'unknown' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_tokens_role_owner_token" UNIQUE("role","owner_id","token")
);
--> statement-breakpoint
ALTER TABLE "driver_earnings" DROP CONSTRAINT "driver_earnings_driver_id_drivers_id_fk";
--> statement-breakpoint
ALTER TABLE "account_deletion_requests" ADD COLUMN "executed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "drivers" ADD COLUMN "active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "archived_at" timestamp;--> statement-breakpoint
ALTER TABLE "claims" ADD CONSTRAINT "claims_handled_by_users_id_fk" FOREIGN KEY ("handled_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "claims_status_created" ON "claims" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "claims_type_created" ON "claims" USING btree ("type","created_at");--> statement-breakpoint
CREATE INDEX "device_tokens_owner" ON "device_tokens" USING btree ("role","owner_id");--> statement-breakpoint
CREATE INDEX "device_tokens_token" ON "device_tokens" USING btree ("token");--> statement-breakpoint
ALTER TABLE "driver_earnings" ADD CONSTRAINT "driver_earnings_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE restrict ON UPDATE no action;