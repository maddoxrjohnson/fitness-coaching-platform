-- Backups of a client's hand-built sheet taken before the app converts it in place (convertClientSheet,
-- src/lib/sheets/convert-apply.ts), kept in the database so the conversion can run on the hosted coach app, which has no
-- disk. Coach-only: scripts/coach-role.sql lets coach_app append and read them, never change or delete one (deleting the
-- client removes them through the cascade), and site_public gets nothing (scripts/site-role.sql).
CREATE TABLE "sheet_backups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"data" jsonb NOT NULL,
	CONSTRAINT "sheet_backups_kind_ck" CHECK ("sheet_backups"."kind" in ('convert'))
);
--> statement-breakpoint
ALTER TABLE "sheet_backups" ADD CONSTRAINT "sheet_backups_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sheet_backups_client_idx" ON "sheet_backups" USING btree ("client_id");--> statement-breakpoint
-- The coach role gets SELECT, INSERT, UPDATE and DELETE on new tables through coach-role.sql's default privileges, and
-- that file is rerun only when a migration adds a function the role calls, so its REVOKE for this
-- table would not reach a branch where the role already exists: revoked here too. A branch without the role (local,
-- tests) skips it, and coach-role.sql revokes it when it is run there later.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'coach_app') THEN
    REVOKE UPDATE, DELETE ON sheet_backups FROM coach_app;
  END IF;
END
$$;
