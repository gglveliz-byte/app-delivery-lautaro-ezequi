CREATE TABLE "customer_otp_challenges" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"phone_digest" varchar(64) NOT NULL,
	"purpose" varchar(8) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ready" boolean DEFAULT false NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"used" boolean DEFAULT false NOT NULL,
	CONSTRAINT "customer_otp_purpose_check" CHECK ("customer_otp_challenges"."purpose" IN ('login', 'register'))
);
--> statement-breakpoint
CREATE INDEX "customer_otp_phone_time_idx" ON "customer_otp_challenges" USING btree ("phone_digest","created_at");--> statement-breakpoint
CREATE INDEX "customer_otp_time_idx" ON "customer_otp_challenges" USING btree ("created_at");