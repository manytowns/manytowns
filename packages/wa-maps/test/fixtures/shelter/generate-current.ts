import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PACK_LPCT_BRICKS } from "../../../packs/lpc-imported.ts";
import { PACK_LPCR_BRICK_EDGING } from "../../../packs/lpc-revised.ts";
import { rewritePackGeometry } from "../../../src/build-lib.ts";
import { buildShelter } from "../../../src/rooms/shelter.ts";
import { currentEntityCollections } from "../../../src/spec/validate-inputs.ts";

const OUTPUT_DIR = join(dirname(fileURLToPath(import.meta.url)), "current");
const BACK_URL = "../lobby/module-lobby.wam";
const PLAY_BASE_URL = "http://play.manytowns.localhost";
const MAPS_BASE_URL = "http://maps.manytowns.localhost";
const sourceCompiler = JSON.parse(
  readFileSync(new URL("../compiler/current/compiler-fingerprint.json", import.meta.url), "utf8"),
) as unknown;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

// Production rewrites every shipped art pack before constructing rooms. Only
// these two packs are referenced by Shelter, so rewriting them reproduces the
// relevant production state without processing unrelated atlases.
rewritePackGeometry([PACK_LPCR_BRICK_EDGING, PACK_LPCT_BRICKS]);

const { tmj, wam } = buildShelter({
  backUrl: BACK_URL,
  entityCollections: currentEntityCollections(PLAY_BASE_URL, MAPS_BASE_URL),
});
const tmjBytes = JSON.stringify(tmj, null, 1);
const wamBytes = JSON.stringify(wam, null, 1);

const collisionLayer = tmj.layers.find(
  (layer) => layer.type === "tilelayer" && layer.name === "collisions",
);
const startLayer = tmj.layers.find((layer) => layer.type === "tilelayer" && layer.name === "start");
const floorLayer = tmj.layers.find(
  (layer) => layer.type === "objectgroup" && layer.name === "floorLayer",
);

if (collisionLayer?.type !== "tilelayer") throw new Error("Shelter has no collision layer");
if (startLayer?.type !== "tilelayer") throw new Error("Shelter has no start layer");
if (floorLayer?.type !== "objectgroup") throw new Error("Shelter has no floorLayer");

const startCells = startLayer.data.flatMap((gid, index) =>
  gid === 0 ? [] : [{ x: index % tmj.width, y: Math.floor(index / tmj.width) }],
);
const tmjDoorToLobbyObjectCount = tmj.layers
  .flatMap((layer) => (layer.type === "group" ? layer.layers : [layer]))
  .filter((layer) => layer.type === "objectgroup")
  .flatMap((layer) => layer.objects)
  .filter((object) => object.name === "door-to-lobby").length;

const metadata = {
  schemaVersion: "shelter-golden@1",
  sourceCompiler,
  tmj: {
    path: "packages/wa-maps/test/fixtures/shelter/current/shelter.tmj",
    sha256: sha256(tmjBytes),
    byteLength: Buffer.byteLength(tmjBytes),
  },
  wam: {
    path: "packages/wa-maps/test/fixtures/shelter/current/shelter.wam",
    sha256: sha256(wamBytes),
    byteLength: Buffer.byteLength(wamBytes),
  },
  semanticAssertions: {
    roomSize: { width: tmj.width, height: tmj.height },
    packOrder: tmj.tilesets.map((tileset) => tileset.name),
    floorLayerObjectCount: floorLayer.objects.length,
    tmjDoorToLobbyObjectCount,
    startMarkers: startCells,
    exitAreaName: "door-to-lobby",
    exitUrl: BACK_URL,
  },
};

mkdirSync(OUTPUT_DIR, { recursive: true });
writeFileSync(join(OUTPUT_DIR, "shelter.tmj"), tmjBytes);
writeFileSync(join(OUTPUT_DIR, "shelter.wam"), wamBytes);
writeFileSync(join(OUTPUT_DIR, "golden.json"), `${JSON.stringify(metadata, null, 2)}\n`);

console.log(`updated ${OUTPUT_DIR}`);
