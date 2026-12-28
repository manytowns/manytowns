/**
 * Deterministic, bounded intake for LPC Revised's "Paneled House A".
 *
 * The source repository is a character/art quarry and must never be registered
 * directly as a runtime pack. This tool verifies the exact reviewed source
 * bytes, extracts only the one approved sprite and its exact credit stanza,
 * records its non-tile-aligned entrance geometry, and emits a bounded visual
 * probe. The runtime pack consumes the curated output folder.
 *
 * Hydrated checkout:
 *   pnpm --filter @manytowns/wa-maps exec tsx \
 *     tools/extract-lpcr-paneled-house.ts
 *
 * A secondary worktree may point at the primary checkout's read-only source:
 *   pnpm --filter @manytowns/wa-maps exec tsx \
 *     tools/extract-lpcr-paneled-house.ts \
 *     --source-root "/path/to/primary/assets/lpc-revised-upstream/Structure/Structures"
 *
 * Add --check to verify every emitted byte without writing.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PNG } from "pngjs";

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const REPO_ROOT = resolve(PACKAGE_ROOT, "..", "..");

export const PANELED_HOUSE_SOURCE_SHA256 =
  "576434a3c3079259e8a503827e54a2eed1bd9ee8beae48f060c634d13ea2cdac";
export const PANELED_HOUSE_CREDITS_SOURCE_SHA256 =
  "1315c96f1e19b7ca02b1af58609fbfe6c1c7dc491fd70c0b94a0088693c715ed";
export const PANELED_HOUSE_CREDIT_STANZA_SHA256 =
  "6818f4ac40d809d78a8e07af553abf85122e1bce1bc27e89f7627dbda65ea156";

const SOURCE_IMAGE_NAME = "Paneled House A.png";
const SOURCE_CREDITS_NAME = "Credits.txt";
const OUTPUT_IMAGE_NAME = "paneled-house-a.png";
const OUTPUT_CREDITS_NAME = "CREDITS-lpcr-paneled-house.txt";
const OUTPUT_PROBE_NAME = "paneled-house-a-geometry-probe.png";
const TILE_SIZE = 32;
const EXPECTED_TILE_OPAQUE_PIXELS = [
  [1024, 1024, 1024, 1024, 1024],
  [1024, 1024, 1024, 1024, 1024],
  [1024, 1024, 1024, 1024, 1024],
  [1024, 1024, 1024, 1024, 1024],
  [224, 224, 224, 848, 848],
] as const;

export interface PaneledHouseAlphaRun {
  startY: number;
  endY: number;
  startX: number;
  endX: number;
}

export interface PaneledHouseGeometryAudit {
  widthPx: number;
  heightPx: number;
  tileSizePx: number;
  widthTiles: number;
  heightTiles: number;
  alphaValues: number[];
  alphaRuns: PaneledHouseAlphaRun[];
  opaquePixelsByTile: number[][];
  sourceCropPx: { x: number; y: number; width: number; height: number };
  southernApronPx: { x: number; y: number; width: number; height: number };
  terminalStepsPx: { x: number; y: number; width: number; height: number };
  entranceCenterXPx: number;
  entranceCenterOnTileBoundary: boolean;
  southernProjectionTileColumns: number[];
}

export interface PaneledHouseIntakeManifest {
  schema: "lpcr-paneled-house-intake-v1";
  source: {
    repositoryPath: string;
    imageSha256: string;
    creditsPath: string;
    creditsSha256: string;
    cropPx: { x: number; y: number; width: number; height: number };
  };
  output: {
    image: string;
    credits: string;
    geometryProbe: string;
  };
  credit: {
    title: "Paneled House A";
    artists: string[];
    electedLicense: "OGA-BY-3.0";
    stanzaSha256: string;
  };
  geometry: PaneledHouseGeometryAudit;
  review: {
    finding: string;
    rendererPolicy: string;
  };
}

export interface PaneledHouseIntakeOptions {
  sourceRoot: string;
  outputRoot: string;
  manifestOutput: string;
  probeOutput: string;
  check: boolean;
}

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertEqual(actual: unknown, expected: unknown, label: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${label} drifted: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

/** Extract the exact upstream stanza, including its original indentation. */
export function extractPaneledHouseCreditStanza(credits: string): string {
  const normalized = credits.replaceAll("\r\n", "\n");
  const heading = "Paneled House A\n-------------------\n";
  const start = normalized.indexOf(heading);
  if (start < 0) throw new Error("Credits.txt has no exact Paneled House A stanza");
  const separator = normalized.indexOf("\n\n", start);
  const end = separator < 0 ? normalized.length : separator;
  const stanza = `${normalized.slice(start, end).trimEnd()}\n`;
  if (sha256(stanza) !== PANELED_HOUSE_CREDIT_STANZA_SHA256) {
    throw new Error("Paneled House A credit stanza drifted from the owner-reviewed bytes");
  }
  return stanza;
}

