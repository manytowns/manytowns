import { describe, expect, it } from "vitest";
import type { BridgeKitEW } from "../src/builder.ts";
import { RoomBuilder } from "../src/builder.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import type { TmjMap, TmjTileLayer } from "../src/tmj.ts";

// 8 columns x 4 rows: one sheet row per bridge band role
const ART_PACK = {
  ...SYNTHETIC_PACK,
  name: "art-test",
  collides: [],
  tileCount: 32,
};

const KIT: BridgeKitEW = {
  pack: ART_PACK.name,
  col: 2,
  variants: 2,
  rows: { railN: 0, deckN: 1, deck: 2, underside: 3 },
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

describe("stampBridgeEW", () => {
  it("should band rails/underside onto structures and deck onto paths", () => {
    const room = makeRoom();
    room.stampBridgeEW(KIT, 4, 5, 3);
    const map = room.build();
    const structures = layer(map, "structures");
    const paths = layer(map, "paths");
    // rail row over the span only (no aprons)
    expect(cell(structures, 4, 5)).toBe(gidOf(2, 0));
    expect(cell(structures, 6, 5)).toBe(gidOf(2, 0));
    expect(cell(structures, 3, 5)).toBe(0);
    // deck rows: deckN then deck, extending one apron tile past each shore
    expect(cell(paths, 4, 6)).toBe(gidOf(2, 1));
    expect(cell(paths, 4, 7)).toBe(gidOf(2, 2));
    expect(cell(paths, 7, 6)).toBe(gidOf(3, 1)); // east apron
    // underside row closes the band
    expect(cell(structures, 5, 8)).toBe(gidOf(3, 3));
  });

  it("should cycle column variants, staying positive on the west apron", () => {
    const room = makeRoom();
    room.stampBridgeEW(KIT, 4, 5, 3);
    const map = room.build();
    const paths = layer(map, "paths");
    // span columns alternate variants 0/1 from x
    expect(cell(paths, 4, 6)).toBe(gidOf(2, 1));
    expect(cell(paths, 5, 6)).toBe(gidOf(3, 1));
    expect(cell(paths, 6, 6)).toBe(gidOf(2, 1));
    // west apron sits at xx - x = -1 -> variant 1, not a negative index
    expect(cell(paths, 3, 6)).toBe(gidOf(3, 1));
  });

  it("should clear a deck strip through a pre-collided water footprint", () => {
    const room = makeRoom();
    // simulate stampPond's whole-footprint collision
    room.collideRect(4, 5, 3, 4);
    room.stampBridgeEW(KIT, 4, 5, 3);
    const map = room.build();
    const collisions = layer(map, "collisions");
    // rails and underside stay blocked
    expect(cell(collisions, 5, 5)).not.toBe(0);
    expect(cell(collisions, 5, 8)).not.toBe(0);
    // the deck strip is open, aprons included
    expect(cell(collisions, 5, 6)).toBe(0);
    expect(cell(collisions, 5, 7)).toBe(0);
    expect(cell(collisions, 3, 6)).toBe(0);
    expect(cell(collisions, 7, 7)).toBe(0);
  });

  it("should reject a deckless bridge", () => {
    const room = makeRoom();
    expect(() => room.stampBridgeEW(KIT, 4, 5, 3, { deckRows: 0 })).toThrow(/deck row/);
  });
});
