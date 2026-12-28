/**
 * The id people have in the game's own database, when its sign-in brings one along. A server runs
 * one game, so what its game says of these ids is kept here once, and signing in, the staff's
 * tools and the sign-in server's answers all ask it. A game without one matches people by the
 * sign-in server's own id and by email only.
 */
import type { IncomingHttpHeaders } from "node:http";
import type { Db, schema, sql } from "@manytowns/db";

type Player = typeof schema.players.$inferSelect;
type Character = typeof schema.characters.$inferSelect;
export type DbLike = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface OutsideIdentity {
  /** Whose ids these are, in a word staff read in front of one. */
  name: string;
  /**
   * The id the sign-in vouches for, or null when it gives none or one that can't be right. Only
   * asked once the headers are known to come from our own proxy.
   */
  fromHeaders(headers: IncomingHttpHeaders): string | null;
  /** The player with this id, and the player it was taken away from on purpose. */
  find(db: DbLike, id: string): Promise<{ linked?: Player; unlinked?: Player }>;
  /** The id a player has now. */
  of(player: Player): string | null;
  /**
   * What the sign-in goes by for this id: the `sub` of a player the game itself made, until they
   * first sign in here, and what the sign-in server has on their connection.
   */
  subject(id: string): string;
  /** What to write so that a player, or a new one, has this id. Nothing once it was taken away. */
  link(player: Player | null, id: string): Partial<typeof schema.players.$inferInsert>;
  /** That nobody changed the player's id since it was read. For the `where` of an update. */
  unchanged(player: Player): ReturnType<typeof sql>[];
  /** What the audit keeps of a player's id. */
  forAudit(player: Player): Record<string, string | number | null>;
  /** The names the audit's own fields go by, for staff. Only fields named here are shown. */
  auditLabels: Readonly<Record<string, string>>;
  /** The id a character has there. */
  ofCharacter(character: Character): string | null;
  /** How the sign-in server knows this sign-in. */
  source: {
    slug: string;
    /** Where it keeps the address the other side gave. */
    emailAttribute: string;
    /** Whose password a player types there. */
    credentials: string;
  };
  /** What the votes of people with an id are counted under. */
  voters: string;
}

let current: OutsideIdentity | undefined;

/** Called as the server starts, before anybody is let in. */
export function setOutsideIdentity(identity: OutsideIdentity | undefined): void {
  current = identity;
}

export const outsideIdentity = (): OutsideIdentity | undefined => current;