/**
 * Numerically audit the sprite geometry.
 *
 * `expectedSourceSha256` is optional only so unit tests can exercise the
 * geometry auditor with a synthetic PNG. Production intake always supplies
 * the pinned source hash.
 */
export function auditPaneledHousePng(
  raw: Buffer,
  expectedSourceSha256?: string,
): PaneledHouseGeometryAudit {
  if (expectedSourceSha256 && sha256(raw) !== expectedSourceSha256) {
    throw new Error("Paneled House A source PNG drifted from the owner-reviewed bytes");
  }
  const png = PNG.sync.read(raw);
  if (png.width !== 160 || png.height !== 160) {
    throw new Error(`Paneled House A must remain 160x160, got ${png.width}x${png.height}`);
  }

  const alphaValues = new Set<number>();
  const rowExtents: { startX: number; endX: number }[] = [];
  const opaquePixelsByTile = Array.from({ length: 5 }, () => new Array<number>(5).fill(0));

  for (let y = 0; y < png.height; y += 1) {
    let startX = png.width;
    let endX = 0;
    for (let x = 0; x < png.width; x += 1) {
      const alpha = png.data[(y * png.width + x) * 4 + 3]!;
      alphaValues.add(alpha);
      if (alpha > 0) {
        startX = Math.min(startX, x);
        endX = Math.max(endX, x + 1);
        opaquePixelsByTile[Math.floor(y / TILE_SIZE)]![Math.floor(x / TILE_SIZE)]! += 1;
      }
    }
    if (endX === 0) throw new Error(`Paneled House A unexpectedly has an empty row at y=${y}`);
    rowExtents.push({ startX, endX });
  }

  const alphaRuns: PaneledHouseAlphaRun[] = [];
  for (let y = 0; y < rowExtents.length; y += 1) {
    const extent = rowExtents[y]!;
    const previous = alphaRuns.at(-1);
    if (
      previous &&
      previous.endY === y &&
      previous.startX === extent.startX &&
      previous.endX === extent.endX
    ) {
      previous.endY += 1;
    } else {
      alphaRuns.push({
        startY: y,
        endY: y + 1,
        startX: extent.startX,
        endX: extent.endX,
      });
    }
  }

  assertEqual(
    [...alphaValues].sort((left, right) => left - right),
    [0, 255],
    "alpha values",
  );
  assertEqual(opaquePixelsByTile, EXPECTED_TILE_OPAQUE_PIXELS, "per-tile opacity");
  assertEqual(
    alphaRuns,
    [
      { startY: 0, endY: 135, startX: 0, endX: 160 },
      { startY: 135, endY: 149, startX: 96, endX: 160 },
      { startY: 149, endY: 160, startX: 112, endX: 144 },
    ],
    "alpha-run geometry",
  );

  return {
    widthPx: png.width,
    heightPx: png.height,
    tileSizePx: TILE_SIZE,
    widthTiles: png.width / TILE_SIZE,
    heightTiles: png.height / TILE_SIZE,
    alphaValues: [...alphaValues].sort((left, right) => left - right),
    alphaRuns,
    opaquePixelsByTile,
    sourceCropPx: { x: 0, y: 0, width: 160, height: 160 },
    southernApronPx: { x: 96, y: 135, width: 64, height: 14 },
    terminalStepsPx: { x: 112, y: 149, width: 32, height: 11 },
    entranceCenterXPx: 128,
    entranceCenterOnTileBoundary: 128 % TILE_SIZE === 0,
    southernProjectionTileColumns: [3, 4],
  };
}

