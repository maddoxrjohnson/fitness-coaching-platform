CREATE TABLE "tracker_days" (
	"client_id" uuid NOT NULL,
	"date" date NOT NULL,
	"week" smallint NOT NULL,
	"weight_lb" double precision,
	"steps" double precision,
	"cardio_min" double precision,
	CONSTRAINT "tracker_days_client_id_date_pk" PRIMARY KEY("client_id","date"),
	CONSTRAINT "tracker_days_week_ck" CHECK ("tracker_days"."week" between 1 and 52)
);
--> statement-breakpoint
ALTER TABLE "checkin_schedules" ADD COLUMN "week_boundary" text DEFAULT 'starts' NOT NULL;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "tracker_read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "tracker_ignored_cells" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "tracker_days" ADD CONSTRAINT "tracker_days_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin_schedules" ADD CONSTRAINT "checkin_schedules_week_boundary_ck" CHECK ("checkin_schedules"."week_boundary" in ('starts', 'ends'));