import { describe, expect, it } from "vitest";
import type { Prefab } from "../src/builder.ts";
import { RoomBuilder } from "../src/builder.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import type { TmjGroupLayer, TmjMap, TmjTileLayer } from "../src/tmj.ts";
import { lintTmj } from "../src/validate.ts";

/** Minimal art pack (no collides — L8) sharing synthetic geometry for tests. */
const ART_PACK = {
  ...SYNTHETIC_PACK,
  name: "art-test",
  collides: [],
};

function makeRoom(): RoomBuilder {
  const room = new RoomBuilder(12, 12);
  room.registerPack(ART_PACK);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  return room;
}

import { bandLayer } from "./layers.ts";

function layerByName(map: TmjMap, name: string): TmjTileLayer | undefined {
  return bandLayer(map, name);
}

function cell(layer: TmjTileLayer, x: number, y: number, width = 12): number {
  return layer.data[y * width + x]!;
}

// 3 wide x 4 tall; bottom 2 rows are the footprint, top 2 rows occlude
const TALL_PROP: Prefab = {
  pack: ART_PACK.name,
  x: 0,
  y: 0,
  w: 3,
  h: 4,
  footprintRows: 2,
};

describe("above/below assembly", () => {
  it("should emit the above group after floorLayer", () => {
    const room = makeRoom();
    const props = room.addTileLayer("props");
    room.stampPrefab(TALL_PROP, 4, 8);
    const map = room.build();

    const names = map.layers.map((l) => l.name);
    expect(names.indexOf("floorLayer")).toBeGreaterThan(names.indexOf("props"));
    expect(names.indexOf("above")).toBe(names.length - 1);
    const group = map.layers.find((l): l is TmjGroupLayer => l.type === "group");
    expect(group?.layers.some((l) => l.name.startsWith("above-props"))).toBe(true);
  });

  it("should pass lint with a group layer present", () => {
    const room = makeRoom();
    const props = room.addTileLayer("props");
    room.stampPrefab(TALL_PROP, 4, 8);
    room.addTileLayer("start");
    room.floorLayer();
    expect(lintTmj(room.build())).toEqual([]);
  });
});

