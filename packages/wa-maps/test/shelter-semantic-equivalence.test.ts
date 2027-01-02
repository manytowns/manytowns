import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PACK_LPCT_BRICKS } from "../packs/lpc-imported.ts";
import { PACK_LPCR_BRICK_EDGING } from "../packs/lpc-revised.ts";
import { rewritePackGeometry } from "../src/build-lib.ts";
import { buildShelter } from "./fixtures/shelter/source/shelter.ts";
import { buildSemanticShelter } from "./fixtures/shelter/source/semantic-shelter.ts";
import { createShelterRoomSpecV1 } from "./fixtures/shelter/source/current-shelter.ts";
import { cellMaskCellCount, cellMaskContains } from "../src/spec/cell-mask.ts";
import type { TmjMap, TmjObjectLayer, TmjTileLayer } from "../src/tmj.ts";
import { GID_MASK } from "../src/tmj.ts";
import { assertRoomValid, reachabilityErrors } from "../src/validate.ts";
import { currentEntityCollections } from "../src/spec/validate-inputs.ts";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const TMJ_GOLDEN = resolve(
  REPOSITORY_ROOT,
  "packages/wa-maps/test/fixtures/shelter/current/shelter.tmj",
);
const WAM_GOLDEN = resolve(
  REPOSITORY_ROOT,
  "packages/wa-maps/test/fixtures/shelter/current/shelter.wam",
);
const EXIT_URL = "../lobby/module-lobby.wam";
const ENTITY_COLLECTIONS = currentEntityCollections(
  "http://play.manytowns.localhost",
  "http://maps.manytowns.localhost",
);

function bytes(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value, null, 1));
}

function tileLayers(map: TmjMap): TmjTileLayer[] {
  return map.layers.flatMap((layer) =>
    layer.type === "group"
      ? layer.layers.filter((child): child is TmjTileLayer => child.type === "tilelayer")
      : layer.type === "tilelayer"
        ? [layer]
        : [],
  );
}

function objectLayers(map: TmjMap): TmjObjectLayer[] {
  return map.layers.flatMap((layer) =>
    layer.type === "group"
      ? layer.layers.filter((child): child is TmjObjectLayer => child.type === "objectgroup")
      : layer.type === "objectgroup"
        ? [layer]
        : [],
  );
}

