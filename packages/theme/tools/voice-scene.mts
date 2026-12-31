/** Prepare the engine's real LPC tiles for the public voice vignette. */
import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rewritePackGeometry } from "../../wa-maps/src/build-lib.ts";
import { shippedPacks } from "../../wa-maps/packs/shipped.ts";
import { PROPS, PROP_PACKS } from "../../wa-maps/packs/prop-prefabs.ts";
import { LPC_IMPORTED_TILESETS } from "../../wa-maps/packs/lpc-imported.generated.ts";
import { LPC_REVISED_TILESETS } from "../../wa-maps/packs/lpc-revised.generated.ts";
import { blankRoom } from "../../wa-maps/src/plan/edit-room.ts";
import { compileRoomPlan } from "../../wa-maps/src/plan/compile-room.ts";
import { SYNTHETIC_PACK, writeSyntheticPng } from "../../wa-maps/src/synthetic-pack.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const out = resolve(process.argv[2]!);
mkdirSync(resolve(out, "tilesets"), { recursive: true });
for (const name of readdirSync(resolve(root, "assets/map-sheets/tilesets"))) {
  if (!name.endsWith(".png")) continue;
  const target = resolve(out, "tilesets", name.replace(/\.[0-9a-f]{16}\.png$/u, ".png"));
  try {
    symlinkSync(resolve(root, "assets/map-sheets/tilesets", name), target);
  } catch {}
}
rewritePackGeometry(shippedPacks());
writeSyntheticPng(resolve(out, SYNTHETIC_PACK.image));
const hall = blankRoom({
  key: "hall",
  name: "Meeting hall",
  width: 11,
  height: 12,
  walls: "wall.lpc.oak-beam",
  floor: "Pavers_White",
  doorWidth: 1,
});
writeFileSync(
  resolve(out, "hall.tmj"),
  JSON.stringify(
    compileRoomPlan(hall, { slug: "voice", entityCollections: [], unpadded: true }).tmj,
  ),
);
writeFileSync(
  resolve(out, "metadata.json"),
  JSON.stringify({
    props: PROPS,
    packs: PROP_PACKS.map((p) => p.pack),
    imported: LPC_IMPORTED_TILESETS,
    revised: LPC_REVISED_TILESETS,
  }),
);
