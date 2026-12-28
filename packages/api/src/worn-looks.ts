/**
 * Who is seen as somebody else. A server runs one game, so what its game says of it is kept here
 * once and every list of a room and every shown name asks it, without each being handed the game.
 */
import { sql } from "@manytowns/db";
import type { PeopleRules } from "./game/people.ts";

type Disguises = NonNullable<PeopleRules["disguises"]>;

const NOBODY: Disguises["worn"] = sql`(
  SELECT NULL::uuid AS player_id, NULL::uuid AS character_id WHERE false)`;

const NO_NAMES: Disguises["names"] = sql`(
  SELECT NULL::uuid AS player_id, NULL::text AS name, NULL::timestamptz AS until, false AS is_own
  WHERE false)`;

let worn = NOBODY;
let names = NO_NAMES;

/** Called as the server starts, before anybody is let in. A game without disguises changes nothing. */
export function setWornLooks(disguises: Disguises | undefined): void {
  if (disguises) ({ worn, names } = disguises);
}

/** Everybody seen as somebody else now: `player_id`, and the `character_id` others see. */
export const wornCharacters = () => worn;

/** Every name somebody went by in a disguise, and their own from just before it. */
export const wornNames = () => names;
