CREATE TABLE "account_deletion_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"reference" varchar(36) NOT NULL,
	"account_role" varchar(16) NOT NULL,
	"account_contact" varchar(254),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"verified_at" timestamp with time zone,
	"verified_by" integer,
	"closed_at" timestamp with time zone,
	"closed_by" integer,
	"outcome" varchar(16),
	CONSTRAINT "account_deletion_requests_reference_unique" UNIQUE("reference"),
	CONSTRAINT "account_deletion_role_check" CHECK ("account_deletion_requests"."account_role" IN ('customer', 'merchant', 'driver', 'commercial')),
	CONSTRAINT "account_deletion_outcome_check" CHECK ("account_deletion_requests"."outcome" IN ('processed', 'rejected'))
);
--> statement-breakpoint
CREATE INDEX "account_deletion_contact_idx" ON "account_deletion_requests" USING btree ("account_role","account_contact","created_at");