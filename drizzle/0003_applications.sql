CREATE TYPE "public"."application_status" AS ENUM('new', 'reviewed', 'archived');--> statement-breakpoint
CREATE TABLE "applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text,
	"timezone" text NOT NULL,
	"goal" text NOT NULL,
	"experience" text NOT NULL,
	"training_days" smallint NOT NULL,
	"notes" text,
	"status" "application_status" DEFAULT 'new' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "applications_status_idx" ON "applications" USING btree ("status","created_at");