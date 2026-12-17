CREATE TABLE "checkin_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"zip_sha256" text NOT NULL,
	"client_id" uuid,
	"status" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"export_last_message_at" timestamp with time zone,
	"covered_until" timestamp with time zone,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"review" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	CONSTRAINT "checkin_imports_status_ck" CHECK ("checkin_imports"."status" in ('imported', 'needs_client', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "checkin_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"checkin_id" uuid,
	"kind" text NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"wall_time" text NOT NULL,
	"time_flag" text,
	"text" text NOT NULL,
	"edited" boolean DEFAULT false NOT NULL,
	"text_as_of" timestamp with time zone NOT NULL,
	"attachment_name" text,
	"photo_sha256" text,
	"photo_problem" text,
	"position" integer,
	"tray_reason" text,
	"tray_state" text,
	"placed_by" text DEFAULT 'import' NOT NULL,
	"questionnaire_version_id" uuid,
	"fields" jsonb,
	"coach_fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checkin_messages_kind_ck" CHECK ("checkin_messages"."kind" in ('photo', 'questionnaire')),
	CONSTRAINT "checkin_messages_time_flag_ck" CHECK ("checkin_messages"."time_flag" in ('repeated_hour', 'skipped_hour', 'out_of_order')),
	CONSTRAINT "checkin_messages_tray_reason_ck" CHECK ("checkin_messages"."tray_reason" in ('off_day', 'questionnaire_without_photos')),
	CONSTRAINT "checkin_messages_tray_state_ck" CHECK ("checkin_messages"."tray_state" in ('held', 'attached', 'dismissed')),
	CONSTRAINT "checkin_messages_placed_by_ck" CHECK ("checkin_messages"."placed_by" in ('import', 'coach'))
);
--> statement-breakpoint
CREATE TABLE "photos" (
	"sha256" text PRIMARY KEY NOT NULL,
	"ext" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"file_sha256" text NOT NULL,
	"file_bytes" integer NOT NULL,
	"view_sha256" text NOT NULL,
	"view_width" integer NOT NULL,
	"view_height" integer NOT NULL,
	"method" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "photos_ext_ck" CHECK ("photos"."ext" in ('jpg', 'png')),
	CONSTRAINT "photos_method_ck" CHECK ("photos"."method" in ('lossless', 'reencoded'))
);
--> statement-breakpoint
ALTER TABLE "checkins" ADD COLUMN "source" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "checkins" ADD COLUMN "key" text;--> statement-breakpoint
ALTER TABLE "checkins" ADD COLUMN "due_date" date;--> statement-breakpoint
ALTER TABLE "checkins" ADD COLUMN "first_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "checkins" ADD COLUMN "last_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "whatsapp_name" text;--> statement-breakpoint
ALTER TABLE "checkin_imports" ADD CONSTRAINT "checkin_imports_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin_messages" ADD CONSTRAINT "checkin_messages_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin_messages" ADD CONSTRAINT "checkin_messages_checkin_id_checkins_id_fk" FOREIGN KEY ("checkin_id") REFERENCES "public"."checkins"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin_messages" ADD CONSTRAINT "checkin_messages_photo_sha256_photos_sha256_fk" FOREIGN KEY ("photo_sha256") REFERENCES "public"."photos"("sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkin_messages" ADD CONSTRAINT "checkin_messages_questionnaire_version_id_questionnaire_template_versions_id_fk" FOREIGN KEY ("questionnaire_version_id") REFERENCES "public"."questionnaire_template_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "checkin_imports_client_idx" ON "checkin_imports" USING btree ("client_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "checkin_messages_client_fingerprint_uq" ON "checkin_messages" USING btree ("client_id","fingerprint");--> statement-breakpoint
CREATE INDEX "checkin_messages_checkin_idx" ON "checkin_messages" USING btree ("checkin_id");--> statement-breakpoint
CREATE UNIQUE INDEX "checkins_client_key_uq" ON "checkins" USING btree ("client_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "clients_whatsapp_name_lower_uq" ON "clients" USING btree (lower("whatsapp_name"));--> statement-breakpoint
ALTER TABLE "checkins" ADD CONSTRAINT "checkins_source_ck" CHECK ("checkins"."source" in ('manual', 'import'));