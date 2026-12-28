import { afterEach, describe, expect, it } from "vitest";
import {
  FLAT_ROOF_FAMILIES,
  STOREFRONT_FAMILIES,
  validateBuildingRecord,
  WALL_VICTORIAN,
  type BuildingRecord,
} from "../packs/building-bands.ts";
import { buildingRiseRows } from "../packs/building-footprint.ts";
import { CITY_FRONTS, IRONWORK, ROOFTOP } from "../packs/city-fronts.ts";
import { PROPS } from "../packs/prop-prefabs.ts";
import { NO_PIECES, setGamePieces } from "../src/game-pieces.ts";
import { bakeLight, type TmjLike } from "../src/light/bake.ts";
import { roomLightFor } from "../src/light/room-light.ts";
import { lightTilesByTileset } from "../src/light/sources.ts";
import { compileMapPlan } from "../src/plan/compile.ts";
import {
  blankPlan,
  boxOf,
  changeBuilding,
  layOverlay,
  movePicked,
  paintMarking,
  pickAt,
  rectCorners,
  removePicked,
} from "../src/plan/edit.ts";
import { placePiece } from "../src/plan/fronts.ts";
import type { MapPlan } from "../src/plan/map-plan.ts";
import { OVERLAYS } from "../src/plan/overlays.ts";
import { padOf, pavingWithPads } from "../src/plan/pads.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import type { TmjMap } from "../src/tmj.ts";
import { shutTiles } from "../studio/shut-tiles.ts";

const [W, H] = [40, 36];
const field = (): MapPlan => blankPlan("Main Street", W, H);
const build = (plan: MapPlan): TmjMap =>
  compileMapPlan(plan, { slug: "street", entityCollections: [] }).tmj;
const readBack = (plan: unknown) => readMapPlan(JSON.parse(JSON.stringify(plan)));

type Layer = { name: string; data?: number[]; layers?: Layer[] };
const layersOf = (tmj: TmjMap): Layer[] => {
  const flat = (layer: Layer): Layer[] => layer.layers?.flatMap(flat) ?? [layer];
  return (tmj.layers as unknown as Layer[]).flatMap(flat);
};
const sheetNames = (tmj: TmjMap) => tmj.tilesets.map(({ name }) => name);
/** Each spot of a sheet's tiles: where it is, on which layer, and which tile of the sheet. */
const drawnFrom = (tmj: TmjMap, sheet: string) => {
  const { firstgid, tilecount } = tmj.tilesets.find(({ name }) => name === sheet)!;
  return layersOf(tmj).flatMap(({ name, data }) =>
    (data ?? []).flatMap((gid, i) =>
      gid >= firstgid && gid < firstgid + tilecount
        ? [{ layer: name, x: i % W, y: Math.floor(i / W), tile: gid - firstgid }]
        : [],
    ),
  );
};
const has = (tmj: TmjMap, layer: string, x: number, y: number): boolean =>
  layersOf(tmj).some(({ name, data }) => name === layer && Boolean(data?.[y * W + x]));

