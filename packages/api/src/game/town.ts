/** Join part 2. Doors, papers, tables, NPCs, and what is going on in a room. */
import type { Db, schema } from "@manytowns/db";
import type { BendWords, GameId } from "../chat/rp-table-games.ts";
import type { DoorOpener } from "../doors.ts";
import type { Session } from "./game.ts";

/** The character somebody plays now, or the NPC they stepped into. */
export interface Playing {
  playerId: string;
  characterId: string;
  isNpc: boolean;
}

/** Openers staff can put on a door, under one heading, each with the words staff see. */
export interface OpenerGroup {
  label: string;
  options: ReadonlyArray<{ opener: DoorOpener; label: string }>;
}

/** What a character can read or notice that others can't. */
export interface Readable {
  keys: ReadonlySet<string>;
  /** Why there may be more, in words for the player: it couldn't be found out now. */
  unsure?: string;
}

/** A part somebody wants to read, for the game's own notes on what was spent. */
export interface ReadPart {
  key: string;
  /** The same thing for the same reader, however often they press. */
  id: string;
  /** What it is a part of, such as "Handout", and where they are. */
  thing: string;
  where: string;
}

/** What a part takes to read right now, such as "1 Coin". Undefined: this game never asks any. */
export const costNow = ({ cost }: Pick<PartReaders, "cost">): string | undefined =>
  cost && `${cost.isWaived() ? 0 : cost.count} ${cost.of}`;

export interface PartReaders {
  /** What a key is called, such as "Skill": staff pick a Skill, a player has the Reading Skill. */
  name: string;
  keys(): readonly string[];
  of(who: Playing): Promise<Readable>;
  /** What reading a part takes, such as 1 Coin. Left out: nothing. */
  cost?: {
    count: number;
    of: string;
    /** It takes nothing at the moment. */
    isWaived(): boolean;
  };
  /** Checks that they can read it and takes the cost, once for each part. Throws `Refusal`. */
  open(who: Playing, part: ReadPart): Promise<void>;
}

/** How a door stands for one person, by what the game has fitted to it. */
export interface DoorState {
  /** Why it gives way to them, in words for the door's log; null when it holds. */
  gives: string | null;
  /** They came in some way that doesn't count again, so a pass from then won't open it. */
  isPassSpent: boolean;
  /** Something goes off on whoever opens it. "known": they found out. */
  trap: "none" | "armed" | "known";
}

/** A press on the Guide screen. Throws `Refusal`. */
export type GuideAct = (
  asked: Record<string, unknown>,
  session: Session,
) => Promise<Record<string, unknown> | void>;

/** A press on an NPC's page, about the NPC of this id. What to say when it is done. Throws `Refusal`. */
export type NpcAct = (
  npc: string,
  asked: Record<string, unknown>,
  session: Session,
) => Promise<string | void>;

export interface NpcKind {
  name: string;
  line: string;
  howToPlay: string;
  /** Each one is somebody with a name and a face of their own. */
  invents?: boolean;
}

export interface NpcLook {
  /** One finished drawing in place of the body, the head and every piece of clothing. */
  drawn?: { markerBody: string; bodyType: "male" | "female" };
  /** The one skin it comes in, which is also its body in the wardrobe. */
  skin?: "zombie" | "skeleton";
}

