-- The id a player has in the game keeps its value. Only its name changes, and the names of what guards it.
ALTER TABLE "players" RENAME COLUMN "work_adventure_user_uuid" TO "game_user_uuid";--> statement-breakpoint
ALTER TABLE "players" RENAME CONSTRAINT "players_work_adventure_user_uuid_unique" TO "players_game_user_uuid_unique";--> statement-breakpoint
ALTER TABLE "players" RENAME CONSTRAINT "players_work_adventure_user_uuid_valid" TO "players_game_user_uuid_valid";--> statement-breakpoint
ALTER TRIGGER players_work_adventure_user_uuid_default ON players RENAME TO players_game_user_uuid_default;--> statement-breakpoint
ALTER TRIGGER players_work_adventure_user_uuid_guard ON players RENAME TO players_game_user_uuid_guard;--> statement-breakpoint
ALTER FUNCTION players_work_adventure_user_uuid_default() RENAME TO players_game_user_uuid_default;--> statement-breakpoint
ALTER FUNCTION players_work_adventure_user_uuid_immutable() RENAME TO players_game_user_uuid_immutable;--> statement-breakpoint
CREATE OR REPLACE FUNCTION players_game_user_uuid_default()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."game_user_uuid" IS NULL THEN
    NEW."game_user_uuid" := NEW."authentik_sub";
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION players_game_user_uuid_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."game_user_uuid" IS DISTINCT FROM OLD."game_user_uuid" THEN
    RAISE EXCEPTION 'players.game_user_uuid is immutable'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION players_authentik_sub_reconciliation_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."authentik_sub" IS DISTINCT FROM OLD."authentik_sub"
    AND current_setting('manytowns.authentik_sub_reconciliation_protocol', true)
      IS DISTINCT FROM 'preserve-game-user-uuid@1'
  THEN
    RAISE EXCEPTION 'players.authentik_sub change requires candidate reconciliation protocol'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN NEW;
END;
$function$;