describe("a modern street", () => {
  const lay = (
    plan: MapPlan,
    kind: "tracks" | "paving",
    name: string,
    at: { x: number; y: number; w: number; h: number },
  ) => layOverlay(plan, kind, rectCorners(at), name);

  it("builds beside every old path and paving, and an old map gets no new sheet", () => {
    let old = field();
    OVERLAYS.paving.names.slice(1, 4).forEach((name, i) => {
      old = lay(old, "paving", name, { x: 2 + i * 8, y: 4, w: 4, h: 4 });
    });
    old = lay(old, "tracks", "Gravel_1", { x: 2, y: 12, w: 8, h: 4 });
    expect(sheetNames(build(old))).not.toContain("city-streets");
    const both = lay(old, "tracks", "Asphalt_Dark", { x: 14, y: 12, w: 8, h: 4 });
    expect(sheetNames(build(both))).toEqual(
      expect.arrayContaining(["city-streets", "lpct-terrains", "lpct-bricks"]),
    );
    expect(readBack(both)).toEqual({ plan: both });
  });

  it("runs the road on under the edge of a sidewalk, so no grass shows at the curb", () => {
    const road = lay(field(), "tracks", "Asphalt_Dark", { x: 4, y: 12, w: 20, h: 6 });
    const street = lay(road, "paving", "Sidewalk", { x: 4, y: 8, w: 20, h: 3 });
    const tmj = build(street);
    for (let x = 6; x < 22; x++) {
      for (let y = 8; y < 18; y++) {
        expect(has(tmj, "sidewalks", x, y) || has(tmj, "paths", x, y), `${x},${y}`).toBe(true);
      }
      // The row of the curb holds both.
      expect(has(tmj, "sidewalks", x, 11) && has(tmj, "paths", x, 11), `${x}`).toBe(true);
    }
  });

  it("lets the two asphalts touch, the dark over the light", () => {
    const plan = lay(
      lay(field(), "tracks", "Asphalt_Dark", { x: 4, y: 10, w: 6, h: 6 }),
      "tracks",
      "Asphalt_Light",
      { x: 10, y: 10, w: 6, h: 6 },
    );
    const { legend, rows } = plan.tracks!;
    expect([...rows[13]!].slice(4, 17).map((letter) => legend[letter])).not.toContain("");
    const tmj = build(plan);
    for (let x = 5; x < 15; x++) {
      expect(has(tmj, "roads", x, 13) || has(tmj, "paths", x, 13), `${x}`).toBe(true);
    }
  });

  it("joins lines of one kind, and paints a crosswalk where it was dragged", () => {
    let plan = paintMarking(field(), { x: 4, y: 10 }, { x: 9, y: 10 }, "line-white");
    plan = paintMarking(plan, { x: 9, y: 10 }, { x: 14, y: 11 }, "line-white");
    expect(plan.markings).toEqual([{ x: 4, y: 10, w: 11, h: 1, kind: "line-white" }]);
    plan = paintMarking(plan, { x: 8, y: 14 }, { x: 8, y: 10 }, "line-white");
    plan = paintMarking(plan, { x: 20, y: 8 }, { x: 21, y: 12 }, "crosswalk-north-south");
    expect(readBack(plan)).toEqual({ plan });
    const tiles = drawnFrom(build(plan), "city-streets");
    expect(tiles.every(({ layer }) => layer === "markings")).toBe(true);
    expect(tiles).toHaveLength(11 + 4 + 10);
    const at = (x: number, y: number) => tiles.find((one) => one.x === x && one.y === y)!.tile;
    // The line from below ends in the one across: a tile of its own.
    expect(at(8, 10)).not.toBe(at(7, 10));
    expect(at(8, 12)).not.toBe(at(8, 10));
    expect(new Set([at(20, 8), at(21, 12), at(20, 10)]).size).toBe(1);
  });

  it("picks a marking up, moves it and takes it away, under whatever stands on it", () => {
    const plan = paintMarking(field(), { x: 4, y: 10 }, { x: 9, y: 10 }, "dashes-yellow");
    const [line] = pickAt(plan, { x: 6, y: 10 });
    expect(line).toEqual({ kind: "marking", index: 0 });
    expect(boxOf(plan, line!)).toMatchObject({ x: 4, y: 10, w: 6, h: 1 });
    expect(boxOf(movePicked(plan, line!, 2, 3), line!)).toMatchObject({ x: 6, y: 13 });
    expect(removePicked(plan, line!).markings).toEqual([]);
    const parked = { ...plan, pieces: [{ prefab: "CAR_SEDAN_BLUE_CLEAN_SIDE_E", x: 5, y: 10 }] };
    expect(pickAt(parked, { x: 6, y: 10 }).map(({ kind }) => kind)).toEqual(["piece", "marking"]);
  });

  it("is refused when it could not be built", () => {
    const line = { x: 2, y: 2, w: 4, h: 1, kind: "line-white" };
    for (const broken of [
      { ...line, kind: "zigzag" },
      { ...line, h: 2 },
      { ...line, x: W - 1 },
      "line",
    ]) {
      expect(readBack({ ...field(), markings: [broken] }), JSON.stringify(broken)).toHaveProperty(
        "error",
      );
    }
  });
});

const wall = WALL_VICTORIAN.families[0]!.id;
const house = (over: Partial<BuildingRecord> = {}): BuildingRecord => ({
  kind: "banded",
  x: 10,
  y: 24,
  width: 9,
  depth: 2,
  roofRecipe: "flat",
  roofFamily: "flat-tar",
  floors: [{ family: wall }, { family: wall }],
  storefront: STOREFRONT_FAMILIES[0]!.id,
  door: { prefab: "DOOR_TOWN_WHITE", col: 4 },
  ...over,
});
const street = (...buildings: BuildingRecord[]): MapPlan => ({ ...field(), buildings });
/** The first row before the wall. */
const PAVEMENT = 26;

