ALTER TABLE "checkouts" ADD COLUMN "session_started_at" timestamp with time zone;--> statement-breakpoint
-- "Offer a spot": the coach's pay link lets a waitlist entry pay, and the Stripe webhook records it. Both
-- run as the site's role (site_public, scripts/site-role.sql), which 0032's guard stops moving a waitlist row, so every
-- move of one that role makes goes through a definer function below, each checking the row's state itself. For that
-- role only, a row that is or was a waitlist entry now also keeps its session, session time, client, paid time and
-- Stripe ids (only intake_needed stays open to it, as before); the rest is unchanged from 0032 (and the paid-checkout
-- rules of 0029). CREATE OR REPLACE keeps both triggers on it. Not SECURITY DEFINER, as before, so current_user is the
-- role running the statement, and the definer functions below (run as the owner) are not checked.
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
      OR NEW.offered_at IS DISTINCT FROM OLD.offered_at
      OR NEW.stripe_session_id IS DISTINCT FROM OLD.stripe_session_id
      OR NEW.session_started_at IS DISTINCT FROM OLD.session_started_at
      OR NEW.client_id IS DISTINCT FROM OLD.client_id
      OR NEW.paid_at IS DISTINCT FROM OLD.paid_at
      OR NEW.stripe_customer_id IS DISTINCT FROM OLD.stripe_customer_id
      OR NEW.stripe_subscription_id IS DISTINCT FROM OLD.stripe_subscription_id))
    OR (NEW.status = 'waitlist' AND OLD.status IS DISTINCT FROM 'waitlist')
    OR (OLD.waitlisted_at IS NULL AND NEW.waitlisted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'site_public may not change a waitlist entry''s status, waitlist time, offer or payment' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- What the /checkout/offer page shows for a pay link (src/lib/billing/offer.ts, readOffer), for the site's role, which
-- cannot read the offer's columns: the waitlister's first name, the plan and months they joined for, whether the offer
-- is live (still on the waitlist and offered under 14 days ago, or with an offer session stored, which the Pay button
-- may still reuse past the 14 days, as site_capacity counts one) and whether it has been
-- paid (or its bank payment is settling). Null when no waitlist entry holds that link (never one, or replaced by a
-- newer offer), so a guessed or old link learns nothing. The name is stored with single spaces (validateCheckout).
CREATE FUNCTION "site_offer"(p_hash text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'firstName', split_part(btrim(c.name), ' ', 1),
    'plan', c.plan,
    'months', c.months,
    'live', c.status = 'waitlist' AND (c.offered_at > now() - interval '14 days' OR c.stripe_session_id IS NOT NULL),
    'paid', c.status IN ('pending', 'paid')
  )
  FROM public.checkouts c
  WHERE c.offer_token_hash = p_hash AND c.waitlisted_at IS NOT NULL
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "site_offer"(text) FROM PUBLIC;
--> statement-breakpoint
-- The pay link's Pay button (payOffer, src/lib/billing/offer.ts), first step: locks the waitlist entry holding this
-- link until the caller's transaction ends, so two presses run one after the other and never leave two payable
-- sessions with only one recorded. Returns its id, status, whether the offer is live (as site_offer) and the session
-- it already has (null for none), or null when no entry holds the link.
CREATE FUNCTION "site_lock_offer"(p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  r record;
BEGIN
  SELECT c.id, c.status, c.offered_at, c.stripe_session_id INTO r
  FROM public.checkouts c
  WHERE c.offer_token_hash = p_hash AND c.waitlisted_at IS NOT NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'id', r.id,
    'status', r.status,
    'live', r.status = 'waitlist' AND r.offered_at > now() - interval '14 days',
    'session', r.stripe_session_id
  );
END
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "site_lock_offer"(text) FROM PUBLIC;
--> statement-breakpoint
-- The Pay button's second step, once Stripe has made the session: stores it, dated now, with today's price (the
-- amount and currency worked out from the saved prices; the row's plan and months never change). Only on the entry
-- holding this link, still on the waitlist with a live offer, and only in place of the session the caller saw
-- (p_replacing, null for none), so a session made by another press is never overwritten. Returns whether it stored it.
CREATE FUNCTION "site_start_offer"(p_checkout uuid, p_hash text, p_replacing text, p_session text, p_amount integer, p_currency text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH done AS (
    UPDATE public.checkouts
    SET stripe_session_id = p_session, session_started_at = now(), amount_cents = p_amount, currency = p_currency
    WHERE id = p_checkout AND offer_token_hash = p_hash AND waitlisted_at IS NOT NULL AND status = 'waitlist'
      AND offered_at > now() - interval '14 days'
      AND stripe_session_id IS NOT DISTINCT FROM p_replacing
      AND p_session IS NOT NULL
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM done)
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "site_start_offer"(uuid, text, text, text, integer, text) FROM PUBLIC;
--> statement-breakpoint
-- The webhook (src/lib/billing/events.ts), for a waitlist entry paying through its offer: the session completed with
-- its bank payment still settling, so the entry is pending, as an open checkout would be. Only from the waitlist, and
-- only for the session stored on it. The offer's age is not checked here or below: a payment made on a session started
-- while the offer was live is recorded whenever it arrives. Returns whether it moved.
CREATE FUNCTION "site_offer_pending"(p_checkout uuid, p_session text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH done AS (
    UPDATE public.checkouts SET status = 'pending'
    WHERE id = p_checkout AND waitlisted_at IS NOT NULL AND status = 'waitlist' AND stripe_session_id = p_session
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM done)
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "site_offer_pending"(uuid, text) FROM PUBLIC;
--> statement-breakpoint
-- The webhook, for a waitlist entry's offer that is paid (from the waitlist, or from pending once the bank payment
-- settles): marks it paid with its client, paid time, Stripe ids and the intake decision, as sessionPaid marks an open
-- checkout. Only for the session stored on it, and only for a client with the entry's email (sessionPaid finds or makes
-- the client by that email), so the entry's intake can never be linked to someone else. Returns whether it moved.
CREATE FUNCTION "site_offer_paid"(p_checkout uuid, p_session text, p_client uuid, p_paid_at timestamptz, p_customer text, p_subscription text, p_intake_needed boolean) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH done AS (
    UPDATE public.checkouts c
    SET status = 'paid', client_id = p_client, paid_at = p_paid_at, stripe_customer_id = p_customer,
      stripe_subscription_id = p_subscription, intake_needed = p_intake_needed
    WHERE c.id = p_checkout AND c.waitlisted_at IS NOT NULL AND c.status IN ('waitlist', 'pending')
      AND c.stripe_session_id = p_session AND p_paid_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.clients k WHERE k.id = p_client AND lower(k.email) = lower(c.email))
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM done)
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "site_offer_paid"(uuid, text, uuid, timestamptz, text, text, boolean) FROM PUBLIC;
--> statement-breakpoint
-- The webhook, for a waitlist entry's session that expired unpaid or whose bank payment failed: the entry goes back to
-- the waitlist, its session cleared and its offer kept (it may still be paid through the same link while the offer is
-- live), and is never deleted, so the intake it holds is not lost. Only for the session stored on it, from the
-- waitlist or pending. Returns whether it moved.
CREATE FUNCTION "site_offer_session_ended"(p_checkout uuid, p_session text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH done AS (
    UPDATE public.checkouts SET status = 'waitlist', stripe_session_id = NULL, session_started_at = NULL
    WHERE id = p_checkout AND waitlisted_at IS NOT NULL AND status IN ('waitlist', 'pending') AND stripe_session_id = p_session
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM done)
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "site_offer_session_ended"(uuid, text) FROM PUBLIC;
--> statement-breakpoint
-- 0029's delete functions, now never a row that is or was a waitlist entry: a failed or expired offer session puts the
-- entry back on the waitlist (above) instead, and so does site_release_stale_offers (below) when Stripe's word on it
-- never came. CREATE OR REPLACE keeps their owner and grants.
CREATE OR REPLACE FUNCTION "site_delete_checkout"(p_checkout uuid, p_statuses text[]) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH gone AS (
    DELETE FROM public.checkouts
    WHERE id = p_checkout AND status = ANY (p_statuses) AND status IN ('open', 'pending') AND waitlisted_at IS NULL
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM gone)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "site_purge_checkouts"(p_open_before timestamptz, p_pending_before timestamptz) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH gone AS (
    DELETE FROM public.checkouts
    WHERE ((status = 'open' AND created_at < p_open_before) OR (status = 'pending' AND created_at < p_pending_before))
      AND waitlisted_at IS NULL
    RETURNING 1
  )
  SELECT count(*)::integer FROM gone
$$;
--> statement-breakpoint
-- The unpaid-checkout purge's step for waitlist entries paying through an offer (purgeUnpaidCheckouts,
-- src/lib/billing/checkout.ts), for when Stripe's result was lost: an entry still on the waitlist whose offer session
-- was made before p_open_before (its expiry event never came; a session lives 24 hours), and a pending one whose session
-- was made before p_pending_before (its bank payment's result never came), go back on the waitlist, their session
-- cleared and their offer kept, as site_offer_session_ended moves them; never deleted, so the intake is kept, and the
-- 12-month waitlist purge bounds them from then on. A late success then finds no session and is a lost checkout for the
-- coach (src/lib/billing/events.ts). The cut-offs are clamped to at most now() less 48 hours and now() less 30 days
-- (OPEN_CHECKOUT_TTL_MS and PENDING_CHECKOUT_TTL_MS), so a later one cannot cut a live payment short. Returns how many
-- of each it moved, as {"sessions": n, "pending": n}.
CREATE FUNCTION "site_release_stale_offers"(p_open_before timestamptz, p_pending_before timestamptz) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH sessions AS (
    UPDATE public.checkouts SET stripe_session_id = NULL, session_started_at = NULL
    WHERE waitlisted_at IS NOT NULL AND status = 'waitlist' AND stripe_session_id IS NOT NULL
      AND COALESCE(session_started_at, '-infinity') < LEAST(p_open_before, now() - interval '48 hours')
    RETURNING 1
  ),
  pending AS (
    UPDATE public.checkouts SET status = 'waitlist', stripe_session_id = NULL, session_started_at = NULL
    WHERE waitlisted_at IS NOT NULL AND status = 'pending'
      AND COALESCE(session_started_at, created_at) < LEAST(p_pending_before, now() - interval '30 days')
    RETURNING 1
  )
  SELECT jsonb_build_object('sessions', (SELECT count(*) FROM sessions), 'pending', (SELECT count(*) FROM pending))
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "site_release_stale_offers"(timestamptz, timestamptz) FROM PUBLIC;
--> statement-breakpoint
-- 0032's waitlist purge, now skipping an entry with a live offer or a session in flight: one 12 months on the waitlist
-- that is being offered a spot must not be deleted while it pays. Otherwise as 0032 made it.
CREATE OR REPLACE FUNCTION "site_purge_waitlist"(p_unstarted_before timestamptz, p_before timestamptz) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH gone AS (
    DELETE FROM public.checkouts c
    WHERE c.status = 'waitlist' AND c.stripe_session_id IS NULL
      AND (c.offered_at IS NULL OR c.offered_at <= now() - interval '14 days')
      AND (
        (c.waitlisted_at < LEAST(p_unstarted_before, now() - interval '24 hours')
          AND NOT EXISTS (SELECT 1 FROM public.intakes i WHERE i.checkout_id = c.id))
        OR c.waitlisted_at < LEAST(p_before, now() - interval '12 months')
      )
    RETURNING 1
  )
  SELECT count(*)::integer FROM gone
$$;
--> statement-breakpoint
-- 0032's replace-an-unfinished-entry delete, now never one with a session (an entry is only offered once its intake is
-- in, so none should have one; this keeps it so whatever the coach does).
CREATE OR REPLACE FUNCTION "site_drop_unstarted_waitlist"(p_email text) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH gone AS (
    DELETE FROM public.checkouts c
    WHERE c.status = 'waitlist' AND lower(c.email) = lower(p_email) AND c.offered_at IS NULL AND c.stripe_session_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.intakes i WHERE i.checkout_id = c.id)
    RETURNING 1
  )
  SELECT count(*)::integer FROM gone
