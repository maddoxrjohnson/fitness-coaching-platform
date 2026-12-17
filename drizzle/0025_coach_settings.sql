-- Coach-only settings (first: the standard texts new plans start from). No grant to site_public: scripts/site-role.sql
-- revokes everything before its explicit grants, so the public site role cannot read or write this table.
CREATE TABLE "coach_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
