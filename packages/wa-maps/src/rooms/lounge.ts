import { compileRoomPlan } from "../plan/compile-room.ts";
import { layFloor } from "../plan/edit-room.ts";
import type { RoomPlan } from "../plan/map-plan.ts";
import type { TmjMap } from "../tmj.ts";
import type { WamEntityCollection, WamFile } from "../wam.ts";
import { boardedRoom } from "./furnish.ts";

/**
 * Seats round the stove straight ahead of the door, the game table on the right, and a nook on the
 * left for a quiet talk. Games put things of their own here by position: they hang them between the
 * stove and the bookshelves, and send people to the left edge of the game table. So the room keeps
 * its size, and both spots stay free.
 */
export function loungePlan(): RoomPlan {
  const box = boardedRoom(
    {
      key: "lounge",
      name: "Lounge",
      description: "Out of character. Take a break and talk about the game.",
      width: 19,
      height: 13,
    },
    {
      pieces: [
        ["CAST_IRON_STOVE", 9, 3],
        ["CAST_IRON_STOVE_PIPE", 9, 2],
        ["CAST_IRON_STOVE_PIPE", 9, 1],
        ["STACKED_FIREWOOD_B", 7, 3],
        ["WINDOW_CURTAIN_A", 13, 1],
        ["IRON_WALL_LANTERN_LIT", 15, 1],
        ["WOOD_BOOKSHELF", 16, 3],
        ["WOOD_BOOKSHELF", 17, 3],
        // Round the stove.
        ["SOFA_BROWN_E", 6, 6],
        ["FLOOR_LAMP_WARM", 10, 4],
        ["ARMCHAIR_GREEN_W", 10, 5],
        ["TABLE_SMALL_ROUND", 10, 6],
        ["ARMCHAIR_CREAM_W", 10, 7],
        // The nook.
        ["PAINTING_HARBOR", 1, 4],
        ["BRASS_SCONCE_LIT", 4, 4],
        ["SOFA_TAN", 1, 6],
        ["TABLE_SMALL_ROUND", 2, 8],
        ["ARMCHAIR_GREEN_W", 4, 8],
        ["POTTED_TREE_PLANT", 1, 9],
        // The game table.
        ["PLANK_CHAIR_S", 14, 6],
        ["PLANK_CHAIR_S", 16, 6],
        ["PLANK_CHAIR_W", 17, 8],
        ["PLANK_STOOL", 14, 10],
        ["PLANK_STOOL", 15, 10],
        ["PLANTER_FERN", 17, 11],
      ],
      on: [
        ["BOOK", 10, 6],
        ["TEAPOT_BLUE", 2, 8],
        ["TABLE_CANDLE_LIT_A", 15, 7],
        ["PAPER_LOOSE", 14, 8],
        ["PIE", 16, 8],
      ],
      tables: [{ x: 13, y: 7, w: 4, h: 3 }],
    },
  );
  const room = [
    { x: 1, y: 3, w: 5, h: 3 },
    { x: 1, y: 10, w: 5, h: 2 },
  ].reduce<RoomPlan>((plan, wall) => layFloor(plan, wall, false), box);
  return {
    ...room,
    rugs: [{ color: 24, x: 7, y: 5, w: 3, h: 3 }],
    // Stand anywhere round the table to play.
    areas: [{ name: "game-table", x: 11, y: 5, w: 7, h: 6 }],
  };
}

/** The Lounge: where players sit out of character between modules. */
export function buildLounge(options: {
  townUrl: string;
  entityCollections: readonly WamEntityCollection[];
}): { tmj: TmjMap; wam: WamFile } {
  const plan = loungePlan();
  return compileRoomPlan(plan, {
    slug: plan.key,
    exitUrl: options.townUrl,
    entityCollections: options.entityCollections,
  });
}
