/** Ground, walls and other art a game brings, on a map built from a plan. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PackCatalogEntry } from "../packs/catalog/schema.ts";
import { collidesAt } from "../src/gallery/util.ts";
import {
  ALL_AROUND,
  gameLabel,
  gamePropPacks,
  groundShelf,
  MOST_SHEET_TILES,
  setGameProps,
  type GameProp,
  type GameProps,
} from "../src/game-props.ts";
import { compileMapPlan } from "../src/plan/compile.ts";
import {
  blankPlan,
  boxOf,
  layOverlay,
  movePicked,
  paintGround,
  pickAt,
  brushCorners,
  rectCorners,
  removePicked,
} from "../src/plan/edit.ts";
import { withoutLostArt } from "../src/plan/lost-art.ts";
import type { MapPlan, PlanPiece, PlanPoint } from "../src/plan/map-plan.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";

const wall = (x: number, solid: string[], over: Partial<GameProp> = {}): GameProp => ({
  x,
  y: 0,
  w: solid[0]!.length,
  h: solid.length + 2,
  footprintRows: solid.length,
  solid,
  class: "structure",
  semanticRoles: [],
  zoneTags: [],
  terrainTags: [],
  placementAnchors: [],
  source: {} as GameProp["source"],
  ...over,
});

const sheet = { retone: "none", copyright: "Drawn for this test", columns: 16, rows: 12 } as const;
const ALL_CORNERS = Array.from({ length: 15 }, (_, i) => (i + 1).toString(2).padStart(4, "0"));
/** Every tile of ground that fills whole ones, three rows of them from this one on. */
const whole = (row: number) =>
  ALL_AROUND.map((around, i) => ({ x: i % 16, y: row + Math.floor(i / 16), around }));
const PROPS: GameProps = {
  game: "mill",
  catalog: [] as PackCatalogEntry[],
  sheets: [
    {
      ...sheet,
      image: "walls/walls.png",
      packName: "props-mill-walls",
      prefabs: {
        // One step each, down to the east: a row in every two tiles, and in every one.
        MILL_WALL_GENTLE: wall(0, ["##", ".#"]),
        MILL_WALL_STEEP: wall(4, ["#", "#"]),
        // And up to the east.
        MILL_WALL_GENTLE_UP: wall(6, ["##", "#."]),
      },
    },
  ],
  grounds: [
    {
      ...sheet,
      image: "ground/yard.png",
      packName: "props-mill-ground",
      grounds: {
        YARD: { x: 0, y: 0, w: 4, h: 3 },
        POND: { x: 8, y: 2, w: 2, h: 2 },
      },
      shelf: "The mill's yard",
      joining: {
        // A tile for each set of corners in the fifth row, by its number.
        MUD: { label: "Wet mud", tiles: ALL_CORNERS.map((corners, x) => ({ x, y: 4, corners })) },
        CLAY: { tiles: ALL_CORNERS.map((corners, x) => ({ x, y: 5, corners })) },
        PLANKS: { tiles: whole(6) },
        SLABS: { tiles: whole(9) },
      },
    },
  ],
};

beforeAll(() => setGameProps(PROPS));
afterAll(() => setGameProps());

const field = () => blankPlan("Field", 40, 30);
const build = (plan: MapPlan) => compileMapPlan(plan, { slug: "field", entityCollections: [] }).tmj;

/** Every tile a walker reaches from here, a step at a time in the four directions. */
function reached(plan: MapPlan, from: PlanPoint): (at: PlanPoint) => boolean {
  const tmj = build(plan);
  const seen = new Set<string>();
  const next = [from];
  for (let at = next.pop(); at; at = next.pop()) {
    const { x, y } = at;
    const key = `${x},${y}`;
    if (x < 0 || y < 0 || x >= plan.width || y >= plan.height) continue;
    if (seen.has(key) || collidesAt(tmj, x, y)) continue;
    seen.add(key);
    next.push({ x: x + 1, y }, { x: x - 1, y }, { x, y: y + 1 }, { x, y: y - 1 });
  }
  return ({ x, y }) => seen.has(`${x},${y}`);
}

