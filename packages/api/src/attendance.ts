/**
 * Who was at a game and whose tables they sat at, for the game report (game-report.ts).
 *
 * Every room's script asks for the game's news each half minute, and the time since the
 * last one is added up. Only minutes are kept, not where else somebody went, and nothing
 * for staff, for Guides, or for a runner at their own table.
 */
import { schema, sql, type Db } from "@manytowns/db";
import { moduleInRoom, type HostedGame } from "./game-host.ts";
import { stateOf } from "./game-schedule.ts";

const { gameAttendance, playerCharacterSelections } = schema;

/** A browser slows the script of a tab in the background to about once a minute. */
export const QUIET_MS = 3 * 60_000;

export async function noteAttendance(
  db: Db,
  { player, roomId }: { player: { id: string; isStaff: boolean; isGm: boolean }; roomId: string },
  game: HostedGame | null,
  now: Date,
): Promise<void> {
  if (!game || player.isStaff || player.isGm) return;
  if (now < game.row.startsAt!) return;
  const item = moduleInRoom(game, roomId, now);
  if (item?.runner?.id === player.id) return;
  const table = item?.kind === "module" && stateOf(item, now) === "on" ? item.id : null;
  // A module can run past the end of the game; the evening after it is nobody's business.
  if (now > game.row.endsAt! && !table) return;
  const at = sql`${now.toISOString()}::timestamptz`;
  const since = sql`extract(epoch from ${at} - ${gameAttendance.seenAt})`;
  // Somebody who was away in between was not here for that.
  const more = sql`(case when ${since} between 0 and ${QUIET_MS / 1000} then ${since} else 0 end)::int`;
  await db
    .insert(gameAttendance)
    .values({
      eventId: game.row.id,
      playerId: player.id,
      characterId: sql`(select ${playerCharacterSelections.characterId} from ${playerCharacterSelections}
        where ${playerCharacterSelections.playerId} = ${player.id})`,
      tables: table ? { [table]: 0 } : {},
      seenAt: now,
    })
    .onConflictDoUpdate({
      target: [gameAttendance.eventId, gameAttendance.playerId],
      set: {
        characterId: sql`coalesce(excluded.character_id, ${gameAttendance.characterId})`,
        seconds: sql`${gameAttendance.seconds} + ${more}`,
        seenAt: sql`greatest(${gameAttendance.seenAt}, excluded.seen_at)`,
        ...(table && {
          tables: sql`${gameAttendance.tables} || jsonb_build_object(${table}::text,
            coalesce((${gameAttendance.tables} ->> ${table})::int, 0) + ${more})`,
        }),
      },
    });
}
