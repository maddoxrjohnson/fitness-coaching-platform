ALTER TYPE "public"."application_status" ADD VALUE 'declined';--> statement-breakpoint
ALTER TYPE "public"."application_status" ADD VALUE 'converted';--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "client_id" uuid;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "coach_note" text;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_coach_note_len_ck" CHECK (char_length("applications"."coach_note") <= 2000);