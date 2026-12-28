import { describe, expect, it } from "vitest";
import type { WangBuildingKit } from "../src/builder.ts";
import { RoomBuilder } from "../src/builder.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import type { TmjMap, TmjTileLayer } from "../src/tmj.ts";

// Wang pack with FULL 16-combo annotations for colors {0=none, 1} on two
// sets — tileId bit-encodes corners so assertions can decode placement.
const combos = Array.from({ length: 16 }, (_, id) => ({
  tileId: id,
  wangId: [0, (id >> 2) & 1, 0, (id >> 1) & 1, 0, id & 1, 0, (id >> 3) & 1],
}));
const WANG_PACK = {
  ...SYNTHETIC_PACK,
  name: "wang-bld-test",
  collides: [],
  wangSets: [
    {
      name: "walls",
      type: "corner" as const,
      colors: ["brick"],
      tiles: combos,
    },
    {
      name: "roofs",
      type: "corner" as const,
      colors: ["slate"],
      tiles: combos,
    },
  ],
};
const KIT: WangBuildingKit = {
  pack: WANG_PACK.name,
  wallWang: "walls",
  roofWang: "roofs",
};
const DOOR = {
  pack: WANG_PACK.name,
  x: 4,
  y: 0,
  w: 2,
  h: 2,
  footprintRows: 1,
  class: "wall-mount" as const,
};
const WINDOW = {
  ...DOOR,
  x: 6,
  w: 1,
};

function makeRoom(): RoomBuilder {
  const room = new RoomBuilder(14, 14);
  room.registerPack(WANG_PACK);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  return room;
}
import { bandLayer } from "./layers.ts";

function layerByName(map: TmjMap, name: string): TmjTileLayer | undefined {
  return bandLayer(map, name);
}

const cell = (l: TmjTileLayer, x: number, y: number) => l.data[y * 14 + x]!;

describe("stampWangBuilding", () => {
  it("stamps wall on structures (collided) and roof on above-props", () => {
    const room = makeRoom();
    room.stampWangBuilding(KIT, 3, 10, 5, {
      facadeRows: 3,
      roofRows: 2,
      wallColor: 1,
      roofColor: 1,
    });
    const map = room.build();
    const st = layerByName(map, "structures")!;
    const ab = layerByName(map, "above-props")!;
    const col = layerByName(map, "collisions")!;
    // wall rows 8-10, roof rows 6-7, all 5 columns present
    for (let x = 3; x < 8; x++) {
      for (const y of [8, 9, 10]) expect(cell(st, x, y)).not.toBe(0);
      for (const y of [6, 7]) expect(cell(ab, x, y)).not.toBe(0);
    }
    expect(cell(col, 3, 8)).not.toBe(0);
    expect(cell(col, 7, 10)).not.toBe(0);
    expect(cell(col, 3, 7)).toBe(0); // roof row walkable-behind
    // interior wall cell = full-fill combo (all four corners set = tile 15)
    const fgid = room.gid(WANG_PACK.name, 0);
    expect(cell(st, 5, 9)).toBe(fgid + 15);
  });

  it("roofRows 0 stamps a roofless enclosure (no above-props rows)", () => {
    const room = makeRoom();
    room.stampWangBuilding(KIT, 3, 10, 4, {
      facadeRows: 3,
      roofRows: 0,
      wallColor: 1,
      roofColor: 1,
    });
    const map = room.build();
    const ab = layerByName(map, "above-props");
    if (ab) for (const v of ab.data) expect(v).toBe(0);
  });

  it("door overlay clears its threshold columns", () => {
    const room = makeRoom();
    room.stampWangBuilding(KIT, 2, 10, 6, {
      facadeRows: 3,
      roofRows: 2,
      wallColor: 1,
      roofColor: 1,
      door: { prefab: DOOR, col: 2 },
    });
    const map = room.build();
    const col = layerByName(map, "collisions")!;
    expect(cell(col, 4, 10)).toBe(0); // door col 1
    expect(cell(col, 5, 10)).toBe(0); // door col 2
    expect(cell(col, 3, 10)).not.toBe(0); // beside the door still solid
  });

  it("mounts first-class windows on the facade without clearing wall collision", () => {
    const room = makeRoom();
    room.stampWangBuilding(KIT, 2, 10, 7, {
      facadeRows: 3,
      roofRows: 0,
      wallColor: 1,
      roofColor: 1,
      windows: [
        { prefab: WINDOW, col: 2, rowsUp: 1 },
        { prefab: WINDOW, col: 4, rowsUp: 1 },
      ],
    });
    const map = room.build();
    const props = layerByName(map, "props")!;
    const collisions = layerByName(map, "collisions")!;
    const names = map.layers.map((layer) => layer.name);

    expect(cell(props, 4, 9)).not.toBe(0);
    expect(cell(props, 6, 9)).not.toBe(0);
    expect(cell(collisions, 4, 10)).not.toBe(0);
    expect(cell(collisions, 6, 10)).not.toBe(0);
    expect(names.indexOf("props@10")).toBeGreaterThan(names.indexOf("structures@10"));
    expect(names).not.toContain("props@9");
  });

  it("rejects windows without a full clear tile from corners and doors", () => {
    expect(() =>
      makeRoom().stampWangBuilding(KIT, 2, 10, 7, {
        facadeRows: 3,
        roofRows: 0,
        wallColor: 1,
        roofColor: 1,
        windows: [{ prefab: WINDOW, col: 1, rowsUp: 1 }],
      }),
    ).toThrow(/full clear tile/i);

    expect(() =>
      makeRoom().stampWangBuilding(KIT, 2, 10, 6, {
        facadeRows: 3,
        roofRows: 0,
        wallColor: 1,
        roofColor: 1,
        door: { prefab: DOOR, col: 2 },
        windows: [{ prefab: WINDOW, col: 4, rowsUp: 1 }],
      }),
    ).toThrow(/full clear tile/i);

    expect(() =>
      makeRoom().stampWangBuilding(KIT, 2, 10, 6, {
        facadeRows: 3,
        roofRows: 0,
        wallColor: 1,
        roofColor: 1,
        door: { prefab: DOOR, col: 2 },
      }),
    ).not.toThrow();
  });

  it("rejects too-small planes and out-of-facade overlays", () => {
    const room = makeRoom();
    expect(() => room.stampWangBuilding(KIT, 2, 10, 2, { wallColor: 1, roofColor: 1 })).toThrow(
      /min size/,
    );
    expect(() =>
      room.stampWangBuilding(KIT, 2, 10, 4, {
        wallColor: 1,
        roofColor: 1,
        roofRows: 1,
      }),
    ).toThrow(/min size/);
    expect(() =>
      room.stampWangBuilding(KIT, 2, 10, 4, {
        wallColor: 1,
        roofColor: 1,
        overlays: [{ prefab: DOOR, col: 3 }],
      }),
    ).toThrow(/leaves the/);
  });
});

