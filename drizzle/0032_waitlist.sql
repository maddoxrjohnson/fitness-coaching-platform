ALTER TABLE "checkouts" DROP CONSTRAINT "checkouts_status_ck";--> statement-breakpoint
ALTER TABLE "checkouts" ADD COLUMN "waitlisted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "checkouts" ADD COLUMN "offer_token_hash" text;--> statement-breakpoint
ALTER TABLE "checkouts" ADD COLUMN "offered_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "checkouts_offer_token_hash_uq" ON "checkouts" USING btree ("offer_token_hash");--> statement-breakpoint
CREATE INDEX "checkouts_waitlist_idx" ON "checkouts" USING btree ("waitlisted_at") WHERE "checkouts"."status" = 'waitlist';--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_waitlist_ck" CHECK ("checkouts"."status" <> 'waitlist' or "checkouts"."waitlisted_at" is not null);--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_status_ck" CHECK ("checkouts"."status" in ('open', 'pending', 'paid', 'waitlist'));--> statement-breakpoint
-- The site's role (site_public, scripts/site-role.sql) now inserts waitlist rows too (startCheckoutAction while the
-- spots are full; joinWaitlist, src/lib/billing/waitlist.ts) and must not be able to move one: in this commit only the
-- coach (coach_app) and the owner change a waitlist row, and the webhook never finds one (it has no Stripe session).
-- For that role only: an insert is an open checkout (no waitlist time, intake decision not made) or a waitlist entry
-- (asked for the intake, dated by the database's clock whatever it passed); a row that is or was a waitlist entry
-- keeps its status, waitlist time and offer; and no other row becomes a waitlist entry. The paid-checkout rules of
-- drizzle/0029_site_checkout_guard.sql are unchanged. CREATE OR REPLACE keeps the BEFORE UPDATE trigger on it; a second
-- trigger below runs it before each insert as well. Not SECURITY DEFINER, as before, so current_user is the role
-- running the statement.
CREATE OR REPLACE FUNCTION "checkouts_site_guard"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_user <> 'site_public' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'open' AND NEW.waitlisted_at IS NULL AND NEW.intake_needed IS NULL THEN
      RETURN NEW;
    END IF;
    IF NEW.status = 'waitlist' AND NEW.intake_needed IS TRUE THEN
      NEW.waitlisted_at := now();
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'site_public may insert only an open checkout or a waitlist entry' USING ERRCODE = '42501';
  END IF;
  IF (OLD.status = 'paid' AND NEW.status IS DISTINCT FROM 'paid')
    OR (OLD.client_id IS NOT NULL AND NEW.client_id IS DISTINCT FROM OLD.client_id)
    OR (OLD.paid_at IS NOT NULL AND NEW.paid_at IS DISTINCT FROM OLD.paid_at) THEN
    RAISE EXCEPTION 'site_public may not change a paid checkout''s status, client or paid time' USING ERRCODE = '42501';
  END IF;
  IF ((OLD.status = 'waitlist' OR OLD.waitlisted_at IS NOT NULL) AND (
      NEW.status IS DISTINCT FROM OLD.status
      OR NEW.waitlisted_at IS DISTINCT FROM OLD.waitlisted_at
      OR NEW.offer_token_hash IS DISTINCT FROM OLD.offer_token_hash
      OR NEW.offered_at IS DISTINCT FROM OLD.offered_at))
    OR (NEW.status = 'waitlist' AND OLD.status IS DISTINCT FROM 'waitlist')
    OR (OLD.waitlisted_at IS NULL AND NEW.waitlisted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'site_public may not change a waitlist entry''s status, waitlist time or offer' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "checkouts_site_insert_guard" BEFORE INSERT ON "checkouts" FOR EACH ROW EXECUTE FUNCTION "checkouts_site_guard"();
--> statement-breakpoint
-- Whether the coach's spots are full, for the public site (the pricing section, /checkout and its action) and the
-- coach's Questions page: only {"full": true|false}, so the site's role, which holds no grant on site_settings and no
-- read of a client's stage, never learns the numbers. Never full without a saved max (site_settings key 'capacity',
-- {"maxClients": n}; null, missing or not a whole number from 1 counts as no limit). Otherwise full when anyone is
-- queued (a waitlist entry with its intake in and no live offer, an expired offer counting as queued again), so a
-- newcomer never takes a spot ahead of the queue; or when taken + live offers + pending >= the max. Taken: clients at
-- paid, plan_in_progress or active. A live offer: a waitlist entry offered a spot under 14 days ago (offers come in a
-- later commit; none yet). Pending: the distinct emails of checkouts whose bank payment is settling, less those of a
-- client already taken: the webhook makes or moves the client only once it is paid (src/lib/billing/events.ts), so
-- until then the payer holds a spot through the checkout alone, and a taken client paying again holds no second one.
-- SECURITY DEFINER runs it as the owner, with a search_path no other role can create in and every table named with its
-- schema, as in drizzle/0029_site_checkout_guard.sql. capacityStatus (src/lib/site/capacity-store.ts) counts the same
-- way for the coach.
CREATE FUNCTION "site_capacity"() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH setting AS (
    SELECT CASE
      WHEN jsonb_typeof(value -> 'maxClients') = 'number' AND (value ->> 'maxClients') ~ '^[0-9]{1,6}$' AND (value ->> 'maxClients')::integer >= 1
      THEN (value ->> 'maxClients')::integer
    END AS max_clients
    FROM public.site_settings WHERE key = 'capacity'
  ),
  taken AS (
    SELECT lower(email) AS email FROM public.clients WHERE status IN ('paid', 'plan_in_progress', 'active')
  ),
  used AS (
    SELECT
      (SELECT count(*) FROM public.clients WHERE status IN ('paid', 'plan_in_progress', 'active'))
      + (SELECT count(*) FROM public.checkouts WHERE status = 'waitlist' AND offered_at > now() - interval '14 days')
      + (SELECT count(DISTINCT lower(c.email)) FROM public.checkouts c
          WHERE c.status = 'pending' AND NOT EXISTS (SELECT 1 FROM taken t WHERE t.email = lower(c.email))) AS n,
      EXISTS (
        SELECT 1 FROM public.checkouts c
        WHERE c.status = 'waitlist'
          AND (c.offered_at IS NULL OR c.offered_at <= now() - interval '14 days')
          AND EXISTS (SELECT 1 FROM public.intakes i WHERE i.checkout_id = c.id)
      ) AS queued
  )
  SELECT jsonb_build_object('full', COALESCE((SELECT s.max_clients IS NOT NULL AND (u.queued OR u.n >= s.max_clients) FROM setting s, used u), false))
$$;
--> statement-breakpoint
-- Functions are executable by PUBLIC by default; only the roles granted it in scripts/site-role.sql and
-- scripts/coach-role.sql may call this one.
REVOKE EXECUTE ON FUNCTION "site_capacity"() FROM PUBLIC;
--> statement-breakpoint
-- The waitlist purge, for the site's role (which holds no DELETE on checkouts) and the coach's: waitlist entries whose
-- intake never came, waitlisted before p_unstarted_before, and any still on the waitlist (never paid) waitlisted before
-- p_before; an entry's intake goes with it (intakes.checkout_id cascades). The cut-offs come from the caller
-- (purgeWaitlist, src/lib/billing/waitlist.ts) and are clamped here to at most now() less 24 hours and now() less 12
-- months, so a later cut-off ('infinity', say) still deletes only what the privacy policy says is due, as
-- site_purge_questions does (drizzle/0031_questions.sql). Never a row of another status. Returns how many it deleted.
CREATE FUNCTION "site_purge_waitlist"(p_unstarted_before timestamptz, p_before timestamptz) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH gone AS (
    DELETE FROM public.checkouts c
    WHERE c.status = 'waitlist' AND (
      (c.waitlisted_at < LEAST(p_unstarted_before, now() - interval '24 hours')
        AND NOT EXISTS (SELECT 1 FROM public.intakes i WHERE i.checkout_id = c.id))
      OR c.waitlisted_at < LEAST(p_before, now() - interval '12 months')
    )
    RETURNING 1
  )
  SELECT count(*)::integer FROM gone
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "site_purge_waitlist"(timestamptz, timestamptz) FROM PUBLIC;
--> statement-breakpoint
-- A second join with the same email replaces the earlier unfinished one (joinWaitlist, src/lib/billing/waitlist.ts): for
-- the site's role, which holds no DELETE on checkouts. Deletes only waitlist entries under that email (compared without
-- case) with no intake and never offered a spot, so an entry with its intake in is never deleted here. Returns how many
-- it deleted. SECURITY DEFINER runs it as the owner, with a search_path no other role can create in, as above.
CREATE FUNCTION "site_drop_unstarted_waitlist"(p_email text) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH gone AS (
    DELETE FROM public.checkouts c
    WHERE c.status = 'waitlist' AND lower(c.email) = lower(p_email) AND c.offered_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.intakes i WHERE i.checkout_id = c.id)
    RETURNING 1
  )
  SELECT count(*)::integer FROM gone
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "site_drop_unstarted_waitlist"(text) FROM PUBLIC;
