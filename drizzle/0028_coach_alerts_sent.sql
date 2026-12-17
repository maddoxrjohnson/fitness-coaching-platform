-- The coach alerts already emailed (src/lib/alerts/run.ts), keyed by item, so each is sent once. Coach-only: no grant
-- to site_public (scripts/site-role.sql revokes everything before its explicit grants); coach_app gets row access
-- through the default privileges in scripts/coach-role.sql. Also an audit_log (action, at) index for the alerts' look-back
-- over payment rows (src/lib/alerts/collect.ts).
CREATE TABLE "coach_alerts_sent" (
	"key" text PRIMARY KEY NOT NULL,
	"sent_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "coach_alerts_sent_sent_at_idx" ON "coach_alerts_sent" USING btree ("sent_at");--> statement-breakpoint
CREATE INDEX "audit_log_action_at_idx" ON "audit_log" USING btree ("action","at");