export interface TownRules {
  /**
   * The hour the towns start at, such as "22:00", and stay at until staff pick another one or the real
   * time. A map that names an hour of its own keeps it. Default: the real time.
   */
  startHour?: string;
  /** What on a character opens a door. Default: only keys, guest lists and the engine's secrets. */
  openers?: {
    groups(): Promise<readonly OpenerGroup[]>;
    /** The first of these they have; null for none; "unsure" when it can't be found out now. */
    find(who: Playing, openers: readonly DoorOpener[]): Promise<DoorOpener | null | "unsure">;
    /** For the door's log. */
    label(opener: DoorOpener): string;
  };
  /** Locks to pick, traps, false papers. Default: none, and the engine's lock is all there is. */
  doorWork?: {
    /** More openers that come with what is fitted, by door. */
    opensFor(doorIds: readonly string[]): Promise<ReadonlyMap<string, readonly DoorOpener[]>>;
    state(who: Playing, doorId: string): Promise<DoorState>;
    /**
     * Somebody opens it, and what is on it goes off on them. "foreseen": they stopped short
     * of it, and the door stays shut. False when nothing was on it.
     */
    spring(playerId: string, doorId: string, roomUrl: string): Promise<"off" | "foreseen" | false>;
    /** Somebody goes in because it gave way to them. Asked before the door is opened. */
    wentIn(who: Playing, doorId: string): Promise<void>;
    /** Staff lock it again. */
    lockAgain(doorId: string): Promise<void>;
    /** Take off what is fitted: nothing may show on a door that becomes a hidden one. */
    takeOff(tx: Db, doorId: string): Promise<void>;
    /** At a locked door to another room: what else they could try, handed to the client. */
    otherWay?(session: Session, area: string): Promise<Record<string, unknown> | null>;
    /** The part of the staff page about one door. `asked`: a form that couldn't be saved. */
    staffForm?(doorId: string, asked?: Record<string, unknown>): Promise<string>;
    /** Saves that form. What is wrong with it, in words, or null. */
    saveForm?(doorId: string, form: Record<string, unknown>): Promise<string | null>;
  };
  /**
   * Parts of a paper or a plot card that only some characters can read, and cards only some
   * notice. The engine keeps a part's key and shows it. Default: there are no such parts.
   */
  readers?: PartReaders;
  /** Rooms with a post office though no zone on their map says so. Copies of them have one too. */
  postOffices?: readonly string[];
  /** Why somebody can't do anything with their hands now, in words. Default: everybody can. */
  whyNotAct?(playerId: string): Promise<string | null>;
  /** At a game table. Default: people play for fun, or for whatever they agree on. */
  tables?: {
    /**
     * The games people can start, by id, such as `["mancala", "liars-dice"]`. With a list, games
     * that come with a later version stay off until they are on it. Default: all of them.
     */
    games?: readonly GameId[];
    /** Money to play for, by the coin. */
    purse?: {
      /** What it is called now; null while there is none to play for. */
      name(): Promise<string | null>;
      /** How much they have on them. Throws `Refusal`: why they can't play for it. */
      of(playerId: string): Promise<number>;
    };
    /** A skill that swaps a card or throws a die again, for a price. */
    bend?: BendWords & {
      /** What is called out at the table when it is used. */
      call: string;
      /** What they have left to pay with, or null when they can't use it now. */
      left(playerId: string): Promise<number | null>;
      /** Takes the price of one use, once for each `key`. Throws `Refusal`. */
      spend(
        playerId: string,
        use: { title: string; key: string },
      ): Promise<{ left: number; undo(): Promise<void> }>;
    };
  };
  /** What NPCs are beyond a name, a look, a line and notes. Default: that is all they are. */
  npcs?: {
    /**
     * Ready-made ones staff can be on the spot, by the key they are stored under.
     * Default: whoever passes through.
     */
    kinds?: Readonly<Record<string, NpcKind>>;
    /**
     * What an event's kit is filed under: the file staff bring in with its written modules and
     * their cast. Default: the event's id.
     */
    kitKey?(event: typeof schema.events.$inferSelect): string;
    /** How one of a kind or of the cast looks. `card` is as the kit keeps it. Null: a person. */
    look?(who: { name: string; kind: string | null; card: unknown }): NpcLook | null;
    /** A cast member's card in one line. */
    cardLine?(card: unknown): string;
    /** More for the page about each of these. Under a name the engine uses, the engine's stands. */
    about?(
      ids: readonly string[],
      ask: {
        playerId: string;
        isStaff: boolean;
        /** Only while one is on. */
        game: { id: string; name: string } | undefined;
        /** What staff call a player. */
        nameOf(playerId: string): string | null;
      },
    ): Promise<ReadonlyMap<string, Record<string, unknown>>>;
    /** More for the page as a whole. */
    view?(isStaff: boolean): Record<string, unknown>;
    /** Why nobody can step into somebody in town, in words, such as that they are dead. */
    whyNotPlay?(
      npc: { id: string; name: string },
      game: { id: string; name: string } | undefined,
    ): Promise<string | null>;
    /** What whoever plays an NPC can do on the page, by name. */
    acts?: Readonly<Record<string, NpcAct>>;
    /** What only staff can. */
    staffActs?: Readonly<Record<string, NpcAct>>;
    /** Draws all this: it starts the engine's own page (chat/rp-npc.ts) with its parts. */
    page?: { browserModule: string; css: string };
  };
  /**
   * A player's game says it is there: in its first word after a load (`isNew`), and then each half
   * minute. Default: nothing more than the engine knows.
   */
  stillHere?(
    session: Session,
    said: {
      isNew: boolean;
      /** The page is about to load again as an NPC, or back from one. */
      isTurning: boolean;
      body: Record<string, unknown>;
    },
  ): Promise<{
    /** Goes to the room's script. Under a name the engine uses, the engine's stands. */
    more?: Record<string, unknown>;
    /** Told once in the chat panel, unless the engine has something to say. */
    told?: string;
    /** Where to put them. */
    arrive?: { x: number; y: number };
    /** Who the page has to load again as, and the room it happens in. */
    turn?: { name: string; roomPath: string; isBack: boolean };
  }>;
  /** More on the screen where players call for a Guide, and staff answer. Default: calls only. */
  guide?: {
    /** Goes to the screen beside the calls. Under a name the engine uses, the engine's stands. */
    view?(session: Session): Promise<Record<string, unknown>>;
    /** More about calls the game made, or can tell more of, by the call's id. */
    about?(callIds: readonly string[]): Promise<ReadonlyMap<string, Record<string, unknown>>>;
    /** What a player can do there, by name. What it gives back goes into the answer. */
    acts?: Readonly<Record<string, GuideAct>>;
    /** What only staff can. `asked.id`: what it is about. */
    staffActs?: Readonly<Record<string, GuideAct>>;
    /** Draws all this: it starts the engine's own screen (chat/rp-guide.ts) with its parts. */
    browserModule: string;
  };
  floor?: {
    /**
     * Asked for each room each half minute. Goes to the room's script as it is, beside the
     * engine's own news. Under a name the engine uses, the engine's stands.
     */
    now(session: Session): Promise<Record<string, unknown>>;
    /** What staff should hear of at once. An `id` is told of once. */
    staffNews?(session: Session): Promise<{
      waiting: number;
      news: ReadonlyArray<{ id: string; says: string; stays?: boolean }>;
      /** More for the room's script, beside the number of calls. */
      more?: Record<string, unknown>;
    }>;
  };
  /**
   * Something two or more people settle by the game's rules: a fight, a chase, a game of hands.
   * Closed to the engine: it knows who is in it and whether it is over, and nothing of what anybody
   * picked. A game may keep picks back until all are in.
   *
   * Everybody in the room sees over their names who is in one that isn't settled. Asked for each
   * room with people in it every few seconds, and at once when a page there sends the room
   * "manytowns-game" (`WA.event.broadcast`), as it should when one starts or ends.
   */
  contests?: {
    in(roomPath: string): Promise<readonly Contest[]>;
  };
}

export interface Contest {
  id: string;
  /** The engine's ids of the players in it. */
  players: readonly string[];
  isSettled: boolean;
  /** The game's page that shows it. The engine doesn't open it. */
  page: string;
  /** What stands over their names, in a word or two, such as "In a duel". Default: "Busy". */
  says?: string;
}

/** Said wrong, every town would quietly start at the real time. */
export function assertStartHour({ startHour }: Pick<TownRules, "startHour">): void {
  if (startHour === undefined || /^([01]\d|2[0-3]):[0-5]\d$/u.test(startHour)) return;
  throw new Error(`startHour is "${startHour}". Write it as "22:00", from "00:00" to "23:59".`);
}

/** Why something can't be done, in words for the player. Answered with 400. */
export class Refusal extends Error {}
