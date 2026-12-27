ALTER TABLE "checkouts" ADD COLUMN "starts_on" date;--> statement-breakpoint
ALTER TABLE "checkouts" ADD COLUMN "renewal_moved_at" timestamp with time zone;