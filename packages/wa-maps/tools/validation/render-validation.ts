/**
 * Render the LPC validation-track rooms to PNGs for human review.
 *
 * Same self-contained pattern as tools/render-interior-proof.ts: composes
 * ONLY the needed atlases through the production rewritePackGeometry ->
 * processAtlases path (no DB, no dist, no registry/upload surface), writes
 * TMJs + tilesets under preview/validation/ (gitignored), renders each map
 * with tools/render-preview.py.
 *
 *   pnpm --filter @manytowns/wa-maps exec tsx tools/validation/render-validation.ts
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PACK_LPCT_BRICKS, PACK_LPCT_WALLS } from "../../packs/lpc-imported.ts";
import { PROP_PACKS } from "../../packs/prop-prefabs.ts";
import { PROMOTED_PROP_PREFAB_SHEETS } from "../../packs/prop-prefabs.promoted.generated.ts";
import { processAtlases, rewritePackGeometry } from "../../src/build-lib.ts";
import { writePng } from "../../src/process-assets.ts";
import { SYNTHETIC_PACK, writeSyntheticPng } from "../../src/synthetic-pack.ts";
import { buildWallValidationRooms } from "./wall-validation-rooms.ts";
import { buildReviewShortlistRoom } from "./review-shortlist-room.ts";
import { buildShadowShelterV2 } from "./shadow-shelter-v2.ts";

const PKG = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const OUT = join(PKG, "preview", "validation");

const interiorPackNames = new Set(
  Object.values(PROMOTED_PROP_PREFAB_SHEETS).map((sheet) => sheet.packName),
);
const packs = [
  PACK_LPCT_BRICKS,
  PACK_LPCT_WALLS,
  ...PROP_PACKS.filter((pack) => interiorPackNames.has(pack.pack.name)),
];

rewritePackGeometry(packs);
const rooms = [...buildWallValidationRooms(), buildReviewShortlistRoom(), buildShadowShelterV2()];

const masterPalette = JSON.parse(readFileSync(join(PKG, "palette", "master-palette.json"), "utf8"))
  .colors as [number, number, number][];
const liberatedLut = JSON.parse(
  readFileSync(join(PKG, "palette", "liberated-lut.json"), "utf8"),
) as { source: [number, number, number][]; target: [number, number, number][] };
const processed = processAtlases(packs, { masterPalette, liberatedLut });

mkdirSync(join(OUT, "tilesets"), { recursive: true });
writeSyntheticPng(join(OUT, SYNTHETIC_PACK.image));
for (const { name, png } of processed) {
  writePng(png, join(OUT, "tilesets", `${name}.png`));
}

for (const room of rooms) {
  const basename = room.name.split("/").pop()!;
  const mapPath = join(OUT, `${basename}.tmj`);
  writeFileSync(mapPath, JSON.stringify(room.tmj, null, 1));
  const zoom = basename === "prop-shortlist-16keys" ? "4" : "2";
  const outPng = join(OUT, "renders", `${basename}.png`);
  const render = spawnSync(
    "python3",
    [join(PKG, "tools", "render-preview.py"), mapPath, outPng, zoom],
    { stdio: "inherit" },
  );
  if (render.status !== 0) {
    throw new Error(`render-preview.py failed for ${basename} (exit ${render.status})`);
  }
}
console.log(`rendered ${rooms.length} validation rooms -> ${join(OUT, "renders")}`);

// --check (review B4): the committed evidence renders must be byte-identical
// to a fresh deterministic render. A mismatch means either the builders or
// the reviewed evidence drifted — regenerate deliberately and re-review.
// (A PIL/pngjs version change can also shift encoding; refresh then too.)
if (process.argv.includes("--check")) {
  const EVIDENCE = join(dirname(dirname(PKG)), "docs", "evidence", "lpc-validation");
  const committed = [
    "walls-remaining-20.png",
    "walls-tall-faces.png",
    "walls-geometry.png",
    "prop-shortlist-16keys.png",
    "shadow-shelter-v2.png",
    "shadow-shelter-v2-collision.png",
  ];
  const drifted: string[] = [];
  for (const name of committed) {
    const fresh = readFileSync(join(OUT, "renders", name));
    const evidence = readFileSync(join(EVIDENCE, name));
    if (!fresh.equals(evidence)) drifted.push(name);
  }
  if (drifted.length > 0) {
    console.error(`evidence renders drifted: ${drifted.join(", ")}`);
    process.exit(1);
  }
  console.log("committed evidence renders match fresh renders byte-for-byte");
}
