CREATE TABLE "auth_session_versions" (
	"id" serial PRIMARY KEY NOT NULL,
	"role" varchar(16) NOT NULL,
	"subject_id" bigint NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_session_versions_role_subject" UNIQUE("role","subject_id"),
	CONSTRAINT "auth_session_versions_role_check" CHECK ("auth_session_versions"."role" IN ('customer', 'driver', 'merchant', 'admin', 'commercial', 'global')),
	CONSTRAINT "auth_session_versions_version_check" CHECK ("auth_session_versions"."version" >= 0)
);
