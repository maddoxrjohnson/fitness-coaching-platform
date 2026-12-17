CREATE TABLE "checkin_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"days" smallint[] NOT NULL,
	"main_weekday" smallint NOT NULL,
	"per_day" smallint DEFAULT 1 NOT NULL,
	"photo_gap_minutes" integer DEFAULT 180 NOT NULL,
	"deadline_hour" smallint DEFAULT 12 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "export_covered_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "checkin_schedules" ADD CONSTRAINT "checkin_schedules_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "checkin_schedules_client_from_uq" ON "checkin_schedules" USING btree ("client_id","effective_from");--> statement-breakpoint
ALTER TABLE "checkin_schedules" ADD CONSTRAINT "checkin_schedules_per_day_ck" CHECK ("checkin_schedules"."per_day" between 1 and 6);--> statement-breakpoint
ALTER TABLE "checkin_schedules" ADD CONSTRAINT "checkin_schedules_deadline_hour_ck" CHECK ("checkin_schedules"."deadline_hour" between 0 and 23);--> statement-breakpoint
ALTER TABLE "checkin_schedules" ADD CONSTRAINT "checkin_schedules_photo_gap_ck" CHECK ("checkin_schedules"."photo_gap_minutes" between 15 and 720);--> statement-breakpoint
ALTER TABLE "checkin_schedules" ADD CONSTRAINT "checkin_schedules_days_nonempty_ck" CHECK (cardinality("checkin_schedules"."days") > 0);--> statement-breakpoint
ALTER TABLE "checkin_schedules" ADD CONSTRAINT "checkin_schedules_days_range_ck" CHECK ("checkin_schedules"."days" <@ ARRAY[0, 1, 2, 3, 4, 5, 6]::smallint[]);--> statement-breakpoint
ALTER TABLE "checkin_schedules" ADD CONSTRAINT "checkin_schedules_main_in_days_ck" CHECK ("checkin_schedules"."main_weekday" = ANY("checkin_schedules"."days"));--> statement-breakpoint
-- Each existing client keeps their one weekday as a once-a-week schedule from whichever is earlier of their start
-- and creation dates (creation alone when no start date is set), so nothing they sent before is left unscheduled.
INSERT INTO "checkin_schedules" ("client_id", "effective_from", "days", "main_weekday")
SELECT "id", least(coalesce("start_date", "created_at"::date), "created_at"::date), ARRAY["checkin_weekday"]::smallint[], "checkin_weekday" FROM "clients";--> statement-breakpoint
ALTER TABLE "clients" DROP COLUMN "checkin_weekday";
