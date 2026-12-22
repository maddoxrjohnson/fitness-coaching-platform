-- A free call asked for from /ask (src/app/ask/actions.ts): when the asker is free, at most 2000 characters as the
-- question is; null when they asked for no call. Deleted with its question (12 months, site_purge_questions). The
-- coach's role already holds table-level grants on questions; the site's role gets INSERT on this column in
-- scripts/site-role.sql, which must be rerun after this migration.
ALTER TABLE "questions" ADD COLUMN "call_times" text;--> statement-breakpoint
ALTER TABLE "questions" ADD CONSTRAINT "questions_call_times_len_ck" CHECK (char_length("questions"."call_times") <= 2000);
