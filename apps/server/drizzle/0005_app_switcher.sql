CREATE TABLE "switcher_pairs" (
	"id" text PRIMARY KEY NOT NULL,
	"origin" text NOT NULL,
	"peer" text NOT NULL,
	"issuer" text NOT NULL,
	"proof" text NOT NULL,
	"expires_at" timestamp with time zone
);
