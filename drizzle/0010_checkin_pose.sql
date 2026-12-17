ALTER TABLE "checkin_messages" ADD COLUMN "pose" integer;--> statement-breakpoint
ALTER TABLE "checkin_messages" ADD CONSTRAINT "checkin_messages_pose_ck" CHECK ("checkin_messages"."pose" > 0);