import { compileRoomPlan } from "../plan/compile-room.ts";
import type { TmjMap } from "../tmj.ts";
import type { WamEntityCollection, WamFile } from "../wam.ts";
import { boardedRoom } from "./furnish.ts";

/** The Lounge: where players sit out of character between modules. */
export function buildLounge(options: {
  townUrl: string;
  entityCollections: readonly WamEntityCollection[];
}): { tmj: TmjMap; wam: WamFile } {
  const plan = boardedRoom(
    {
      key: "lounge",
      name: "Lounge",
      description: "Out of character. Take a break and talk about the game.",
      width: 19,
      height: 13,
    },
    {
      pieces: [
        ["IRON_WALL_LANTERN_LIT", 3, 1],
        ["WINDOW_CURTAIN_A", 5, 1],
        ["WINDOW_CURTAIN_A", 13, 1],
        ["IRON_WALL_LANTERN_LIT", 15, 1],
        ["CAST_IRON_STOVE", 9, 3],
        ["CAST_IRON_STOVE_PIPE", 9, 2],
        ["CAST_IRON_STOVE_PIPE", 9, 1],
        ["STACKED_FIREWOOD_B", 7, 3],
        ["WOOD_BOOKSHELF", 16, 3],
        ["WOOD_BOOKSHELF", 17, 3],
        ["SOFA_BROWN_S", 3, 5],
        ["SOFA_BROWN_N", 3, 8],
        ["ARMCHAIR_GREEN_E", 2, 7],
        ["ARMCHAIR_CREAM_W", 6, 7],
        ["END_TABLE_DARK_BROWN", 4, 7],
        ["FLOOR_LAMP_WOOD_LIT", 1, 5],
        ["POTTED_TREE_PLANT", 1, 11],
        ["PLANK_CHAIR_S", 13, 6],
        ["PLANK_CHAIR_S", 15, 6],
        ["PLANK_CHAIR_N", 13, 10],
        ["PLANK_CHAIR_N", 15, 10],
        ["POTTED_TREE_PLANT", 17, 11],
      ],
      on: [
        ["TABLE_CANDLE_LIT_A", 14, 7],
        ["HOUSEHOLD_OBJECT_PLATE", 13, 7],
      ],
      tables: [{ x: 12, y: 7, w: 5, h: 3 }],
      rug: { x: 2, y: 5, w: 5, h: 4 },
    },
  );
  // The plank table is the game table: stand anywhere round it to play.
  const areas = [{ name: "game-table", x: 11, y: 5, w: 7, h: 6 }];
  return compileRoomPlan(
    { ...plan, areas },
    {
      slug: plan.key,
      exitUrl: options.townUrl,
      entityCollections: options.entityCollections,
    },
  );
}
