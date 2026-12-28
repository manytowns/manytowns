/**
 * What players say about a game once it is over. The Virtual Play Guide (p.40) wants room for
 * that in the wrap-up, with the weight on what went well; the questions are ours. Staff read the
 * answers on the game report, with a name only where the player put it there.
 */
import { and, desc, eq, gte, isNull, lte, schema, sql, type Db } from "@manytowns/db";
import type { FeedbackPart, FeedbackView, GameFeedback } from "./chat/rp-game-feedback-view.ts";
import type { ApiConfig } from "./config.ts";
import { playerName } from "./npc-parts.ts";
import { RunError, type Body } from "./run-error.ts";
import { DRAWS, readSaid, type Question, type Said } from "./survey.ts";

const { events, gameAttendance, gameFeedback, modules, players } = schema;

/** Somebody who looked in for a moment did not come to the game. */
export const CAME_SECONDS = 10 * 60;
/** The last hour is the wrap-up, when staff can ask everybody to fill it in. */
const WRAP_UP = sql`interval '1 hour'`;
const STAYS_OPEN = sql`interval '14 days'`;
export const FEEDBACK_PATH = "/feedback";

const MODULES = "modules";
const HOW_GOOD = ["Bad", "So-so", "Good", "Great"] as const;

const QUESTIONS: readonly Question[] = [
  { id: "all", kind: "one", text: "How was it, all in all?", options: HOW_GOOD },
  {
    id: MODULES,
    kind: "rows",
    text: "The modules you played",
    options: HOW_GOOD,
    rows: {},
  },
  { id: "best", kind: "text", text: "What was the best part?" },
  { id: "better", kind: "text", text: "What would have made it better?" },
  {
    id: "went",
    kind: "rows",
    text: "Was it like this for you?",
    hint: "Skip what you can't judge.",
    options: ["No", "Not really", "Mostly", "Yes"],
    rows: {
      busy: "There was enough to do",
      find: "I knew what was on and where to go",
      mattered: "What my character did mattered",
      rules: "The rules and fights ran smoothly",
      welcome: "I felt welcome",
      ran: "It ran well on my computer or phone",
    },
  },
  {
    id: "more",
    kind: "two",
    text: "What do you want more of next time?",
    hint: "Pick up to two.",
    options: DRAWS,
  },
];

/** With a row for each of these modules, or without the question when there are none. */
const questionsFor = (played: Array<{ id: string; name: string }>): Question[] =>
  QUESTIONS.flatMap((question): Question[] => {
    if (question.id !== MODULES || question.kind !== "rows") return [question];
    if (played.length === 0) return [];
    return [{ ...question, rows: Object.fromEntries(played.map(({ id, name }) => [id, name])) }];
  });

interface Asker {
  id: string;
  isStaff: boolean;
  isGm: boolean;
}

