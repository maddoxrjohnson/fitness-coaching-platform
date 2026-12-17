-- When each checkout's /intake link token was made (security audit L7): an unused link stops working 14 days after it
-- (src/lib/intake/submit.ts). Rows already here get this migration's time, so their links get a fresh 14 days. The
-- site's column-level INSERT on checkouts leaves it to this default; its SELECT on checkouts is whole-table, and only
-- the coach (whole-table UPDATE in scripts/coach-role.sql) resets it with a new link, so no grant changes.
ALTER TABLE "checkouts" ADD COLUMN "intake_token_at" timestamp with time zone DEFAULT now() NOT NULL;