$$;
--> statement-breakpoint
-- 0032's capacity, with a waitlist entry paying through its offer (a session stored on it) holding a spot like a live
-- offer, even once the offer's 14 days have run out mid-payment, and so not counted as queued. Once its bank payment is
-- settling it is pending and counts as a settling payment instead (never both); once paid, its client counts; if the
-- payment fails or the session expires it is back on the waitlist, a live or expired offer again. capacityStatus
-- (src/lib/site/capacity-store.ts) counts the same way. Otherwise as 0032 made it.
CREATE OR REPLACE FUNCTION "site_capacity"() RETURNS jsonb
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
      + (SELECT count(*) FROM public.checkouts
          WHERE status = 'waitlist' AND (offered_at > now() - interval '14 days' OR stripe_session_id IS NOT NULL))
      + (SELECT count(DISTINCT lower(c.email)) FROM public.checkouts c
          WHERE c.status = 'pending' AND NOT EXISTS (SELECT 1 FROM taken t WHERE t.email = lower(c.email))) AS n,
      EXISTS (
        SELECT 1 FROM public.checkouts c
        WHERE c.status = 'waitlist' AND c.stripe_session_id IS NULL
          AND (c.offered_at IS NULL OR c.offered_at <= now() - interval '14 days')
          AND EXISTS (SELECT 1 FROM public.intakes i WHERE i.checkout_id = c.id)
      ) AS queued
  )
  SELECT jsonb_build_object('full', COALESCE((SELECT s.max_clients IS NOT NULL AND (u.queued OR u.n >= s.max_clients) FROM setting s, used u), false))
$$;
