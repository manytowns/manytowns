import { RoomBuilderCore } from "./builder/core.ts";
import { withBuildings } from "./builder/stamps/buildings.ts";
import { withBandedBuildings } from "./builder/stamps/banded-buildings.ts";
import { withFeatures } from "./builder/stamps/features.ts";
import { withPrefabs } from "./builder/stamps/prefabs.ts";
import { withPrimitives } from "./builder/stamps/primitives.ts";
import { withRoads } from "./builder/stamps/roads.ts";
import { withTerrain } from "./builder/stamps/terrain.ts";
import { withTimberBuildings } from "./builder/stamps/timber-buildings.ts";

// Kit/placeable types live in ./builder/kits.ts; re-exported here so every
// `import type { Prefab, MesaKit, … } from ".../builder.ts"` still resolves.
export type * from "./builder/kits.ts";

/**
 * Assembles a valid TMJ per the construction grammar
 * (docs/maps.md): canonical layer stack with the avatar plane
 * between below-layers and the `above` group, builder-owned footprint-only
 * collision (art tiles never collide), prefab stamping with vertical splits.
 *
 * The class is composed: state, collision, layers, placeExtent,
 * stampInto and build() live in RoomBuilderCore; the stamp/paint grammars are
 * mixin factories in builder/stamps/*.ts, layered here into one fluent class so
 * every `room.stampX(...)` call site is unchanged. withBuildings sits outside
 * withPrefabs because its overlay pass calls stampPrefab (the sole cross-mixin
 * call); the other three are order-independent.
 */
export class RoomBuilder extends withPrimitives(
  withFeatures(
    withRoads(
      withTerrain(
        withTimberBuildings(withBandedBuildings(withBuildings(withPrefabs(RoomBuilderCore)))),
      ),
    ),
  ),
) {}
