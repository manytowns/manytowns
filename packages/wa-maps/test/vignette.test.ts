import { describe, expect, it } from "vitest";
import type { Prefab, Vignette } from "../src/builder.ts";
import { RoomBuilder } from "../src/builder.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import type { TmjMap, TmjTileLayer } from "../src/tmj.ts";
import { PROPS } from "../packs/prop-prefabs.ts";
import { VIGNETTES } from "../src/composition/vignettes.ts";

// Props pack: synthetic geometry — vignette tests are data tests, no art.
const PROPS_PACK = { ...SYNTHETIC_PACK, name: "props-test", collides: [] };

const BARREL: Prefab = {
  pack: PROPS_PACK.name,
  x: 0,
  y: 0,
  w: 1,
  h: 1,
  footprintRows: 1,
};
const HOST: Prefab = {
  pack: PROPS_PACK.name,
  x: 1,
  y: 0,
  w: 2,
  h: 1,
  footprintRows: 1,
  class: "structure",
};
const RUG: Prefab = {
  pack: PROPS_PACK.name,
  x: 3,
  y: 0,
  w: 2,
  h: 2,
  footprintRows: 2,
  class: "ground-decal",
};

function makeRoom(): RoomBuilder {
  const room = new RoomBuilder(14, 14);
  room.registerPack(PROPS_PACK);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  return room;
}

import { bandLayer } from "./layers.ts";

function layerByName(map: TmjMap, name: string): TmjTileLayer | undefined {
  return bandLayer(map, name);
}

const cell = (l: TmjTileLayer, x: number, y: number) => l.data[y * 14 + x]!;

describe("stampVignette", () => {
  it("stamps every item at anchor + offset once the host anchors it", () => {
    const room = makeRoom();
    room.stampPrefab(HOST, 5, 5);
    const v: Vignette = {
      anchor: "structure",
      items: [
        { prefab: BARREL, dx: 0, dy: 0 },
        { prefab: BARREL, dx: 1, dy: 0 },
        { prefab: BARREL, dx: 3, dy: 1 },
      ],
    };
    room.stampVignette(v, 5, 6);
    const map = room.build();
    const props = layerByName(map, "props")!;
    expect(cell(props, 5, 6)).not.toBe(0);
    expect(cell(props, 6, 6)).not.toBe(0);
    expect(cell(props, 8, 7)).not.toBe(0);
    expect(cell(props, 7, 6)).toBe(0); // the one-tile gap stays empty
  });

  it("throws on a free-floating structure anchor", () => {
    const room = makeRoom();
    const v: Vignette = {
      anchor: "structure",
      items: [{ prefab: BARREL, dx: 0, dy: 0 }],
    };
    expect(() => room.stampVignette(v, 5, 6)).toThrow(/no structures art/);
  });

  it("structure anchor accepts a host within 1 tile, not further", () => {
    const room = makeRoom();
    room.stampPrefab(HOST, 5, 5);
    const v: Vignette = {
      anchor: "feature-end",
      items: [{ prefab: BARREL, dx: 0, dy: 0 }],
    };
    // host cells (5,5)-(6,5): (7,6) is diagonal-adjacent, (8,7) is not
    expect(() => room.stampVignette(v, 7, 6)).not.toThrow();
    expect(() => room.stampVignette(v, 8, 7)).toThrow(/no structures art/);
  });

  it("patch anchor requires paths art AT the anchor cell exactly", () => {
    const room = makeRoom();
    const paths = room.layer("paths");
    paths.fillRect(4, 4, 2, 2, room.gid(PROPS_PACK.name, 0) + 5);
    const v: Vignette = {
      anchor: "patch",
      items: [{ prefab: BARREL, dx: 0, dy: 1 }],
    };
    expect(() => room.stampVignette(v, 4, 4)).not.toThrow();
    expect(() => room.stampVignette(v, 6, 4)).toThrow(/no paths art/);
  });

  it("self-decal requires items[0] to be a ground-decal, stamped below", () => {
    const room = makeRoom();
    const bad: Vignette = {
      anchor: "self-decal",
      items: [{ prefab: BARREL, dx: 0, dy: 0 }],
    };
    expect(() => room.stampVignette(bad, 5, 5)).toThrow(/ground-decal/);

    const good: Vignette = {
      anchor: "self-decal",
      items: [
        { prefab: RUG, dx: 0, dy: 1 },
        { prefab: BARREL, dx: 0, dy: 0 },
      ],
    };
    room.stampVignette(good, 5, 5);
    const map = room.build();
    const decals = layerByName(map, "decals")!;
    const props = layerByName(map, "props")!;
    // rug (2x2, yBase dy1) covers (5,5)-(6,6) on decals; barrel over it on props
    expect(cell(decals, 5, 5)).not.toBe(0);
    expect(cell(decals, 6, 6)).not.toBe(0);
    expect(cell(props, 5, 5)).not.toBe(0);
  });

  it("a rug lies under what stands on its back row", () => {
    const room = makeRoom();
    room.stampPrefab(RUG, 5, 6);
    room.stampPrefab(BARREL, 5, 5);
    const names: string[] = [];
    const walk = (layers: TmjMap["layers"]) => {
      for (const layer of layers) {
        if (layer.type === "group") walk(layer.layers);
        else names.push(layer.name);
      }
    };
    walk(room.build().layers);
    const rug = names.findIndex((name) => name.startsWith("decals@"));
    expect(rug).toBeGreaterThanOrEqual(0);
    expect(rug).toBeLessThan(names.indexOf("props@5"));
  });

  it("colliding items still collide; decals never do", () => {
    const room = makeRoom();
    const v: Vignette = {
      anchor: "self-decal",
      items: [
        { prefab: RUG, dx: 0, dy: 1 },
        { prefab: BARREL, dx: 1, dy: 0 },
      ],
    };
    room.stampVignette(v, 5, 5);
    const map = room.build();
    const col = layerByName(map, "collisions")!;
    expect(cell(col, 6, 5)).not.toBe(0); // barrel footprint
    expect(cell(col, 5, 6)).toBe(0); // rug-only corner: walkable
  });
});

describe("curated vignette recipes", () => {
  it("uses a complete catalog barrel for loading and feature-end markers", () => {
    const barrel = PROPS.BARREL_DARKOAK_TALL_A;
    expect(barrel).toBeDefined();

    const loadingBarrel = VIGNETTES.LOADING_DOOR.items.find((item) => item.prefab === barrel);
    expect(loadingBarrel).toMatchObject({ dx: -2, dy: 2 });
    expect(VIGNETTES.PLUG_FEATURE_END.items).toEqual([{ prefab: barrel, dx: 0, dy: 1 }]);
  });
});
