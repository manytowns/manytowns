import { eq, schema, type Db } from "@manytowns/db";
import type { SavedShape } from "@manytowns/wa-maps/src/plan/building-shapes.ts";
import type { WorldPropManifest } from "../../asset-registry/prop-manifest.ts";
import { worldPropAuthoringIsOff } from "../../asset-registry/prop-policy.ts";
import { loadShapes } from "./building-shapes.ts";

/** What staff changed on the Props and Materials pages, as far as the map maker goes by it, and the
 * buildings they kept in it. */
export interface MapMakerChoices {
  props: readonly PropChoice[];
  /** Roofs, walls and shop fronts that are off, by their id on the Materials page. */
  offMaterials: readonly string[];
  shapes: readonly SavedShape[];
}

export interface PropChoice {
  manifestKey: string;
  /** No longer to be put down. What stands on a map stays. */
  isOff: boolean;
  /** The name staff gave it, when they did. */
  name?: string;
  category: string;
}

/**
 * Only what staff turned off is off here. A prop that nobody has looked at yet can be put on a map
 * by staff all the same: who may put it down in the game is prop-policy.ts.
 */
export async function loadMapMakerChoices(
  db: Db,
  manifest: WorldPropManifest,
): Promise<MapMakerChoices> {
  const { assetRegistry, worldMaterialFamilies, worlds } = schema;
  const [rows, off, shapes] = await Promise.all([
    db
      .select({
        manifestKey: assetRegistry.manifestKey,
        displayName: assetRegistry.displayName,
        category: assetRegistry.presentationCategory,
        state: assetRegistry.availabilityState,
      })
      .from(assetRegistry)
      .where(eq(assetRegistry.assetType, "world_prop")),
    db
      .select({ id: worldMaterialFamilies.familyId, enabled: worldMaterialFamilies.enabled })
      .from(worldMaterialFamilies)
      .innerJoin(worlds, eq(worlds.id, worldMaterialFamilies.worldId))
      .where(eq(worlds.isDefault, true)),
    loadShapes(db),
  ]);
  const usual = new Map(manifest.items.map((item) => [item.manifestKey, item.displayName]));
  return {
    shapes,
    props: rows.map(({ manifestKey, displayName, category, state }) => ({
      manifestKey,
      isOff: worldPropAuthoringIsOff({ availabilityState: state }),
      ...(displayName !== usual.get(manifestKey) ? { name: displayName } : {}),
      category,
    })),
    offMaterials: off.filter(({ enabled }) => !enabled).map(({ id }) => id),
  };
}
