import { describe, expect, it } from "vitest";
import type { FeatureKit } from "../src/builder.ts";
import { RoomBuilder } from "../src/builder.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import type { TmjMap, TmjTileLayer } from "../src/tmj.ts";

const ART_PACK = { ...SYNTHETIC_PACK, name: "art-test", collides: [] };

// synthetic kit: distinct sheet column per role, 2-tall, sparse offsets
const KIT: FeatureKit = {
  pack: ART_PACK.name,
  height: 2,
  rowOffsets: [0, 2],
  roles: {
    h: [{ col: 0, row: 0 }],
    v: [{ col: 1, row: 0 }],
    "end-w": [{ col: 2, row: 0 }],
    "end-e": [{ col: 3, row: 0 }],
    "end-n": [{ col: 4, row: 0 }],
    "end-s": [{ col: 5, row: 0 }],
    "corner-se": [{ col: 6, row: 0 }],
    isolated: [{ col: 7, row: 0 }],
  },
};

function makeRoom() {
  const room = new RoomBuilder(12, 12);
  room.registerPack(ART_PACK);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  return room;
}

import { bandLayer } from "./layers.ts";

function layer(map: TmjMap, name: string): TmjTileLayer {
  const hit = bandLayer(map, name);
  if (!hit) throw new Error(`no layer ${name}`);
  return hit;
}

const cell = (l: TmjTileLayer, x: number, y: number) => l.data[y * 12 + x]!;
// art-test firstgid = 1; local id = row*8 + col
const gidOf = (col: number, row: number) => 1 + row * 8 + col;

describe("paintLinearFeature", () => {
  it("should resolve run, corner, and cap roles from topology", () => {
    const room = makeRoom();
    // L-shape: horizontal (2,8)-(4,8), then up (4,6)-(4,8)
    room.paintLinearFeature(KIT, [
      { x: 2, y: 8 },
      { x: 3, y: 8 },
      { x: 4, y: 8 },
      { x: 4, y: 7 },
      { x: 4, y: 6 },
    ]);
    const map = room.build();
    const p = layer(map, "structures");
    // base row carries each role's offset-2 tile; top tile sits one row up, over people's heads
    expect(cell(p, 2, 8)).toBe(gidOf(2, 2)); // west cap (continues east)
    expect(cell(layer(map, "above-props"), 2, 7)).toBe(gidOf(2, 0)); // its top tile
    expect(cell(p, 3, 8)).toBe(gidOf(0, 2)); // straight h
    expect(cell(p, 4, 8)).toBe(gidOf(6, 2)); // corner-se (N+W neighbors)
    expect(cell(p, 4, 7)).toBe(gidOf(1, 2)); // straight v (base at its cell)
    expect(cell(p, 4, 6)).toBe(gidOf(4, 2)); // north cap (continues south)
  });

  it("should stamp base-anchored columns with sparse row offsets", () => {
    const room = makeRoom();
    room.paintLinearFeature(KIT, [{ x: 5, y: 9 }]);
    const map = room.build();
    const p = layer(map, "structures");
    expect(cell(layer(map, "above-props"), 5, 8)).toBe(gidOf(7, 0)); // isolated, top tile (offset 0)
    expect(cell(p, 5, 9)).toBe(gidOf(7, 2)); // base tile from offset 2
  });

  it("should collide only base cells and cap gaps with ends", () => {
    const room = makeRoom();
    // run with a gap at x=5 (a gate)
    room.paintLinearFeature(KIT, [
      { x: 3, y: 9 },
      { x: 4, y: 9 },
      { x: 6, y: 9 },
      { x: 7, y: 9 },
    ]);
    const map = room.build();
    const p = layer(map, "structures");
    const collisions = layer(map, "collisions");
    expect(cell(p, 4, 9)).toBe(gidOf(3, 2)); // east cap before the gap
    expect(cell(p, 6, 9)).toBe(gidOf(2, 2)); // west cap after the gap
    expect(cell(collisions, 4, 9)).not.toBe(0); // base collides
    expect(cell(collisions, 4, 8)).toBe(0); // upper row walkable
    expect(cell(collisions, 5, 9)).toBe(0); // gate stays open
  });

  it("should draw a tall wall over whoever stands behind it, on the row it stands on", () => {
    const room = makeRoom();
    room.paintLinearFeature(KIT, [{ x: 2, y: 5 }]);
    const map = room.build();
    expect(cell(layer(map, "above-props@5"), 2, 4)).toBe(gidOf(7, 0));
    expect(cell(layer(map, "structures"), 2, 4)).toBe(0);
    expect(cell(layer(map, "structures"), 2, 5)).toBe(gidOf(7, 2));
  });

  it("should leave as much of it under people as a kit asks for", () => {
    const room = makeRoom();
    room.paintLinearFeature({ ...KIT, overheadRows: 0 }, [{ x: 2, y: 5 }]);
    expect(cell(layer(room.build(), "structures"), 2, 4)).toBe(gidOf(7, 0));
  });

  it("should follow fallback chains and throw when exhausted", () => {
    const room = makeRoom();
    const sparse: FeatureKit = {
      ...KIT,
      roles: { isolated: [{ col: 7, row: 0 }] },
      fallbacks: { h: "isolated", "end-w": "isolated", "end-e": "isolated" },
    };
    room.paintLinearFeature(sparse, [
      { x: 2, y: 3 },
      { x: 3, y: 3 },
      { x: 4, y: 3 },
    ]); // every role falls back to isolated without throwing
    const room2 = makeRoom();
    const broken: FeatureKit = { ...KIT, roles: { h: [{ col: 0, row: 0 }] } };
    expect(() =>
      room2.paintLinearFeature(broken, [
        { x: 2, y: 3 },
        { x: 3, y: 3 },
      ]),
    ).toThrow(/no tiles for role/);
  });
});
