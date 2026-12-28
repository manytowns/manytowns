/**
 * LPC composite-wall BANK RESOLVER: pack wangset data -> exact tile lookups.
 *
 * The binding names the pack, the two wangsets, and the 1-based colors; this
 * module resolves them into a per-signature ceiling map and a per-role face
 * map, validating COMPLETELY before anything paints (missing or mismatched
 * bindings fail closed — a room build error, never a silently wrong wall).
 * Semantic contracts never see tile ids or wang colors; they stop here.
 */
import type { TilesetPack, WangSetDef } from "../pack.ts";
import { LPCT_WALLS_OPACITY_AUDIT } from "../../packs/lpct-walls-opacity.generated.ts";
import {
  CEILING_SIGNATURES,
  FACE_ROLES,
  type CeilingSignature,
  type FaceRole,
} from "./lpc-wall-plan.ts";

export interface LpcCompositeWallBinding {
  /** Registered pack name carrying both wangsets (e.g. "lpct-walls"). */
  pack: string;
  ceilingsWangSet: string;
  wallsWangSet: string;
  /** 1-based color inside the ceilings wangset (the material's top slab). */
  ceilingsColor: number;
  /** 1-based color inside the walls wangset (the material's face block). */
  wallsColor: number;
  /** Face rows below south-facing runs; 0 paints ceilings only. */
  faceRows: number;
  facePlacement: "overhang" | "in-band";
}

export interface LpcWallBank {
  ceiling: ReadonlyMap<CeilingSignature, number>;
  face: ReadonlyMap<FaceRole, number>;
}

export class LpcWallBindingError extends TypeError {}

/**
 * Face roles -> Walls-bank corner signatures. The face block annotates the
 * FACE REGION at tile corners, so "top-left" (region continues to the
 * south-east) carries only the bottom-right corner, the trimless "mid" is
 * fill, and so on. Verified against the imported lpct-walls data (each
 * material's nine tiles sit in one 3x3 block on the sheet).
 */
const FACE_ROLE_SIGNATURES: Readonly<Record<FaceRole, string>> = {
  "top-left": "0010",
  top: "0011",
  "top-right": "0001",
  "mid-left": "0110",
  mid: "1111",
  "mid-right": "1001",
  "bottom-left": "0100",
  bottom: "1100",
  "bottom-right": "1000",
};

function findCornerWangSet(
  pack: TilesetPack,
  name: string,
  binding: string,
): WangSetDef {
  const wangSet = pack.wangSets.find((candidate) => candidate.name === name);
  if (!wangSet) {
    throw new LpcWallBindingError(
      `${binding}: pack ${JSON.stringify(pack.name)} has no wangset ${JSON.stringify(name)}`,
    );
  }
  if (wangSet.type !== "corner") {
    throw new LpcWallBindingError(
      `${binding}: wangset ${JSON.stringify(name)} must be a corner set, got ${JSON.stringify(wangSet.type)}`,
    );
  }
  return wangSet;
}

function assertColorInRange(
  wangSet: WangSetDef,
  color: number,
  binding: string,
): void {
  if (!Number.isSafeInteger(color) || color < 1 || color > wangSet.colors.length) {
    throw new LpcWallBindingError(
      `${binding}: color ${color} outside wangset ${JSON.stringify(wangSet.name)} ` +
        `(1..${wangSet.colors.length})`,
    );
  }
}

/**
 * Collect this color's tiles keyed by corner signature "tl,tr,br,bl". Tiles
 * mixing colors are skipped (transition tiles belong to pair sets, not to a
 * single material bank); a duplicate signature within one color is a data
 * defect and fails closed.
 */
function signatureMap(
  wangSet: WangSetDef,
  color: number,
  binding: string,
): Map<string, number> {
  const bank = new Map<string, number>();
  for (const tile of wangSet.tiles) {
    // Tiled corner order: [top, tr, right, br, bottom, bl, left, tl].
    const tr = tile.wangId[1] ?? 0;
    const br = tile.wangId[3] ?? 0;
    const bl = tile.wangId[5] ?? 0;
    const tl = tile.wangId[7] ?? 0;
    const present = new Set([tr, br, bl, tl].filter((value) => value !== 0));
    if (present.size !== 1 || !present.has(color)) continue;
    const signature = `${tl ? 1 : 0}${tr ? 1 : 0}${br ? 1 : 0}${bl ? 1 : 0}`;
    const existing = bank.get(signature);
    if (existing !== undefined && existing !== tile.tileId) {
      throw new LpcWallBindingError(
        `${binding}: wangset ${JSON.stringify(wangSet.name)} color ${color} annotates ` +
          `signature ${signature} twice (tiles ${existing} and ${tile.tileId})`,
      );
    }
    bank.set(signature, tile.tileId);
  }
  return bank;
}

