CREATE TABLE "live_table_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"table_id" uuid NOT NULL,
	"round" integer NOT NULL,
	"from_character_id" uuid,
	"to_character_id" uuid,
	"amount" integer NOT NULL,
	"state" text DEFAULT 'due' NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "live_table_payments_state_known" CHECK ("live_table_payments"."state" in ('due', 'paid', 'refused')),
	CONSTRAINT "live_table_payments_amount_above_zero" CHECK ("live_table_payments"."amount" > 0),
	CONSTRAINT "live_table_payments_has_somebody" CHECK ("live_table_payments"."from_character_id" is not null or "live_table_payments"."to_character_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "live_table_places" (
	"room_path" text NOT NULL,
	"area_name" text NOT NULL,
	"house" jsonb NOT NULL,
	"updated_by_player_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "live_table_places_room_path_area_name_pk" PRIMARY KEY("room_path","area_name")
);
--> statement-breakpoint
CREATE TABLE "live_table_results" (
	"table_id" uuid NOT NULL,
	"round" integer NOT NULL,
	"result" jsonb NOT NULL,
	"says" jsonb,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"told_at" timestamp with time zone,
	CONSTRAINT "live_table_results_table_id_round_pk" PRIMARY KEY("table_id","round")
);
--> statement-breakpoint
CREATE TABLE "tournament_matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tournament_id" uuid NOT NULL,
	"round" integer NOT NULL,
	"place" integer NOT NULL,
	"character_ids" uuid[] NOT NULL,
	"winner_character_id" uuid,
	"table_id" uuid,
	"ready_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tournament_matches_winner_played" CHECK ("tournament_matches"."winner_character_id" is null or "tournament_matches"."winner_character_id" = any("tournament_matches"."character_ids"))
);
--> statement-breakpoint
CREATE TABLE "tournament_people" (
	"tournament_id" uuid NOT NULL,
	"character_id" uuid NOT NULL,
	"player_id" uuid NOT NULL,
	"name" text NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tournament_people_tournament_id_character_id_pk" PRIMARY KEY("tournament_id","character_id")
);
--> statement-breakpoint
CREATE TABLE "tournaments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"game" text NOT NULL,
	"setup" jsonb NOT NULL,
	"prize" text,
	"seats" integer NOT NULL,
	"wins" integer DEFAULT 1 NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"created_by_player_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"told_at" timestamp with time zone,
	CONSTRAINT "tournaments_state_known" CHECK ("tournaments"."state" in ('open', 'running', 'over', 'stopped')),
	CONSTRAINT "tournaments_seats_valid" CHECK ("tournaments"."seats" between 2 and 5),
	CONSTRAINT "tournaments_wins_valid" CHECK ("tournaments"."wins" between 1 and 5),
	CONSTRAINT "tournaments_ended_when_over" CHECK (("tournaments"."state" in ('over', 'stopped')) = ("tournaments"."ended_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "live_table_seats" ADD COLUMN "counted" integer;--> statement-breakpoint
ALTER TABLE "live_table_seats" ADD COLUMN "moved" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "live_table_payments" ADD CONSTRAINT "live_table_payments_table_id_live_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."live_tables"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_table_payments" ADD CONSTRAINT "live_table_payments_from_character_id_characters_id_fk" FOREIGN KEY ("from_character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_table_payments" ADD CONSTRAINT "live_table_payments_to_character_id_characters_id_fk" FOREIGN KEY ("to_character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_table_places" ADD CONSTRAINT "live_table_places_updated_by_player_id_players_id_fk" FOREIGN KEY ("updated_by_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_table_results" ADD CONSTRAINT "live_table_results_table_id_live_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."live_tables"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tournament_matches" ADD CONSTRAINT "tournament_matches_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tournament_matches" ADD CONSTRAINT "tournament_matches_table_id_live_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."live_tables"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tournament_people" ADD CONSTRAINT "tournament_people_tournament_id_tournaments_id_fk" FOREIGN KEY ("tournament_id") REFERENCES "public"."tournaments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tournament_people" ADD CONSTRAINT "tournament_people_character_id_characters_id_fk" FOREIGN KEY ("character_id") REFERENCES "public"."characters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tournament_people" ADD CONSTRAINT "tournament_people_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tournaments" ADD CONSTRAINT "tournaments_created_by_player_id_players_id_fk" FOREIGN KEY ("created_by_player_id") REFERENCES "public"."players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "live_table_payments_table_idx" ON "live_table_payments" USING btree ("table_id");--> statement-breakpoint
CREATE INDEX "live_table_payments_due_idx" ON "live_table_payments" USING btree ("table_id") WHERE "live_table_payments"."state" = 'due';--> statement-breakpoint
CREATE INDEX "live_table_results_at_idx" ON "live_table_results" USING btree ("at");--> statement-breakpoint
CREATE INDEX "live_table_results_untold_idx" ON "live_table_results" USING btree ("table_id") WHERE "live_table_results"."told_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "tournament_matches_one_per_place" ON "tournament_matches" USING btree ("tournament_id","round","place");--> statement-breakpoint
CREATE INDEX "tournament_matches_table_idx" ON "tournament_matches" USING btree ("table_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tournament_people_one_per_player" ON "tournament_people" USING btree ("tournament_id","player_id");--> statement-breakpoint
CREATE INDEX "tournaments_created_idx" ON "tournaments" USING btree ("created_at");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  "live_table_places",
  "tournament_people"
TO manytowns_api_runtime;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE
  "live_table_payments",
  "live_table_results",
  "tournament_matches",
  "tournaments"
TO manytowns_api_runtime;
