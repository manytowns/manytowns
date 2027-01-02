/**
 * Render the owner-approved Shelter-v3 validation source for reproducible review.
 *
 * This is deliberately narrower than `gen`: it builds the current Shelter and
 * three candidate palette variants, composes only their required atlases, and
 * writes ignored scratch output under preview/shelter-v3-review/. It has no
 * catalog, registry, upload, release, publication, or activation authority.
 *
 * Secondary worktrees may set WA_MAPS_SHELTER_V3_SOURCE_ROOT to an absolute
 * hydrated checkout. Only source-image reads are rebased; tracked code and
 * pack definitions always come from this worktree.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { PACK_LPCT_BRICKS, PACK_LPCT_WALLS } from "../../packs/lpc-imported.ts";
import { PACK_LPCR_BRICK_EDGING } from "../../packs/lpc-revised.ts";
import { PROP_PACKS } from "../../packs/prop-prefabs.ts";
import { PROMOTED_PROP_PREFAB_SHEETS } from "../../packs/prop-prefabs.promoted.generated.ts";
import type { ProcessedPack } from "../../packs/types.ts";
import { processAtlases, rewritePackGeometry } from "../../src/build-lib.ts";
import { lowerMapIrToTiled } from "../../src/lowering/room-builder-map-ir.ts";
import { shelterV3CandidateCompatibilityProfileV1 } from "../../test/fixtures/shelter/source/shelter-v3-candidate-compatibility.ts";
import { writePng } from "../../src/process-assets.ts";
import {
  createShelterV3ProductionCandidateRoomSpecV1,
  type ShelterV3CandidateFloorMaterial,
  type ShelterV3CandidateWallMaterial,
} from "../../test/fixtures/shelter/source/current-shelter-v3-production-candidate.ts";
import { materializeRoomSpecV1 } from "../../src/spec/materialize-room-spec.ts";
import type { MapIRV1 } from "../../src/spec/map-ir.ts";
import { RECT_ROOM_SHELL_PREFAB_V1 } from "../../src/spec/rect-room-shell-prefab.ts";
import type { CellMaskV1 } from "../../src/spec/cell-mask.ts";
import { SYNTHETIC_PACK, writeSyntheticPng } from "../../src/synthetic-pack.ts";
import { buildSemanticShelter } from "../../test/fixtures/shelter/source/semantic-shelter.ts";
import type { TmjMap } from "../../src/tmj.ts";

const PACKAGE_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const REPOSITORY_ROOT = dirname(dirname(PACKAGE_ROOT));
const SCRATCH_ROOT = join(PACKAGE_ROOT, "preview", "shelter-v3-review");
const RENDER_ROOT = join(SCRATCH_ROOT, "renders");
const EVIDENCE_ROOT = join(REPOSITORY_ROOT, "docs", "evidence", "shelter-v3-review");
const RENDER_ZOOM = 2;
const CELL_SIZE_PX = 32 * RENDER_ZOOM;
const FEET_PER_TILE = 3;

const PALETTE_VARIANTS = [
  {
    id: "warm-brown",
    floorMaterialFamilyId: "floor.square-brick-brown",
    wallMaterialFamilyId: "wall.lpc.cabin",
  },
  {
    id: "cabin-grey",
    floorMaterialFamilyId: "floor.square-brick-grey",
    wallMaterialFamilyId: "wall.lpc.cabin",
  },
  {
    id: "cool-grey",
    floorMaterialFamilyId: "floor.square-brick-grey",
    wallMaterialFamilyId: "wall.lpc.gray",
  },
] as const satisfies readonly {
  id: string;
  floorMaterialFamilyId: ShelterV3CandidateFloorMaterial;
  wallMaterialFamilyId: ShelterV3CandidateWallMaterial;
}[];

const EVIDENCE_FILES = [
  "shelter-current.png",
  "shelter-current-collision.png",
  ...PALETTE_VARIANTS.flatMap(({ id }) => [
    `shelter-v3-${id}.png`,
    `shelter-v3-${id}-collision.png`,
  ]),
  "shelter-v3-cabin-grey-semantic.png",
  "shelter-v3-cabin-grey-avatar-scale.png",
] as const;

type RenderMode = "render" | "write" | "check";

function parseMode(): RenderMode {
  const args = process.argv.slice(2).filter((argument) => argument !== "--");
  const unknown = args.filter((argument) => argument !== "--write" && argument !== "--check");
  if (unknown.length > 0) throw new TypeError(`unknown arguments: ${unknown.join(", ")}`);
  if (args.includes("--write") && args.includes("--check")) {
    throw new TypeError("--write and --check are mutually exclusive");
  }
  if (args.includes("--write")) return "write";
  if (args.includes("--check")) return "check";
  return "render";
}

function sourceRebasedPacks(packs: readonly ProcessedPack[]): ProcessedPack[] {
  const configuredRoot = process.env.WA_MAPS_SHELTER_V3_SOURCE_ROOT;
  if (configuredRoot === undefined || configuredRoot.length === 0) return [...packs];
  if (!isAbsolute(configuredRoot)) {
    throw new TypeError("WA_MAPS_SHELTER_V3_SOURCE_ROOT must be an absolute path");
  }
  const sourceRoot = resolve(configuredRoot);
  return packs.map((entry) => {
    const sourceRelativePath = relative(REPOSITORY_ROOT, entry.source.image);
    if (
      sourceRelativePath === ".." ||
      sourceRelativePath.startsWith(`..${sep}`) ||
      isAbsolute(sourceRelativePath)
    ) {
      throw new TypeError(
        `pack ${JSON.stringify(entry.pack.name)} source lies outside the repository`,
      );
    }
    return {
      ...entry,
      source: { ...entry.source, image: join(sourceRoot, sourceRelativePath) },
    };
  });
}

function candidate(
  floorMaterialFamilyId: ShelterV3CandidateFloorMaterial,
  wallMaterialFamilyId: ShelterV3CandidateWallMaterial,
): { mapIr: MapIRV1; tmj: TmjMap } {
  const mapIr = materializeRoomSpecV1(
    createShelterV3ProductionCandidateRoomSpecV1({
      floorMaterialFamilyId,
      wallMaterialFamilyId,
    }),
    new Map([[RECT_ROOM_SHELL_PREFAB_V1.id, RECT_ROOM_SHELL_PREFAB_V1]]),
  );
  const lowered = lowerMapIrToTiled(mapIr, {
    profile: shelterV3CandidateCompatibilityProfileV1(),
    entityCollections: [],
  });
  return { mapIr, tmj: lowered.tmj };
}

function renderMap(name: string, tmj: TmjMap): void {
  const mapPath = join(SCRATCH_ROOT, `${name}.tmj`);
  writeFileSync(mapPath, JSON.stringify(tmj, null, 1));
  const outputPath = join(RENDER_ROOT, `${name}.png`);
  const rendered = spawnSync(
    "python3",
    [join(PACKAGE_ROOT, "tools", "render-preview.py"), mapPath, outputPath, String(RENDER_ZOOM)],
    { stdio: "inherit" },
  );
  if (rendered.status !== 0) {
    throw new Error(`render-preview.py failed for ${name} (exit ${rendered.status})`);
  }
}

interface OverlayColor {
  red: number;
  green: number;
  blue: number;
  alpha: number;
}

function blendChannel(base: number, overlay: number, alpha: number): number {
  return Math.round((overlay * alpha + base * (255 - alpha)) / 255);
}

function overlayMask(image: PNG, mask: CellMaskV1, color: OverlayColor): void {
  for (const span of mask.spans) {
    const cellY = mask.frame.y + span.rowOffset;
    for (
      let cellX = mask.frame.x + span.startOffset;
      cellX < mask.frame.x + span.endOffset;
      cellX += 1
    ) {
      for (let pixelY = cellY * CELL_SIZE_PX; pixelY < (cellY + 1) * CELL_SIZE_PX; pixelY += 1) {
        for (let pixelX = cellX * CELL_SIZE_PX; pixelX < (cellX + 1) * CELL_SIZE_PX; pixelX += 1) {
          const index = (pixelY * image.width + pixelX) * 4;
          image.data[index] = blendChannel(image.data[index]!, color.red, color.alpha);
          image.data[index + 1] = blendChannel(image.data[index + 1]!, color.green, color.alpha);
          image.data[index + 2] = blendChannel(image.data[index + 2]!, color.blue, color.alpha);
        }
      }
    }
  }
}

function drawPixel(image: PNG, x: number, y: number, color: OverlayColor): void {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;
  const index = (y * image.width + x) * 4;
  image.data[index] = blendChannel(image.data[index]!, color.red, color.alpha);
  image.data[index + 1] = blendChannel(image.data[index + 1]!, color.green, color.alpha);
  image.data[index + 2] = blendChannel(image.data[index + 2]!, color.blue, color.alpha);
}

function drawAvatarSilhouette(image: PNG, cellX: number, cellY: number): void {
  const color = { red: 30, green: 225, blue: 245, alpha: 190 };
  const left = cellX * CELL_SIZE_PX;
  const top = cellY * CELL_SIZE_PX;
  const width = CELL_SIZE_PX * 2;
  const height = CELL_SIZE_PX * 2;
  const outline = Math.max(4, Math.floor(CELL_SIZE_PX / 12));

  for (let offset = 0; offset < outline; offset += 1) {
    for (let x = left; x < left + width; x += 1) {
      drawPixel(image, x, top + offset, color);
      drawPixel(image, x, top + height - 1 - offset, color);
    }
    for (let y = top; y < top + height; y += 1) {
      drawPixel(image, left + offset, y, color);
      drawPixel(image, left + width - 1 - offset, y, color);
    }
  }

  // A simple head-and-body mark inside the 2x2 authored avatar envelope.
  const centerX = left + Math.floor(width / 2);
  const headY = top + Math.floor(height * 0.28);
  const headRadius = Math.floor(width * 0.13);
  for (let y = headY - headRadius; y <= headY + headRadius; y += 1) {
    for (let x = centerX - headRadius; x <= centerX + headRadius; x += 1) {
      if ((x - centerX) ** 2 + (y - headY) ** 2 <= headRadius ** 2) {
        drawPixel(image, x, y, color);
      }
    }
  }
  for (let y = top + Math.floor(height * 0.45); y < top + Math.floor(height * 0.85); y += 1) {
    const halfWidth = Math.floor(width * 0.14);
    for (let x = centerX - halfWidth; x <= centerX + halfWidth; x += 1) {
      drawPixel(image, x, y, color);
    }
  }
}

function writeSemanticOverlays(basePath: string, mapIr: MapIRV1): void {
  const semantic = PNG.sync.read(readFileSync(basePath));
  const expectedWidth = mapIr.frame.width * CELL_SIZE_PX;
  const expectedHeight = mapIr.frame.height * CELL_SIZE_PX;
  if (semantic.width !== expectedWidth || semantic.height !== expectedHeight) {
    throw new RangeError(
      `candidate render is ${semantic.width}x${semantic.height}, expected ${expectedWidth}x${expectedHeight}`,
    );
  }
  const placement = mapIr.placedStructures[0];
  if (placement === undefined) throw new TypeError("Shelter-v3 evidence requires one shell");
  overlayMask(semantic, placement.masks.clearance, {
    red: 255,
    green: 188,
    blue: 54,
    alpha: 94,
  });
  for (const spine of mapIr.circulationSpines) {
    overlayMask(semantic, spine.mask, { red: 25, green: 205, blue: 235, alpha: 86 });
  }
  for (const zone of mapIr.furnishingZones) {
    overlayMask(semantic, zone.collisionMask, {
      red: 205,
      green: 72,
      blue: 220,
      alpha: 78,
    });
  }
  for (const start of mapIr.starts) {
    overlayMask(semantic, start.mask, { red: 65, green: 235, blue: 95, alpha: 150 });
  }
  writeFileSync(join(RENDER_ROOT, "shelter-v3-cabin-grey-semantic.png"), PNG.sync.write(semantic));

  const scale = PNG.sync.read(readFileSync(basePath));
  drawAvatarSilhouette(scale, 6, 6);
  drawAvatarSilhouette(scale, 17, 6);
  drawAvatarSilhouette(scale, 5, 15);
  drawAvatarSilhouette(scale, 14, 14);
  writeFileSync(join(RENDER_ROOT, "shelter-v3-cabin-grey-avatar-scale.png"), PNG.sync.write(scale));
}

const mode = parseMode();
const interiorPackNames = new Set(
  Object.values(PROMOTED_PROP_PREFAB_SHEETS).map((sheet) => sheet.packName),
);
const packs = [
  PACK_LPCR_BRICK_EDGING,
  PACK_LPCT_BRICKS,
  PACK_LPCT_WALLS,
  ...PROP_PACKS.filter((pack) => interiorPackNames.has(pack.pack.name)),
];

rewritePackGeometry(packs);
const current = buildSemanticShelter({ entityCollections: [] });
const candidates = PALETTE_VARIANTS.map((variant) => ({
  ...variant,
  ...candidate(variant.floorMaterialFamilyId, variant.wallMaterialFamilyId),
}));

const masterPalette = JSON.parse(
  readFileSync(join(PACKAGE_ROOT, "palette", "master-palette.json"), "utf8"),
).colors as [number, number, number][];
const liberatedLut = JSON.parse(
  readFileSync(join(PACKAGE_ROOT, "palette", "liberated-lut.json"), "utf8"),
) as {
  source: [number, number, number][];
  target: [number, number, number][];
};
const processed = processAtlases(sourceRebasedPacks(packs), {
  masterPalette,
  liberatedLut,
});

mkdirSync(join(SCRATCH_ROOT, "tilesets"), { recursive: true });
mkdirSync(RENDER_ROOT, { recursive: true });
writeSyntheticPng(join(SCRATCH_ROOT, SYNTHETIC_PACK.image));
for (const { name, png } of processed) {
  writePng(png, join(SCRATCH_ROOT, "tilesets", `${name}.png`));
}

renderMap("shelter-current", current.tmj);
for (const variant of candidates) renderMap(`shelter-v3-${variant.id}`, variant.tmj);

const recommended = candidates.find((variant) => variant.id === "cabin-grey");
if (recommended === undefined) {
  throw new TypeError("Shelter-v3 recommended review variant vanished");
}
writeSemanticOverlays(join(RENDER_ROOT, "shelter-v3-cabin-grey.png"), recommended.mapIr);

const metrics = {
  schemaVersion: "shelter-v3-review@1",
  current: { width: current.mapIr.frame.width, height: current.mapIr.frame.height },
  candidate: {
    width: recommended.mapIr.frame.width,
    height: recommended.mapIr.frame.height,
    scale: {
      feetPerTile: FEET_PER_TILE,
      overallWidthFeet: recommended.mapIr.frame.width * FEET_PER_TILE,
      overallHeightFeet: recommended.mapIr.frame.height * FEET_PER_TILE,
      visualAvatarEnvelopeWidthFeet: 2 * FEET_PER_TILE,
      visualAvatarEnvelopeHeightFeet: 2 * FEET_PER_TILE,
      furnishingZoneAreaSquareFeet: recommended.mapIr.furnishingZones.reduce(
        (total, zone) => total + zone.rect.width * zone.rect.height * FEET_PER_TILE ** 2,
        0,
      ),
    },
    furnishingZones: recommended.mapIr.furnishingZones.map((zone) => ({
      id: zone.id,
      rect: zone.rect,
      widthFeet: zone.rect.width * FEET_PER_TILE,
      heightFeet: zone.rect.height * FEET_PER_TILE,
      areaSquareFeet: zone.rect.width * zone.rect.height * FEET_PER_TILE ** 2,
      placements: zone.placements.length,
      collisionCells: zone.collisionMask.spans.reduce(
        (total, span) => total + span.endOffset - span.startOffset,
        0,
      ),
    })),
    structuralDoorClearanceCells:
      recommended.mapIr.placedStructures[0]!.masks.clearance.spans.reduce(
        (total, span) => total + span.endOffset - span.startOffset,
        0,
      ),
  },
  palettes: PALETTE_VARIANTS,
};
writeFileSync(join(SCRATCH_ROOT, "review-metrics.json"), `${JSON.stringify(metrics, null, 2)}\n`);

if (mode === "write") {
  mkdirSync(EVIDENCE_ROOT, { recursive: true });
  for (const name of EVIDENCE_FILES) {
    copyFileSync(join(RENDER_ROOT, name), join(EVIDENCE_ROOT, name));
  }
  copyFileSync(join(SCRATCH_ROOT, "review-metrics.json"), join(EVIDENCE_ROOT, "metrics.json"));
  console.log(`updated Shelter-v3 review evidence -> ${EVIDENCE_ROOT}`);
} else if (mode === "check") {
  const drifted = EVIDENCE_FILES.filter(
    (name) =>
      !readFileSync(join(RENDER_ROOT, name)).equals(readFileSync(join(EVIDENCE_ROOT, name))),
  );
  const metricsDrifted = !readFileSync(join(SCRATCH_ROOT, "review-metrics.json")).equals(
    readFileSync(join(EVIDENCE_ROOT, "metrics.json")),
  );
  if (drifted.length > 0 || metricsDrifted) {
    throw new Error(
      `Shelter-v3 evidence drifted: ${[
        ...drifted,
        ...(metricsDrifted ? ["metrics.json"] : []),
      ].join(", ")}`,
    );
  }
  console.log("Shelter-v3 reviewed evidence matches a fresh deterministic render");
} else {
  console.log(`rendered Shelter-v3 review packet -> ${RENDER_ROOT}`);
}
