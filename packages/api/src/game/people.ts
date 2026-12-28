/** Join part 1. How people sign in, what their characters are, and how they look. */
import type { Db, schema, sql } from "@manytowns/db";
import type { FastifyInstance } from "fastify";
import type { GameFeedbacks } from "../game-feedback.ts";
import type { OutsideIdentity } from "../outside-identity.ts";
import type {
  PlatformPlayerSummary,
  PlayerDetail,
  PlayerMutationResult,
} from "../player-management/types.ts";

type SqlPiece = ReturnType<typeof sql>;
type CharacterRow = typeof schema.characters.$inferSelect;

/** Somebody seen under another name for a while. */
export interface WornLook {
  /** What others saw. */
  name: string;
  /** Their own character. */
  own: string;
  /** Who put it on them, when it was somebody else. */
  putOnBy: string | null;
  startedAt: Date;
  endedAt: Date | null;
}

/** What the look editor starts somebody with, and says fits them. */
export interface LookGuide {
  /** Who it is for, shown beside the character's name. */
  label?: string;
  bodyBase?: "human" | "zombie" | "skeleton" | null;
  defaultTint?: string | null;
  /** Skin that fits. Anything else may be picked, and is marked. Missing: all of it fits. */
  allowedTints?: string[];
  /** Nothing but `allowedTints` may be picked. */
  onlyAllowedTints?: boolean;
  /**
   * Which parts fit, by their kind, such as "head", "hair", "build" or a kind of the game's own.
   * Somebody is shown only those, and nothing else of that kind can be saved. Kinds that aren't
   * named are as for anybody.
   */
  fits?: Record<
    string,
    { parts: readonly string[]; /** They start with the first. */ isNeeded?: boolean }
  >;
  paletteClass?: string | null;
  /** Marks on the body the player may show. */
  markerBody?: string | null;
  /** How the player dresses for it in person. */
  physrepNotes?: string | null;
}

/** The database, or a change to it under way. */
type Reader = Pick<Db, "query" | "select">;

/** The change to the database that deletes an account. */
export type DeletionTx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface PeopleRules {
  /**
   * The game signs people in itself. The engine then refuses to start with its email accounts
   * switched on: accounts are matched by email, so anybody could take over somebody else's.
   */
  hasOwnSignIn?: boolean;
  /** The page somebody signed out sees. Default: plain words that name the town. */
  signIn?: { heading: string; text: string; button: string; note?: string };
  /** The page about the account they signed in with, in the bar at the top of the site. */
  accountLink?: { href: string; label: string };
  characters?: {
    /**
     * The list of somebody's characters, a new one, a character's page and the account they
     * come from, on the site outside the game: /characters and what it links to. Everybody
     * asking is signed in. Default: a name, a look and notes (accounts/plain-characters.ts).
     */
    routes?(app: FastifyInstance, parts: { feedback: GameFeedbacks }): void;
    /** How somebody like this character looks, for the look editor. Default: like anybody. */
    lookGuide?(characterId: string, reader: Reader): Promise<LookGuide | null>;
  };
  /** People who look like somebody else. Default: everybody is themselves. */
  disguises?: {
    /**
     * A query in brackets with `player_id` and the `character_id` others see, one row for each
     * person in one now. It goes into the engine's own queries, so a room stays one query.
     */
    worn: SqlPiece;
    /**
     * The same, for every name somebody was ever seen by: `player_id`, `name`, `until` when, and
     * `is_own` for the name of their own that they went by until they put the disguise on.
     */
    names: SqlPiece;
    /** What this player wore around a moment, for staff reading a report about them. */
    around(playerId: string, at: Date): Promise<readonly WornLook[]>;
    /** A look of this player's own making that they may change now, for the look editor. */
    toEdit(
      makerId: string,
      characterId: string,
    ): Promise<{ character: CharacterRow; returnHref: string } | null>;
    /** The name each of them went by then; null for their own. In the order asked. */
    nameAt(
      seen: ReadonlyArray<{ characterId: string; at: Date }>,
    ): Promise<ReadonlyArray<string | null>>;
    /**
     * Of these characters, the ones that are only disguises, each with who gets their mail:
     * whoever wears it, or wore it last.
     */
    behind(
      characterIds: readonly string[],
    ): Promise<ReadonlyMap<string, { characterId: string; playerId: string }>>;
  };
  /**
   * Somebody's account is deleted, by themselves or by staff they asked. Delete or empty what the game
   * keeps about them, in `tx`: it is kept together with the engine's own part, or not at all. A throw
   * keeps the whole account, and they are asked to try again. The ids stay in the engine's tables,
   * without a name. Asked before the sign-in is deleted, so do nothing here that can't be undone.
   * Also called for visitors without an account (`visitors`), a day after they were last here. Otherwise
   * only with the engine's email accounts. Default: the game keeps nothing about people.
   */
  accountDeleted?(
    tx: DeletionTx,
    who: { playerId: string; characterIds: readonly string[] },
  ): Promise<void>;
  /** The id people have in the game's own database, brought along by its sign-in. Default: none. */
  outsideIdentity?: OutsideIdentity;
  /** What GET /me says besides who somebody is. Default: nothing more. */
  aboutMe?(playerId: string): Promise<Record<string, unknown>>;
  /** What GET /me/characters/:id says besides the character. Default: nothing more. */
  aboutCharacter?(characterId: string): Promise<Record<string, unknown>>;
  /** The account a player brings from the game's own database. Default: there is none. */
  outsideAccount?: {
    /** What staff see of it on a player's page, as HTML. */
    panel(player: PlayerDetail, isGm: boolean): Promise<string>;
    /** Reading it again: `run` throws an Error whose message is a code for the audit. */
    refresh(player: PlatformPlayerSummary): Promise<{
      action: string;
      before: unknown;
      run(): Promise<{ after: unknown; notice: string }>;
    }>;
    unlink(input: {
      actorPlayerId: string;
      targetPlayerId: string;
      /** Null when it is not one the audit takes. */
      reason: string | null;
      confirm: string;
      now: Date;
    }): Promise<PlayerMutationResult>;
  };
}
