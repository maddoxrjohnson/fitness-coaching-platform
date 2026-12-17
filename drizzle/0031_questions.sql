-- Questions sent from the public site's /ask page (src/app/ask/actions.ts) and listed on the coach's Questions page.
-- The hosted site's role (site_public, scripts/site-role.sql) may insert the name, email and question only, and holds no
-- SELECT or DELETE here, so a leaked site password cannot read what visitors asked, and can delete only questions the
-- privacy policy already says are due (over 12 months old, through site_purge_questions below).
CREATE TABLE "questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone,
	CONSTRAINT "questions_body_len_ck" CHECK (char_length("questions"."body") <= 2000)
);
--> statement-breakpoint
CREATE INDEX "questions_created_at_idx" ON "questions" USING btree ("created_at");
--> statement-breakpoint
-- The 12-month question purge, for that role (which holds no DELETE on questions): questions that arrived before
-- p_before, the caller's cut-off (purgeOldQuestions, src/lib/questions/store.ts). The cut-off is clamped here to at
-- most now() less 12 months, so a caller passing a later one ('infinity', say) still deletes only questions over 12
-- months old. Postgres subtracts the interval by the calendar, a missing day becoming the month's last (29 Feb 2028
-- less 12 months is 28 Feb 2027), as monthsBefore does in JS; it uses the session's time zone where monthsBefore uses
-- UTC, so the two can differ by at most that zone's offset around a month's end, and the smaller cut-off wins.
-- Returns how many it deleted. SECURITY DEFINER runs it as the owner, with a search_path no other role can create in
-- and the table named with its schema, as in drizzle/0029_site_checkout_guard.sql.
CREATE FUNCTION "site_purge_questions"(p_before timestamptz) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH gone AS (
    DELETE FROM public.questions
    WHERE created_at < LEAST(p_before, now() - interval '12 months')
    RETURNING 1
  )
  SELECT count(*)::integer FROM gone
$$;
--> statement-breakpoint
-- Functions are executable by PUBLIC by default; only the roles granted it in scripts/site-role.sql and
-- scripts/coach-role.sql may call this one.
REVOKE EXECUTE ON FUNCTION "site_purge_questions"(timestamptz) FROM PUBLIC;
