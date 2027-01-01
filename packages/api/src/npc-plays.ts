/**
 * Who is playing which NPC right now, and who was.
 *
 * A play is one person as one NPC, from stepping in to stepping out. The person's
 * game says every half minute that it is still there; one that goes quiet no longer
 * counts, so a dropped connection never keeps an NPC from anybody else.
 *
 * A town NPC that walks its own rounds also has its stage held in `npc_runtimes`
 * while somebody plays it, which is what makes the supervisor take its body away
 * (the same hold a GM takes on the manager's NPC page).
 */
import { and, desc, eq, inArray, isNull, schema, sql, type Db } from "@manytowns/db";
import { wornNames } from "./worn-looks.ts";
import type { TownRules } from "./game/town.ts";

const { npcPlays, npcRuntimes } = schema;

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbLike = Db | Tx;
export type EndedBy = NonNullable<(typeof npcPlays.$inferSelect)["endedBy"]>;
export type PlayNotice = NonNullable<TownRules["npcs"]>["played"];
type Notice = Parameters<NonNullable<PlayNotice>>[0];
const observers = new WeakMap<DbLike, PlayNotice>();
type QueuedNotice = { notice: Notice; tell?: PlayNotice };
const pending = new WeakMap<DbLike, QueuedNotice[]>();

/** The same database is used by the room and manager routes. */
export function observePlays(db: Db, tell: PlayNotice): void {
  observers.set(db, tell);
}

export async function tellPlay(tell: PlayNotice, notice: Notice): Promise<void> {
  try {
    await tell?.(notice);
  } catch (error) {
    console.error("The game could not hear about an NPC play", error);
  }
}

/** A refused or rolled-back change must never tell the game that somebody stepped out. */
export async function playTransaction<T>(db: Db, work: (tx: Tx) => Promise<T>): Promise<T> {
  const notices: QueuedNotice[] = [];
  const result = await db.transaction(async (tx) => {
    pending.set(tx, notices);
    try {
      return await work(tx);
    } finally {
      pending.delete(tx);
    }
  });
  for (const { notice, tell } of notices) await tellPlay(tell ?? observers.get(db), notice);
  return result;
}

/** The reason on a stage held from inside the game, which tells it from a GM's own hold. */
export const IN_GAME_HOLD = "Played from inside the game";
const QUIET = sql`interval '3 minutes'`;
/** How long after somebody steps out a report on the NPC still finds them. */
const REPORTABLE_AFTER = sql`interval '15 minutes'`;

/** Still open, heard from lately, and nobody has taken the stage out from under it. */
export const standingPlay = sql<boolean>`(${npcPlays.endedAt} IS NULL
  AND ${npcPlays.seenAt} > now() - ${QUIET}
  AND NOT EXISTS (
    SELECT 1 FROM ${npcRuntimes} AS stage
    WHERE stage.character_id = ${npcPlays.characterId}
      AND stage.possessed_by_player_id IS DISTINCT FROM ${npcPlays.playerId}))`;

/** A GM's own hold from the manager. The ones written here count only through their play. */
export const managerHold = sql<boolean>`(${npcRuntimes.possessionExpiresAt} > now()
  AND ${npcRuntimes.possessionReason} <> ${IN_GAME_HOLD})`;

/** Everybody the world sees as an NPC: `player_id`, `character_id`. */
export const playedCharacters = sql`(
  SELECT ${npcPlays.playerId} AS player_id, ${npcPlays.characterId} AS character_id
  FROM ${npcPlays} WHERE ${standingPlay}
  UNION
  SELECT ${npcRuntimes.possessedByPlayerId}, ${npcRuntimes.characterId}
  FROM ${npcRuntimes} WHERE ${managerHold})`;

/** Let go of any stage these people hold, so the NPC goes back to its rounds. */
async function releaseStages(
  db: DbLike,
  playerIds: string[],
  only?: { inGame: true },
): Promise<void> {
  await db
    .update(npcRuntimes)
    .set({
      possessedByPlayerId: null,
      possessionStartedAt: null,
      possessionExpiresAt: null,
      possessionReason: null,
      supervisorLaunchId: null,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        inArray(npcRuntimes.possessedByPlayerId, playerIds),
        only && eq(npcRuntimes.possessionReason, IN_GAME_HOLD),
      ),
    );
}

