-- Least-privilege grants for `coach_app`, the role the hosted coach dashboard (the coach Vercel project, COACH_ONLY=1,
-- coach.777training.com) connects as instead of the owner role. The coach reads and writes every table, so it gets
-- plain DML on all of them (but for the audit log and the sheet backups, which it only appends to and reads); what a
-- leaked coach env cannot do is change the schema or rewrite the audit log. It cannot create, alter or drop
-- anything (no CREATE on any schema, owns nothing), TRUNCATE a table, add triggers or foreign keys to one (no TRIGGER or
-- REFERENCES), touch the drizzle schema (migrations run as the owner, never as this role), or make, alter or take on a
-- role (it holds none, and the check below refuses one that does).
--
-- What uses it (checked against the code; scripts/coach-role.test.ts runs a few of these paths as this
-- role): every dashboard page and action, the sign-in (the throttle and TOTP replay guard, auth_throttle and auth_totp),
-- and the coach crons. The code uses only DML, row locks (FOR UPDATE, SKIP LOCKED), pg_advisory_xact_lock with hashtext
-- (lockEmail, src/lib/applications/convert.ts) and gen_random_uuid, all executable by PUBLIC, plus our two SECURITY
-- DEFINER functions granted below. No TRUNCATE, DDL, LOCK TABLE, setval, COPY or temporary tables. The public site's
-- checkout delete functions (drizzle/0029_site_checkout_guard.sql) are not granted: the coach deletes checkouts
-- directly, and that migration's trigger, which stops the site's role changing a paid checkout, does not apply here.
--
-- How to run it, as the owner role (the one that runs the migrations), on each Neon branch (main and trial), after the
-- schema is there (restore or migrate) and after the role exists:
--   psql -v ON_ERROR_STOP=1 "$DIRECT_URL" -f scripts/coach-role.sql
-- (Without a local psql, run it inside the coach-platform-db container, as scripts/psql-target.sh does.)
-- It is safe to run again: it first revokes everything the role holds on the public and drizzle schemas, and the
-- default privileges below, then grants. Run it after the migrations: it grants EXECUTE on site_link_intake,
-- site_pricing, site_purge_questions, site_capacity and site_purge_waitlist, which migrations 0024, 0026, 0031 and
-- 0032 make.
-- The role and its password are made outside git with SQL, never here and never in the Neon console: Neon gives roles
-- made in its console `neon_superuser` (which can make roles and reads and writes everything), so the check below
-- refuses a role that holds any other role. A restore with --clean (copy-db-to-neon.sh --force) drops these grants with
-- the tables, so run this again after one.
--
-- New tables need no change here: the default privileges below give coach_app the same DML on every table (and
-- sequence) the owner makes later, so a migration that adds a table works for the coach app without a rerun. That holds
-- only for objects made by the role that ran this file, so migrations must run as that same owner. New functions are
-- not covered: a migration that adds a SECURITY DEFINER function revokes EXECUTE from PUBLIC (as 0024, 0026 and 0029 do), so
-- one the coach app calls needs its two lines below and a rerun of this file.

BEGIN;

DO $$
DECLARE
  r pg_roles%ROWTYPE;
  held text;
BEGIN
  SELECT * INTO r FROM pg_roles WHERE rolname = 'coach_app';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'role coach_app does not exist: create it first (with scripts/psql-target.sh)';
  END IF;
  IF r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR r.rolreplication THEN
    RAISE EXCEPTION 'coach_app must not be a superuser or have CREATEROLE, CREATEDB, BYPASSRLS or REPLICATION';
  END IF;
  SELECT string_agg(g.rolname, ', ') INTO held
  FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
  WHERE m.member = r.oid;
  IF held IS NOT NULL THEN
    RAISE EXCEPTION 'coach_app holds other roles (%): make it with SQL, not the Neon console, so it holds none', held;
  END IF;
  -- An owner can alter, drop and grant its objects whatever is revoked below.
  IF EXISTS (SELECT 1 FROM pg_class WHERE relowner = r.oid)
    OR EXISTS (SELECT 1 FROM pg_proc WHERE proowner = r.oid)
    OR EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner = r.oid) THEN
    RAISE EXCEPTION 'coach_app owns tables, functions or schemas: the owner role must own them all';
  END IF;
END
$$;

-- Start from nothing, so a rerun after a change here also takes away what is no longer listed.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM coach_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM coach_app;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM coach_app;
REVOKE ALL ON SCHEMA public FROM coach_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM coach_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM coach_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM coach_app;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'drizzle') THEN
    REVOKE ALL ON ALL TABLES IN SCHEMA drizzle FROM coach_app;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA drizzle FROM coach_app;
    REVOKE ALL ON SCHEMA drizzle FROM coach_app;
  END IF;
END
$$;

-- USAGE only: no CREATE, so no DDL.
GRANT USAGE ON SCHEMA public TO coach_app;