describe("stampPrefab", () => {
  it("should split rows: overhead above, footprint below", () => {
    const room = makeRoom();
    const props = room.addTileLayer("props");
    room.stampPrefab(TALL_PROP, 4, 8); // sprite rows at y=5..8
    const map = room.build();
    const above = layerByName(map, "above-props")!;
    const below = layerByName(map, "props")!;

    // top 2 rows (y=5,6) on the above layer only
    expect(cell(above, 4, 5)).not.toBe(0);
    expect(cell(above, 4, 6)).not.toBe(0);
    expect(cell(below, 4, 5)).toBe(0);
    // bottom 2 rows (y=7,8) on the lower layer only
    expect(cell(below, 4, 7)).not.toBe(0);
    expect(cell(below, 4, 8)).not.toBe(0);
    expect(cell(above, 4, 8)).toBe(0);
  });

  it("should collide exactly the footprint rows", () => {
    const room = makeRoom();
    const props = room.addTileLayer("props");
    room.stampPrefab(TALL_PROP, 4, 8);
    const map = room.build();
    const collisions = layerByName(map, "collisions")!;

    expect(cell(collisions, 4, 7)).not.toBe(0);
    expect(cell(collisions, 6, 8)).not.toBe(0);
    expect(cell(collisions, 4, 6)).toBe(0); // overhead row walkable
  });

  it("should inset collision to the declared footprint columns", () => {
    const room = makeRoom();
    const props = room.addTileLayer("props");
    room.stampPrefab({ ...TALL_PROP, footprintRows: 1, footprint: { x: 1, w: 1 } }, 4, 8);
    const map = room.build();
    const collisions = layerByName(map, "collisions")!;

    expect(cell(collisions, 4, 8)).toBe(0); // canopy overhang
    expect(cell(collisions, 5, 8)).not.toBe(0); // trunk
    expect(cell(collisions, 6, 8)).toBe(0);
  });

  it("should render drapes entirely above with no collision", () => {
    const room = makeRoom();
    const props = room.addTileLayer("props");
    room.stampPrefab({ ...TALL_PROP, footprintRows: 0, class: "drape" }, 4, 8);
    const map = room.build();
    const above = layerByName(map, "above-props")!;
    const below = layerByName(map, "props")!;

    expect(cell(above, 4, 8)).not.toBe(0); // even the bottom row
    expect(cell(below, 4, 8)).toBe(0);
    expect(layerByName(map, "collisions")).toBeUndefined();
  });

  it("routes hosted drapes to the detail band at the host depth", () => {
    const room = makeRoom();
    room.stampPrefab({ ...TALL_PROP, h: 1, footprintRows: 0, class: "drape" }, 4, 5, {
      anchorRow: 8,
      drapeDetail: true,
    });
    const map = room.build();

    expect(cell(layerByName(map, "above-props-detail")!, 4, 5)).not.toBe(0);
    expect(layerByName(map, "above-props")).toBeUndefined();
    expect(
      map.layers
        .flatMap((layer) => (layer.type === "group" ? layer.layers : [layer]))
        .some((layer) => layer.name === "above-props-detail@8"),
    ).toBe(true);
    expect(layerByName(map, "collisions")).toBeUndefined();
  });

  it("rejects detail routing for non-drape prefabs", () => {
    const room = makeRoom();
    expect(() => room.stampPrefab(TALL_PROP, 4, 8, { drapeDetail: true })).toThrow(
      /only for drape-class/,
    );
  });

  it("should route flora to its own layers, not props (taxonomy)", () => {
    const room = makeRoom();
    room.stampPrefab({ ...TALL_PROP, class: "flora" }, 4, 8);
    const map = room.build();
    expect(cell(layerByName(map, "flora")!, 4, 8)).not.toBe(0); // trunk base
    expect(cell(layerByName(map, "above-flora")!, 4, 5)).not.toBe(0); // canopy
    expect(layerByName(map, "props")).toBeUndefined(); // did not leak to props
  });

  it("should split vehicles above a multi-row collision footprint", () => {
    const room = makeRoom();
    const props = room.addTileLayer("props");
    room.stampPrefab({ ...TALL_PROP, class: "vehicle" }, 4, 8);
    const map = room.build();

    const above = layerByName(map, "above-props")!;
    const below = layerByName(map, "props")!;
    const collisions = layerByName(map, "collisions")!;

    expect(cell(above, 4, 5)).not.toBe(0);
    expect(cell(above, 4, 6)).not.toBe(0);
    expect(cell(below, 4, 7)).not.toBe(0);
    expect(cell(below, 4, 8)).not.toBe(0);
    expect(cell(collisions, 4, 6)).toBe(0);
    expect(cell(collisions, 4, 7)).not.toBe(0);
    expect(cell(collisions, 4, 8)).not.toBe(0);
  });

  it("should split a canopy: awning above-props, counter on structures + collide", () => {
    const room = makeRoom();
    room.stampPrefab({ ...TALL_PROP, class: "canopy", footprintRows: 2, overheadRows: 2 }, 4, 8);
    const map = room.build();

    // awning (top 2 rows) occludes; counter (bottom 2 rows) is a solid base
    expect(cell(layerByName(map, "above-props")!, 4, 5)).not.toBe(0); // awning
    expect(cell(layerByName(map, "structures")!, 4, 8)).not.toBe(0); // counter
    expect(layerByName(map, "props")).toBeUndefined(); // did not leak to props
    // only the counter rows collide; the awning is walkable (avatar stands under)
    const collisions = layerByName(map, "collisions")!;
    expect(cell(collisions, 4, 8)).not.toBe(0);
    expect(cell(collisions, 4, 6)).toBe(0);
  });

  it("should mount a wall-mount on props with no overhead and no collision", () => {
    const room = makeRoom();
    room.stampPrefab({ ...TALL_PROP, class: "wall-mount" }, 4, 8);
    const map = room.build();

    // every row lies flat on props (paints over a structures wall) — overhead=0
    expect(cell(layerByName(map, "props")!, 4, 5)).not.toBe(0); // top row still below
    expect(cell(layerByName(map, "props")!, 4, 8)).not.toBe(0); // bottom row
    expect(layerByName(map, "above-props")).toBeUndefined();
    // the wall it hangs on already collides — the mount adds none
    expect(layerByName(map, "collisions")).toBeUndefined();
  });
});

describe("stampInteractive", () => {
  it("should return a zone on the row south of the base, prefab-wide", () => {
    const room = makeRoom();
    const area = room.stampInteractive(TALL_PROP, 4, 8, {
      name: "shop",
      properties: [{ type: "focusable" }],
    });
    const map = room.build();

    // sprite stamped (default class prop → props layer)
    expect(cell(layerByName(map, "props")!, 4, 8)).not.toBe(0);
    // zone: row just south of yBase=8, spanning the full prefab width
    expect(area.name).toBe("shop");
    expect(area.tiles).toEqual({ x: 4, y: 9, width: 3, height: 1 });
    expect(area.properties).toHaveLength(1);
  });

  it("should honor area offset overrides", () => {
    const room = makeRoom();
    const area = room.stampInteractive(TALL_PROP, 4, 8, {
      name: "chest",
      properties: [],
      area: { dx: 1, dy: 0, w: 1, h: 2 },
    });

    expect(area.tiles).toEqual({ x: 5, y: 8, width: 1, height: 2 });
  });
});