export function createGameFeedback(
  db: Db,
  config: Pick<ApiConfig, "appExternalUrl">,
  isOpenSite = false,
  clock: () => Date = () => new Date(),
) {
  /** The newest game this player came to that can still be answered for. */
  async function theirs(player: Asker) {
    if (player.isStaff || player.isGm) return undefined;
    const now = sql`${clock().toISOString()}::timestamptz`;
    const [row] = await db
      .select({
        id: events.id,
        name: events.name,
        tables: gameAttendance.tables,
        said: gameFeedback.said,
      })
      .from(gameAttendance)
      .innerJoin(events, eq(events.id, gameAttendance.eventId))
      .leftJoin(
        gameFeedback,
        and(eq(gameFeedback.eventId, events.id), eq(gameFeedback.playerId, player.id)),
      )
      .where(
        and(
          eq(gameAttendance.playerId, player.id),
          gte(gameAttendance.seconds, CAME_SECONDS),
          lte(events.endsAt, sql`${now} + ${WRAP_UP}`),
          gte(events.endsAt, sql`${now} - ${STAYS_OPEN}`),
        ),
      )
      .orderBy(desc(events.startsAt), desc(events.id))
      .limit(1);
    return row;
  }

  async function questionsAbout(game: { id: string; tables: Record<string, number> }) {
    const all = await db
      .select({ id: modules.id, name: modules.name })
      .from(modules)
      .where(and(eq(modules.eventId, game.id), isNull(modules.cancelledAt)))
      .orderBy(modules.startsAt, modules.name);
    return questionsFor(all.filter(({ id }) => Object.hasOwn(game.tables, id)));
  }

  return {
    /** The game to ask this player about, until they answer or say they'd rather not. */
    async waitsFor(player: Asker): Promise<string | null> {
      const game = await theirs(player);
      return game && !game.said ? game.name : null;
    },

    async view(player: Asker): Promise<FeedbackView> {
      if (player.isStaff || player.isGm) return { state: "staff" };
      const game = await theirs(player);
      if (!game) return { state: "nothing" };
      if (game.said && Object.keys(game.said).length > 0) return { state: "done", game: game.name };
      return { state: "ask", game: game.name, questions: await questionsAbout(game) };
    },

    /** Keep an answer. `skip` is somebody who would rather not say. */
    async answer(player: Asker, { form, skip }: Body): Promise<void> {
      const game = await theirs(player);
      if (!game) throw new RunError("This form has closed. Tell your game's staff instead.");
      const read = new URLSearchParams(typeof form === "string" ? form : "");
      const said: Said = skip === true ? {} : readSaid(await questionsAbout(game), read);
      if (skip !== true && Object.keys(said).length === 0) {
        throw new RunError("Answer at least one question first.");
      }
      const row = { said, isNamed: read.has("name"), saidAt: clock() };
      await db
        .insert(gameFeedback)
        .values({ eventId: game.id, playerId: player.id, ...row })
        .onConflictDoUpdate({
          target: [gameFeedback.eventId, gameFeedback.playerId],
          set: row,
          // Changing one's mind about answering is fine; an answer stays as it was sent.
          setWhere: eq(gameFeedback.said, {}),
        });
    },

    /** What players said about a game, for staff. Null while nobody can have said anything. */
    async read(
      game: { id: string; endsAt: Date },
      ran: Array<{ id: string; name: string }>,
    ): Promise<GameFeedback | null> {
      const rows = await db
        .select({
          said: gameFeedback.said,
          isNamed: gameFeedback.isNamed,
          displayName: players.displayName,
          email: players.email,
        })
        .from(gameFeedback)
        .innerJoin(players, eq(players.id, gameFeedback.playerId))
        .where(eq(gameFeedback.eventId, game.id))
        // Not in the order they came in, which would say who wrote what.
        .orderBy(sql`md5(${gameFeedback.playerId}::text || ${gameFeedback.eventId}::text)`);
      const answers = rows.filter(({ said }) => Object.keys(said).length > 0);
      if (answers.length === 0 && clock().getTime() < game.endsAt.getTime() - 60 * 60_000) {
        return null;
      }
      const parts = questionsFor(ran).flatMap((question): FeedbackPart[] => {
        const { id, text: title } = question;
        if (question.kind === "text") {
          const quotes = answers.flatMap(({ said, isNamed, ...who }) => {
            const text = said[id];
            return typeof text === "string" ? [{ text, by: isNamed ? playerName(who) : null }] : [];
          });
          return quotes.length > 0 ? [{ id, title, quotes }] : [];
        }
        const count = (is: (said: Said, option: string) => boolean) =>
          question.options.map((option) => answers.filter(({ said }) => is(said, option)).length);
        const { options } = question;
        const each =
          question.kind === "rows"
            ? Object.entries(question.rows).map(([row, name]) => ({
                id: row,
                name,
                counts: count(
                  (said, option) =>
                    (said[id] as Record<string, string> | undefined)?.[row] === option,
                ),
              }))
            : [
                {
                  id,
                  name: "",
                  counts: count((said, option) => [said[id]].flat().includes(option)),
                },
              ];
        const told = each.filter(({ counts }) => counts.some((many) => many > 0));
        return told.length > 0 ? [{ id, title, options, rows: told }] : [];
      });
      const link = isOpenSite ? null : new URL(FEEDBACK_PATH, config.appExternalUrl).href;
      return { answered: answers.length, parts, link };
    },
  };
}

export type GameFeedbacks = ReturnType<typeof createGameFeedback>;
