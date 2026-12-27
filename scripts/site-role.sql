-- Least-privilege grants for `site_public`, the role the hosted public site (Vercel, SITE_ONLY=1) connects as instead
-- of the owner role. A leaked Vercel env then reaches only what the public routes need. It cannot read check-ins,
-- check-in messages, photo records, tracker days, plans, foods, any settings (no grant on site_settings or
-- coach_settings; the prices come only through site_pricing), the audit log, the coach's notes on applications,
-- intake answers and waiver signatures, check-in schedules, the sign-in throttle (auth_throttle, auth_totp), or any
-- client column not granted below (sheet ids, display names, notes, import state). It does see what earlier applicants
-- and payers typed (applications, checkouts), and so the names of clients who came that way. It cannot delete a paid
-- checkout (and with it an intake and signed waiver), move one off paid, or rewrite the audit log.
--
-- What uses it (checked against the code; scripts/site-role.test.ts runs each path as this role):
--   - the home page's prices and the checkout page: getPricing (src/lib/site/pricing-store.ts), through site_pricing
--     (drizzle/0026_site_pricing.sql), which returns the saved prices as the owner
--   - the checkout action: startCheckout (src/lib/billing/checkout.ts), which first runs purgeUnpaidCheckouts
--     (src/lib/billing/unpaid-checkouts.ts); both delete checkouts only through site_delete_checkout and
--     site_purge_checkouts (drizzle/0029_site_checkout_guard.sql), which never delete a paid one
--   - the intake page and action: intakeLinkState and submitIntake (src/lib/intake/submit.ts)
--   - the Stripe webhook: handleStripeEvent (src/lib/billing/events.ts), with lockEmail and makeClientFromApplication
--     (src/lib/applications/convert.ts); an expired session or a failed payment deletes its checkout through
--     site_delete_checkout too
--   - both of those, for a paid checkout's intake: site_link_intake (drizzle/0024_site_link_intake.sql), which links
--     the intake to its client and seeds the client's first check-in schedule as the owner
--   - the question page's action: insertQuestion (src/lib/questions/store.ts)
--   - the checkout page's action: whether the spots are full, through site_capacity
--     (drizzle/0033_offer_spot.sql), which returns that alone; while full, the action saves a waitlist entry
--     (joinWaitlist, src/lib/billing/waitlist.ts) unless the email is a current client's (isCountedClient)
--   - a waitlist entry's pay link (/checkout/offer, its page and Pay action): readOffer and payOffer
--     (src/lib/billing/offer.ts), through site_offer, site_lock_offer and site_start_offer (drizzle/0033_offer_spot.sql);
--     the webhook then moves the entry through site_offer_pending, site_offer_paid and site_offer_session_ended
--   - the daily cron: purgeUnpaidCheckouts (with site_release_stale_offers, drizzle/0033_offer_spot.sql), purgeOldApplications (src/lib/people/purge.ts), purgeOldQuestions
--     (src/lib/questions/store.ts) through site_purge_questions (drizzle/0031_questions.sql), and purgeWaitlist
--     (src/lib/billing/waitlist.ts) through site_purge_waitlist (drizzle/0033_offer_spot.sql); and moveRenewals
--     (src/lib/billing/move-renewal.ts), which reads the start date the coach typed and marks the renewal moved
--
-- How to run it, as the owner role, on each Neon branch (main and trial), after the schema is there (restore or
-- migrate) and after the role exists:
--   psql -v ON_ERROR_STOP=1 "$DIRECT_URL" -f scripts/site-role.sql
-- (Without a local psql, run it inside the coach-platform-db container, as scripts/psql-target.sh does.)
-- It is safe to run again: it first revokes everything the role holds on the public and drizzle schemas, then grants.
-- Run it after the migrations: it grants EXECUTE on site_link_intake, site_pricing, site_delete_checkout,
-- site_purge_checkouts, site_purge_questions, site_capacity, site_purge_waitlist, site_drop_unstarted_waitlist,
-- site_offer, site_lock_offer, site_start_offer, site_offer_pending, site_offer_paid, site_offer_session_ended and
-- site_release_stale_offers, which migrations 0024, 0026, 0029, 0031, 0032 and 0033 make.
-- The role and its password are made outside git, never here (with scripts/psql-target.sh and `\getenv pw PW`). It
-- must hold no other role: Neon gives roles made in its console `neon_superuser` (which reads and writes every
-- table), so the check below refuses such a role. A pg_restore --clean drops these grants with
-- the tables, so run this again after one.
-- The checkouts triggers in drizzle/0029_site_checkout_guard.sql, 0032_waitlist.sql and 0033_offer_spot.sql apply only to a role named
-- site_public: renaming
-- this role, or adding a second site role, needs that trigger changed too, or its guard silently stops applying.
--
-- RULE: a migration that adds a table or a column the public side reads or writes must add its grant here (and a path
-- in scripts/site-role.test.ts), or that route fails on the hosted site with "permission denied".
--
-- SELECT ... FOR UPDATE needs UPDATE (on at least one column) as well as SELECT, so some UPDATE grants below exist
-- only for a row lock. INSERT ... RETURNING needs SELECT on the returned columns. Every key is
-- a uuid with gen_random_uuid() or a text id, so no sequence USAGE is needed (the only sequence is drizzle's own).
-- A column-level INSERT grant needs plain SQL naming only those columns: drizzle's insert names every column
-- (`default` for those it does not set), and Postgres checks INSERT on each named one.
-- pg_advisory_xact_lock and hashtext (lockEmail, and joinWaitlist's two-int lock that queues joins one at a time)
-- are executable by PUBLIC, so they need no grant. Our own functions
-- are not (their migration revokes EXECUTE from PUBLIC), so each one the site calls is granted below.

BEGIN;

DO $$
DECLARE
  r pg_roles%ROWTYPE;
  held text;
BEGIN
  SELECT * INTO r FROM pg_roles WHERE rolname = 'site_public';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'role site_public does not exist: create it first (with scripts/psql-target.sh)';
  END IF;
  IF r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR r.rolreplication THEN
    RAISE EXCEPTION 'site_public must not be a superuser or have CREATEROLE, CREATEDB, BYPASSRLS or REPLICATION';
  END IF;
  SELECT string_agg(g.rolname, ', ') INTO held
  FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
  WHERE m.member = r.oid;
  IF held IS NOT NULL THEN
    RAISE EXCEPTION 'site_public holds other roles (%): make it with SQL, not the Neon console, so it holds none', held;
  END IF;
  -- An owner can alter, drop and grant its objects whatever is revoked below.
  IF EXISTS (SELECT 1 FROM pg_class WHERE relowner = r.oid)
    OR EXISTS (SELECT 1 FROM pg_proc WHERE proowner = r.oid)
    OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner = r.oid) THEN
    RAISE EXCEPTION 'site_public owns tables, functions or schemas: the owner role must own them all';
  END IF;
END
$$;

-- Start from nothing, so a rerun after a change here also takes away what is no longer listed.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM site_public;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM site_public;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM site_public;
REVOKE ALL ON SCHEMA public FROM site_public;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'drizzle') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM site_public;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA drizzle FROM site_public;
    REVOKE ALL ON SCHEMA drizzle FROM site_public;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO site_public;

