CREATE TABLE "checkins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"week" integer NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"avg_weight_lb" double precision,
	"reviewed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "schedule_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"original_date" date NOT NULL,
	"new_date" date NOT NULL,
	"deadline_hour" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "checkins" ADD CONSTRAINT "checkins_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_exceptions" ADD CONSTRAINT "schedule_exceptions_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "checkins_client_idx" ON "checkins" USING btree ("client_id","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "schedule_exceptions_client_original_uq" ON "schedule_exceptions" USING btree ("client_id","original_date");