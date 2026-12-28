/**
 * What the town hears about a game's modules, and where: the News Board, an NPC who
 * calls the news, and the Game night schedule. Staff pick the places for each game.
 *
 * The line itself is `modules.outcome`, which the runner writes on ending the module
 * and staff can add or change afterwards. It is out as soon as the module is over.
 */
import { and, asc, eq, isNotNull, schema, type Db, type TownWordSettings } from "@manytowns/db";
import type { WordView } from "./chat/rp-run-game.ts";
import { currentGame, latestGame } from "./game-host.ts";
import { stateOf } from "./game-schedule.ts";
import { line, OUTCOME_MAX, RunError, type Body } from "./run-error.ts";

export const INTRO_MAX = 60;
const ADDED_MAX = 12;
/** How many of the newest lines the caller goes round. */
const CALLED = 3;
const PLACES = ["board", "caller", "schedule"] as const;

const USUAL: TownWordSettings = {
  board: true,
  caller: true,
  schedule: true,
  callerKey: null,
  intro: "",
  leftOut: [],
  added: [],
};

type GameRow = typeof schema.events.$inferSelect;

export const wordSettings = (game: Pick<GameRow, "townWord">): TownWordSettings => ({
  ...USUAL,
  ...game.townWord,
});

/** What came of the game's finished modules, newest first. */
async function heard(db: Db, gameId: string, now: Date) {
  const rows = await db.query.modules.findMany({
    where: and(eq(schema.modules.eventId, gameId), isNotNull(schema.modules.outcome)),
  });
  return rows
    .filter((row) => stateOf(row, now) === "over")
    .map((row) => ({
      id: row.id,
      name: row.name,
      text: row.outcome!,
      at: row.outcomeAt ?? row.updatedAt,
    }))
    .sort((a, b) => b.at.getTime() - a.at.getTime());
}

export interface Caller {
  key: string;
  name: string;
  /** Everything it says on its rounds, in order. */
  lines: string[];
}

/** The NPCs on duty whose routine has them say something, which is where news can go. */
async function callers(db: Db): Promise<Caller[]> {
  const { npcRuntimes, npcScenarios, characters } = schema;
  const rows = await db
    .select({
      key: npcRuntimes.key,
      name: characters.name,
      document: npcScenarios.document,
    })
    .from(npcRuntimes)
    .innerJoin(npcScenarios, eq(npcScenarios.key, npcRuntimes.scenarioKey))
    .innerJoin(characters, eq(characters.id, npcRuntimes.characterId))
    .where(and(eq(npcRuntimes.enabled, true), eq(npcScenarios.enabled, true)))
    .orderBy(asc(characters.name), asc(npcRuntimes.key));
  return rows
    .map(({ key, name, document }) => ({ key, name, lines: spokenLines(document) }))
    .filter(({ lines }) => lines.length > 0);
}

function spokenLines(document: Record<string, unknown>): string[] {
  const steps = Array.isArray(document.steps) ? document.steps : [];
  return [
    ...new Set(
      steps.flatMap((step: { type?: unknown; message?: unknown }) =>
        step.type === "say" && typeof step.message === "string" ? [step.message] : [],
      ),
    ),
  ];
}

const isCrier = ({ name }: Caller): boolean => /\bcrier\b/iu.test(name);

/** The NPC staff picked, or else the town's crier. Nobody else starts calling by themselves. */
const chosen = (all: Caller[], { callerKey }: TownWordSettings): Caller | undefined =>
  all.find(({ key }) => key === callerKey) ?? all.find(isCrier);

/** For the runner, before they write a line: where it will go. */
export async function whereWordGoes(db: Db, game: GameRow): Promise<string> {
  const settings = wordSettings(game);
  const caller = settings.caller ? chosen(await callers(db), settings) : undefined;
  const places = [
    settings.board && "the News Board",
    caller && (isCrier(caller) ? "the Crier" : caller.name),
    settings.schedule && "the schedule",
  ].filter((place) => typeof place === "string");
  if (places.length === 0) return "Nobody sees it in this game except staff.";
  const last = places.pop();
  return `It goes to ${places.length > 0 ? `${places.join(", ")} and ` : ""}${last}.`;
}

/** The lines on the News Board, newest first; none while a game keeps them off it. */
export async function boardWord(
  db: Db,
  now = new Date(),
): Promise<Array<{ text: string; at: string }>> {
  const game = await latestGame(db, now);
  if (!game || !wordSettings(game).board) return [];
  return (await heard(db, game.id, now)).map(({ text, at }) => ({ text, at: at.toISOString() }));
}

/**
 * What this NPC calls out in place of its usual round, or null when it keeps to that:
 * no game is on, the game has nobody calling the news, or somebody else calls it.
 */
