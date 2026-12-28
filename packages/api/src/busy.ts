/** Who in a room is in a contest of the game's that isn't settled, and what to write over them. */
import { inArray, schema, type Db } from "@manytowns/db";
import { idForOthers } from "./identity.ts";
import type { TownRules } from "./game/town.ts";

export interface Busy {
  /** As browsers know them, but without the mark an NPC has there. */
  uuid: string;
  says: string;
}

export async function busyIn(
  db: Db,
  contests: NonNullable<TownRules["contests"]>,
  roomPath: string,
): Promise<Busy[]> {
  const says = new Map<string, string>();
  for (const contest of await contests.in(roomPath)) {
    if (contest.isSettled) continue;
    // In two at once, the first one stands.
    for (const id of contest.players)
      if (!says.has(id)) says.set(id, contest.says?.trim() || "Busy");
  }
  if (!says.size) return [];
  const { id, gameUserUuid } = schema.players;
  const rows = await db
    .select({ id, gameUserUuid })
    .from(schema.players)
    .where(inArray(id, [...says.keys()]));
  return rows.map((row) => ({ uuid: idForOthers(row), says: says.get(row.id)! }));
}