function setPixel(png: PNG, x: number, y: number, rgba: readonly number[]): void {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return;
  const offset = (y * png.width + x) * 4;
  png.data[offset] = rgba[0]!;
  png.data[offset + 1] = rgba[1]!;
  png.data[offset + 2] = rgba[2]!;
  png.data[offset + 3] = rgba[3]!;
}

function drawLine(
  png: PNG,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  rgba: readonly number[],
  thickness = 1,
): void {
  if (x0 === x1) {
    for (let y = y0; y <= y1; y += 1)
      for (let dx = 0; dx < thickness; dx += 1) setPixel(png, x0 + dx, y, rgba);
    return;
  }
  if (y0 === y1) {
    for (let x = x0; x <= x1; x += 1)
      for (let dy = 0; dy < thickness; dy += 1) setPixel(png, x, y0 + dy, rgba);
    return;
  }
  throw new Error("geometry probe only draws axis-aligned lines");
}

function drawRect(
  png: PNG,
  x: number,
  y: number,
  width: number,
  height: number,
  rgba: readonly number[],
  thickness = 2,
): void {
  drawLine(png, x, y, x + width - 1, y, rgba, thickness);
  drawLine(png, x, y + height - thickness, x + width - 1, y + height - thickness, rgba, thickness);
  drawLine(png, x, y, x, y + height - 1, rgba, thickness);
  drawLine(png, x + width - thickness, y, x + width - thickness, y + height - 1, rgba, thickness);
}

/** Build a 976x480 nearest-neighbor before/annotated probe. */
export function renderPaneledHouseGeometryProbe(raw: Buffer): Buffer {
  const source = PNG.sync.read(raw);
  const scale = 3;
  const panelWidth = source.width * scale;
  const panelHeight = source.height * scale;
  const gap = 16;
  const probe = new PNG({ width: panelWidth * 2 + gap, height: panelHeight });
  probe.data.fill(0);

  const paintPanel = (panelX: number): void => {
    for (let y = 0; y < source.height; y += 1) {
      for (let x = 0; x < source.width; x += 1) {
        const sourceOffset = (y * source.width + x) * 4;
        for (let sy = 0; sy < scale; sy += 1) {
          for (let sx = 0; sx < scale; sx += 1) {
            const outputOffset = ((y * scale + sy) * probe.width + panelX + x * scale + sx) * 4;
            source.data.copy(probe.data, outputOffset, sourceOffset, sourceOffset + 4);
          }
        }
      }
    }
  };
  paintPanel(0);
  const annotatedX = panelWidth + gap;
  paintPanel(annotatedX);

  const cyan = [0, 235, 255, 255] as const;
  const red = [255, 45, 45, 255] as const;
  const yellow = [255, 224, 0, 255] as const;
  const green = [70, 255, 110, 255] as const;
  for (let cell = 0; cell <= 5; cell += 1) {
    const p = Math.min(cell * TILE_SIZE * scale, panelWidth - 1);
    drawLine(probe, annotatedX + p, 0, annotatedX + p, panelHeight - 1, cyan);
    drawLine(probe, annotatedX, p, annotatedX + panelWidth - 1, p, cyan);
  }
  drawLine(probe, annotatedX + 128 * scale, 0, annotatedX + 128 * scale, panelHeight - 1, red, 3);
  drawRect(probe, annotatedX + 96 * scale, 135 * scale, 64 * scale, 14 * scale, yellow, 3);
  drawRect(probe, annotatedX + 112 * scale, 149 * scale, 32 * scale, 11 * scale, green, 3);

  return PNG.sync.write(probe, {
    colorType: 6,
    inputColorType: 6,
    deflateLevel: 9,
    deflateStrategy: 3,
  });
}

