/** What the game report screen is told (game-report.ts). Types only. */
import type { GameFeedback } from "./rp-game-feedback-view.ts";

export interface ReportPerson {
  /** The player's own name. */
  name: string;
  character: string;
}

export type Tally = [name: string, count: number];

export interface ReportModule {
  id: string;
  name: string;
  startsAt: string;
  /** Null while it is still being played. */
  minutes: number | null;
  runner: string;
  /** Null when who came was not kept. */
  played: ReportPerson[] | null;
  /** Null for no limit. */
  seats: number | null;
  /** How its sheet says it could end. */
  endings: string[];
  /** What its sheet says to write down afterwards. */
  ask: string;
  ending: string;
  happened: string;
  /** The line the town heard. */
  town: string;
}

/** What the written sheet of a module says, when the game has one. */
export interface ModuleSheet {
  /** How it could end. */
  endings: string[];
  /** What to write down afterwards. */
  ask: string;
}

/** A list folded away under its title. */
export interface ReportFold {
  id: string;
  title: string;
  count?: string | number;
  /** Each line, and what stands at its right end. */
  lines: ReadonlyArray<readonly [text: string, right?: string]>;
}

export interface GameReportPart {
  /** What staff still have to do, and the screen for it. */
  toDo: ReadonlyArray<{ id: string; text: string; opens: string }>;
  /** Beside how many came and how many modules ran. */
  numbers: ReadonlyArray<{ count: number; words: string }>;
  /** Under Players, and under everything else. */
  players: readonly ReportFold[];
  rest: readonly ReportFold[];
  /** By module. */
  modules: Readonly<Record<string, readonly ReportFold[]>>;
  /** For the copied text, naming nobody: beside who came, and beside what was cancelled. */
  text: { top: readonly string[]; end: readonly string[] };
}

export interface GameReport {
  id: string;
  name: string;
  startsAt: string;
  endsAt: string;
  isOver: boolean;
  modules: ReportModule[];
  cancelled: string[];
  /** Null when it was not kept: a game from before the game kept it. */
  players: {
    came: ReportPerson[];
    missed: ReportPerson[];
    /** Came, but sat at no module's table, ran none and played no NPC. */
    idle: ReportPerson[];
  } | null;
  /** What the game's own rules add. */
  own: GameReportPart;
  npcs: Array<{ player: string; npc: string; minutes: number }>;
  calls: {
    count: number;
    /** Minutes until a Guide took it. Null when none was taken. */
    usual: number | null;
    longest: number | null;
    by: Array<["rules" | "death" | "break" | "other", number]>;
  };
  /** What players said about it. Null while nobody can have. */
  feedback: GameFeedback | null;
  notes: string;
}

export interface ReportScreen {
  /** The games there have been, newest first. */
  games: Array<{ id: string; name: string }>;
  report: GameReport | null;
}
