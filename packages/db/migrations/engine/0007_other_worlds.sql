CREATE TABLE "other_worlds" (
	"address" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"run_by" text NOT NULL,
	"leads_there" boolean DEFAULT false NOT NULL,
	"welcomes" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "other_worlds_address_valid" CHECK ("other_worlds"."address" ~ '^https?://[^/?#[:space:]]+$'),
	CONSTRAINT "other_worlds_name_nonempty" CHECK (btrim("other_worlds"."name") <> ''),
	CONSTRAINT "other_worlds_run_by_nonempty" CHECK (btrim("other_worlds"."run_by") <> '')
);
--> statement-breakpoint
CREATE TABLE "world_crossings" (
	"player_id" uuid NOT NULL,
	"address" text NOT NULL,
	"agreed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "world_crossings_player_id_address_pk" PRIMARY KEY("player_id","address")
);
--> statement-breakpoint
CREATE TABLE "world_keys" (
	"is_only" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"private_key" text NOT NULL,
	"id_secret" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "world_keys_one_row" CHECK ("world_keys"."is_only")
);
--> statement-breakpoint
ALTER TABLE "world_crossings" ADD CONSTRAINT "world_crossings_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "world_crossings" ADD CONSTRAINT "world_crossings_address_other_worlds_address_fk" FOREIGN KEY ("address") REFERENCES "public"."other_worlds"("address") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "other_worlds" TO manytowns_api_runtime;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "world_crossings" TO manytowns_api_runtime;--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE "world_keys" TO manytowns_api_runtime;
