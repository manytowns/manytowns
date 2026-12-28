/** Join part 3. Running an event: its schedule, who is there, and the report after it. */
import type { sql } from "@manytowns/db";
import type { FastifyInstance } from "fastify";
import type { GameReportPart, ModuleSheet } from "../chat/rp-game-report-view.ts";
import type { InboxItem } from "../chat/rp-inbox.ts";
import type { GameRunPart } from "../chat/rp-run-game.ts";
import type { HostedGame, HostedItem } from "../game-host.ts";
import type { Session } from "./game.ts";

/** An event as it is published somewhere else. */
export interface PublishedEvent {
  /** Its id there. The engine only hands it back. */
  source: string;
  name: string;
  /** Whose it is, such as the chapter that runs it. */
  by: string;
  startsAt: string;
}

/** Something staff set down here, so the place it was published has no more say in it. */
export type StaffChange =
  | { kind: "time"; moduleIds: readonly string[] }
  | { kind: "signup"; moduleId: string; characterId: string };

export interface EventAnswers {
  /** Events staff can bring in, without those that are here. Null: not answering. */
  published?(now: Date): Promise<readonly PublishedEvent[] | null>;
  /** Brings one in, with its modules, into the engine's tables. Throws `RunError`. */
  bringIn?(source: string): Promise<void>;
  /** Keeps its modules in step while staff have the run page open. True when it read them again. */
  refresh?(game: HostedGame, now: Date): Promise<boolean>;
  /** Somebody is in a room, told each half minute; no event is null. Nobody waits for it. */
  heard?(session: Pick<Session, "player">, game: HostedGame | null, now: Date): void;
  staffChanged?(change: StaffChange): Promise<void>;
  /** Who a private meeting can be open to: values as "<kind>:<value>", the kinds a door knows. */
  meetingGroups?(): Promise<ReadonlyArray<EventGroups>>;
  /** Where a module is played, when that isn't at the table in its room. */
  tabletop?(game: HostedGame, item: HostedItem): string | null;
  /** What the staff run page says of the game's own: links, and a line on each item. */
  runPage?(game: HostedGame): Promise<GameRunPart>;
  report?(ask: ReportAsk): Promise<GameReportPart>;
  /** What the written sheets of an event's modules say, by module. Default: no sheets. */
  moduleSheets?(eventId: string): Promise<ReadonlyMap<string, ModuleSheet>>;
}

export interface EventGroups {
  label: string;
  options: ReadonlyArray<readonly [value: string, name: string]>;
}

export interface ReportAsk {
  eventId: string;
  /** Up to when things count for this event. */
  until: Date;
  isNewest: boolean;
  /** How many players came; null when that wasn't kept. */
  came: number | null;
  /** The name of a place at a moment: a module while it was played behind that door. */
  placeOf(roomUrl: string, at: Date): Promise<string>;
}

/** One card on the News Board. `{2026-12-26T20:00:00.000Z}` stands for the reader's own time. */
export interface NewsItem {
  /** What kind of thing it is, before the rest. */
  tag?: string;
  note?: string;
  isNow?: boolean;
  title: string;
  link?: string;
  /** Its time: `{... zone}` adds the zone, and `{... day}` leaves out the hour. */
  when?: string;
  text?: string;
  small?: string;
}
export interface NewsSection {
  title: string;
  items: readonly NewsItem[];
  /** Said when there are no items. */
  empty?: string;
  more?: { label: string; url: string };
}

export interface EventRules {
  events?: EventAnswers;
  /** On an open site: a condition on players, for whom the game report counts. */
  reportsOn?: ReturnType<typeof sql>;
  /** The page where players see the event and sign up. Default: none, and nothing links to one. */
  eventPage?: { opens: string; frame: NonNullable<InboxItem["frame"]> };
  /** Staff's list of who is here, with more on each. Default: name, character and room. */
  whosHere?: {
    more(characterIds: readonly string[]): Promise<ReadonlyMap<string, object>>;
    /** On an open site: who is here instead of its visitors, who come and go. */
    insteadOfVisitors?(
      game: HostedGame | null,
      now: Date,
    ): Promise<ReadonlyArray<{ playerId: string; roomId: string }>>;
    /** The page that shows it, a browser module of the game's. */
    page?: { browserModule: string; css: string; body: string };
  };
  /** What else waits in a player's inbox. An item brings its own `frame` for what it opens. */
  inbox?: { items(session: Pick<Session, "player">): Promise<readonly InboxItem[]> };
  /** The News Board's other sections. Default: only what changed in the engine. */
  news?: { sections(now: Date): Promise<readonly NewsSection[]> };
  /** House rules staff switch for a town, at /town-rules under the manager. Default: none. */
  houseRules?: { managerRoutes(app: FastifyInstance): void };
  /** Notices, fonts, icon artists and licenses the credits page must carry for the game. */
  credits?: {
    /** At the top, such as that the game is made by fans. HTML the game wrote. */
    notice?: string;
    entries: ReadonlyArray<{ title: string; by: string; license: string; link?: string }>;
  };
}