-- Prices for the home page, the checkout page and the checkout action (getPricing), only through this function
-- (drizzle/0026_site_pricing.sql), which runs as the owner and returns the pricing row's value alone. No grant on
-- site_settings at all: it also holds coach-only keys (the WhatsApp import settings, the inbox status and lock, when
-- the pipeline was last seen). Saving prices is coach-only. The REVOKE repeats the migration's: a
-- pg_restore --no-privileges brings the function back executable by PUBLIC, and rerunning this file must close that.
REVOKE EXECUTE ON FUNCTION site_pricing() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_pricing() TO site_public;

-- No INSERT: the apply form is gone (the pay-first intake removed it), so no new applications come from the site; the
-- rows already there stay for old records. SELECT, without the coach's note: the webhook finds an open application by
-- email and makes the client from it, the purge finds old ones. UPDATE: the webhook marks one converted with its client
-- (makeClientFromApplication); both also lock rows FOR UPDATE. DELETE: the 12-month purge.
GRANT DELETE ON applications TO site_public;
GRANT SELECT (id, name, email, phone, timezone, status, client_id, created_at) ON applications TO site_public;
GRANT UPDATE (status, client_id) ON applications TO site_public;

-- INSERT: startCheckout, only what the visitor typed, the plan and price, and its intake link's token hash, so a new
-- checkout always starts open, with no client, paid time or Stripe ids; and joinWaitlist, the same with the status
-- 'waitlist', its waitlist time and intake_needed. SELECT: the intake page finds the checkout by that hash; every
-- column but the offer's (offer_token_hash, offered_at), which only the coach reads. UPDATE: the session id, then
-- status, client and Stripe ids when paid, and whether the payer is asked for the intake (intake_needed); the webhook
-- and the intake submit also lock the row FOR UPDATE. Not the token hash: only the coach makes a new intake link. A
-- trigger (checkouts_site_guard, drizzle/0029_site_checkout_guard.sql, 0032_waitlist.sql and 0033_offer_spot.sql)
-- stops this role moving a paid checkout off paid or changing a client or paid time once set, inserting anything but
-- an open checkout or a waitlist entry (dated by the database), or changing anything on a row that is or was a waitlist
-- entry but intake_needed or renewal_moved_at: those moves go through the offer functions below. SELECT includes session_started_at, when a
-- waitlist entry's offer session was made, which the webhook times its events from (awaitCheckout), and starts_on, which
-- only the coach sets. UPDATE includes renewal_moved_at, which the daily cron sets once Stripe's next charge follows it.
GRANT SELECT (id, name, email, phone, timezone, plan, months, amount_cents, currency, stripe_session_id, stripe_customer_id, stripe_subscription_id, status, client_id, created_at, paid_at, intake_token_hash, intake_token_at, intake_needed, waitlisted_at, session_started_at, starts_on, renewal_moved_at) ON checkouts TO site_public;
GRANT INSERT (name, email, phone, timezone, plan, months, amount_cents, currency, intake_token_hash, status, waitlisted_at, intake_needed) ON checkouts TO site_public;
GRANT UPDATE (stripe_session_id, status, client_id, paid_at, stripe_customer_id, stripe_subscription_id, intake_needed, renewal_moved_at) ON checkouts TO site_public;

