/**
 * Numeric opacity AUDIT of the lpct-walls sheet (validation track, B6).
 *
 * Reads the gitignored licensed source PNG (hydrated dev machines only) plus
 * the imported wang annotations, and emits the tracked, deterministic facts
 * module packs/lpct-walls-opacity.generated.ts: the source SHA-256, mean
 * per-color face opacity for the 32 material-pairable Walls colors, mean
 * per-signature Ceilings opacity, and the derived POLICY SETS — the blank
 * face colors and the universally blank ceiling signatures. The bank
 * resolver and the material catalog both derive their blank-art policy from
 * that one module, so the reviewed fact cannot drift between them.
 *
 * Ordinary clean-clone CI never runs this tool (the generated module is
 * committed); run it on a hydrated checkout after any walls.png or importer
 * change:
 *
 *   pnpm --filter @manytowns/wa-maps exec tsx tools/validation/audit-lpct-walls-opacity.ts
 *   pnpm --filter @manytowns/wa-maps exec tsx tools/validation/audit-lpct-walls-opacity.ts --check
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { REPO_ROOT } from "../../src/env.ts";
import { LPC_IMPORTED_TILESETS } from "../../packs/lpc-imported.generated.ts";

const PKG = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const TARGET = join(PKG, "packs/lpct-walls-opacity.generated.ts");

const tileset = LPC_IMPORTED_TILESETS["lpct-walls"];
if (!tileset) throw new Error("lpc-imported.generated.ts has no lpct-walls tileset");
const imagePath = join(REPO_ROOT, "assets", tileset.image);
const raw = readFileSync(imagePath);
const sourceImageSha256 = createHash("sha256").update(raw).digest("hex");
const png = PNG.sync.read(raw);
const columns = tileset.columns;
const tile = tileset.tileSize;

function tileOpacity(tileId: number): number {
  const x0 = (tileId % columns) * tile;
  const y0 = Math.floor(tileId / columns) * tile;
  let opaque = 0;
  for (let y = 0; y < tile; y += 1) {
    for (let x = 0; x < tile; x += 1) {
      const index = ((y0 + y) * png.width + x0 + x) * 4;
      const r = png.data[index]!;
      const g = png.data[index + 1]!;
      const b = png.data[index + 2]!;
      const a = png.data[index + 3]!;
      if (a > 0 && !(r === 255 && g === 0 && b === 255)) opaque += 1;
    }
  }
  return opaque / (tile * tile);
}

function singleColorTiles(setName: string): Map<number, number[]> {
  const wangSet = tileset!.wangSets.find((candidate) => candidate.name === setName);
  if (!wangSet) throw new Error(`lpct-walls has no ${setName} wangset`);
  const byColor = new Map<number, number[]>();
  for (const row of wangSet.tiles) {
    const [tileId, ...wang] = row;
    const colors = new Set(wang.filter((value) => value !== 0));
    if (colors.size !== 1) continue;
    const color = [...colors][0]!;
    const list = byColor.get(color) ?? [];
    list.push(tileId!);
    byColor.set(color, list);
  }
  return byColor;
}

const round = (value: number) => Math.round(value * 10000) / 10000;

// Walls faces: mean opacity per material-pairable color (1..32).
const wallsByColor = singleColorTiles("Walls");
const wallsFaceMeanOpacityByColor: Record<number, number> = {};
for (let color = 1; color <= 32; color += 1) {
  const tiles = wallsByColor.get(color) ?? [];
  const mean = tiles.length
    ? tiles.reduce((total, id) => total + tileOpacity(id), 0) / tiles.length
    : 0;
  wallsFaceMeanOpacityByColor[color] = round(mean);
}
const facelessWallsColors = Object.entries(wallsFaceMeanOpacityByColor)
  .filter(([, opacity]) => opacity < 0.5)
  .map(([color]) => Number(color))
  .sort((left, right) => left - right);

// Ceilings: mean opacity per signature across all 32 colors.
const ceilingsByColor = singleColorTiles("Ceilings");
const signatureOf = new Map<number, string>();
{
  const wangSet = tileset.wangSets.find((candidate) => candidate.name === "Ceilings")!;
  for (const row of wangSet.tiles) {
    const [tileId, ...wang] = row;
    const tr = wang[1] ?? 0;
    const br = wang[3] ?? 0;
    const bl = wang[5] ?? 0;
    const tl = wang[7] ?? 0;
    signatureOf.set(tileId!, `${tl ? 1 : 0}${tr ? 1 : 0}${br ? 1 : 0}${bl ? 1 : 0}`);
  }
}
const totals = new Map<string, { sum: number; count: number }>();
for (const tiles of ceilingsByColor.values()) {
  for (const tileId of tiles) {
    const signature = signatureOf.get(tileId)!;
    const entry = totals.get(signature) ?? { sum: 0, count: 0 };
    entry.sum += tileOpacity(tileId);
    entry.count += 1;
    totals.set(signature, entry);
  }
}
const ceilingsSignatureMeanOpacity: Record<string, number> = {};
for (const signature of [...totals.keys()].sort()) {
  const entry = totals.get(signature)!;
  ceilingsSignatureMeanOpacity[signature] = round(entry.sum / entry.count);
}
const blankCeilingSignatures = Object.entries(ceilingsSignatureMeanOpacity)
  .filter(([, opacity]) => opacity < 0.5)
  .map(([signature]) => signature)
  .sort();

const wallsDrawnColorCount = [...wallsByColor.entries()].filter(
  ([, tiles]) =>
    tiles.length > 0 &&
    tiles.reduce((total, id) => total + tileOpacity(id), 0) / tiles.length > 0.9,
).length;

const emitted = [
  "// GENERATED FILE — DO NOT EDIT.",
  "// Numeric opacity audit of assets/" + tileset.image + " against its imported",
  "// wang annotations. Regenerate on a hydrated checkout with:",
  "//   pnpm --filter @manytowns/wa-maps exec tsx tools/validation/audit-lpct-walls-opacity.ts",
  "// The bank resolver and material catalog derive their blank-art policy from",
  "// this single module (validation-track B6).",
  "",
  "export const LPCT_WALLS_OPACITY_AUDIT = {",
  `  sourceImageSha256: ${JSON.stringify(sourceImageSha256)},`,
  `  facelessWallsColors: ${JSON.stringify(facelessWallsColors)},`,
  `  blankCeilingSignatures: ${JSON.stringify(blankCeilingSignatures)},`,
  `  wallsDrawnColorCount: ${wallsDrawnColorCount},`,
  `  wallsAnnotatedColorCount: ${wallsByColor.size},`,
  `  wallsFaceMeanOpacityByColor: ${JSON.stringify(wallsFaceMeanOpacityByColor)} as Record<number, number>,`,
  `  ceilingsSignatureMeanOpacity: ${JSON.stringify(ceilingsSignatureMeanOpacity)} as Record<string, number>,`,
  "} as const;",
  "",
].join("\n");

if (process.argv.includes("--check")) {
  if (readFileSync(TARGET, "utf8") !== emitted) {
    console.error(`${TARGET} drifted from the audited source — regenerate and review the diff`);
    process.exit(1);
  }
  console.log("lpct-walls opacity audit matches the source byte-for-byte");
} else {
  writeFileSync(TARGET, emitted);
  console.log(
    `wrote ${TARGET} (faceless walls colors: ${facelessWallsColors.join(", ")}; ` +
      `blank ceiling signatures: ${blankCeilingSignatures.join(", ")})`,
  );
}
