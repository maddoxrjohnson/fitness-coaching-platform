ALTER TABLE "payments" DROP CONSTRAINT "payments_client_id_clients_id_fk";
--> statement-breakpoint
ALTER TABLE "payments" ALTER COLUMN "client_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;