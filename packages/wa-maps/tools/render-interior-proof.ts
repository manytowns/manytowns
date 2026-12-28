/**
 * Render the dev-only interior proof rooms to PNGs for review evidence.
 *
 * Self-contained: composes ONLY the needed atlases through the same
 * rewritePackGeometry -> processAtlases path the production build uses (no
 * DB, no dist, no registry/upload surface), writes the TMJs + tilesets under
 * preview/interior-proof/ (gitignored), and renders each map with
 * tools/render-preview.py.
 *
 *   pnpm --filter @manytowns/wa-maps exec tsx tools/render-interior-proof.ts
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PACK_LPCT_BRICKS, PACK_LPCT_WALLS } from "../packs/lpc-imported.ts";
import { PROP_PACKS } from "../packs/prop-prefabs.ts";
import { PROMOTED_PROP_PREFAB_SHEETS } from "../packs/prop-prefabs.promoted.generated.ts";
import { processAtlases, rewritePackGeometry } from "../src/build-lib.ts";
import { writePng } from "../src/process-assets.ts";
import { buildInteriorProofRooms } from "../src/rooms/dev/interior-proof.ts";
import { SYNTHETIC_PACK, writeSyntheticPng } from "../src/synthetic-pack.ts";

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = join(PKG, "preview", "interior-proof");

const interiorPackNames = new Set(
  Object.values(PROMOTED_PROP_PREFAB_SHEETS).map((sheet) => sheet.packName),
);
const packs = [
  PACK_LPCT_BRICKS,
  PACK_LPCT_WALLS,
  ...PROP_PACKS.filter((pack) => interiorPackNames.has(pack.pack.name)),
];

// Same order as src/build.ts: geometry rewrite BEFORE any room registers a pack.
rewritePackGeometry(packs);
const rooms = buildInteriorProofRooms();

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
  const outPng = join(OUT, "renders", `${basename}.png`);
  const render = spawnSync(
    "python3",
    [join(PKG, "tools", "render-preview.py"), mapPath, outPng, "2"],
    { stdio: "inherit" },
  );
  if (render.status !== 0) {
    throw new Error(`render-preview.py failed for ${basename} (exit ${render.status})`);
  }
}
console.log(`rendered ${rooms.length} proof rooms -> ${join(OUT, "renders")}`);