-- Every table, rows only: not TRUNCATE, REFERENCES or TRIGGER. SELECT ... FOR UPDATE needs UPDATE, which this has.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO coach_app;

-- The audit log is appended to and read, never changed: nothing in the code updates or deletes an audit row (a client
-- delete adds a person.delete row and leaves the earlier ones), so a leaked coach env cannot rewrite or erase it.
REVOKE UPDATE, DELETE ON audit_log FROM coach_app;

-- The same for the sheet backups the conversion saves (drizzle/0034_sheet_backups.sql): written once before the
-- conversion, then only read. Deleting the client removes them through the foreign key's cascade, which runs as the
-- table's owner, so the coach role needs no DELETE for that. Migration 0034 revokes the same itself on a branch where
-- the role already exists; skipped here on a branch not yet migrated to 0034.
DO $$
BEGIN
  IF to_regclass('public.sheet_backups') IS NOT NULL THEN
    REVOKE UPDATE, DELETE ON sheet_backups FROM coach_app;
  END IF;
END
$$;

-- Every key today is a uuid with gen_random_uuid() or a text id, so public has no sequence (drizzle's own is in the
-- drizzle schema). This covers a serial column a later table might add. No UPDATE: nothing calls setval.
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO coach_app;

-- The same for what the owner (the role running this file, which runs the migrations) makes later.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO coach_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO coach_app;

-- The prices (getPricing, src/lib/site/pricing-store.ts, which savePricing also reads), through the function the
-- public site uses (drizzle/0026_site_pricing.sql). The REVOKE repeats the migration's: a restore with --no-privileges
-- (copy-db-to-neon.sh) brings the function back executable by PUBLIC, and rerunning this file must close that.
REVOKE EXECUTE ON FUNCTION site_pricing() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_pricing() TO coach_app;

-- Links a paid checkout's intake to its client and seeds the first check-in schedule (drizzle/0024_site_link_intake.sql).
-- Today only the public side calls it (the webhook and the intake submit), but it is the coach's own data, so the
-- coach role may too. The REVOKE repeats the migration's, as above.
REVOKE EXECUTE ON FUNCTION site_link_intake(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_link_intake(uuid, timestamptz) TO coach_app;

-- The 12-month question purge (drizzle/0031_questions.sql), which the Questions page runs as it loads
-- (purgeOnQuestionsLoad, src/lib/questions/store.ts) through the same function as the public site's cron. The REVOKE
-- repeats the migration's, as above.
REVOKE EXECUTE ON FUNCTION site_purge_questions(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_purge_questions(timestamptz) TO coach_app;

-- The waitlist on the Questions page: whether the site shows full (site_capacity) and the waitlist purge as the page
-- loads (site_purge_waitlist), both from drizzle/0032_waitlist.sql, through the same functions as the public site. The
-- REVOKEs repeat the migration's, as above.
REVOKE EXECUTE ON FUNCTION site_capacity() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_capacity() TO coach_app;
REVOKE EXECUTE ON FUNCTION site_purge_waitlist(timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION site_purge_waitlist(timestamptz, timestamptz) TO coach_app;

-- A stuck query or a transaction left open (a function killed mid-request) must not hold row or advisory locks long.
-- statement_timeout is longer than site_public's: a check-in import writes a whole zip's rows in one transaction, and
-- a client delete walks every table. idle_in_transaction_session_timeout counts only the gaps between statements: no
-- coach transaction waits on anything but the database while open (Google, Blob, photo work and file removal all run
-- before or after the commit; the only transaction that calls out, to Stripe, is the webhook's, which the coach project
-- does not serve), so 60s is far above a normal gap.
-- No idle_session_timeout: behind Neon's pooler it would close the pooler's own spare connections.
ALTER ROLE coach_app SET statement_timeout = '60s';
ALTER ROLE coach_app SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE coach_app SET lock_timeout = '15s';

-- The revokes above take away only what coach_app holds itself. CREATE on public can also come through PUBLIC (the
-- default before Postgres 15, or an ACL a restore brings back); the database's owner can alter it (and, from Postgres
-- 15, owns public through pg_database_owner); CREATE on the database makes new schemas. All three are checked here,
-- ownership first, and the whole file rolls back if any holds. TEMP on the database stays with PUBLIC, as Postgres
-- gives it: a temporary table lives only in its own session and reaches no data.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba WHERE d.datname = current_database() AND r.rolname = 'coach_app') THEN
    RAISE EXCEPTION 'coach_app owns this database: give it to the owner role';
  END IF;
  IF has_database_privilege('coach_app', current_database(), 'CREATE') THEN
    RAISE EXCEPTION 'coach_app may create schemas in this database: run REVOKE CREATE ON DATABASE as the owner first';
  END IF;
  IF has_schema_privilege('coach_app', 'public', 'CREATE') THEN
    RAISE EXCEPTION 'coach_app can create in schema public (through PUBLIC?): run REVOKE CREATE ON SCHEMA public FROM PUBLIC as the owner first';
  END IF;
END
$$;

COMMIT;