export async function wordFor(
  db: Db,
  key: string,
  now = new Date(),
): Promise<{ news: string[]; usual: string[] } | null> {
  const game = await currentGame(db, now);
  if (!game || game.startsAt! > now) return null;
  const settings = wordSettings(game);
  if (!settings.caller) return null;
  const caller = chosen(await callers(db), settings);
  if (caller?.key !== key) return null;
  const news = (await heard(db, game.id, now)).slice(0, CALLED);
  return {
    news: news.map(({ text }) => [settings.intro, text].filter(Boolean).join(" ")),
    usual: [...caller.lines.filter((text) => !settings.leftOut.includes(text)), ...settings.added],
  };
}

/** The part of the staff screen about all this. */
export async function wordView(db: Db, now: Date): Promise<WordView | null> {
  const game = await latestGame(db, now);
  if (!game) return null;
  const settings = wordSettings(game);
  const [lines, all] = await Promise.all([heard(db, game.id, now), callers(db)]);
  const caller = chosen(all, settings);
  return {
    game: game.name,
    board: settings.board,
    caller: settings.caller,
    schedule: settings.schedule,
    intro: settings.intro,
    callers: all.map(({ key, name }) => ({ key, name })),
    callerKey: caller?.key ?? null,
    usual: (caller?.lines ?? []).map((text) => ({
      text,
      isOn: !settings.leftOut.includes(text),
    })),
    added: settings.added,
    lines: lines.map(({ at, ...rest }) => ({ ...rest, at: at.toISOString() })),
  };
}

/** Make one of staff's changes to this; null when `body` asks for something else. */
export async function changeWord(db: Db, body: Body, now: Date): Promise<string | null> {
  switch (body.do) {
    case "word":
      return setLine(db, body, now);
    case "word-place": {
      const place = PLACES.find((known) => known === body.place);
      if (!place) throw new RunError("We don't know that one. Reload and try again.");
      await saveSettings(db, now, () => ({ [place]: body.on === true }));
      return "Saved.";
    }
    case "word-intro": {
      const intro = line(body, "text", INTRO_MAX);
      await saveSettings(db, now, () => ({ intro }));
      return "Saved.";
    }
    case "word-caller": {
      const caller = (await callers(db)).find(({ key }) => key === body.key);
      if (!caller) throw new RunError("They aren't on duty any more. Pick somebody else.");
      await saveSettings(db, now, () => ({ callerKey: caller.key, leftOut: [] }));
      return `${caller.name} calls the news.`;
    }
    case "word-usual": {
      const { text } = body;
      if (typeof text !== "string") throw new RunError("Pick a line first.");
      await saveSettings(db, now, ({ leftOut }) => {
        const others = leftOut.filter((other) => other !== text);
        return { leftOut: body.on === true ? others : [...others, text].slice(-100) };
      });
      return "Saved.";
    }
    case "word-add": {
      const text = line(body, "text", OUTCOME_MAX);
      if (!text) throw new RunError("Type the line first.");
      await saveSettings(db, now, ({ added }) => {
        if (added.includes(text)) throw new RunError("That line is already there.");
        if (added.length >= ADDED_MAX) {
          throw new RunError(`${ADDED_MAX} lines is the most for one game. Remove one first.`);
        }
        return { added: [...added, text] };
      });
      return "Added for this game.";
    }
    case "word-drop":
      await saveSettings(db, now, ({ added }) => ({
        added: added.filter((text) => text !== body.text),
      }));
      return "Removed.";
    default:
      return null;
  }
}

async function saveSettings(
  db: Db,
  now: Date,
  change: (settings: TownWordSettings) => Partial<TownWordSettings>,
): Promise<void> {
  const game = await latestGame(db, now);
  if (!game) throw new RunError("No game is set up here any more.");
  await db.transaction(async (tx) => {
    // Two staff changing different things at once must both be kept.
    const [row] = await tx
      .select({ townWord: schema.events.townWord })
      .from(schema.events)
      .where(eq(schema.events.id, game.id))
      .for("update");
    const settings = wordSettings({ townWord: row?.townWord ?? null });
    await tx
      .update(schema.events)
      .set({ townWord: { ...settings, ...change(settings) }, updatedAt: now })
      .where(eq(schema.events.id, game.id));
  });
}

/** Add, change or take down what the town heard about one thing on the schedule. */
async function setLine(db: Db, body: Body, now: Date): Promise<string> {
  const outcome = line(body, "text", OUTCOME_MAX) || null;
  const game = await latestGame(db, now);
  const items = game
    ? await db.query.modules.findMany({ where: eq(schema.modules.eventId, game.id) })
    : [];
  const item = items.find(({ id }) => id === body.item);
  if (!item) throw new RunError("That isn't on the schedule any more.");
  await db
    .update(schema.modules)
    .set({
      outcome,
      outcomeAt: outcome === null ? null : (item.outcome && item.outcomeAt) || now,
      updatedAt: now,
    })
    .where(eq(schema.modules.id, item.id));
  return outcome ? "Saved. The town hears the new line." : "Taken down.";
}
