/**
 * Flames that move. Several fire and lamp props come as a set of drawings of
 * the same object with the flame in a different shape; cycling through a set
 * makes it flicker. The engine animates map tiles (not props placed in the
 * editor), so each tile of each drawing gets a Tiled tile animation that runs
 * through the matching tile of its siblings. Every compiled placement of a
 * listed prop then flickers with no change to the room that stamps it.
 *
 * A placement starts on the drawing it was stamped with, so two fires stamped
 * from different drawings are out of step with each other.
 */
import { PROPS } from "../../packs/prop-prefabs.ts";
import { gamePieces } from "../game-pieces.ts";
import type { TmjTileAnimationFrame } from "../tmj.ts";

export interface FlickerSet {
  /** Prefab names in playing order; all must share a pack and a size. */
  frames: readonly string[];
  /** Milliseconds per drawing. The engine ticks every 100 ms. */
  duration: number;
}

const FLICKER_SETS: readonly FlickerSet[] = [
  { frames: ["CAMPFIRE_A", "CAMPFIRE_B", "CAMPFIRE_C", "CAMPFIRE_G"], duration: 200 },
  {
    frames: ["BRICK_HEARTH_BURNING_A", "BRICK_HEARTH_BURNING_B", "BRICK_HEARTH_BURNING_C"],
    duration: 200,
  },
  { frames: ["BRAZIER_LIT", "BRAZIER_LARGE_FLAME"], duration: 300 },
  { frames: ["CAGE_TORCH_LEFT_1", "CAGE_TORCH_LEFT_2", "CAGE_TORCH_LEFT_3"], duration: 200 },
  { frames: ["CAGE_TORCH_RIGHT_1", "CAGE_TORCH_RIGHT_2", "CAGE_TORCH_RIGHT_3"], duration: 200 },
  {
    frames: ["CAGE_TORCH_STRAIGHT_1", "CAGE_TORCH_STRAIGHT_2", "BURNING_CAGE_TORCH_STRAIGHT_1"],
    duration: 200,
  },
  // The hanging lanterns are three different lanterns, each with its own
  // flame drawings (told apart by how few pixels differ). G is the glass
  // lantern drawn a pixel aside: cycling it with W and Z makes it sway, not
  // burn (owner, 2026-12-22), so it stays out.
  { frames: ["HANGING_CAGE_OR_LANTERN_W", "HANGING_CAGE_OR_LANTERN_Z"], duration: 400 },
  { frames: ["HANGING_CAGE_OR_LANTERN_F", "HANGING_CAGE_OR_LANTERN_Q"], duration: 300 },
  {
    frames: [
      "HANGING_CAGE_OR_LANTERN_H",
      "HANGING_CAGE_OR_LANTERN_X",
      "HANGING_CAGE_OR_LANTERN_Y",
    ],
    duration: 300,
  },
  { frames: ["POLE_TORCH_LIT_A", "POLE_TORCH_LIT_B", "POLE_TORCH_LIT_C"], duration: 200 },
  { frames: ["CANDLE_STAND_LIT_A", "CANDLE_STAND_LIT_B"], duration: 300 },
  { frames: ["TABLE_CANDLE_LIT_A", "TABLE_CANDLE_LIT_B"], duration: 300 },
  {
    frames: ["CAST_IRON_STOVE_FIRE_A", "CAST_IRON_STOVE_FIRE_B", "CAST_IRON_STOVE_FIRE_C"],
    duration: 300,
  },
  // Not flames, but they move the same way.
  { frames: ["CHICKEN_PECKING_LEFT_A", "CHICKEN_PECKING_LEFT_B"], duration: 600 },
  { frames: ["CHICKEN_PECKING_RIGHT_A", "CHICKEN_PECKING_RIGHT_B"], duration: 600 },
  // Not here: the three brass street lanterns differ in the shape of the
  // cap, not the flame, so they stay still.
];

/** Every set, the game's own too. */
export const flickerSets = (): readonly FlickerSet[] => [
  ...FLICKER_SETS,
  ...gamePieces().flicker,
];

interface Placed {
  pack: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One pack's animated tiles: local tile id -> the frames it plays. */
export function flickerAnimations(
  packName: string,
  columns: number,
  sets: readonly FlickerSet[] = flickerSets(),
): Map<number, TmjTileAnimationFrame[]> {
  const out = new Map<number, TmjTileAnimationFrame[]>();
  for (const set of sets) {
    const prefabs = set.frames.map((name) => PROPS[name] as unknown as Placed | undefined);
    const first = prefabs[0];
    if (!first || first.pack !== packName) continue;
    if (prefabs.some((p) => !p || p.pack !== packName || p.w !== first.w || p.h !== first.h)) {
      throw new Error(`flicker set ${set.frames.join(", ")}: frames differ in pack or size`);
    }
    const frames = prefabs as Placed[];
    for (let dy = 0; dy < first.h; dy++) {
      for (let dx = 0; dx < first.w; dx++) {
        const ids = frames.map((p) => (p.y + dy) * columns + p.x + dx);
        ids.forEach((id, start) => {
          // A drawing used twice in a set keeps the cycle of its first use.
          if (out.has(id)) return;
          out.set(
            id,
            ids.map((_, step) => ({
              tileid: ids[(start + step) % ids.length]!,
              duration: set.duration,
            })),
          );
        });
      }
    }
  }
  return out;
}
