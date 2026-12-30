/**
 * Flames, and a few animals, that move on placed props.
 *
 * Several of our fire and lamp props come as a set of drawings of the same object with the
 * flame in a different shape, and every drawing is a prop of its own. Going round their
 * pictures makes a placed one flicker, with no change to the collection, the editor or
 * saved maps.
 *
 * The sets mirror FLICKER_SETS in packages/wa-maps/src/light/flicker.ts, which does the
 * same for fires built into the map tiles; its suite compares the two.
 */
export interface PropFlickerSet {
  /** Prop collection namespace shared by every drawing. */
  readonly namespace: string;
  /** Prefab names in playing order; a drawing may appear more than once. */
  readonly frames: readonly string[];
  /** Milliseconds per drawing. */
  readonly duration: number;
}

export const PROP_FLICKER_SETS: readonly PropFlickerSet[] = [
  {
    namespace: "reviewed-medieval",
    frames: ["CAMPFIRE_A", "CAMPFIRE_B", "CAMPFIRE_C", "CAMPFIRE_G"],
    duration: 200,
  },
  {
    namespace: "reviewed-interior",
    frames: ["BRICK_HEARTH_BURNING_A", "BRICK_HEARTH_BURNING_B", "BRICK_HEARTH_BURNING_C"],
    duration: 200,
  },
  {
    namespace: "reviewed-city-inside",
    frames: ["BRAZIER_LIT", "BRAZIER_LARGE_FLAME"],
    duration: 300,
  },
  {
    namespace: "reviewed-medieval",
    frames: ["CAGE_TORCH_LEFT_1", "CAGE_TORCH_LEFT_2", "CAGE_TORCH_LEFT_3"],
    duration: 200,
  },
  {
    namespace: "reviewed-medieval",
    frames: ["CAGE_TORCH_RIGHT_1", "CAGE_TORCH_RIGHT_2", "CAGE_TORCH_RIGHT_3"],
    duration: 200,
  },
  {
    namespace: "reviewed-medieval",
    frames: ["CAGE_TORCH_STRAIGHT_1", "CAGE_TORCH_STRAIGHT_2", "BURNING_CAGE_TORCH_STRAIGHT_1"],
    duration: 200,
  },
  {
    namespace: "reviewed-medieval",
    frames: ["HANGING_CAGE_OR_LANTERN_W", "HANGING_CAGE_OR_LANTERN_Z"],
    duration: 400,
  },
  {
    namespace: "reviewed-medieval",
    frames: ["HANGING_CAGE_OR_LANTERN_F", "HANGING_CAGE_OR_LANTERN_Q"],
    duration: 300,
  },
  {
    namespace: "reviewed-medieval",
    frames: ["HANGING_CAGE_OR_LANTERN_H", "HANGING_CAGE_OR_LANTERN_X", "HANGING_CAGE_OR_LANTERN_Y"],
    duration: 300,
  },
  {
    namespace: "authored-revised-seats-lights",
    frames: ["POLE_TORCH_LIT_A", "POLE_TORCH_LIT_B", "POLE_TORCH_LIT_C"],
    duration: 200,
  },
  {
    namespace: "authored-revised-seats-lights",
    frames: ["CANDLE_STAND_LIT_A", "CANDLE_STAND_LIT_B"],
    duration: 300,
  },
  {
    namespace: "authored-revised-seats-lights",
    frames: ["TABLE_CANDLE_LIT_A", "TABLE_CANDLE_LIT_B"],
    duration: 300,
  },
  {
    namespace: "authored-revised-seats-lights",
    frames: ["CAST_IRON_STOVE_FIRE_A", "CAST_IRON_STOVE_FIRE_B", "CAST_IRON_STOVE_FIRE_C"],
    duration: 300,
  },
  {
    namespace: "authored-everyday-garden",
    frames: ["CHICKEN_PECKING_LEFT_A", "CHICKEN_PECKING_LEFT_B"],
    duration: 600,
  },
  {
    namespace: "authored-everyday-garden",
    frames: ["CHICKEN_PECKING_RIGHT_A", "CHICKEN_PECKING_RIGHT_B"],
    duration: 600,
  },
];

/** Drawings of one thing, by prefab id in playing order, and the milliseconds for each. */
export interface PropFlickerCycle {
  readonly prefabIds: readonly string[];
  readonly duration: number;
}

/** What each drawing plays: its set, starting with itself. */
function cyclesOf(sets: readonly PropFlickerCycle[]): Map<string, PropFlickerCycle> {
  const cycles = new Map<string, PropFlickerCycle>();
  for (const { prefabIds, duration } of sets) {
    prefabIds.forEach((id, start) => {
      // A drawing used twice in a set keeps the cycle of its first use.
      if (cycles.has(id)) return;
      cycles.set(id, {
        prefabIds: [...prefabIds.slice(start), ...prefabIds.slice(0, start)],
        duration,
      });
    });
  }
  return cycles;
}

const engineSets = PROP_FLICKER_SETS.map(({ namespace, frames, duration }) => ({
  prefabIds: frames.map((frame) => `mt:${namespace}:${frame}`),
  duration,
}));
let cyclesByPrefabId = cyclesOf(engineSets);

/** Adds the game's own, as our server lists them (packages/api, asset-registry/moving-props.ts). */
export function setGameFlicker(sets: readonly PropFlickerCycle[]): void {
  cyclesByPrefabId = cyclesOf([...engineSets, ...sets]);
}

/** The drawings a placed prop plays, or undefined for a prop that stays still. */
export function getPropFlickerCycle(prefabId: string): PropFlickerCycle | undefined {
  return cyclesByPrefabId.get(prefabId);
}