-- No DELETE on checkouts: deleting one deletes its intake and signed waiver with it, so it deletes only through these
-- two functions (drizzle/0029_site_checkout_guard.sql), which run as the owner and delete open or pending checkouts
-- only, never a paid one. site_delete_checkout: a failed session, an expired or failed payment. site_purge_checkouts:
-- the unpaid-checkout purge, only open ones over 48 hours old and pending ones over 30 days old whatever cut-offs it
-- is given (drizzle/0036_purge_clamp.sql). The REVOKEs repeat 0029's, as for site_pricing above.
REVOKE EXECUTE ON FUNCTION site_delete_checkout(uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_delete_checkout(uuid, text[]) TO site_public;
REVOKE EXECUTE ON FUNCTION site_purge_checkouts(timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_purge_checkouts(timestamptz, timestamptz) TO site_public;

-- Waitlist entries are deleted only through this function (drizzle/0033_offer_spot.sql), which runs as the owner and
-- deletes only waitlist entries the privacy policy says are due (no intake after 24 hours, or 12 months on the
-- waitlist), whatever cut-offs it is given. The REVOKE repeats the migration's, as for site_pricing above.
REVOKE EXECUTE ON FUNCTION site_purge_waitlist(timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_purge_waitlist(timestamptz, timestamptz) TO site_public;
-- A second join under the same email drops the earlier unfinished entry (joinWaitlist), only through this function
-- (drizzle/0033_offer_spot.sql), which deletes only waitlist entries under that email with no intake and no offer.
REVOKE EXECUTE ON FUNCTION site_drop_unstarted_waitlist(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_drop_unstarted_waitlist(text) TO site_public;

-- A waitlist entry's pay link ("Offer a spot", drizzle/0033_offer_spot.sql), only through these functions, which run as
-- the owner and each check the entry's state themselves: site_offer, the page's view of a link (first name, plan,
-- months, live, paid; nothing for an unknown link), so this role never reads the offer columns; site_lock_offer and
-- site_start_offer, the Pay button (lock the entry, then store its new session and today's price on a live offer);
-- site_offer_pending, site_offer_paid and site_offer_session_ended, the webhook's moves of an entry paying through its
-- offer (only for the session stored on it; paid only to a client with its email; back to the waitlist, never deleted,
-- when the session expires or the payment fails). The REVOKEs repeat the migration's, as for site_pricing above.
REVOKE EXECUTE ON FUNCTION site_offer(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_offer(text) TO site_public;
REVOKE EXECUTE ON FUNCTION site_lock_offer(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_lock_offer(text) TO site_public;
REVOKE EXECUTE ON FUNCTION site_start_offer(uuid, text, text, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_start_offer(uuid, text, text, text, integer, text) TO site_public;
REVOKE EXECUTE ON FUNCTION site_offer_pending(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_offer_pending(uuid, text) TO site_public;
REVOKE EXECUTE ON FUNCTION site_offer_paid(uuid, text, uuid, timestamptz, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_offer_paid(uuid, text, uuid, timestamptz, text, text, boolean) TO site_public;
REVOKE EXECUTE ON FUNCTION site_offer_session_ended(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_offer_session_ended(uuid, text) TO site_public;
-- The unpaid-checkout purge's step for those entries (purgeUnpaidCheckouts): one whose offer session or bank payment
-- result never came goes back on the waitlist, never deleted, and only once the time limits (clamped there) are past.
REVOKE EXECUTE ON FUNCTION site_release_stale_offers(timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_release_stale_offers(timestamptz, timestamptz) TO site_public;

-- Whether the coach's spots are full, only through this function (drizzle/0033_offer_spot.sql), which runs as the owner
-- and returns {"full": true|false} alone: the max (in site_settings, no grant here) and the waitlist's offers stay
-- unreadable. The REVOKE repeats the migration's, as for site_pricing above.
REVOKE EXECUTE ON FUNCTION site_capacity() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_capacity() TO site_public;

-- Only the columns the webhook, the purge and the intake read or write; display names, sheets, notes and import state stay
-- unreadable.
-- SELECT: match by email or Stripe customer, the stage, zone and billing fields, and the id INSERT ... RETURNING gives
-- back. INSERT: a new client at Paid, only the name, contact details, zone and stage (sessionPaid and
-- makeClientFromApplication insert with plain SQL for this). UPDATE: stage, paid-through, lapsed flag, first Stripe
-- customer, and the row lock FOR UPDATE in sessionPaid and lockClientFor.
GRANT SELECT (id, email, status, timezone, paid_through, billing_lapsed, stripe_customer_id, created_at) ON clients TO site_public;
GRANT INSERT (display_name, email, phone, timezone, status) ON clients TO site_public;
GRANT UPDATE (status, paid_through, billing_lapsed, stripe_customer_id, updated_at) ON clients TO site_public;

-- Payments are recorded once and never changed by the public side (ON CONFLICT DO NOTHING needs no UPDATE). SELECT:
-- the client a subscription belongs to, the current subscription, a deleted person's payments, RETURNING id.
GRANT SELECT, INSERT ON payments TO site_public;

-- SELECT and INSERT: each subscription event. UPDATE: the columns the upsert (ON CONFLICT DO UPDATE) sets, which also
-- covers the row lock FOR UPDATE in applySubscription.
GRANT SELECT, INSERT ON subscriptions TO site_public;
GRANT UPDATE (status, ends_on, event_at, updated_at) ON subscriptions TO site_public;

-- INSERT: each event id once, and once per lost checkout's session (`checkout.lost:<session id>`, so its audit row is
-- written once, src/lib/billing/events.ts), and once per kind of site failure in six hours
-- (`site.failed:<kind>:<time>`, src/lib/log/site-failure.ts). SELECT: its RETURNING id, which tells a repeat delivery apart.
GRANT SELECT, INSERT ON stripe_events TO site_public;

-- Intakes are written, and their answers and waiver signature are never readable here. INSERT: the intake submit, only
-- the columns it names (submitIntake inserts with plain SQL for this), so not a client link (client_id) or a read mark
-- (seen_at). SELECT: the page's checks (already sent; a returning client has one on file). No UPDATE: the intake is
-- linked to its client by site_link_intake below.
GRANT INSERT (checkout_id, form_version, answers, checkin_weekday, waiver_version, waiver_sha256, signed_name, signed_at, submitted_at) ON intakes TO site_public;
GRANT SELECT (id, checkout_id, client_id) ON intakes TO site_public;

-- A paid checkout's intake is linked to the checkout's client, and that client's first check-in schedule is added from
-- the day the intake asked for, only through this function (drizzle/0024_site_link_intake.sql), which runs as the owner.
-- It takes the checkout id and a time (the date the first rule takes effect from) and finds the client from the paid
-- checkout, never re-points a linked intake and never changes a schedule a client already has. No grant on
-- checkin_schedules at all. The REVOKE repeats the migration's: a pg_restore --no-privileges
-- brings the function back executable by PUBLIC, and rerunning this file must close that.
REVOKE EXECUTE ON FUNCTION site_link_intake(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_link_intake(uuid, timestamptz) TO site_public;

-- Audit rows are written, never read, by the public side.
GRANT INSERT ON audit_log TO site_public;

-- Questions from /ask are written, never read back: INSERT of what the visitor typed only, the question and, for a free
-- call, when they are free (call_times, drizzle/0037_call_times.sql); insertQuestion inserts with plain SQL naming these
-- columns, and without RETURNING, which would need SELECT. So not the answered mark or the arrival time. No SELECT,
-- UPDATE or DELETE: only the coach reads and answers them. The 12-month purge deletes only through this function
-- (drizzle/0031_questions.sql), which runs as the owner and deletes only questions over 12 months old, whatever cut-off
-- it is given. The REVOKE repeats the migration's, as for site_pricing above.
GRANT INSERT (name, email, body, call_times) ON questions TO site_public;
REVOKE EXECUTE ON FUNCTION site_purge_questions(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_purge_questions(timestamptz) TO site_public;

-- A stuck query or a transaction left open (a function killed mid-request) must not hold row or advisory locks long.
-- No idle_session_timeout: behind Neon's pooler it would close the pooler's own spare connections.
ALTER ROLE site_public SET statement_timeout = '15s';
ALTER ROLE site_public SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE site_public SET lock_timeout = '10s';

-- The revokes above take away only what site_public holds itself. CREATE on public can also come through PUBLIC (the
-- default before Postgres 15, or an ACL a restore brings back), and a role that can create there could put a table or
-- function ahead of ours; the database's owner can alter it (and, from Postgres 15, owns public through
-- pg_database_owner); CREATE on the database makes new schemas. All three are checked here, ownership first, and the
-- whole file rolls back if any holds. TEMP on the database stays with PUBLIC, as Postgres gives it: a temporary table
-- lives only in its own session, and the definer functions put pg_temp last in their search_path.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba WHERE d.datname = current_database() AND r.rolname = 'site_public') THEN
    RAISE EXCEPTION 'site_public owns this database: give it to the owner role';
  END IF;
  IF has_database_privilege('site_public', current_database(), 'CREATE') THEN
    RAISE EXCEPTION 'site_public may create schemas in this database: run REVOKE CREATE ON DATABASE as the owner first';
  END IF;
  IF has_schema_privilege('site_public', 'public', 'CREATE') THEN
    RAISE EXCEPTION 'site_public can create in schema public (through PUBLIC?): run REVOKE CREATE ON SCHEMA public FROM PUBLIC as the owner first';
  END IF;
END
$$;

COMMIT;
