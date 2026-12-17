CREATE TABLE "checkouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text NOT NULL,
	"timezone" text NOT NULL,
	"plan" text NOT NULL,
	"months" smallint NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"stripe_session_id" text,
	"stripe_customer_id" text,
	"stripe_subscription_id" text,
	"status" text DEFAULT 'open' NOT NULL,
	"client_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_at" timestamp with time zone,
	CONSTRAINT "checkouts_plan_ck" CHECK ("checkouts"."plan" in ('monthly', 'upfront')),
	CONSTRAINT "checkouts_status_ck" CHECK ("checkouts"."status" in ('open', 'paid')),
	CONSTRAINT "checkouts_months_ck" CHECK ("checkouts"."months" between 1 and 48 and ("checkouts"."plan" = 'upfront' or "checkouts"."months" = 1)),
	CONSTRAINT "checkouts_amount_ck" CHECK ("checkouts"."amount_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"stripe_object_id" text NOT NULL,
	"kind" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"stripe_subscription_id" text,
	"paid_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_through" date NOT NULL,
	CONSTRAINT "payments_kind_ck" CHECK ("payments"."kind" in ('monthly', 'upfront')),
	CONSTRAINT "payments_amount_ck" CHECK ("payments"."amount_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stripe_events" (
	"id" text PRIMARY KEY NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "stripe_customer_id" text;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "paid_through" date;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "checkouts_stripe_session_id_uq" ON "checkouts" USING btree ("stripe_session_id");--> statement-breakpoint
CREATE UNIQUE INDEX "checkouts_stripe_subscription_id_uq" ON "checkouts" USING btree ("stripe_subscription_id");--> statement-breakpoint
CREATE INDEX "checkouts_open_created_idx" ON "checkouts" USING btree ("created_at") WHERE "checkouts"."status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "payments_stripe_object_id_uq" ON "payments" USING btree ("stripe_object_id");--> statement-breakpoint
CREATE INDEX "payments_client_idx" ON "payments" USING btree ("client_id","paid_at");--> statement-breakpoint
CREATE INDEX "payments_recorded_at_idx" ON "payments" USING btree ("recorded_at");--> statement-breakpoint
CREATE INDEX "payments_stripe_subscription_id_idx" ON "payments" USING btree ("stripe_subscription_id");--> statement-breakpoint
CREATE UNIQUE INDEX "clients_stripe_customer_id_uq" ON "clients" USING btree ("stripe_customer_id");