/** End these people's plays. Their game notices within half a minute and changes them back. */
export async function endPlays(
  db: DbLike,
  playerIds: string[],
  endedBy: EndedBy,
  tell?: PlayNotice,
  onlyPlayId?: string,
): Promise<void> {
  if (playerIds.length === 0) return;
  const ended = await db
    .update(npcPlays)
    .set({
      endedAt: sql`now()`,
      endedBy,
      arriveX: sql`${npcPlays.ownX}`,
      arriveY: sql`${npcPlays.ownY}`,
    })
    .where(
      and(
        inArray(npcPlays.playerId, playerIds),
        isNull(npcPlays.endedAt),
        onlyPlayId === undefined ? undefined : eq(npcPlays.id, onlyPlayId),
      ),
    )
    .returning({ playerId: npcPlays.playerId, id: npcPlays.partId, name: npcPlays.name });
  // Somebody stepping out themselves lets go of everything, a hold from the manager too.
  const released = onlyPlayId === undefined ? playerIds : ended.map(({ playerId }) => playerId);
  if (released.length > 0)
    await releaseStages(db, released, endedBy === "player" ? undefined : { inGame: true });
  for (const { playerId, id, name } of ended) {
    const notice: Notice = { playerId, npc: { id, name }, action: "out", why: endedBy };
    const queue = pending.get(db);
    if (queue) queue.push({ notice, tell });
    else await tellPlay(tell ?? observers.get(db), notice);
  }
}

/** Free the NPCs of everybody who has gone quiet. */
export async function sweepQuietPlays(db: Db, tell?: PlayNotice): Promise<void> {
  const quiet = await db
    .select({ playerId: npcPlays.playerId })
    .from(npcPlays)
    .where(and(isNull(npcPlays.endedAt), sql`NOT ${standingPlay}`));
  if (quiet.length === 0) return;
  await playTransaction(db, (tx) =>
    endPlays(
      tx,
      quiet.map(({ playerId }) => playerId),
      "gone",
      tell,
    ),
  );
}

/** Hold a town NPC's stage for this player. False when somebody else has it. */
export async function holdStage(tx: Tx, runtimeId: string, playerId: string): Promise<boolean> {
  const held = await tx
    .update(npcRuntimes)
    .set({
      possessedByPlayerId: playerId,
      possessionStartedAt: sql`now()`,
      possessionExpiresAt: sql`now() + interval '1 day'`,
      possessionReason: IN_GAME_HOLD,
      // A session and a hold exclude each other, and a new launch id makes the
      // supervisor's own body leave (see takeStage in routes/manager/npc-runtimes.ts).
      supervisorSessionUuid: null,
      supervisorLaunchId: sql`gen_random_uuid()`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(npcRuntimes.id, runtimeId), isNull(npcRuntimes.possessedByPlayerId)))
    .returning({ id: npcRuntimes.id });
  return held.length === 1;
}

/**
 * The person who was just seen under this name, for a report made after they stepped
 * out of an NPC, took a disguise off, or put one on. Null when it was nobody, or more
 * than one person.
 */
export async function lastSeenAs(
  db: Db,
  name: string,
  askingPlayerId: string,
): Promise<string | null> {
  const { rows } = await db.execute<{ playerId: string }>(sql`
    SELECT DISTINCT seen.player_id AS "playerId" FROM (
      SELECT player_id, name, coalesce(ended_at, seen_at) AS until FROM ${npcPlays}
      UNION ALL
      SELECT player_id, name, until FROM ${wornNames()} AS worn
    ) AS seen
    WHERE lower(seen.name) = lower(${name})
      AND seen.player_id <> ${askingPlayerId}
      AND seen.until > now() - ${REPORTABLE_AFTER}
    LIMIT 2`);
  return rows.length === 1 ? rows[0]!.playerId : null;
}

/** Whether this player has ever been seen under this name: an NPC's, or a disguise's. */
export async function hasPlayed(db: Db, playerId: string, name: string): Promise<boolean> {
  const { rows } = await db.execute(sql`
    SELECT 1 FROM (
      SELECT player_id, name FROM ${npcPlays} UNION ALL
      SELECT player_id, name FROM ${wornNames()} AS worn WHERE NOT is_own
    ) AS seen
    WHERE seen.player_id = ${playerId} AND lower(seen.name) = lower(${name})
    LIMIT 1`);
  return rows.length > 0;
}

/** What a player was playing around a moment, for staff reading a report about them. */
export async function playedAround(db: Db, playerId: string, at: Date) {
  const moment = at.toISOString();
  return db
    .select({ name: npcPlays.name, startedAt: npcPlays.startedAt, endedAt: npcPlays.endedAt })
    .from(npcPlays)
    .where(
      and(
        eq(npcPlays.playerId, playerId),
        sql`${npcPlays.startedAt} <= ${moment}::timestamptz`,
        sql`coalesce(${npcPlays.endedAt}, 'infinity') > ${moment}::timestamptz - ${REPORTABLE_AFTER}`,
      ),
    )
    .orderBy(desc(npcPlays.startedAt));
}
