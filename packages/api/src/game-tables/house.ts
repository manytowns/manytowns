/** The house rules of each table: what staff set for the one in this room (rp-table-house.ts). */
import type { Db } from "@manytowns/db";
import { and, eq, schema } from "@manytowns/db";
import {
  GAMES,
  isPlayedFor,
  PLAIN_HOUSE,
  readHouse,
  type GameId,
  type GameKind,
  type Setup,
  type TableHouse,
} from "../chat/rp-table-games.ts";
import type { Stakes } from "../chat/rp-game-table.ts";
import { TableError } from "./table-game.ts";

const { liveTablePlaces } = schema;

export interface TablePlace {
  roomPath: string;
  area: string;
}

/**
 * The games that can be played at a table: what the town has (`gamesOf`), less what staff turned
 * off. When the town has none of those staff left on any more, it is what the town has.
 */
export function offeredAt(
  { games, stakes }: Pick<TableHouse, "games" | "stakes">,
  town: readonly GameId[],
): GameId[] {
  const left = town.filter((id) => games?.includes(id));
  const fits = (ids: readonly GameId[]) =>
    GAMES.filter((kind) => ids.includes(kind.id))
      .filter((kind) => stakes.some((one) => isPlayedFor(kind, one)))
      .map(({ id }) => id);
  // There is always something to pick, also when what staff set no longer fits the town.
  return [fits(left), fits(town), [...town]].find((ids) => ids.length > 0) ?? [];
}

export async function houseAt(db: Db, { roomPath, area }: TablePlace): Promise<TableHouse> {
  const [row] = await db
    .select({ house: liveTablePlaces.house })
    .from(liveTablePlaces)
    .where(and(eq(liveTablePlaces.roomPath, roomPath), eq(liveTablePlaces.areaName, area)));
  const house = row ? readHouse(row.house) : PLAIN_HOUSE;
  // The only games left on may have gone from the town since.
  return typeof house === "string" ? PLAIN_HOUSE : house;
}

export async function saveHouse(
  db: Db,
  { roomPath, area }: TablePlace,
  value: unknown,
  playerId: string,
): Promise<void> {
  const house = readHouse(value);
  if (typeof house === "string") throw new TableError(house);
  const now = { house, updatedByPlayerId: playerId, updatedAt: new Date() };
  await db
    .insert(liveTablePlaces)
    .values({ roomPath, areaName: area, ...now })
    .onConflictDoUpdate({
      target: [liveTablePlaces.roomPath, liveTablePlaces.areaName],
      set: now,
    });
}

/** A table's setup with what the house adds. Throws when this can't be played here. */
export function underHouse(
  house: TableHouse,
  town: readonly GameId[],
  kind: GameKind,
  stakes: Stakes,
  setup: Setup,
): Setup {
  if (!town.includes(kind.id)) throw new TableError("Nobody plays that here.");
  if (!offeredAt(house, town).includes(kind.id))
    throw new TableError("That isn't played at this table.");
  if (!house.stakes.includes(stakes.kind)) {
    throw new TableError("Nobody plays for that at this table.");
  }
  if (house.most !== null && setup.each > house.most) {
    throw new TableError(`At this table a loser pays ${house.most} at most.`);
  }
  return {
    ...setup,
    ...(house.dealer ? { dealer: house.dealer } : {}),
    ...(house.most !== null ? { most: house.most } : {}),
  };
}