describe("a game's pictures of ground", () => {
  const laid = (plan: MapPlan, name: string) => {
    const tmj = build(plan);
    const layer = tmj.layers.find((one) => one.name === name);
    const set = tmj.tilesets.find((one) => one.name === "props-mill-ground")!;
    const data = layer && "data" in layer ? layer.data : [];
    return (x: number, y: number) => {
      const tile = data[y * plan.width + x]!;
      return tile ? [(tile - set.firstgid) % 16, Math.floor((tile - set.firstgid) / 16)] : null;
    };
  };

  it("fill an area by repeating, over the painted ground and under all else", () => {
    const plan = { ...field(), pictures: [{ picture: "YARD", x: 5, y: 6, w: 7, h: 5 }] };
    const at = laid(plan, "ground-pictures-1");
    expect(at(4, 6)).toBeNull();
    expect(at(5, 6)).toEqual([0, 0]);
    expect(at(8, 8)).toEqual([3, 2]);
    expect(at(9, 9)).toEqual([0, 0]);
    expect(at(11, 10)).toEqual([2, 1]);
    expect(at(12, 10)).toBeNull();
    const decked = { ...plan, decks: [{ x: 5, y: 6, w: 3, h: 3 }] };
    const names = build(decked).layers.map(({ name }) => name);
    expect(names.indexOf("ground")).toBeLessThan(names.indexOf("ground-pictures-1"));
    expect(names.indexOf("ground-pictures-1")).toBeLessThan(names.indexOf("sidewalks"));
  });

  it("show what they lie over where they are clear", () => {
    const plan = {
      ...field(),
      pictures: [
        { picture: "YARD", x: 5, y: 6, w: 8, h: 6 },
        { picture: "POND", x: 6, y: 7, w: 2, h: 2 },
        { picture: "POND", x: 20, y: 7, w: 2, h: 2 },
      ],
    };
    expect(laid(plan, "ground-pictures-2")(6, 7)).toEqual([8, 2]);
    expect(laid(plan, "ground-pictures-1")(6, 7)).toEqual([1, 1]);
    expect(laid(plan, "ground-pictures-1")(20, 7)).toEqual([8, 2]);
  });

  it("leave it to the painted ground where the water is", () => {
    const wet = paintGround(field(), rectCorners({ x: 5, y: 6, w: 4, h: 4 }), "Deep Water");
    const plan = { ...wet, pictures: [{ picture: "YARD", x: 4, y: 5, w: 20, h: 9 }] };
    expect(collidesAt(build(plan), 6, 7)).toBe(true);
    expect(collidesAt(build(plan), 18, 7)).toBe(false);
  });

  it("are saved, picked, moved and taken away", () => {
    const plan = { ...field(), pictures: [{ picture: "POND", x: 5, y: 6, w: 2, h: 2 }] };
    expect(readMapPlan(JSON.parse(JSON.stringify(plan)))).toEqual({ plan });
    const [picked] = pickAt(plan, { x: 6, y: 7 });
    expect(boxOf(plan, picked!)).toEqual(plan.pictures[0]);
    expect(movePicked(plan, picked!, 3, 1).pictures).toMatchObject([{ x: 8, y: 7 }]);
    expect(removePicked(plan, picked!).pictures).toEqual([]);
    const lost = { ...plan, pictures: [{ ...plan.pictures[0]!, picture: "constructor" }] };
    expect(readMapPlan(lost)).toEqual({
      error: "The map uses a picture of ground this page does not have.",
    });
  });
});

