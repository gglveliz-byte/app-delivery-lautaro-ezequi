CREATE TABLE "commercial_team" (
  "id" serial PRIMARY KEY NOT NULL,
  "name" varchar(150) NOT NULL,
  "email" varchar(320) NOT NULL CONSTRAINT "commercial_team_email_unique" UNIQUE,
  "password_hash" varchar(255) NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "session_version" integer DEFAULT 0 NOT NULL,
  "failed_attempts" integer DEFAULT 0 NOT NULL,
  "locked_until" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "commerces" ADD COLUMN "whatsapp" varchar(20);
