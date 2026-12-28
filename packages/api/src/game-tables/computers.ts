/** Computer players: who they are and how many sit down. How each game is played by them
 * is with that game. */
import type { Setup } from "../chat/rp-table-games.ts";
import type { TablePerson } from "./table-game.ts";

const NAMES = ["Old Hob", "Nettie Crane", "Silas Toe"] as const;
const PREFIX = "computer-";

/** How long they seem to think, so that people can follow what they do. */
export const COMPUTER_MS = 1_500;

export const isComputer = (id: string): boolean => id.startsWith(PREFIX);

/** The computer players for this many people: every person after the first takes a seat. */
export function computersFor({ computers }: Setup, people: number): TablePerson[] {
  return NAMES.slice(0, Math.max(0, computers - Math.max(0, people - 1))).map((name, i) => ({
    id: `${PREFIX}${i + 1}`,
    name,
    face: null,
  }));
}

/** Who deals or holds the bank when nobody at the table does. */
export const houseName = ({ dealer }: Setup): string => dealer ?? "The computer";
