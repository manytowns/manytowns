/**
 * Calling for a Guide. A player has one call at a time; only staff see it, with who is
 * asking and the room they are in. It ends when the player takes it back, the Guide
 * who took it marks it done, or the player's game stops asking after it.
 */
import type { Db } from "@manytowns/db";
import { and, asc, eq, isNull, schema, sql } from "@manytowns/db";
import type { GuideView } from "./chat/rp-guide.ts";
import type { ApiConfig } from "./config.ts";
import { Refusal, type TownRules } from "./game/town.ts";
import { roomNameByPath } from "./registry/db-registry.ts";
import { classifyMapStorageRoomPathname } from "./registry/room-path.ts";

export const GUIDE_WHYS = ["rules", "death", "break", "other"] as const;
export const GUIDE_NOTE_MAX = 300;
/** A player's game asks after their call every half minute; this long without is gone. */
const GONE = "3 minutes";

/** Something the person can put right themselves; the message is shown to them. */
export class GuideError extends Refusal {}

type Why = (typeof GUIDE_WHYS)[number];
const open = isNull(schema.guideCalls.endedAt);
const openOf = (playerId: string) => and(eq(schema.guideCalls.playerId, playerId), open);

export function createGuideCalls(
  db: Db,
  config: Pick<ApiConfig, "playUrl">,
  { guide }: Pick<TownRules, "guide"> = {},
) {
  /** What the players of these accounts are called in the game. */
  async function names(playerIds: string[]): Promise<Map<string, string>> {
    if (playerIds.length === 0) return new Map();
    const rows = await db.execute<{ id: string; name: string | null }>(sql`
      select p.id, c.name
      from ${schema.players} p
      left join ${schema.playerCharacterSelections} s on s.player_id = p.id
      left join ${schema.characters} c on c.id = s.character_id
      where p.id in (${sql.join(
        playerIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`);
    return new Map(rows.rows.map((row) => [row.id, row.name ?? "A player"]));
  }

  async function whereIs(roomUrl: string): Promise<string> {
    const room = classifyMapStorageRoomPathname(new URL(roomUrl, config.playUrl).pathname);
    return (room.kind === "local" && (await roomNameByPath(db, room.roomPath))) || "Somewhere";
  }

  /** What the game knows of these calls. */
  const about = async (calls: ReadonlyArray<{ id: string }>) =>
    (calls.length > 0 && (await guide?.about?.(calls.map(({ id }) => id)))) ||
    new Map<string, never>();

  const endGone = () =>
    db
      .update(schema.guideCalls)
      .set({ endedAt: new Date(), endedBy: "gone" })
      .where(and(open, sql`${schema.guideCalls.seenAt} < now() - ${GONE}::interval`));

  return {
    /**
     * Asked by every game each half minute. For the caller it keeps their call alive and
     * in the room they are in; staff are told how many are waiting.
     */
    async now(player: { id: string; isStaff: boolean; isGm: boolean }, roomUrl: string) {
      // First, so that somebody who comes back after a while starts without a call.
      await endGone();
      const [mine] = await db
        .update(schema.guideCalls)
        .set({ seenAt: new Date(), roomUrl })
        .where(openOf(player.id))
        .returning({ takenAt: schema.guideCalls.takenAt });
      if (!player.isStaff && !player.isGm) return mine ? { taken: mine.takenAt !== null } : null;
      const waiting = await db
        .select({ id: schema.guideCalls.id })
        .from(schema.guideCalls)
        .where(and(open, isNull(schema.guideCalls.takenBy)))
        .orderBy(asc(schema.guideCalls.calledAt));
      return {
        ...(mine ? { taken: mine.takenAt !== null } : {}),
        waiting: waiting.length,
        newest: waiting.at(-1)?.id ?? null,
      };
    },

    async view(player: { id: string; isStaff: boolean; isGm: boolean }): Promise<GuideView> {
      await endGone();
      const mine = await db.query.guideCalls.findFirst({ where: openOf(player.id) });
      const own = mine
        ? {
            ...(await about([mine])).get(mine.id),
            why: mine.why,
            note: mine.note,
            taken: mine.takenAt !== null,
          }
        : null;
      if (!player.isStaff && !player.isGm) return { staff: false, mine: own };
      const rows = await db.query.guideCalls.findMany({
        where: open,
        orderBy: asc(schema.guideCalls.calledAt),
      });
      const called = await names([
        ...new Set(
          rows.flatMap(({ playerId, takenBy }) => [playerId, ...(takenBy ? [takenBy] : [])]),
        ),
      ]);
      const more = await about(rows);
      const now = Date.now();
      return {
        staff: true,
        mine: own,
        calls: await Promise.all(
          rows.map(async (row) => ({
            ...more.get(row.id),
            id: row.id,
            why: row.why,
            note: row.note,
            by: called.get(row.playerId)!,
            where: await whereIs(row.roomUrl),
            roomUrl: row.roomUrl,
            minutes: Math.max(0, Math.floor((now - row.calledAt.getTime()) / 60_000)),
            takenBy: row.takenBy ? called.get(row.takenBy)! : null,
            mine: row.takenBy === player.id,
          })),
        ),
      };
    },

    async call(playerId: string, why: unknown, roomUrl: string): Promise<void> {
      const known = GUIDE_WHYS.find((one) => one === why);
      if (!known) throw new GuideError("Pick what it is about.");
      await endGone();
      await db
        .insert(schema.guideCalls)
        .values({ playerId, why: known satisfies Why, roomUrl })
        .onConflictDoNothing();
    },

    async addNote(playerId: string, text: unknown): Promise<void> {
      const note = typeof text === "string" ? text.replace(/\s+/gu, " ").trim() : "";
      if (!note) throw new GuideError("Type the note first.");
      if (note.length > GUIDE_NOTE_MAX) {
        throw new GuideError(`Keep it to ${GUIDE_NOTE_MAX} characters.`);
      }
      await db.update(schema.guideCalls).set({ note }).where(openOf(playerId));
    },

    async takeBack(playerId: string): Promise<void> {
      await db
        .update(schema.guideCalls)
        .set({ endedAt: new Date(), endedBy: "player" })
        .where(openOf(playerId));
    },

    /** A Guide takes a call, also from a Guide who has it and can't get to it. */
    async take(id: string, staffId: string): Promise<void> {
      const [taken] = await db
        .update(schema.guideCalls)
        .set({ takenBy: staffId, takenAt: new Date() })
        .where(and(eq(schema.guideCalls.id, id), open))
        .returning({ id: schema.guideCalls.id });
      if (!taken) throw new GuideError("That call has ended.");
    },

    /** Only the Guide who took it can close it, so none is waved away unanswered. */
    async done(id: string, staffId: string): Promise<void> {
      const [ended] = await db
        .update(schema.guideCalls)
        .set({ endedAt: new Date(), endedBy: "guide" })
        .where(and(eq(schema.guideCalls.id, id), open, eq(schema.guideCalls.takenBy, staffId)))
        .returning({ id: schema.guideCalls.id });
      if (!ended) throw new GuideError("Take the call first.");
    },
  };
}

export type GuideCalls = ReturnType<typeof createGuideCalls>;
