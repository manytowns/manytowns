import type { AntechamberModule } from "./rooms/antechamber.ts";

/**
 * The lobby's doors and the room behind each. They are fixed in the map release;
 * the platform's schedule says which module is behind which door, so a new module
 * needs no build. The API holds the same numbers (world-registry.ts), and its tests
 * compare the two.
 */
export const MODULE_DOOR_COUNT = 8;
/** The doors after these are boarded up until a game is busy enough to need them. */
export const MODULE_DOORS_UNBOARDED = 6;

export const MODULE_DOORS: readonly AntechamberModule[] = Array.from(
  { length: MODULE_DOOR_COUNT },
  (_, index) => ({
    name: `Module room ${index + 1}`,
    slug: `maps/modules/door-${index + 1}.wam`,
  }),
);