// ── paintEdgeFeature (edge-wangset fences) ──

// real edge sets never annotate the all-zero mask (no isolated posts) —
// mirror that so the fallback path is exercised
const EDGE_COMBOS = Array.from({ length: 16 }, (_, id) => ({
  tileId: id,
  wangId: [id & 1, 0, (id >> 1) & 1, 0, (id >> 2) & 1, 0, (id >> 3) & 1, 0],
})).filter((t) => t.tileId !== 0);
const EDGE_PACK = {
  ...SYNTHETIC_PACK,
  name: "edge-fence-test",
  collides: [],
  wangSets: [
    {
      name: "fences",
      type: "edge" as const,
      colors: ["wood"],
      tiles: EDGE_COMBOS,
    },
    {
      name: "gappy",
      type: "edge" as const,
      colors: ["wood"],
      tiles: EDGE_COMBOS.filter((t) => t.tileId !== 6),
    },
  ],
};

describe("paintEdgeFeature", () => {
  function edgeRoom(): RoomBuilder {
    const room = new RoomBuilder(14, 14);
    room.registerPack(EDGE_PACK);
    room.registerPack(SYNTHETIC_PACK);
    room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
    return room;
  }

  it("resolves connectivity masks from the annotations", () => {
    const room = edgeRoom();
    // L-shape: (3,3)-(5,3) run + (5,4)-(5,5) leg
    room.paintEdgeFeature(
      EDGE_PACK.name,
      "fences",
      [
        { x: 3, y: 3 },
        { x: 4, y: 3 },
        { x: 5, y: 3 },
        { x: 5, y: 4 },
        { x: 5, y: 5 },
      ],
      { color: 1 },
    );
    const map = room.build();
    const st = layerByName(map, "structures")!;
    const fgid = room.gid(EDGE_PACK.name, 0);
    expect(cell(st, 3, 3)).toBe(fgid + 2); // W end: right-only
    expect(cell(st, 4, 3)).toBe(fgid + 10); // h-run: left+right
    expect(cell(st, 5, 3)).toBe(fgid + 12); // corner: left+bottom
    expect(cell(st, 5, 4)).toBe(fgid + 5); // v-run: top+bottom
    expect(cell(st, 5, 5)).toBe(fgid + 1); // S end: top-only
    const col = layerByName(map, "collisions")!;
    expect(cell(col, 4, 3)).not.toBe(0);
  });

  it("isolated cells use the default endpoint fallback", () => {
    const room = edgeRoom();
    room.paintEdgeFeature(EDGE_PACK.name, "fences", [{ x: 7, y: 7 }], {
      color: 1,
    });
    const map = room.build();
    const st = layerByName(map, "structures")!;
    expect(cell(st, 7, 7)).toBe(room.gid(EDGE_PACK.name, 0) + 2);
  });

  it("throws on an unshipped mask without a fallback, passes with one", () => {
    const shape = [
      { x: 3, y: 3 },
      { x: 4, y: 3 },
      { x: 4, y: 4 },
    ]; // (4,3) needs mask 6 (right? no: left+bottom=12... corner (4,3) = L+B) —
    // use a shape hitting mask 6 (right+bottom): cell (3,3) with right+below
    const hits6 = [
      { x: 3, y: 3 },
      { x: 4, y: 3 },
      { x: 3, y: 4 },
    ];
    const room = edgeRoom();
    expect(() => room.paintEdgeFeature(EDGE_PACK.name, "gappy", hits6, { color: 1 })).toThrow(
      /no tile for wangid/,
    );
    const room2 = edgeRoom();
    expect(() =>
      room2.paintEdgeFeature(EDGE_PACK.name, "gappy", hits6, {
        color: 1,
        fallbacks: { 6: 2 },
      }),
    ).not.toThrow();
    void shape;
  });

  it("collide:false leaves cells walkable", () => {
    const room = edgeRoom();
    room.paintEdgeFeature(
      EDGE_PACK.name,
      "fences",
      [
        { x: 3, y: 8 },
        { x: 4, y: 8 },
      ],
      { color: 1, collide: false },
    );
    const map = room.build();
    const col = layerByName(map, "collisions");
    if (col) expect(cell(col, 3, 8)).toBe(0);
  });
});
