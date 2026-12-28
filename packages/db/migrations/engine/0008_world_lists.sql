CREATE TABLE "listed_settings" (
	"setting" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"home" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listed_settings_setting_valid" CHECK ("listed_settings"."setting" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	CONSTRAINT "listed_settings_home_valid" CHECK ("listed_settings"."home" ~ '^https?://[^/?#[:space:]]+$')
);
--> statement-breakpoint
CREATE TABLE "listed_worlds" (
	"address" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"run_by" text,
	"lock" text NOT NULL,
	"welcomes_official" boolean NOT NULL,
	"people" integer NOT NULL,
	"is_listed" boolean DEFAULT true NOT NULL,
	"standing" text DEFAULT 'unofficial' NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listed_worlds_address_valid" CHECK ("listed_worlds"."address" ~ '^https?://[^/?#[:space:]]+$'),
	CONSTRAINT "listed_worlds_lock_known" CHECK ("listed_worlds"."lock" in ('open', 'password', 'invited')),
	CONSTRAINT "listed_worlds_standing_known" CHECK ("listed_worlds"."standing" in ('unofficial', 'official', 'hidden')),
	CONSTRAINT "listed_worlds_people_nonnegative" CHECK ("listed_worlds"."people" >= 0)
);
--> statement-breakpoint
CREATE TABLE "world_finds" (
	"is_only" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"keeper" text NOT NULL,
	"worlds" jsonb NOT NULL,
	"left_out" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"heard_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "world_finds_one_row" CHECK ("world_finds"."is_only")
);
--> statement-breakpoint
CREATE TABLE "world_gate" (
	"is_only" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"welcomes_official" boolean DEFAULT false NOT NULL,
	"lock" text DEFAULT 'open' NOT NULL,
	"password_hash" text,
	"invite_code" text,
	"shows_others" boolean DEFAULT true NOT NULL,
	"is_listed" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "world_gate_one_row" CHECK ("world_gate"."is_only"),
	CONSTRAINT "world_gate_lock_known" CHECK ("world_gate"."lock" in ('open', 'password', 'invited')),
	CONSTRAINT "world_gate_has_password" CHECK ("world_gate"."lock" <> 'password' or "world_gate"."password_hash" is not null)
);
--> statement-breakpoint
CREATE TABLE "world_guests" (
	"player_id" uuid PRIMARY KEY NOT NULL,
	"admitted_by" text NOT NULL,
	"admitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "world_guests_admitted_by_known" CHECK ("world_guests"."admitted_by" in ('password', 'invite'))
);
--> statement-breakpoint
ALTER TABLE "world_crossings" DROP CONSTRAINT "world_crossings_address_other_worlds_address_fk";
--> statement-breakpoint
-- Whoever said yes before this was written down is asked once more.
DELETE FROM "world_crossings";--> statement-breakpoint
ALTER TABLE "world_crossings" ADD COLUMN "run_by" text NOT NULL;--> statement-breakpoint
ALTER TABLE "world_guests" ADD CONSTRAINT "world_guests_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "world_gate" TO manytowns_api_runtime;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "world_guests" TO manytowns_api_runtime;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "world_finds" TO manytowns_api_runtime;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "listed_worlds" TO manytowns_api_runtime;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "listed_settings" TO manytowns_api_runtime;
