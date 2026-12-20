-- 0033's unpaid-checkout purge, with its cut-offs clamped to at most now() less 48 hours and now() less 30 days
-- (OPEN_CHECKOUT_TTL_MS and PENDING_CHECKOUT_TTL_MS, src/lib/billing/checkout.ts), as site_release_stale_offers and
-- site_purge_waitlist clamp theirs, so a wrong clock or a bad argument cannot delete live checkouts and the intakes
-- sent with them. It does not stop a leaked site password: site_delete_checkout, which the webhook needs, still
-- deletes any unpaid one by id. Otherwise as 0033 made it. CREATE OR REPLACE keeps its owner and grants.
CREATE OR REPLACE FUNCTION "site_purge_checkouts"(p_open_before timestamptz, p_pending_before timestamptz) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH gone AS (
    DELETE FROM public.checkouts
    WHERE ((status = 'open' AND created_at < LEAST(p_open_before, now() - interval '48 hours'))
        OR (status = 'pending' AND created_at < LEAST(p_pending_before, now() - interval '30 days')))
      AND waitlisted_at IS NULL
    RETURNING 1
  )
  SELECT count(*)::integer FROM gone
$$;
