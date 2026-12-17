ALTER TABLE "checkouts" DROP CONSTRAINT "checkouts_status_ck";--> statement-breakpoint
CREATE INDEX "checkouts_pending_created_idx" ON "checkouts" USING btree ("created_at") WHERE "checkouts"."status" = 'pending';--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_status_ck" CHECK ("checkouts"."status" in ('open', 'pending', 'paid'));