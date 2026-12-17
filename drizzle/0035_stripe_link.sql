-- Linking a client to their Stripe history (src/lib/billing/link.ts): payments it records are marked 'linked', so the
-- "new payments" notice, which counts 'checkout' only, stays quiet. months is how long an upfront or one-off payment
-- covers, for the Billing panel's price. Both roles already hold table-level grants on payments, so no grant changes.
ALTER TABLE "payments" DROP CONSTRAINT "payments_source_ck";--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "months" smallint;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_months_ck" CHECK ("payments"."months" is null or "payments"."months" between 1 and 48);--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_source_ck" CHECK ("payments"."source" in ('checkout', 'renewal', 'linked'));