function buildManifest(geometry: PaneledHouseGeometryAudit): PaneledHouseIntakeManifest {
  return {
    schema: "lpcr-paneled-house-intake-v1",
    source: {
      repositoryPath: "lpc-revised-upstream/Structure/Structures/Paneled House A.png",
      imageSha256: PANELED_HOUSE_SOURCE_SHA256,
      creditsPath: "lpc-revised-upstream/Structure/Structures/Credits.txt",
      creditsSha256: PANELED_HOUSE_CREDITS_SOURCE_SHA256,
      cropPx: geometry.sourceCropPx,
    },
    output: {
      image: `assets/lpcr-paneled-house/${OUTPUT_IMAGE_NAME}`,
      credits: `assets/lpcr-paneled-house/${OUTPUT_CREDITS_NAME}`,
      geometryProbe: `assets/lpcr-paneled-house/${OUTPUT_PROBE_NAME}`,
    },
    credit: {
      title: "Paneled House A",
      artists: ["Lanea Zimmerman", "Eliza Wyatt (DeathsDarling)"],
      electedLicense: "OGA-BY-3.0",
      stanzaSha256: PANELED_HOUSE_CREDIT_STANZA_SHA256,
    },
    geometry,
    review: {
      finding:
        "The 64px southern entrance apron spans tile columns 3 and 4, while its 32px terminal step is centered on the x=128 tile boundary.",
      rendererPolicy:
        "The art binding is paint-only. A semantic caller must supply the complete render masks and the independently materialized collision authority; the renderer does not infer a one-cell doorway or mutate collision.",
    },
  };
}

function verifyOrWrite(path: string, expected: Buffer | string, check: boolean): void {
  const bytes = typeof expected === "string" ? Buffer.from(expected, "utf8") : expected;
  if (check) {
    const actual = readFileSync(path);
    if (!actual.equals(bytes)) throw new Error(`${path} drifted from deterministic intake output`);
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

export function runPaneledHouseIntake(options: PaneledHouseIntakeOptions): void {
  const sourceImage = join(options.sourceRoot, SOURCE_IMAGE_NAME);
  const sourceCredits = join(options.sourceRoot, SOURCE_CREDITS_NAME);
  const raw = readFileSync(sourceImage);
  const creditsRaw = readFileSync(sourceCredits);
  if (sha256(raw) !== PANELED_HOUSE_SOURCE_SHA256) {
    throw new Error("Paneled House A source PNG SHA-256 does not match the reviewed source");
  }
  if (sha256(creditsRaw) !== PANELED_HOUSE_CREDITS_SOURCE_SHA256) {
    throw new Error("Structure/Structures/Credits.txt SHA-256 does not match the reviewed source");
  }

  const geometry = auditPaneledHousePng(raw, PANELED_HOUSE_SOURCE_SHA256);
  const creditStanza = extractPaneledHouseCreditStanza(creditsRaw.toString("utf8"));
  const manifest = `${JSON.stringify(buildManifest(geometry), null, 2)}\n`;
  const probe = renderPaneledHouseGeometryProbe(raw);

  verifyOrWrite(join(options.outputRoot, OUTPUT_IMAGE_NAME), raw, options.check);
  verifyOrWrite(join(options.outputRoot, OUTPUT_CREDITS_NAME), creditStanza, options.check);
  verifyOrWrite(options.probeOutput, probe, options.check);
  verifyOrWrite(options.manifestOutput, manifest, options.check);
}

function defaultOptions(check: boolean): PaneledHouseIntakeOptions {
  const outputRoot = join(REPO_ROOT, "assets", "lpcr-paneled-house");
  return {
    sourceRoot: join(REPO_ROOT, "assets", "lpc-revised-upstream", "Structure", "Structures"),
    outputRoot,
    manifestOutput: join(PACKAGE_ROOT, "packs", "lpcr-paneled-house.provenance.json"),
    probeOutput: join(outputRoot, OUTPUT_PROBE_NAME),
    check,
  };
}

function main(): void {
  const parsed = parseArgs({
    options: {
      "source-root": { type: "string" },
      "output-root": { type: "string" },
      "manifest-output": { type: "string" },
      "probe-output": { type: "string" },
      check: { type: "boolean", default: false },
    },
    strict: true,
  });
  const defaults = defaultOptions(parsed.values.check);
  const outputRoot = resolve(parsed.values["output-root"] ?? defaults.outputRoot);
  const options: PaneledHouseIntakeOptions = {
    sourceRoot: resolve(parsed.values["source-root"] ?? defaults.sourceRoot),
    outputRoot,
    manifestOutput: resolve(parsed.values["manifest-output"] ?? defaults.manifestOutput),
    probeOutput: resolve(parsed.values["probe-output"] ?? join(outputRoot, OUTPUT_PROBE_NAME)),
    check: parsed.values.check,
  };
  runPaneledHouseIntake(options);
  console.log(`${options.check ? "verified" : "wrote"} LPC Revised Paneled House A curated intake`);
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (import.meta.url === invokedPath) main();
