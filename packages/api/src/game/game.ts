/**
 * What the engine asks its game.
 *
 * The engine runs a town: rooms, talk, doors, papers, homes, NPCs, events. A game brings the
 * rules, the sheets and the setting. A game's own server file hands one `Game` to `startServer`,
 * and the engine asks it the questions below. Every part may be missing: a game that answers
 * nothing is a town for plain roleplay, and each question says what the engine does then.
 *
 * Three rules keep the wall:
 * - The engine never names a game's skill, resource, people or place, not even as a string it
 *   compares with. What a game answers is shown, or handed back to the game, as it came.
 * - Nothing here assumes how a game plays: no dice, no turns, no body or mind.
 * - What depends on what a player does or finds in the room is the engine's. What reads a
 *   character sheet is the game's.
 */
import type { Db } from "@manytowns/db";
import type { GameProps } from "@manytowns/wa-maps/src/game-props.ts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { PropPresentationTaxonomy } from "../asset-registry/prop-taxonomy.ts";
import type { ApiConfig, WorldLists } from "../config.ts";
import type { InteractionPromptLayout } from "../interaction-prompt.ts";
import type { MeetingLists } from "../game-host.ts";
import type { GameFeedbacks } from "../game-feedback.ts";
import type { GuideCalls } from "../guide-calls.ts";
import type { Papers } from "../papers.ts";
import type { GameCharacterParts } from "../lpc-catalog.ts";
import type { PlotCards } from "../plot-cards.ts";
import type { EventRules } from "./events.ts";
import type { Figures } from "./figures.ts";
import type { MapRules } from "./maps.ts";
import type { NavigationRules } from "./navigation.ts";
import type { PeopleRules } from "./people.ts";
import type { RoomRules } from "./rooms.ts";
import type { TownRules } from "./town.ts";
import type { VisitorRules } from "./visitors.ts";
import type { SoundscapeRules } from "./soundscape.ts";

/** Somebody signed in, in the room the server saw them enter. */
export interface Session {
  player: { id: string; authentikSub: string; isStaff: boolean; isGm: boolean };
  /** "maps/*.wam" of the room. */
  roomId: string;
  roomUrl: string;
}

/** What a game has to work with. */
export interface Engine<Config extends ApiConfig = ApiConfig> {
  app: FastifyInstance;
  /** The engine's settings, and the game's own when its server file read any. */
  config: Config;
  db: Db;
  /** Who asks, from the token their room gave them; null when it is not good. */
  sessionOf(request: FastifyRequest): Promise<Session | null>;
  /** Who asks, from any page of the site. */
  playerOf(request: FastifyRequest): Promise<Session["player"] | null>;
  /** Where people stand in a room, and having them turn, sit, stay put or go unseen. */
  figures: Figures;
  /** What the kinds of things in the prop list are called. */
  propTaxonomy: PropPresentationTaxonomy;
  /** For what failed and can wait. */
  warn(error: unknown, message: string): void;
}

/** The engine's parts a game's pages work with. */
export interface EngineParts {
  papers: Papers;
  plotCards: PlotCards;
  guideCalls: GuideCalls;
  feedback: GameFeedbacks;
  /** Puts a player on the lists of the meetings that are open to them. */
  joinMeetings: MeetingLists;
}

/** A page of the game's own that opens over the town, with a button in every room. */
export interface GameScreen {
  /** Under /chat, and the key the button is known by. */
  path: string;
  title: string;
  /** Under `path`. */
  icon: string;
  isForStaff?: boolean;
}

export interface GameParts
  extends
    RoomRules,
    PeopleRules,
    TownRules,
    EventRules,
    MapRules,
    VisitorRules,
    NavigationRules,
    SoundscapeRules {
  /** Defaults for the player's controls. The host and player may choose differently. */
  ui?: {
    interactionPrompt?: {
      /** How touch screens offer an action. Default: a prompt at the bottom. */
      touchLayout?: InteractionPromptLayout;
    };
  };
  /**
   * The game's own pages and answers, under /chat. Whatever needs a scope of its own, such as
   * what only another server asks, goes on `engine.app` in `open`.
   */
  routes?(app: FastifyInstance, parts: EngineParts): void;
  /** Its browser modules, by the name they have under /chat/mod, such as "rp-sheet". */
  browserModules?: ReadonlyArray<readonly [name: string, file: URL]>;
  /**
   * @deprecated Nothing reads it. The buttons in every room are `maps.inEveryRoom.screens`.
   */
  screens?: readonly GameScreen[];
  /** Added to the chat panel: a bar over the talk, with class "rp-strip", and what it loads. */
  chatPanel?: { strip: string; modules: readonly string[] };
  /** Before the engine writes anything. A throw stops the start. */
  beforeReady?(): Promise<void>;
  /** Once the engine's own tables are ready, and before anybody is let in. */
  onReady?(): Promise<void>;
}

export interface Game<Config extends ApiConfig = ApiConfig> {
  /** As its folder is called, such as "blank". For the log. */
  name: string;
  /** What the site is called, and the line under it. Default: Manytowns. */
  site?: {
    name: string;
    tagline: string;
    /**
     * The setting it is played in, such as "old-mill". Worlds that say the same are meant to find each
     * other (routes/world.ts). Default: a world by itself.
     */
    setting?: string;
    /**
     * A page at /about for whoever has never been here: what Manytowns is, the first steps, and what a
     * setting adds. Meant for a town without a setting. Default: none.
     */
    hasAboutPage?: boolean;
    /** Nobody pays to play here, and the page at /about says so. Default: it says nothing about money. */
    isFree?: boolean;
    /** How it finds other worlds and is found. Default: it reports in, and can be found. */
    worldLists?: WorldLists;
  };
  /** Props of its own, of its setting and of the engine's packs, as readGameProps (packages/wa-maps/src/read-game-props.ts) reads them. */
  props?: GameProps;
  /** Character parts, skins and builds of its own, as readGameCharacterParts (characters.ts) reads them. */
  characterParts?: GameCharacterParts;
  /** An address as it may be written to the log, when the game has addresses with a key in them. */
  hideInLog?(url: string): string;
  /** Called once for each app. Starts nothing that `app`'s own onClose does not stop. */
  open(engine: Engine<Config>): GameParts;
}

/** A game that answers nothing. */
export const NO_GAME: Game = { name: "none", open: () => ({}) };