describe("a shop with its lights on", () => {
  const plain = house({ roofRecipe: "long-ridge", roofFamily: "slate-mauve" });

  it("has a lit window for every shopfront and width, and only when it says so", () => {
    expect(sheetNames(build(street(plain)))).not.toContain(CITY_FRONTS);
    for (const { id } of STOREFRONT_FAMILIES) {
      for (let width = 7; width <= 14; width++) {
        const shop = { ...plain, storefront: id, width, shopLit: true };
        const lit = drawnFrom(build(street(shop)), CITY_FRONTS);
        expect(lit.length, `${id} ${width}`).toBeGreaterThan(0);
      }
    }
    expect(readBack(street({ ...plain, shopLit: true }))).toEqual({
      plan: street({ ...plain, shopLit: true }),
    });
  });

  it("goes dark by day into the window it has without them", () => {
    const [lit, dark] = [build(street({ ...plain, shopLit: true })), build(street(plain))];
    const twins = new Map(
      roomLightFor(lit.tilesets, { lights: [], solid: [] }, "sun").tiles.map(([on, off]) => [
        on,
        off,
      ]),
    );
    const { firstgid } = lit.tilesets.find(({ name }) => name === CITY_FRONTS)!;
    const named = (tmj: TmjMap, gid: number) => {
      const sheet = tmj.tilesets.findLast((one) => one.firstgid <= gid)!;
      return `${sheet.name} ${gid - sheet.firstgid}`;
    };
    /** What is drawn in a spot, on any layer. */
    const drawn = (tmj: TmjMap, x: number, y: number) =>
      layersOf(tmj).flatMap(({ data }) => {
        const gid = data?.[y * W + x];
        return gid ? [named(tmj, gid)] : [];
      });
    for (const { x, y, tile } of drawnFrom(lit, CITY_FRONTS)) {
      const off = twins.get(firstgid + tile);
      expect(off, `${x},${y}`).toBeDefined();
      expect(drawn(dark, x, y)).toContain(named(lit, off!));
    }
  });

  it("throws its light on the pavement", () => {
    const tmj = build(street({ ...plain, shopLit: true }));
    expect(lightsOf(tmj).length).toBeGreaterThan(0);
    for (const { y, kind } of lightsOf(tmj)) {
      expect(kind).toBe("window");
      expect(y).toBeGreaterThanOrEqual(PAVEMENT * 32);
    }
    expect(lightsOf(build(street(plain)))).toEqual([]);
  });
});

/** The lights the finished map has. */
function lightsOf(tmj: TmjMap) {
  const columns = new Map(tmj.tilesets.map((tileset) => [tileset.name, tileset.columns]));
  return bakeLight(
    structuredClone(tmj) as unknown as TmjLike,
    () => undefined,
    lightTilesByTileset((name) => columns.get(name)),
    [],
    { name: "room-light", image: "tilesets/room-light.png" },
    "sun",
  ).lights;
}

describe("a flat roof", () => {
  it("has a raised edge in every wall's bricks and something on it, as high as the page shows", () => {
    for (const { id } of WALL_VICTORIAN.families) {
      for (const cover of FLAT_ROOF_FAMILIES) {
        const block = house({ floors: [{ family: id }], roofFamily: cover.id });
        const tmj = build(street(block));
        const rows = drawnFrom(tmj, CITY_FRONTS).map(({ y }) => y);
        const base = block.y + block.depth - 1;
        expect(Math.min(...rows), `${id} ${cover.id}`).toBe(base - buildingRiseRows(block) + 1);
      }
    }
  });

  it("takes only its own covers, and a pitched roof none of them", () => {
    expect(validateBuildingRecord(house({ roofFamily: "slate-mauve" }))).toMatch(/roof family/u);
    expect(validateBuildingRecord(house({ roofRecipe: "long-ridge" }))).toMatch(/roof family/u);
  });

  it("carries what is put on it, also when the building grows, moves or goes", () => {
    const at = { x: 13, y: 24 + 2 - buildingRiseRows(house()) + 1 };
    const plan = street(house());
    for (const prefab of Object.keys(ROOFTOP)) {
      const piece = placePiece(plan, prefab, at);
      expect(piece, prefab).toMatchObject({ over: true, anchor: 25 });
      expect(() => build({ ...plan, pieces: [piece] }), prefab).not.toThrow();
    }
    const topped = { ...plan, pieces: [placePiece(plan, "ROOFTOP_VENT", at)] };
    const taller = house({ floors: [{ family: wall }, { family: wall }, { family: wall }] });
    const grown = changeBuilding(topped, 0, taller);
    expect(at.y - grown.pieces[0]!.y).toBe(buildingRiseRows(taller) - buildingRiseRows(house()));
    expect(changeBuilding(grown, 0, house())).toEqual(topped);
    const building = { kind: "building", index: 0 } as const;
    expect(movePicked(topped, building, 2, 1).pieces[0]).toMatchObject({ x: 15, y: at.y + 1 });
    expect(removePicked(topped, building).pieces).toEqual([]);
  });

  it("stands a rooftop piece on the ground where there is no roof", () => {
    expect(placePiece(field(), "ROOFTOP_COOLER", { x: 5, y: 5 })).toMatchObject({ standing: true });
  });
});