describe("a game's ground that joins up", () => {
  const laid = (plan: MapPlan) => {
    const tmj = build(plan);
    const layer = tmj.layers.find((one) => one.name === "joining");
    const set = tmj.tilesets.find((one) => one.name === "props-mill-ground")!;
    return (x: number, y: number) => {
      const tile = layer && "data" in layer ? layer.data[y * plan.width + x]! : 0;
      if (!tile) return null;
      const at = tile - set.firstgid;
      return [Math.floor(at / 16), ALL_CORNERS[at % 16]];
    };
  };
  const mud = layOverlay(field(), "joining", rectCorners({ x: 5, y: 6, w: 3, h: 2 }), "MUD");

  it("has an edge all round, and an inner corner where it turns", () => {
    const at = laid(mud);
    expect([at(4, 5), at(5, 5), at(8, 5)]).toEqual([
      [4, "0010"],
      [4, "0011"],
      [4, "0001"],
    ]);
    expect([at(4, 6), at(5, 6), at(8, 8)]).toEqual([
      [4, "0110"],
      [4, "1111"],
      [4, "1000"],
    ]);
    expect(at(3, 6)).toBeNull();
    const turned = layOverlay(mud, "joining", rectCorners({ x: 7, y: 8, w: 1, h: 3 }), "MUD");
    expect(laid(turned)(6, 8)).toEqual([4, "1110"]);
  });

  describe("filling whole tiles", () => {
    const at = (plan: MapPlan, x: number, y: number) => {
      const tmj = build(plan);
      const layer = tmj.layers.find((one) => one.name === "joining");
      const set = tmj.tilesets.find((one) => one.name === "props-mill-ground")!;
      const tile = layer && "data" in layer ? layer.data[y * plan.width + x]! : 0;
      if (!tile) return null;
      const number = tile - set.firstgid - 6 * 16;
      if (number < 0) return "corners";
      return `${number < 48 ? "PLANKS" : "SLABS"} ${ALL_AROUND[number % 48]}`;
    };
    const lay = (plan: MapPlan, name: string, x: number, y: number, w: number, h: number) =>
      layOverlay(plan, "joining", rectCorners({ x, y, w, h }), name);
    let planks: MapPlan;
    beforeAll(() => {
      planks = lay(field(), "PLANKS", 5, 6, 3, 2);
    });

    it("covers just the tiles that were dragged over", () => {
      expect(ALL_AROUND).toHaveLength(47);
      expect(at(planks, 4, 6)).toBeNull();
      expect(at(planks, 5, 5)).toBeNull();
      expect(at(planks, 8, 7)).toBeNull();
      expect(at(planks, 5, 8)).toBeNull();
      expect(at(planks, 5, 6)).toBe("PLANKS 00011100");
      expect(at(planks, 6, 6)).toBe("PLANKS 00011111");
      expect(at(planks, 7, 7)).toBe("PLANKS 11000001");
    });

    it("has an inner corner where it turns, and goes on at the border of the map", () => {
      const turned = lay(planks, "PLANKS", 7, 8, 1, 2);
      expect(at(turned, 7, 7)).toBe("PLANKS 11000101");
      expect(at(lay(field(), "PLANKS", 0, 0, 40, 1), 0, 0)).toBe("PLANKS 11110001");
    });

    it("lies right beside another such ground, and takes its tiles", () => {
      const both = lay(planks, "SLABS", 7, 6, 3, 2);
      expect(at(both, 6, 6)).toBe("PLANKS 00000111");
      expect(at(both, 7, 6)).toBe("SLABS 00011100");
    });

    it("shares no tile with ground that joins by its corners", () => {
      const wet = lay(planks, "MUD", 8, 6, 2, 2);
      expect(at(wet, 7, 6)).toBe("corners");
      expect(at(wet, 6, 6)).toBe("PLANKS 00000111");
      const dry = lay(wet, "PLANKS", 7, 6, 1, 2);
      expect(at(dry, 7, 6)).toBe("PLANKS 00000111");
      expect(at(dry, 8, 6)).toBe("corners");
    });

    it("is brushed on and taken up by its tiles", () => {
      const tile = { x: 20, y: 20 };
      const dot = layOverlay(field(), "joining", [], "PLANKS", brushCorners(tile, tile, 1));
      expect(at(dot, 20, 20)).toBe("PLANKS 00000000");
      expect(at(dot, 21, 20)).toBeNull();
      expect(layOverlay(dot, "joining", [tile], "").joining).toBeDefined();
      expect(layOverlay(dot, "joining", [tile], "", [tile]).joining).toBeUndefined();
      expect(lay(planks, "", 5, 6, 3, 2).joining).toBeUndefined();
      expect(readMapPlan(JSON.parse(JSON.stringify(dot)))).toEqual({ plan: dot });
    });

    it("is refused without a tile for all that can be around one", () => {
      const [ground] = PROPS.grounds!;
      const bring = (tiles: readonly { x: number; y: number; around: string }[]) => () =>
        setGameProps({ ...PROPS, grounds: [{ ...ground!, joining: { PLANKS: { tiles } } }] });
      expect(bring(whole(6).slice(1))).toThrow("PLANKS has no tile with 00000000 around it.");
      expect(bring([...whole(6), { x: 0, y: 6, around: "10000000" }])).toThrow(
        'PLANKS has a tile with "10000000" around it',
      );
    });
  });

  it("lies between the painted ground and the roads, each kind by itself", () => {
    const both = layOverlay(mud, "joining", rectCorners({ x: 15, y: 6, w: 3, h: 2 }), "CLAY");
    expect(laid(both)(15, 6)).toEqual([5, "1111"]);
    expect(laid(both)(5, 6)).toEqual([4, "1111"]);
    const track = layOverlay(both, "tracks", rectCorners({ x: 5, y: 6, w: 3, h: 2 }), "Gravel_1");
    const names = build(track).layers.map(({ name }) => name);
    expect(names.indexOf("ground")).toBeLessThan(names.indexOf("joining"));
    expect(names.indexOf("joining")).toBeLessThan(names.indexOf("paths"));
  });

  it("is saved, and refused where the game doesn't have it", () => {
    expect(readMapPlan(JSON.parse(JSON.stringify(mud)))).toEqual({ plan: mud });
    const lost = { ...mud, joining: { ...mud.joining!, legend: { ...mud.joining!.legend } } };
    for (const letter of Object.keys(lost.joining.legend)) {
      if (lost.joining.legend[letter] === "MUD") lost.joining.legend[letter] = "constructor";
    }
    expect(readMapPlan(lost)).toHaveProperty("error");
  });

  it("goes off a map when its art was taken away, with the other art that was", () => {
    const both = layOverlay(mud, "joining", rectCorners({ x: 15, y: 6, w: 3, h: 2 }), "CLAY");
    const plan = {
      ...both,
      pictures: [{ picture: "YARD", x: 5, y: 16, w: 4, h: 3 }],
      pieces: [{ prefab: "MILL_WALL_STEEP", x: 30, y: 6 }],
    };
    expect(withoutLostArt(plan)).toEqual({ plan, lost: 0 });
    const [ground] = PROPS.grounds!;
    const { CLAY } = ground!.joining!;
    setGameProps({
      ...PROPS,
      sheets: [],
      grounds: [{ ...ground!, grounds: {}, joining: { CLAY: CLAY! } }],
    });
    try {
      const left = withoutLostArt(plan);
      expect(left.lost).toBe(3);
      expect(readMapPlan(JSON.parse(JSON.stringify(left.plan)))).toEqual({ plan: left.plan });
      expect(withoutLostArt(mud).plan).not.toHaveProperty("joining");
      setGameProps();
      expect(withoutLostArt(plan)).toMatchObject({ plan: { pieces: [], pictures: [] }, lost: 4 });
    } finally {
      setGameProps(PROPS);
    }
  });

  it("has the name and the shelf its maker gave it", () => {
    expect(gameLabel("MUD")).toBe("Wet mud");
    expect(gameLabel("CLAY")).toBeUndefined();
    expect(groundShelf("MUD")).toBe("The mill's yard");
    expect(groundShelf("YARD")).toBe("The mill's yard");
  });

  it("is refused without a tile for every corner", () => {
    const [ground] = PROPS.grounds!;
    const joining = { MUD: { tiles: ground!.joining!.MUD!.tiles.slice(1) } };
    expect(() => setGameProps({ ...PROPS, grounds: [{ ...ground!, joining }] })).toThrow(
      "MUD has no tile for the corners 0001.",
    );
  });
});

