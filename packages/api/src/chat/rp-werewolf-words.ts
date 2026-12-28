/**
 * What is said in a game of werewolf, and what its roles are called. A game's look can put its own
 * words in place of every one of them (packages/theme/src/table.ts), so that the same rules make a
 * traitor among a ship's crew. Used by the server and by the screen.
 */
import { lineOf, named } from "./rp-table-look.ts";

export type Role = "wolf" | "seer" | "healer" | "villager";
export type Side = "wolves" | "village";

export const MIN_PLAYERS = 5;
export const MAX_PLAYERS = 12;

export const sideOf = (role: Role): Side => (role === "wolf" ? "wolves" : "village");

const NAMES = {
  wolf: "wolf",
  wolves: "wolves",
  seer: "seer",
  healer: "healer",
  villager: "villager",
  village: "village",
};
type Name = keyof typeof NAMES;
export const roleName = (key: Name): string => named(key, NAMES[key]);

/** "a wolf", "an outlaw". */
export const aRole = (name: string): string => `${/^[aeiou]/iu.test(name) ? "an" : "a"} ${name}`;
export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Every line there is. `{name}` is somebody at the table, `{role}` what they turn out to be, and
 * `{wolf}`, `{wolves}`, `{village}` and the others stand for what those are called here.
 */
const LINES = {
  "about-wolf": "At night you and the others like you agree on somebody to be rid of.",
  "about-seer": "Every night you learn whether one person is a {wolf}.",
  "about-healer": "Every night you keep one person safe, but never the same one twice running.",
  "about-villager": "You have only your eyes, your ears and your vote.",
  "night-first": "Night falls. Nobody will be taken tonight.",
  night: "Night falls.",
  "dawn-first": "Morning comes, and everybody is still here. But not everybody is who they seem.",
  "dawn-quiet": "Morning comes, and nobody is missing.",
  "dawn-out": "Morning comes, and {name} is gone.",
  vote: "It is time to vote.",
  "vote-out": "The {village} sends {name} away.",
  "vote-none": "The {village} can't agree, so nobody is sent away.",
  "was-role": "{name} was a {role}.",
  "village-wins": "No {wolf} is left. The {village} wins.",
  "wolves-win": "Nothing can stop the {wolves} any more. The {wolves} win.",
};
export type WerewolfLine = keyof typeof LINES;

export function werewolfLine(
  key: WerewolfLine,
  { name = "", role = "" }: { name?: string; role?: string } = {},
): string {
  const said = (what: string): string | undefined =>
    what === "name"
      ? name
      : what === "role"
        ? role
        : what in NAMES
          ? roleName(what as Name)
          : undefined;
  // Functions, because a name may have a "$" in it.
  return lineOf(key, LINES[key])
    .replace(/\ba \{(\w+)\}/gu, (all, what: string) => (said(what) ? aRole(said(what)!) : all))
    .replace(/\{(\w+)\}/gu, (all, what: string) => said(what) ?? all);
}

/** Who is dealt what. With six or fewer there is no healer, or the wolf would have no chance. */
export function rolesFor(players: number): Role[] {
  const wolves = players <= 6 ? 1 : 2;
  const roles: Role[] = [...Array<Role>(wolves).fill("wolf"), "seer"];
  if (players > 6) roles.push("healer");
  return [...roles, ...Array<Role>(players - roles.length).fill("villager")];
}
