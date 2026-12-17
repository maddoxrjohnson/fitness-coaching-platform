-- Links a paid checkout's intake to its client and gives that client their first check-in schedule from the day the
-- intake asked for. The hosted site's role (site_public, scripts/site-role.sql) calls this instead of holding UPDATE on
-- intakes and INSERT on checkin_schedules, so a leaked site password cannot re-point an intake or rewrite the schedule
-- of a client who already has one. SECURITY DEFINER runs it as the owner; it takes only the checkout id and the time,
-- and finds the client from the paid checkout itself. Called from submitIntake (the checkout was already paid) and
-- sessionPaid (the intake came first), both inside their transaction holding the checkout row lock.
--
-- Locks the checkout row, then the client row, the order those callers already take them in (checked with two
-- sessions on real Postgres against this function), so a coach saving a schedule at the same moment runs before or
-- after.
--
-- Returns true when it linked the intake or added the first schedule rule; false when there was nothing to do (the
-- checkout is not paid, has no client or no intake, the intake is linked to another client, or it was already linked
-- and the client has a schedule).
CREATE FUNCTION "site_link_intake"(p_checkout uuid, p_at timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_client uuid;
  v_intake intakes%ROWTYPE;
  v_timezone text;
  v_from text;
  v_linked boolean := false;
BEGIN
  SELECT client_id INTO v_client FROM checkouts WHERE id = p_checkout AND status = 'paid' FOR UPDATE;
  IF v_client IS NULL THEN
    RETURN false;
  END IF;
  SELECT * INTO v_intake FROM intakes WHERE checkout_id = p_checkout;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- Never re-points an intake, and never seeds one client's schedule from another client's intake.
  IF v_intake.client_id IS NOT NULL AND v_intake.client_id <> v_client THEN
    RETURN false;
  END IF;
  IF v_intake.client_id IS NULL THEN
    UPDATE intakes SET client_id = v_client WHERE id = v_intake.id AND client_id IS NULL;
    v_linked := FOUND;
  END IF;

  SELECT timezone INTO v_timezone FROM clients WHERE id = v_client FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM checkin_schedules WHERE client_id = v_client) THEN
    RETURN v_linked;
  END IF;
  -- From client-local today, that one day as the main weekly day, defaults otherwise; with the same schedule.set audit
  -- row (keys and JSON types) as setScheduleRule writes, marked as coming from the intake.
  v_from := to_char((p_at AT TIME ZONE v_timezone)::date, 'YYYY-MM-DD');
  INSERT INTO checkin_schedules (client_id, effective_from, days, main_weekday, per_day, photo_gap_minutes, deadline_hour, week_boundary)
  VALUES (v_client, v_from::date, ARRAY[v_intake.checkin_weekday]::smallint[], v_intake.checkin_weekday, 1, 180, 12, 'starts');
  INSERT INTO audit_log (action, entity, entity_id, meta)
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
-- Functions are executable by PUBLIC by default; only the roles granted it in scripts/site-role.sql may call this one.
REVOKE EXECUTE ON FUNCTION "site_link_intake"(uuid, timestamptz) FROM PUBLIC;
