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
import { compileMapPlan } from "../../wa-maps/src/plan/compile.ts";
import { compileRoomPlan } from "../../wa-maps/src/plan/compile-room.ts";
import { blankPlan, layOverlay } from "../../wa-maps/src/plan/edit.ts";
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
const save = (name: string, tmj: unknown) =>
  writeFileSync(resolve(out, `${name}.tmj`), JSON.stringify(tmj));

// The hall: warm boards, a pale stone wall and one blue rug under the meeting table.
const hall = {
  ...blankRoom({
    key: "hall",
    name: "Meeting hall",
    width: 11,
    height: 12,
    walls: "wall.lpc.oak-beam",
    floor: "Boards",
    doorWidth: 1,
  }),
  rugs: [{ color: 11, x: 4, y: 6, w: 3, h: 1 }],
};
const roomOptions = { slug: "voice", entityCollections: [], unpadded: true };
save("hall", compileRoomPlan(hall, roomOptions).tmj);
// A swatch of brick for the chimney breast, in the engine's own masonry.
const brick = blankRoom({
  key: "brick",
  name: "Brick",
  width: 7,
  height: 7,
  walls: "wall.lpc.simple-moulding",
  floor: "Boards",
  doorWidth: 1,
});
save("brick", compileRoomPlan(brick, roomOptions).tmj);

// The courtyard: a path from the door to a small paved place under the tree.
// A letter a corner of a tile, as the map maker paints them.
const paved = [
  ".....................",
  ".....................",
  ".....................",
  ".....................",
  ".............xxxxx...",
  "............xxxxxxx..",
  "............xxxxxxx..",
  "............xxxxxxx..",
  "..........xxxxxxxxx..",
  "..........xxxxxxxx...",
  "..........xxxxx......",
  ".....................",
  ".....................",
];
const corners = paved.flatMap((row, y) =>
  [...row].flatMap((letter, x) => (letter === "x" ? [{ x, y }] : [])),
);
const yard = {
  ...layOverlay(blankPlan("Courtyard", 20, 12), "paving", corners, "Cobble_2_Grey"),
  fences: [{ kind: "Fence 8_Rock", x: 11, y: 1, w: 9, h: 1 }],
};
save("yard", compileMapPlan(yard, { slug: "voice", entityCollections: [] }).tmj);
writeFileSync(
  resolve(out, "metadata.json"),
  JSON.stringify({
    props: PROPS,
    packs: PROP_PACKS.map((p) => p.pack),
    imported: LPC_IMPORTED_TILESETS,
    revised: LPC_REVISED_TILESETS,
  }),
);