describe("semantic Shelter vertical slice", () => {
  it("retains the original semantic room as an exact legacy compatibility oracle", () => {
    rewritePackGeometry([PACK_LPCR_BRICK_EDGING, PACK_LPCT_BRICKS]);
    const semantic = buildSemanticShelter({ entityCollections: ENTITY_COLLECTIONS });
    const legacy = buildShelter({
      backUrl: EXIT_URL,
      entityCollections: ENTITY_COLLECTIONS,
    });

    expect(bytes(semantic.tmj)).toEqual(bytes(legacy.tmj));
    expect(bytes(semantic.wam)).toEqual(bytes(legacy.wam));
    expect(bytes(semantic.tmj)).toEqual(readFileSync(TMJ_GOLDEN));
    expect(bytes(semantic.wam)).toEqual(readFileSync(WAM_GOLDEN));
  }, 15_000);

  it("materializes and lowers to exact legacy and checked-in bytes", () => {
    rewritePackGeometry([PACK_LPCR_BRICK_EDGING, PACK_LPCT_BRICKS]);
    const legacy = buildShelter({
      backUrl: EXIT_URL,
      entityCollections: ENTITY_COLLECTIONS,
    });
    const candidate = buildSemanticShelter({
      entityCollections: ENTITY_COLLECTIONS,
    });

    expect(bytes(candidate.tmj)).toEqual(bytes(legacy.tmj));
    expect(bytes(candidate.wam)).toEqual(bytes(legacy.wam));
    expect(bytes(candidate.tmj)).toEqual(readFileSync(TMJ_GOLDEN));
    expect(bytes(candidate.wam)).toEqual(readFileSync(WAM_GOLDEN));
    expect(() => assertRoomValid("interiors/shelter", candidate.tmj, candidate.wam)).not.toThrow();

    expect(candidate.roomSpec.schemaVersion).toBe("room-spec@1");
    expect(candidate.mapIr.schemaVersion).toBe("map-ir@1");
    expect(candidate.mapIr.tileSizePx).toBe(32);
    expect(candidate.mapIr.dependencies).toEqual({
      structuralPrefabIds: ["structure.room-shell.rect"],
      materialFamilyIds: ["floor.square-brick-grey", "wall.brick-edging.grey"],
      propPrefabKeys: [],
    });
    expect(cellMaskCellCount(candidate.mapIr.spatial.occupancy)).toBe(50);
    expect(cellMaskCellCount(candidate.mapIr.spatial.collision)).toBe(50);
    expect(cellMaskCellCount(candidate.mapIr.spatial.clearance)).toBe(4);
    expect(candidate.mapIr.ports).toHaveLength(1);
    expect(cellMaskContains(candidate.mapIr.ports[0]!.thresholdMask, { x: 7, y: 11 })).toBe(true);

    const layers = candidate.tmj.layers;
    expect(candidate.tmj.tilesets.map(({ name, firstgid }) => ({ name, firstgid }))).toEqual([
      { name: "lpcr-brick-edging", firstgid: 1 },
      { name: "lpct-bricks", firstgid: 55 },
      { name: "synthetic-test", firstgid: 2103 },
    ]);
    expect(layers.map(({ name, id }) => ({ name, id }))).toEqual([
      { name: "ground", id: 1 },
      { name: "structures", id: 2 },
      { name: "collisions", id: 3 },
      { name: "start", id: 4 },
      { name: "floorLayer", id: 5 },
    ]);
    expect(candidate.tmj.nextlayerid).toBe(6);
    expect(candidate.tmj.nextobjectid).toBe(1);
    expect(objectLayers(candidate.tmj)).toEqual([
      expect.objectContaining({ name: "floorLayer", objects: [] }),
    ]);

    const byName = new Map(tileLayers(candidate.tmj).map((layer) => [layer.name, layer]));
    expect(byName.get("ground")!.data.filter((gid) => (gid & GID_MASK) !== 0)).toHaveLength(192);
    expect(byName.get("structures")!.data.filter((gid) => (gid & GID_MASK) !== 0)).toHaveLength(50);
    expect(byName.get("collisions")!.data.filter((gid) => (gid & GID_MASK) !== 0)).toHaveLength(50);
    expect(byName.get("start")!.data.filter((gid) => (gid & GID_MASK) !== 0)).toHaveLength(2);

    expect(candidate.wam.areas).toEqual([
      {
        id: "22f1582a-9baa-5859-a0ac-f492e0c05e96",
        name: "door-to-lobby",
        x: 224,
        y: 352,
        width: 64,
        height: 32,
        visible: true,
        properties: [
          {
            id: "9cfd3aac-f694-564d-9234-6c243b0555ea",
            type: "exit",
            url: EXIT_URL,
            areaName: "",
          },
        ],
      },
    ]);

    const start = byName.get("start")!;
    for (const markerIndex of start.data.flatMap((gid, index) =>
      (gid & GID_MASK) === 0 ? [] : [index],
    )) {
      const oneStart = structuredClone(candidate.tmj);
      const oneStartLayer = tileLayers(oneStart).find((layer) => layer.name === "start")!;
      oneStartLayer.data.fill(0);
      oneStartLayer.data[markerIndex] = start.data[markerIndex]!;
      expect(reachabilityErrors(oneStart, candidate.wam)).toEqual([]);
    }
  });

  it("moves wall, collision, port, and WAM geometry from one authored opening", () => {
    rewritePackGeometry([PACK_LPCR_BRICK_EDGING, PACK_LPCT_BRICKS]);
    const candidate = buildSemanticShelter({
      entityCollections: ENTITY_COLLECTIONS,
      roomSpec: createShelterRoomSpecV1({ southDoorOffset: 4 }),
    });
    const structures = tileLayers(candidate.tmj).find((layer) => layer.name === "structures")!;
    const collisions = tileLayers(candidate.tmj).find((layer) => layer.name === "collisions")!;
    const at = (layer: TmjTileLayer, x: number, y: number) =>
      layer.data[y * candidate.tmj.width + x]! & GID_MASK;

    for (const x of [4, 5]) {
      expect(at(structures, x, 11)).toBe(0);
      expect(at(collisions, x, 11)).toBe(0);
      expect(cellMaskContains(candidate.mapIr.ports[0]!.thresholdMask, { x, y: 11 })).toBe(true);
    }
    for (const x of [7, 8]) {
      expect(at(structures, x, 11)).not.toBe(0);
      expect(at(collisions, x, 11)).not.toBe(0);
    }
    expect(candidate.wam.areas[0]).toMatchObject({
      name: "door-to-lobby",
      x: 4 * 32,
      y: 11 * 32,
      width: 2 * 32,
      height: 32,
    });
    expect(reachabilityErrors(candidate.tmj, candidate.wam)).toEqual([]);
  });

  it("creates an isolated default RoomSpec for every build", () => {
    rewritePackGeometry([PACK_LPCR_BRICK_EDGING, PACK_LPCT_BRICKS]);
    const first = buildSemanticShelter({ entityCollections: ENTITY_COLLECTIONS });
    first.roomSpec.metadata.tmj.name = "Poisoned caller copy";

    const second = buildSemanticShelter({ entityCollections: ENTITY_COLLECTIONS });
    expect(second.roomSpec).not.toBe(first.roomSpec);
    expect(second.roomSpec.metadata.tmj.name).toBe("Shelter");
    expect(bytes(second.tmj)).toEqual(readFileSync(TMJ_GOLDEN));
    expect(bytes(second.wam)).toEqual(readFileSync(WAM_GOLDEN));
  });
});