describe("walls at an angle, from a game's own pieces", () => {
  const line = (prefab: string, count: number, step: PlanPoint, from: PlanPoint): PlanPiece[] =>
    Array.from({ length: count }, (_, i) => ({
      prefab,
      x: from.x + i * step.x,
      y: from.y + i * step.y,
    }));

  it.each([
    ["gentle", line("MILL_WALL_GENTLE", 20, { x: 2, y: 1 }, { x: 0, y: 5 })],
    ["steep", line("MILL_WALL_STEEP", 26, { x: 1, y: 1 }, { x: 0, y: 4 })],
    ["rising", line("MILL_WALL_GENTLE_UP", 20, { x: 2, y: -1 }, { x: 0, y: 25 })],
  ])("a %s one keeps people on their side", (_, pieces) => {
    const plan = { ...field(), pieces };
    const [north, south] = [
      { x: 20, y: 1 },
      { x: 20, y: 28 },
    ];
    const from = reached(plan, north);
    expect(from({ x: 22, y: 1 })).toBe(true);
    expect(from(south)).toBe(false);
    const gap = { ...plan, pieces: pieces.filter((_, i) => i !== 8) };
    expect(reached(gap, north)(south)).toBe(true);
  });

  it("are walked up to where their box is clear", () => {
    const plan = { ...field(), pieces: [{ prefab: "MILL_WALL_GENTLE", x: 10, y: 10 }] };
    const shut = (x: number, y: number) => collidesAt(build(plan), x, y);
    expect([10, 11].map((x) => shut(x, 9))).toEqual([true, true]);
    expect([10, 11].map((x) => shut(x, 10))).toEqual([false, true]);
  });
});

describe("a game's sheet", () => {
  afterAll(() => setGameProps(PROPS));

  it("keeps the colors it was drawn in, if it says so", () => {
    for (const pack of gamePropPacks()) {
      expect(pack.retone).toBeUndefined();
      expect(pack.retoneLut).toBeUndefined();
    }
  });

  it("is refused when it is too large for a phone, or a picture is not on it", () => {
    const [ground] = PROPS.grounds!;
    const bring = (over: object) => () =>
      setGameProps({ ...PROPS, grounds: [{ ...ground!, ...over }] });
    expect(bring({ columns: MOST_SHEET_TILES + 1 })).toThrow(/at most 120/u);
    expect(bring({ grounds: { YARD: { x: 14, y: 0, w: 4, h: 3 } } })).toThrow(/not all on/u);
    expect(bring({ grounds: { YARD: { x: 0, y: 0, w: 1.5, h: 3 } } })).toThrow(/whole tiles/u);
    expect(bring({ packName: "props-mill-walls" })).toThrow(
      /has two sheets called props-mill-walls/u,
    );
    // What was there before stays.
    expect(gamePropPacks()).toHaveLength(2);
  });
});
