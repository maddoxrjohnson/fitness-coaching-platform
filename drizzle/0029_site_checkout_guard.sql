-- Deletes one unpaid checkout, for the hosted site's role (site_public, scripts/site-role.sql), which holds no DELETE
-- on checkouts. Deleting a checkout deletes its intake and waiver signature with it (intakes.checkout_id cascades), so
-- a leaked site password must not be able to delete a paid one. SECURITY DEFINER runs it as the owner; it deletes the
-- row only when its status is in p_statuses and is open or pending, whatever is asked, and returns whether it did.
-- Called from startCheckout (src/lib/billing/checkout.ts) when Stripe fails, and from sessionExpired and
-- sessionPaymentFailed (src/lib/billing/events.ts).
CREATE FUNCTION "site_delete_checkout"(p_checkout uuid, p_statuses text[]) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH gone AS (
    DELETE FROM public.checkouts
    WHERE id = p_checkout AND status = ANY (p_statuses) AND status IN ('open', 'pending')
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM gone)
$$;
--> statement-breakpoint
-- Functions are executable by PUBLIC by default; only the roles granted it in scripts/site-role.sql may call this one.
REVOKE EXECUTE ON FUNCTION "site_delete_checkout"(uuid, text[]) FROM PUBLIC;
--> statement-breakpoint
-- The unpaid-checkout purge, for the same role and for the same reason: open checkouts made before p_open_before and
-- pending ones made before p_pending_before, never a paid one. The cut-offs come from the caller (purgeUnpaidCheckouts,
-- src/lib/billing/checkout.ts, which keeps the time limits). Returns how many it deleted.
CREATE FUNCTION "site_purge_checkouts"(p_open_before timestamptz, p_pending_before timestamptz) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  WITH gone AS (
    DELETE FROM public.checkouts
    WHERE (status = 'open' AND created_at < p_open_before) OR (status = 'pending' AND created_at < p_pending_before)
    RETURNING 1
  )
  SELECT count(*)::integer FROM gone
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "site_purge_checkouts"(timestamptz, timestamptz) FROM PUBLIC;
--> statement-breakpoint
-- site_public holds UPDATE on a checkout's status, client and paid time (the webhook marks one paid), so without this
-- it could move a paid checkout back to open and then delete it. For that role only, a paid checkout stays paid, and a
-- client or paid time once set is never changed. Not SECURITY DEFINER, so current_user is the role running the
-- update: the definer functions, foreign key actions (clients' delete sets client_id to null) and the coach role
-- (coach_app) are not checked.
CREATE FUNCTION "checkouts_site_guard"() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF current_user = 'site_public' AND (
    (OLD.status = 'paid' AND NEW.status IS DISTINCT FROM 'paid')
    OR (OLD.client_id IS NOT NULL AND NEW.client_id IS DISTINCT FROM OLD.client_id)
    OR (OLD.paid_at IS NOT NULL AND NEW.paid_at IS DISTINCT FROM OLD.paid_at)
  ) THEN
    RAISE EXCEPTION 'site_public may not change a paid checkout''s status, client or paid time' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "checkouts_site_guard" BEFORE UPDATE ON "checkouts" FOR EACH ROW EXECUTE FUNCTION "checkouts_site_guard"();
--> statement-breakpoint
-- The two earlier definer functions, unchanged but for a search_path that holds no schema anyone else could create
-- objects in, with every table named with its schema. CREATE OR REPLACE keeps their owner and grants.
CREATE OR REPLACE FUNCTION "site_link_intake"(p_checkout uuid, p_at timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_client uuid;
  v_intake public.intakes%ROWTYPE;
  v_timezone text;
  v_from text;
  v_linked boolean := false;
BEGIN
  SELECT client_id INTO v_client FROM public.checkouts WHERE id = p_checkout AND status = 'paid' FOR UPDATE;
  IF v_client IS NULL THEN
    RETURN false;
  END IF;
  SELECT * INTO v_intake FROM public.intakes WHERE checkout_id = p_checkout;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- Never re-points an intake, and never seeds one client's schedule from another client's intake.
  IF v_intake.client_id IS NOT NULL AND v_intake.client_id <> v_client THEN
    RETURN false;
  END IF;
  IF v_intake.client_id IS NULL THEN
    UPDATE public.intakes SET client_id = v_client WHERE id = v_intake.id AND client_id IS NULL;
    v_linked := FOUND;
  END IF;

  SELECT timezone INTO v_timezone FROM public.clients WHERE id = v_client FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.checkin_schedules WHERE client_id = v_client) THEN
    RETURN v_linked;
  END IF;
  -- From client-local today, that one day as the main weekly day, defaults otherwise; with the same schedule.set audit
  -- row (keys and JSON types) as setScheduleRule writes, marked as coming from the intake.
  v_from := to_char((p_at AT TIME ZONE v_timezone)::date, 'YYYY-MM-DD');
  INSERT INTO public.checkin_schedules (client_id, effective_from, days, main_weekday, per_day, photo_gap_minutes, deadline_hour, week_boundary)
  VALUES (v_client, v_from::date, ARRAY[v_intake.checkin_weekday]::smallint[], v_intake.checkin_weekday, 1, 180, 12, 'starts');
  INSERT INTO public.audit_log (action, entity, entity_id, meta)
  VALUES ('schedule.set', 'client', v_client, jsonb_build_object(
    'effectiveFrom', v_from,
    'before', null,
    'after', jsonb_build_object(
      'effectiveFrom', v_from,
      'days', jsonb_build_array(v_intake.checkin_weekday),
      'mainWeekday', v_intake.checkin_weekday,
      'perDay', 1,
      'photoGapMinutes', 180,
      'deadlineHour', 12,
      'weekBoundary', 'starts'
    ),
    'source', 'intake'
  ));
  RETURN true;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "site_pricing"() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT value FROM public.site_settings WHERE key = 'pricing' $$;
