CREATE TABLE "questionnaire_template_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"fields" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "questionnaire_template_versions_version_ck" CHECK ("questionnaire_template_versions"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "questionnaire_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "questionnaire_template_id" uuid;--> statement-breakpoint
ALTER TABLE "questionnaire_template_versions" ADD CONSTRAINT "questionnaire_template_versions_template_id_questionnaire_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."questionnaire_templates"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "questionnaire_template_versions_uq" ON "questionnaire_template_versions" USING btree ("template_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "questionnaire_templates_name_lower_uq" ON "questionnaire_templates" USING btree (lower("name"));--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_questionnaire_template_id_questionnaire_templates_id_fk" FOREIGN KEY ("questionnaire_template_id") REFERENCES "public"."questionnaire_templates"("id") ON DELETE set null ON UPDATE no action;