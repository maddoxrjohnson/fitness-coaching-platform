ALTER TABLE "clients" ADD COLUMN "coaching_ended_on" date;--> statement-breakpoint
-- Clients already lapsed or archived count as ending on their last change, in their own zone (none of the real
-- clients are).
UPDATE "clients" SET "coaching_ended_on" = ("updated_at" AT TIME ZONE "timezone")::date WHERE "status" IN ('lapsed', 'archived');
