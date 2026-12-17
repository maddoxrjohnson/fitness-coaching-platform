-- Sign-in throttle and TOTP replay guard, shared by every server instance (src/lib/auth/rate-limit.ts,
-- src/lib/auth/totp-replay.ts). No grant to site_public: scripts/site-role.sql revokes everything before its explicit
-- grants, so the public site role cannot read or write these tables.
CREATE TABLE "auth_throttle" (
	"key" text PRIMARY KEY NOT NULL,
	"failures" integer NOT NULL,
	"window_start" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_totp" (
	"id" text PRIMARY KEY NOT NULL,
	"last_step" integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX "auth_throttle_window_start_idx" ON "auth_throttle" USING btree ("window_start");
