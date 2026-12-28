/**
 * The 32 LPC composite-wall MATERIALS: stable semantic ids -> wang colors.
 *
 * Ids are hand-frozen here (never derived at runtime) so a pack regeneration
 * can never silently rename a material a room depends on; the catalog is
 * instead VERIFIED against the pack (assertLpcWallMaterialCatalog) and any
 * drift fails the build with the exact mismatch. The Ceilings color list
 * ships a duplicate display name — "Brick Dark" at colors 13 AND 32 — so the
 * second occurrence gets an explicit "-2" slug rather than a silent alias.
 *
 * Walls-face pairing: the face block for a material sits at the SAME 1-based
 * color index in the "Walls" wangset (checked
 * per material by resolveLpcWallBank's completeness gate at bind time).
 */
import type { TilesetPack } from "../pack.ts";
import { LPCT_WALLS_OPACITY_AUDIT } from "../../packs/lpct-walls-opacity.generated.ts";
import type { LpcCompositeWallBinding } from "./lpc-wall-bank.ts";

export interface LpcWallMaterial {
  /** Semantic material family id ("wall.lpc.<slug>"). */
  id: string;
  /** The pack's display name for the ceilings color (verified, not derived). */
  displayName: string;
  /** 1-based color in the Ceilings wangset. */
  ceilingsColor: number;
  /** 1-based color in the Walls wangset (same index; see module doc). */
  wallsColor: number;
  /**
   * Whether the material's face block carries drawn art. A look at
   * every one (tools/validation/wall-validation-rooms.ts) proved two face
   * blocks are annotated but 0%-drawn on the sheet; requesting faces for
   * those would paint invisible collided wall rows, so bindings fail closed.
   */
  facesDrawn: boolean;
}

/**
 * The blank-face policy derives from the single reviewed opacity audit
 * (packs/lpct-walls-opacity.generated.ts, B6) — the same fact the bank
 * resolver enforces, so catalog and resolver cannot drift.
 */
const FACELESS_WALLS_COLORS: ReadonlySet<number> = new Set(
  LPCT_WALLS_OPACITY_AUDIT.facelessWallsColors,
);

const MATERIAL_NAMES: readonly string[] = [
  "Pine Beam",
  "Oak Beam",
  "Walnut Beam",
  "Cabin",
  "Cherry",
  "Oak",
  "Pine",
  "Gray",
  "White",
  "Walnut",
  "Brick",
  "Brick Light",
  "Brick Dark",
  "Temple Red",
  "Temple Blue",
  "Brick Gray",
  "Simple Moulding",
  "Eggshell Moulding",
  "Fancy Moulding",
  "Fancy Moulding Pine",
  "Eggshell Moulding Cherry",
  "Panel White",
  "Panel Pine",
  "Panel Cherry",
  "Stone Gray",
  "Stone White",
  "Soft Stone tan",
  "Soft Stone Gray",
  "Adobe White",
  "Adobe Tan",
  "Brick White",
  "Brick Dark",
];

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function buildCatalog(): readonly LpcWallMaterial[] {
  const seen = new Map<string, number>();
  return MATERIAL_NAMES.map((displayName, index) => {
    const base = slugify(displayName);
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    const slug = occurrence === 1 ? base : `${base}-${occurrence}`;
    return {
      id: `wall.lpc.${slug}`,
      displayName,
      ceilingsColor: index + 1,
      wallsColor: index + 1,
      facesDrawn: !FACELESS_WALLS_COLORS.has(index + 1),
    };
  });
}

export const LPC_WALL_MATERIALS: readonly LpcWallMaterial[] = buildCatalog();

export function lpcWallMaterialById(id: string): LpcWallMaterial {
  const material = LPC_WALL_MATERIALS.find((candidate) => candidate.id === id);
  if (!material) {
    throw new TypeError(`unknown LPC wall material ${JSON.stringify(id)}`);
  }
  return material;
}

/**
 * Default composite binding for a material on the lpct-walls pack. Fails
 * closed when faces are requested for a material whose face block ships no
 * drawn art — painting it would produce invisible collided wall rows.
 */
export function lpcCompositeBindingFor(
  material: LpcWallMaterial,
  overrides: Partial<Pick<LpcCompositeWallBinding, "faceRows" | "facePlacement">> = {},
): LpcCompositeWallBinding {
  const faceRows = overrides.faceRows ?? 1;
  if (faceRows > 0 && !material.facesDrawn) {
    throw new TypeError(
      `material ${JSON.stringify(material.id)} has a blank face block on the sheet ` +
        `(annotated, 0% drawn) — build it ceilings-only (faceRows: 0 / northRows: 1) ` +
        `or repaint the pack art`,
    );
  }
  return {
    pack: "lpct-walls",
    ceilingsWangSet: "Ceilings",
    wallsWangSet: "Walls",
    ceilingsColor: material.ceilingsColor,
    wallsColor: material.wallsColor,
    faceRows,
    facePlacement: overrides.facePlacement ?? "overhang",
  };
}

/**
 * Verify the frozen catalog against the live pack: every material's ceilings
 * color must exist and carry the recorded display name, and ids must be
 * unique. Call this wherever the catalog meets a real pack (tests, profile
 * construction) so importer drift is a named failure, not a wrong wall.
 */
export function assertLpcWallMaterialCatalog(pack: TilesetPack): void {
  const ceilings = pack.wangSets.find((candidate) => candidate.name === "Ceilings");
  if (!ceilings) {
    throw new TypeError(
      `pack ${JSON.stringify(pack.name)} has no "Ceilings" wangset to verify the material catalog against`,
    );
  }
  if (ceilings.colors.length !== LPC_WALL_MATERIALS.length) {
    throw new TypeError(
      `LPC wall material catalog covers ${LPC_WALL_MATERIALS.length} materials but the pack ` +
        `ships ${ceilings.colors.length} ceilings colors`,
    );
  }
  const ids = new Set<string>();
  for (const material of LPC_WALL_MATERIALS) {
    if (ids.has(material.id)) {
      throw new TypeError(`duplicate LPC wall material id ${JSON.stringify(material.id)}`);
    }
    ids.add(material.id);
    const packName = ceilings.colors[material.ceilingsColor - 1];
    if (packName !== material.displayName) {
      throw new TypeError(
        `LPC wall material ${JSON.stringify(material.id)} expects ceilings color ` +
          `${material.ceilingsColor} to be ${JSON.stringify(material.displayName)}, ` +
          `but the pack names it ${JSON.stringify(packName)}`,
      );
    }
  }
}