function assertPaintableTile(
  pack: TilesetPack,
  localId: number,
  what: string,
  binding: string,
): void {
  if (localId < 0 || localId >= pack.tileCount) {
    throw new LpcWallBindingError(
      `${binding}: ${what} resolves to tile ${localId} outside pack ` +
        `${JSON.stringify(pack.name)} (tileCount ${pack.tileCount})`,
    );
  }
  if (pack.collides.includes(localId)) {
    throw new LpcWallBindingError(
      `${binding}: ${what} resolves through colliding art tile ${localId} — ` +
        `collision is builder-owned and never rides on wall art`,
    );
  }
}

/**
 * Resolve and validate a composite binding against a pack. Every ceiling
 * signature (12) and, when faces are enabled, every face role (9) must
 * resolve to a paintable tile; anything less is a build error naming exactly
 * what is missing.
 */
export function resolveLpcWallBank(
  pack: TilesetPack,
  binding: LpcCompositeWallBinding,
): LpcWallBank {
  const label = `lpc-composite-wall binding on pack ${JSON.stringify(binding.pack)}`;
  if (pack.name !== binding.pack) {
    throw new LpcWallBindingError(
      `${label}: resolver was handed pack ${JSON.stringify(pack.name)}`,
    );
  }
  if (!Number.isSafeInteger(binding.faceRows) || binding.faceRows < 0) {
    throw new LpcWallBindingError(`${label}: faceRows must be a non-negative integer`);
  }
  if (binding.facePlacement !== "overhang" && binding.facePlacement !== "in-band") {
    throw new LpcWallBindingError(
      `${label}: facePlacement must be "overhang" or "in-band"`,
    );
  }

  const ceilings = findCornerWangSet(pack, binding.ceilingsWangSet, label);
  assertColorInRange(ceilings, binding.ceilingsColor, label);
  const ceilingTiles = signatureMap(ceilings, binding.ceilingsColor, label);
  const ceiling = new Map<CeilingSignature, number>();
  const missingSignatures: string[] = [];
  for (const signature of CEILING_SIGNATURES) {
    const tileId = ceilingTiles.get(signature);
    if (tileId === undefined) {
      missingSignatures.push(signature);
      continue;
    }
    assertPaintableTile(pack, tileId, `ceiling signature ${signature}`, label);
    ceiling.set(signature, tileId);
  }
  if (missingSignatures.length > 0) {
    throw new LpcWallBindingError(
      `${label}: ceilings color ${binding.ceilingsColor} is missing signature(s) ` +
        `${missingSignatures.join(", ")} — the material bank is incomplete`,
    );
  }

  const face = new Map<FaceRole, number>();
  if (binding.faceRows > 0) {
    // NORMATIVE blank-face policy (reviewed opacity audit, B6): the lpct-walls
    // sheet annotates face blocks for these colors but ships zero drawn
    // pixels; resolving them would paint invisible collided wall rows.
    // faceRows: 0 stays valid, and pairing a DRAWN walls color with any
    // ceilings color (e.g. ceilings 32 + walls 13) remains allowed.
    if (
      binding.pack === "lpct-walls" &&
      binding.wallsWangSet === "Walls" &&
      (LPCT_WALLS_OPACITY_AUDIT.facelessWallsColors as readonly number[]).includes(
        binding.wallsColor,
      )
    ) {
      throw new LpcWallBindingError(
        `${label}: walls color ${binding.wallsColor} has a BLANK face block on the sheet ` +
          `(annotated, 0% drawn; opacity audit ` +
          `${LPCT_WALLS_OPACITY_AUDIT.sourceImageSha256.slice(0, 12)}…) — use faceRows: 0 ` +
          `or pair a drawn walls color`,
      );
    }
    const walls = findCornerWangSet(pack, binding.wallsWangSet, label);
    assertColorInRange(walls, binding.wallsColor, label);
    const faceTiles = signatureMap(walls, binding.wallsColor, label);
    const missingRoles: string[] = [];
    for (const role of FACE_ROLES) {
      const tileId = faceTiles.get(FACE_ROLE_SIGNATURES[role]);
      if (tileId === undefined) {
        missingRoles.push(role);
        continue;
      }
      assertPaintableTile(pack, tileId, `face role ${role}`, label);
      face.set(role, tileId);
    }
    if (missingRoles.length > 0) {
      throw new LpcWallBindingError(
        `${label}: walls color ${binding.wallsColor} is missing face role(s) ` +
          `${missingRoles.join(", ")} — the face block is incomplete`,
      );
    }
  }

  return { ceiling, face };
}
