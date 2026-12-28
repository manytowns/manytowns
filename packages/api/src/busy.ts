/**
 * What to write over people's heads in a room: a contest of the game's that isn't settled, or a win
 * at one of the tables a moment ago.
 */
import { and, eq, gt, inArray, isNotNull, schema, type Db } from "@manytowns/db";
import { idForOthers } from "./identity.ts";
import type { TownRules } from "./game/town.ts";

export interface Busy {
  /** As browsers know them, but without the mark an NPC has there. */
  uuid: string;
  says: string;
}

/** How long a win can be read. Rooms ask every five seconds, so it is up to that much longer. */
const WIN_MS = 10_000;

/** By player: what they just won at a table in this room. */
async function winsIn(db: Db, roomPath: string): Promise<Map<string, string>> {
  const { liveTables, liveTableResults, liveTableSeats } = schema;
  const rows = await db
    .select({
      playerId: liveTableSeats.playerId,
      characterId: liveTableSeats.characterId,
      says: liveTableResults.says,
    })
    .from(liveTableResults)
    .innerJoin(liveTables, eq(liveTables.id, liveTableResults.tableId))
    .innerJoin(liveTableSeats, eq(liveTableSeats.tableId, liveTables.id))
    .where(
      and(
        eq(liveTables.roomPath, roomPath),
        gt(liveTableResults.at, new Date(Date.now() - WIN_MS)),
        isNotNull(liveTableResults.says),
      ),
    )
    .orderBy(liveTableResults.at);
  return new Map(
    rows.flatMap(({ playerId, characterId, says }) => {
      const line = says?.[characterId];
      return line ? [[playerId, line] as const] : [];
    }),
  );
}

export async function busyIn(
  db: Db,
  contests: TownRules["contests"],
  roomPath: string,
): Promise<Busy[]> {
  const says = new Map<string, string>();
  for (const contest of (await contests?.in(roomPath)) ?? []) {
    if (contest.isSettled) continue;
    // In two at once, the first one stands.
    for (const id of contest.players)
      if (!says.has(id)) says.set(id, contest.says?.trim() || "Busy");
  }
  for (const [id, line] of await winsIn(db, roomPath)) if (!says.has(id)) says.set(id, line);
  if (!says.size) return [];
  const { id, gameUserUuid } = schema.players;
  const rows = await db
    .select({ id, gameUserUuid })
    .from(schema.players)
    .where(inArray(id, [...says.keys()]));
  return rows.map((row) => ({ uuid: idForOthers(row), says: says.get(row.id)! }));
}
