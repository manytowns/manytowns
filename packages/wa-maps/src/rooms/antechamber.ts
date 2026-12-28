import { compileRoomPlan } from "../plan/compile-room.ts";
import type { TmjMap } from "../tmj.ts";
import type { WamEntityCollection, WamFile } from "../wam.ts";
import { boardedRoom } from "./furnish.ts";

export interface AntechamberModule {
  name: string;
  description?: string | null;
  /** Full room slug, e.g. "maps/modules/door-1.wam". */
  slug: string;
}

/** "maps/modules/door-1.wam" -> "door-1" */
export function slugBasename(slug: string): string {
  return (slug.split("/").pop() ?? slug).replace(/\.wam$/, "");
}

/**
 * The room behind a lobby door: one long table to play at. Everybody at it hears
 * each other, as in any room. The module itself, its people and the way to its
 * battle map are on the table's own screen (client/hosted-game-script.ts).
 */
export function buildAntechamber(
  module: AntechamberModule,
  options: { lobbyUrl: string; entityCollections: readonly WamEntityCollection[] },
): { tmj: TmjMap; wam: WamFile } {
  const plan = boardedRoom(
    {
      key: slugBasename(module.slug),
      name: module.name,
      description: module.description ?? "A table to play a module at.",
      width: 17,
      height: 14,
    },
    {
      pieces: [
        ["IRON_WALL_LANTERN_LIT", 3, 1],
        ["WINDOW_CURTAIN_A", 5, 1],
        ["WOOD_SIGN_SQUARE_PAPERS", 8, 2],
        ["WINDOW_CURTAIN_A", 11, 1],
        ["IRON_WALL_LANTERN_LIT", 13, 1],
        ["WOOD_BOOKSHELF", 1, 3],
        ["WOOD_BOOKSHELF", 2, 3],
        ["WOOD_CABINET_DRAWERS", 3, 3],
        ["STACKED_FIREWOOD_B", 13, 3],
        ["CAST_IRON_STOVE", 15, 3],
        ["CAST_IRON_STOVE_PIPE", 15, 2],
        ["CAST_IRON_STOVE_PIPE", 15, 1],
        ["PLANK_CHAIR_S", 6, 5],
        ["PLANK_CHAIR_S", 8, 5],
        ["PLANK_CHAIR_S", 10, 5],
        ["ARMCHAIR_GREEN_E", 4, 7],
        ["PLANK_CHAIR_N", 6, 9],
        ["PLANK_CHAIR_N", 8, 9],
        ["PLANK_CHAIR_N", 10, 9],
        ["POTTED_TREE_PLANT", 1, 12],
        ["WOOD_BENCH", 2, 12],
        ["WATER_BUCKET", 14, 12],
        ["WATER_BARREL", 15, 12],
      ],
      on: [
        ["PAPER_STACK", 5, 6],
        ["TABLE_CANDLE_LIT_A", 7, 6],
        ["TABLE_CANDLE_LIT_B", 10, 6],
        ["BOOK_COUNTERTOP", 5, 7],
        ["PAPER_LOOSE", 9, 7],
      ],
      tables: [{ x: 5, y: 6, w: 7, h: 3 }],
      rug: { x: 3, y: 5, w: 11, h: 5 },
    },
  );
  return compileRoomPlan(plan, {
    slug: plan.key,
    exitUrl: options.lobbyUrl,
    entityCollections: options.entityCollections,
  });
}