describe("tileAt (row,col addressing)", () => {
  it("should stride by the pack's own column count", () => {
    const room = makeRoom(); // art-test: 8 cols x 3 rows, firstgid 1
    expect(room.tileAt("art-test", 0, 0)).toBe(1);
    expect(room.tileAt("art-test", 1, 3)).toBe(1 + 8 + 3);
    expect(room.tileAt("art-test", 2, 7)).toBe(24); // last tile
  });

  it("should agree with gid(row*columns+col)", () => {
    const room = makeRoom();
    expect(room.tileAt("art-test", 2, 5)).toBe(room.gid("art-test", 2 * 8 + 5));
  });

  it("should reject a column past the sheet width", () => {
    const room = makeRoom();
    expect(() => room.tileAt("art-test", 0, 8)).toThrow(/col 8 out of range/);
  });

  it("should reject a row that runs past the last tile", () => {
    const room = makeRoom();
    const rowsPastEnd = ART_PACK.tileCount / ART_PACK.columns; // first invalid row
    expect(() => room.tileAt("art-test", rowsPastEnd, 0)).toThrow(/out of range/);
  });
});

describe("L14 same-layer stamp overwrite", () => {
  it("flags a stamp landing on a prior stamp's cell on the same layer", () => {
    const room = makeRoom();
    const g = room.gid("art-test", 0);
    const props = room.addTileLayer("props");
    room.stampBlock(props, g, 8, 2, 2, 2, 2); // cells (2,2)..(3,3)
    room.stampBlock(props, g, 8, 3, 3, 2, 2); // overlaps at (3,3)
    const overlaps = room.stampOverlaps();
    expect(overlaps.length).toBe(1);
    expect(overlaps[0]).toContain("(3,3)");
  });

  it("does NOT flag a stamp over a base fill (fills are untracked)", () => {
    const room = makeRoom();
    const g = room.gid("art-test", 0);
    const props = room.addTileLayer("props");
    props.fillRect(0, 0, 6, 6, g);
    room.stampBlock(props, g, 8, 2, 2, 2, 2);
    expect(room.stampOverlaps()).toEqual([]);
  });

  it("does NOT flag the same cells on DIFFERENT layers (the fix)", () => {
    const room = makeRoom();
    const g = room.gid("art-test", 0);
    const a = room.addTileLayer("a");
    const b = room.addTileLayer("b");
    room.stampBlock(a, g, 8, 2, 2, 2, 2);
    room.stampBlock(b, g, 8, 2, 2, 2, 2);
    expect(room.stampOverlaps()).toEqual([]);
  });
});

describe("collision doctrine (L8)", () => {
  it("should reject art packs that declare collides", () => {
    const room = new RoomBuilder(4, 4);
    expect(() => room.registerPack({ ...ART_PACK, collides: [0] })).toThrow(
      /collision belongs on the collisions layer/,
    );
  });

  it("should exempt the synthetic pack (it IS the collision source)", () => {
    const room = new RoomBuilder(4, 4);
    expect(() => room.registerPack(SYNTHETIC_PACK)).not.toThrow();
  });
});

describe("LPC Revised wang annotation", () => {
  it("should resolve a filled accent blob through the real pack", async () => {
    const { PACK_LPCR_TERRAIN } = await import("../packs/lpc-revised.ts");
    const { resolveCornerTerrain } = await import("../src/autotile.ts");
    const set = PACK_LPCR_TERRAIN.pack.wangSets.find((s) => s.name === "Summer Terrain")!;
    // 3x3 cells, all-accent center -> needs the fill tile; ring needs edges
    const grid = [
      [1, 1, 1, 1],
      [1, 3, 3, 1],
      [1, 3, 3, 1],
      [1, 1, 1, 1],
    ];
    const ids = resolveCornerTerrain(grid, set, 3, 3);
    expect(ids).toHaveLength(9);
    expect(ids.every((id) => id >= 0)).toBe(true);
    expect(new Set(ids).size).toBeGreaterThan(5); // corners/edges/fill differ
  });

  it("should reject diagonal combos the set does not ship", async () => {
    const { PACK_LPCR_TERRAIN } = await import("../packs/lpc-revised.ts");
    const { resolveCornerTerrain } = await import("../src/autotile.ts");
    const set = PACK_LPCR_TERRAIN.pack.wangSets.find((s) => s.name === "Summer Terrain")!;
    const diagonal = [
      [3, 1],
      [1, 3],
    ];
    expect(() => resolveCornerTerrain(diagonal, set, 1, 1)).toThrow(/no tile for wangid/);
  });
});
