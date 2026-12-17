CREATE TABLE "client_weeks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"week" integer NOT NULL,
	"phase" text,
	"notes" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_weeks_week_ck" CHECK ("client_weeks"."week" >= 1)
);
--> statement-breakpoint
CREATE TABLE "imported_plan_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"from_week" integer NOT NULL,
	"position" integer NOT NULL,
	"high_cals" double precision,
	"high_days" integer,
	"low_cals" double precision,
	"low_days" integer,
	"refeed_cals" double precision,
	"refeed_days" integer,
	"steps" double precision,
	"cardio_sessions" integer,
	"min_per_session" double precision,
	"what_changed" text,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "imported_plan_log_from_week_ck" CHECK ("imported_plan_log"."from_week" between 1 and 52)
);
--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "show_date" date;--> statement-breakpoint
ALTER TABLE "client_weeks" ADD CONSTRAINT "client_weeks_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imported_plan_log" ADD CONSTRAINT "imported_plan_log_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "client_weeks_client_week_uq" ON "client_weeks" USING btree ("client_id","week");--> statement-breakpoint
CREATE INDEX "imported_plan_log_client_idx" ON "imported_plan_log" USING btree ("client_id","from_week");--> statement-breakpoint
CREATE UNIQUE INDEX "imported_plan_log_client_position_uq" ON "imported_plan_log" USING btree ("client_id","position");