describe("ironwork", () => {
  afterEach(() => setGamePieces());
  const shutIn = (plan: MapPlan) => shutTiles(build(plan));
  const iron = (tmj: TmjMap, part: string) =>
    drawnFrom(tmj, CITY_FRONTS).filter(({ layer }) => layer.startsWith(`above-props-${part}`));

  it("hangs a balcony over people's heads, in nobody's way", () => {
    const plan = street(house({ balconies: [{ floor: 1, col: 1, w: 6 }] }));
    const shut = shutIn(plan);
    for (let x = 9; x < 20; x++) expect(shut(x, PAVEMENT), `${x}`).toBe(false);
    const tmj = build(plan);
    expect(new Set(iron(tmj, "railing").map(({ x }) => x))).toEqual(
      new Set([11, 12, 13, 14, 15, 16]),
    );
    expect(iron(tmj, "posts")).toEqual([]);
  });

  it("stands a gallery on posts that are solid, with the door between them", () => {
    const plan = street(house({ balconies: [{ floor: 1, col: 0, w: 9, posts: true }] }));
    const shut = shutIn(plan);
    const posts = Array.from({ length: 11 }, (_, i) => 9 + i).filter((x) => shut(x, PAVEMENT + 1));
    expect(posts).toContain(10);
    expect(posts).toContain(18);
    expect(posts).not.toContain(14);
    expect(posts.length).toBeLessThan(6);
    // Between the posts and the wall is a walk.
    for (let x = 10; x < 19; x++) expect(shut(x, PAVEMENT), `${x}`).toBe(false);
    expect(readBack(plan)).toEqual({ plan });
  });

  it("stands the posts of a gallery over another on that one", () => {
    const two = [1, 2].map((floor) => ({ floor, col: 0, w: 9, posts: true }));
    const one = shutIn(street(house({ balconies: two.slice(0, 1) })));
    const both = shutIn(street(house({ balconies: two })));
    for (let y = PAVEMENT; y < PAVEMENT + 3; y++) {
      for (let x = 9; x < 20; x++) expect(both(x, y), `${x},${y}`).toBe(one(x, y));
    }
  });

  it("runs a fire escape past every floor, and leaves the pavement free", () => {
    for (const count of [1, 2, 3]) {
      const floors = Array.from({ length: count }, () => ({ family: wall }));
      const plan = street(house({ floors, fireEscape: { col: 0 } }));
      const landings = new Set(iron(build(plan), "railing").map(({ y }) => y));
      // Two rows each: the rail and its sides.
      expect(landings.size, `${count}`).toBe(count * 2);
      const shut = shutIn(plan);
      for (let x = 9; x < 14; x++) expect(shut(x, PAVEMENT)).toBe(false);
      expect(readBack(plan)).toEqual({ plan });
    }
  });

  it("is refused where the front has no place for it", () => {
    const why = (over: Partial<BuildingRecord>) => validateBuildingRecord(house(over));
    const balcony = { floor: 1, col: 0, w: 4 };
    expect(why({ balconies: [balcony, { ...balcony, col: 4 }] })).toBeNull();
    expect(why({ balconies: [{ ...balcony, floor: 3 }] })).toMatch(/no upper floor/u);
    expect(why({ balconies: [{ ...balcony, w: 10 }] })).toMatch(/wider/u);
    expect(why({ balconies: [{ ...balcony, w: 1 }] })).toMatch(/2 tiles/u);
    expect(why({ balconies: [balcony, { ...balcony, col: 3 }] })).toMatch(/over each other/u);
    expect(why({ balconies: [balcony], fireEscape: { col: 2 } })).toMatch(/fire escape/u);
    expect(why({ fireEscape: { col: 7 } })).toMatch(/fire escape needs/u);
    const { storefront: _none, ...home } = house({ floors: [{ family: wall }] });
    expect(validateBuildingRecord({ ...home, balconies: [balcony] })).toMatch(/floor above/u);
    const low = street(house({ y: H - 2, balconies: [{ ...balcony, posts: true }] }));
    expect(readBack(low)).toHaveProperty("error");
  });

  it("can have a railing the game brings, and no other", () => {
    const plan = street(
      house({ balconies: [{ floor: 1, col: 0, w: 9, posts: true, railing: "CHAIN_LINK_FENCE" }] }),
    );
    expect(readBack(plan)).toHaveProperty("error");
    setGamePieces({ ...NO_PIECES, railings: { NO_RAIL: {}, CHAIN_LINK_FENCE: {} } });
    expect(readBack(plan)).toEqual({ plan });
    const { pack } = PROPS.CHAIN_LINK_FENCE!;
    const rail = drawnFrom(build(plan), pack);
    expect(rail).toHaveLength(9 * 2);
    expect(new Set(rail.map(({ layer }) => layer.replace(/@.*/u, "")))).toEqual(
      new Set(["above-props-railing"]),
    );
    expect(iron(build(plan), "railing")).toEqual([]);
    const lost = house({ balconies: [{ floor: 1, col: 0, w: 9, railing: "NO_RAIL" }] });
    expect(() => build(street(lost))).toThrow(/railing/u);
  });

  it("can be put down piece by piece", () => {
    for (const prefab of Object.keys(IRONWORK)) {
      const plan = { ...field(), pieces: [placePiece(field(), prefab, { x: 8, y: 20 })] };
      expect(sheetNames(build(plan)), prefab).toContain(CITY_FRONTS);
      expect(readBack(plan)).toEqual({ plan });
    }
  });
});

