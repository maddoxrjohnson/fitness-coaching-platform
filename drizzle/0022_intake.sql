CREATE TABLE "intakes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"checkout_id" uuid NOT NULL,
	"client_id" uuid,
	"form_version" smallint NOT NULL,
	"answers" jsonb NOT NULL,
	"checkin_weekday" smallint NOT NULL,
	"waiver_version" smallint NOT NULL,
	"waiver_sha256" text NOT NULL,
	"signed_name" text NOT NULL,
	"signed_at" timestamp with time zone NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_at" timestamp with time zone,
	CONSTRAINT "intakes_checkin_weekday_ck" CHECK ("intakes"."checkin_weekday" between 0 and 6)
);
--> statement-breakpoint
ALTER TABLE "checkouts" ADD COLUMN "intake_token_hash" text;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_checkout_id_checkouts_id_fk" FOREIGN KEY ("checkout_id") REFERENCES "public"."checkouts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "intakes_checkout_id_uq" ON "intakes" USING btree ("checkout_id");--> statement-breakpoint
CREATE INDEX "intakes_client_idx" ON "intakes" USING btree ("client_id");--> statement-breakpoint
CREATE UNIQUE INDEX "checkouts_intake_token_hash_uq" ON "checkouts" USING btree ("intake_token_hash");