CREATE TABLE "seasonings" (
	"position" smallint PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"sodium_mg_per_quarter_tsp" double precision,
	"potassium_mg_per_quarter_tsp" double precision,
	"source" text
);
--> statement-breakpoint
CREATE TABLE "tsp_options" (
	"position" smallint PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"teaspoons" double precision NOT NULL
);