describe("the paved base of a building", () => {
  const shop: BuildingRecord = {
    kind: "banded",
    x: 10,
    y: 20,
    width: 7,
    depth: 2,
    roofRecipe: "flat",
    roofFamily: "flat-tar",
    floors: [{ family: "brick-red" }, { family: "brick-red" }],
    pad: "Sidewalk",
  };
  const on = (plan: MapPlan, ...buildings: BuildingRecord[]): MapPlan => ({ ...plan, buildings });
  const at = (plan: MapPlan, x: number, y: number) => pavingWithPads(plan)?.[y]?.[x];

  it("shows round its foot, and goes along when the building moves", () => {
    const plan = on(field(), shop);
    const tmj = build(plan);
    for (const [x, y] of [
      [9, 21],
      [17, 21],
      [12, 22],
    ] as const) {
      expect(has(tmj, "sidewalks", x, y)).toBe(true);
    }
    expect(has(tmj, "sidewalks", 5, 21)).toBe(false);
    const moved = build(movePicked(plan, { kind: "building", index: 0 }, 12, 0));
    expect(has(moved, "sidewalks", 9, 21)).toBe(false);
    expect(has(moved, "sidewalks", 29, 21)).toBe(true);
  });

  it("is there only when the building asks for it", () => {
    const { pad: _, ...bare } = shop;
    expect(pavingWithPads(on(field(), bare))).toBeUndefined();
    expect(layersOf(build(on(field(), bare))).some(({ name }) => name === "sidewalks")).toBe(false);
  });

  it("reaches under the posts of a gallery", () => {
    const { y, h } = padOf({ ...shop, balconies: [{ floor: 1, col: 0, w: 7, posts: true }] });
    const posts = shop.y + shop.depth + 1;
    expect(y + h).toBeGreaterThan(posts);
  });

  it("leaves roads, water and paving laid by hand as they are", () => {
    const front = rectCorners({ x: 8, y: 23, w: 12, h: 2 });
    const road = on(layOverlay(field(), "tracks", front, "Asphalt_Dark"), shop);
    expect(at(road, 12, 22)).toBe("Sidewalk");
    expect(at(road, 12, 23)).toBe("");
    const cobbles = on(layOverlay(field(), "paving", front, "Cobble_1_Grey"), shop);
    expect(at(cobbles, 12, 23)).toBe("Cobble_1_Grey");
    expect(at(cobbles, 12, 22)).toBe("");
    expect(at(cobbles, 12, 21)).toBe("Sidewalk");
    expect(() => build(cobbles)).not.toThrow();
  });

  it("can be any paving, two kinds side by side too, and nothing else", () => {
    for (const pad of OVERLAYS.paving.names) {
      const beside = { ...shop, x: 18, pad };
      expect(() => build(on(field(), shop, beside))).not.toThrow();
    }
    expect(readBack(on(field(), shop))).toMatchObject({
      plan: { buildings: [{ pad: "Sidewalk" }] },
    });
    expect(readBack(on(field(), { ...shop, pad: "Lava" }))).toMatchObject({
      error: expect.stringContaining("Lava"),
    });
  });

  it("stays inside the map", () => {
    expect(() => build(on(field(), { ...shop, x: 0, y: H - 2 }))).not.toThrow();
  });
});
