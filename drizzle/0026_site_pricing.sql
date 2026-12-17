-- The saved prices, for the hosted site's role (site_public, scripts/site-role.sql). It reads prices only through this
-- function and holds no grant on site_settings, so a leaked site password cannot read the coach's other settings there
-- (the WhatsApp import names, the inbox status and lock, when the pipeline was last seen). SECURITY DEFINER runs it as
-- the owner; it takes nothing and returns only the pricing row's value, or null when none is saved. Called from
-- getPricing (src/lib/site/pricing-store.ts).
CREATE FUNCTION "site_pricing"() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT value FROM site_settings WHERE key = 'pricing' $$;
--> statement-breakpoint
-- Functions are executable by PUBLIC by default; only the roles granted it in scripts/site-role.sql may call this one.
REVOKE EXECUTE ON FUNCTION "site_pricing"() FROM PUBLIC;
