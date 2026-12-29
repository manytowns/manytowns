/**
 * The starter town: a small finished town to copy and change. It is a saved map
 * like any other, so the Maps page opens it, and nothing in it is out of reach
 * there. It is kept here and not with the game's own towns (wa-maps/src/rooms)
 * because it belongs to no setting: it must hold nothing from any game's setting
 * (test/starter-town.test.ts). Its doors lead only to its own rooms, and its
 * roads stop at the edge, where a copy can be joined to another map.
 */
import type { BuildingRecord } from "@manytowns/wa-maps/packs/building-bands.ts";
import {
  blankPlan,
  brushCorners,
  layOverlay,
  paintGround,
  pieceBox,
  plantTrees,
} from "@manytowns/wa-maps/src/plan/edit.ts";
import { addRoom, blankRoom, freeDoor } from "@manytowns/wa-maps/src/plan/edit-room.ts";
import { groundNames } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import type {
  MapPlan,
  PlanArea,
  PlanPiece,
  PlanPoint,
  RoomPlan,
  RugPlan,
  TablePlan,
} from "@manytowns/wa-maps/src/plan/map-plan.ts";

export const STARTER_TOWN_SLUG = "starter-town";
const WIDTH = 54;
const HEIGHT = 38;

type Stamp = readonly [prefab: string, x: number, y: number];
const stamps = (list: readonly Stamp[]): PlanPiece[] =>
  list.map(([prefab, x, y]) => ({ prefab, x, y }));

// ---- the buildings: five along the road, one across it ----

const HOUSES = {
  cottage: {
    kind: "timber",
    x: 7,
    y: 14,
    width: 6,
    depth: 1,
    roofRecipe: "steep-gable",
    roofFamily: "tile-rust",
    floors: [{ family: "boards-rust" }],
    door: { prefab: "DOOR_RUSTIC_RED", col: 2 },
    windows: { prefab: "WINDOW_LIT_C" },
  },
  "post-office": {
    kind: "banded",
    x: 16,
    y: 14,
    width: 5,
    depth: 1,
    roofRecipe: "side-gable",
    roofFamily: "cobalt",
    floors: [{ family: "brick-pale-mortar" }],
    storefront: "storefront-bluegrey",
    door: { prefab: "DOOR_TOWN_BLUE", col: 2 },
    windows: { prefab: "WINDOW_SASH_NAVY_LIT" },
  },
  inn: {
    kind: "banded",
    x: 23,
    y: 12,
    width: 9,
    depth: 1,
    roofRecipe: "steep-hip-dormers",
    roofFamily: "slate-mauve",
    floors: [{ family: "brick-red" }],
    storefront: "storefront-cream",
    door: { prefab: "DOOR_TOWN_WHITE", col: 4, sign: "HANGING_SHOP_SIGN_INN" },
    windows: { prefab: "WINDOW_SASH_PALE_LIT" },
  },
  shop: {
    kind: "banded",
    x: 34,
    y: 14,
    width: 5,
    depth: 1,
    roofRecipe: "pyramid-hip",
    roofFamily: "brown-shingle",
    floors: [{ family: "brick-rose" }],
    storefront: "storefront-tan",
    door: { prefab: "DOOR_TOWN_ORANGE", col: 2, sign: "HANGING_SHOP_SIGN_BAG" },
    windows: { prefab: "WINDOW_ARCHED_NAVY_LIT" },
  },
  "green-house": {
    kind: "timber",
    x: 42,
    y: 14,
    width: 6,
    depth: 1,
    roofRecipe: "steep-gable",
    roofFamily: "tile-moss",
    floors: [{ family: "boards-green" }],
    door: { prefab: "DOOR_RUSTIC_GREEN", col: 2 },
    windows: { prefab: "WINDOW_LIT_A" },
  },
  "brown-house": {
    kind: "timber",
    x: 7,
    y: 29,
    width: 6,
    depth: 1,
    roofRecipe: "steep-porch",
    roofFamily: "plank-brown",
    floors: [{ family: "boards-brown" }],
    door: { prefab: "DOOR_BOARD_BROWN", col: 2 },
    windows: { prefab: "WINDOW_LIT_A" },
  },
} as const satisfies Record<string, BuildingRecord>;
type RoomKey = keyof typeof HOUSES;

// ---- the ground ----

const SQUARE = { x: 27, y: 19 };
const POND = { x: 43, y: 28 };

/** The corners inside an oval. */
function oval({ x, y }: PlanPoint, across: number, down: number): PlanPoint[] {
  const corners: PlanPoint[] = [];
  for (let cy = y - down; cy <= y + down; cy++) {
    for (let cx = x - across; cx <= x + across; cx++) {
      if (((cx - x) / (across + 0.5)) ** 2 + ((cy - y) / (down + 0.5)) ** 2 <= 1) {
        corners.push({ x: cx, y: cy });
      }
    }
  }
  return corners;
}

/** A straight road, `size` tiles wide. */
const road = (from: PlanPoint, to: PlanPoint, size: number): PlanPoint[] =>
  brushCorners(from, to, size);

function ground(plan: MapPlan): MapPlan {
  const dirt = [
    ...road({ x: 0, y: 18 }, { x: WIDTH, y: 18 }, 3),
    ...road({ x: SQUARE.x, y: 18 }, { x: SQUARE.x, y: HEIGHT }, 3),
    ...oval(SQUARE, 8, 5),
    // The market's ground, in front of the stalls and behind them.
    ...[20, 21, 22, 23, 24].flatMap((y) => road({ x: 12, y }, { x: 23, y }, 1)),
    ...road({ x: 13, y: 25 }, { x: 22, y: 25 }, 1),
    // A path to every door.
    ...Object.values(HOUSES).flatMap((house) => {
      const x = house.x + house.door.col + 0.5;
      const south = house === HOUSES["brown-house"] ? 32 : 17;
      return road({ x, y: house.y + 1.5 }, { x, y: south }, 2);
    }),
    // No scrap of grass between the square and the shop's path.
    { x: 34, y: 16 },
    { x: 35, y: 16 },
    ...road({ x: 9.5, y: 32 }, { x: SQUARE.x, y: 32 }, 2),
  ];
  const dry = paintGround(plan, dirt, "Dirt");
  const wet = paintGround(dry, oval(POND, 6, 3), "Shallow Water");
  // Every building stands on cobbles, which show as a rim round its foot.
  const footings = Object.values(HOUSES).flatMap(({ x, y, width }) =>
    [y - 1, y, y + 1].flatMap((cy) =>
      Array.from({ length: width + 1 }, (_, i) => ({ x: x + i, y: cy })),
    ),
  );
  return layOverlay(wet, "paving", footings, "Cobble_1_Grey");
}

// ---- what stands in the town ----

/** Notices on a post of its own, by the inn's door, where people arrive. */
const NOTICE_BOARD: PlanPiece = { prefab: "WOOD_SIGN_SQUARE_PAPERS", x: 30, y: 15, standing: true };

const PIECES: readonly Stamp[] = [
  // The square: a fire to sit round, a well, lamps where the paths meet it.
  ["CAMPFIRE_B", 27, 20],
  ["WOOD_BENCH_RIGHT", 24, 20],
  ["WOOD_BENCH_LEFT", 30, 20],
  ["WOOD_BENCH", 26, 22],
  ["STONE_WELL_A", 32, 17],
  ["IRON_STREET_LAMP_LIT", 14, 16],
  ["IRON_STREET_LAMP_LIT", 22, 15],
  ["IRON_STREET_LAMP_LIT", 32, 14],
  ["IRON_STREET_LAMP_LIT", 40, 16],
  ["IRON_STREET_LAMP_LIT", 24, 25],
  ["IRON_STREET_LAMP_LIT", 30, 25],
  ["IRON_STREET_LAMP_LIT", 14, 30],
  ["IRON_STREET_LAMP_LIT", 40, 23],
  ["SIGNPOST_A", 25, 27],
  // The market, across the road from the Post Office.
  ["BARREL_DARKOAK_B", 12, 22],
  ["MARKET_STALL_BREAD", 13, 23],
  ["PRODUCE_CRATE_PEACHES", 15, 22],
  ["MARKET_STALL_PRODUCE", 16, 23],
  ["PRODUCE_CRATE_GRAPES_RED", 18, 22],
  ["MARKET_STALL_CHEESE", 19, 23],
  ["SACK_OAK_WIDE_A", 21, 23],
  // Round the houses.
  ["BARREL_DARKOAK_B", 39, 14],
  ["WOODEN_HANDCART_B", 3, 16],
  ["HAY_BALE_A", 14, 28],
  ["STACKED_FIREWOOD_B", 13, 14],
  ["SHRUB_AN", 21, 14],
  ["SHRUB_AL", 33, 14],
  ["SHRUB_T", 48, 14],
  // The pond.
  ["ROCK_R02C06", 36, 27],
  ["ROCK_R00C02", 48, 26],
  ["WOOD_BENCH_DOWN", 42, 23],
  ["SHRUB_X", 37, 33],
  ["SHRUB_AN", 39, 23],
  // Big trees with room round them.
  ["OASIS_TREE", 33, 27],
  ["OASIS_TREE", 18, 28],
  ["OASIS_TREE", 49, 15],
  // Flowers, a few together: beside doors, at the pond and at the foot of the lamps.
  ...(
    [
      ["A", 6, 15],
      ["C", 7, 15],
      ["F", 12, 15],
      ["E", 42, 15],
      ["G", 47, 15],
      ["A", 25, 24],
      ["H", 31, 25],
      ["C", 32, 28],
      ["A", 38, 23],
      ["F", 44, 23],
      ["G", 45, 23],
      ["C", 47, 24],
      ["E", 36, 29],
      ["H", 40, 33],
      ["A", 41, 33],
      ["F", 46, 33],
      ["A", 13, 26],
      ["E", 16, 29],
      ["H", 21, 29],
      ["F", 24, 30],
      ["A", 35, 22],
      ["E", 37, 21],
      ["C", 47, 21],
    ] as const
  ).map(([kind, x, y]): Stamp => [`FLOWERING_PLANT_${kind}`, x, y]),
];

/** What stands or hangs on the fronts, by the building they hang on. */
const HUNG: readonly [house: RoomKey, prefab: string, col: number, up: number][] = [
  ["inn", "FLOWERBOX_D", 1, 0],
  ["inn", "FLOWERBOX_D", 2, 0],
  ["inn", "FLOWERBOX_D", 6, 0],
  ["inn", "FLOWERBOX_D", 7, 0],
  ["post-office", "MAILBOX_BANK", 3, 0],
];

const AREAS: readonly PlanArea[] = [
  { name: "campfire", x: 26, y: 19, w: 3, h: 2, sound: "sound-fire" },
];

/** Woods, a brush stroke at a time: along every edge, and between the houses. */
const WOODS: readonly [from: PlanPoint, to: PlanPoint, size: number][] = [
  [{ x: 2, y: 5 }, { x: 52, y: 5 }, 9],
  [{ x: 2, y: 5 }, { x: 2, y: 13 }, 7],
  [{ x: 51, y: 5 }, { x: 51, y: 13 }, 5],
  [{ x: 2, y: 24 }, { x: 2, y: 36 }, 7],
  [{ x: 2, y: 36 }, { x: 22, y: 36 }, 5],
  [{ x: 32, y: 36 }, { x: 52, y: 36 }, 6],
  [{ x: 53, y: 23 }, { x: 53, y: 36 }, 4],
];

// ---- the rooms ----

/** The first floor row, where things stand against the back wall, and the wall's face. */
const BACK = 3;
const FACE = 1;

interface Inside {
  name: string;
  description: string;
  size: readonly [width: number, height: number];
  walls: string;
  plot?: RoomPlan["plot"];
  rugs?: readonly RugPlan[];
  tables?: readonly TablePlan[];
  pieces: readonly Stamp[];
  /** Small things standing on the tables. */
  wares?: readonly Stamp[];
  areas?: readonly PlanArea[];
}

const PLASTER = "wall.lpc.brick";
const LOGS = "wall.lpc.cabin";

const INSIDES: Readonly<Record<RoomKey, Inside>> = {
  inn: {
    name: "The Inn",
    description: "A warm room with a fire, long tables and a game always set up.",
    size: [19, 13],
    walls: PLASTER,
    rugs: [{ color: 1, x: 2, y: 5, w: 5, h: 3 }],
    tables: [
      { x: 13, y: 5, w: 4, h: 2 },
      { x: 2, y: 10, w: 4, h: 2 },
    ],
    pieces: [
      ["WINDOW_CURTAIN_A", 1, FACE],
      ["HEARTH_FIXTURE_S", 4, FACE],
      ["HEARTH_FIXTURE_S", 4, FACE + 1],
      ["BRICK_HEARTH_BACK", 3, BACK],
      ["BRICK_HEARTH_BURNING_A", 4, BACK],
      ["BRICK_HEARTH_BACK", 5, BACK],
      ["STACKED_FIREWOOD_B", 6, BACK],
      ["ARMCHAIR_GREEN_E", 2, 6],
      ["ARMCHAIR_CREAM_W", 6, 6],
      ["SOFA_BROWN_N", 3, 7],
      ["BRASS_SCONCE_LIT", 8, FACE],
      ["WINDOW_CURTAIN_A", 10, FACE],
      ["CARD_TABLE_DARK", 9, 6],
      ["PLANK_CHAIR_S", 9, 5],
      ["PLANK_CHAIR_S", 10, 5],
      ["PLANK_CHAIR_N", 9, 7],
      ["PLANK_CHAIR_N", 10, 7],
      ["HOME_FURNISHING_SHELVES", 13, BACK],
      ["WOOD_STOVE", 14, BACK],
      ["WOODEN_COUNTER", 15, BACK],
      ["WOODEN_SINK", 16, BACK],
      ["BARREL_DARKOAK_C", 17, BACK],
      ["BRASS_SCONCE_LIT", 13, FACE],
      ["WINDOW_CURTAIN_A", 16, FACE],
      ["STOOL_DARK_BROWN", 6, 10],
      ["STOOL_DARK_BROWN", 6, 11],
      ["STOOL_DARK_BROWN", 13, 7],
      ["STOOL_DARK_BROWN", 15, 7],
      ["POTTED_TREE_PLANT", 17, 11],
    ],
    wares: [
      ["HOUSEHOLD_OBJECT_PLATESTACK", 13, 5],
      ["MUG_BLUE", 14, 5],
      ["KETTLE_CAMP", 16, 5],
      ["TABLE_CANDLE_LIT_A", 3, 10],
      ["HOUSEHOLD_OBJECT_PLATE", 4, 10],
    ],
    areas: [
      { name: "game-table", x: 8, y: 5, w: 4, h: 3 },
      { name: "hearth", x: 3, y: 3, w: 3, h: 2, sound: "sound-fire" },
    ],
  },
  "post-office": {
    name: "The Post Office",
    description: "Letters go out from here, and everybody has a box for theirs.",
    size: [11, 10],
    walls: PLASTER,
    tables: [{ x: 1, y: 5, w: 4, h: 2 }],
    pieces: [
      ["WINDOW_CURTAIN_A", 1, FACE],
      ["MAILBOX_BANK", 3, FACE + 1],
      ["MAILBOX_BANK", 4, FACE + 1],
      ["MAILBOX_BANK", 5, FACE + 1],
      ["BRASS_SCONCE_LIT", 7, FACE],
      ["WOOD_CABINET_DRAWERS", 1, BACK],
      ["WINDOW_CURTAIN_A", 9, FACE],
      ["HOME_FURNISHING_WRITINGDESK", 8, 5],
      ["STOOL_DARK_BROWN", 8, 6],
      ["CRATE_DARKOAK_B", 1, 8],
      ["POTTED_TREE_PLANT", 9, 8],
    ],
    wares: [
      ["TAN_GREY_PAPERS", 2, 5],
      ["TABLE_CANDLE_LIT_A", 4, 5],
    ],
    // The floor before the boxes, clear of the way in: a zone somebody arrives in is not offered.
    areas: [{ name: "post-office", x: 1, y: 3, w: 9, h: 3 }],
  },
  shop: {
    name: "The Empty Shop",
    description: "Shelves, a counter and no shopkeeper yet. A player can claim it to trade from.",
    size: [11, 10],
    walls: PLASTER,
    plot: "shop",
    tables: [{ x: 3, y: 5, w: 5, h: 2 }],
    pieces: [
      ["WINDOW_CURTAIN_A", 2, FACE],
      ["HOME_FURNISHING_SHELVES", 1, BACK],
      ["WOOD_EMPTY_BOOKCASE", 4, BACK],
      ["WOOD_EMPTY_BOOKCASE", 5, BACK],
      ["BRASS_SCONCE_LIT", 7, FACE],
      ["CRATE_DARKOAK_B", 9, BACK],
      ["BARREL_DARKOAK_C", 9, 8],
    ],
    areas: [{ name: "shop-floor", x: 1, y: 1, w: 9, h: 8, claim: true }],
  },
  cottage: {
    name: "The Red Cottage",
    description: "A furnished home: a bed, a stove and a table for two.",
    size: [11, 10],
    walls: LOGS,
    rugs: [{ color: 1, x: 4, y: 4, w: 2, h: 2 }],
    pieces: [
      ["WINDOW_CURTAIN_A", 2, FACE],
      ["BED_SINGLE_BROWN_VERTICAL", 1, 5],
      ["END_TABLE_DARK_BROWN", 3, BACK],
      ["WOOD_BOOKSHELF", 4, BACK],
      ["PAINTING_STILL_LIFE_YELLOW", 5, FACE],
      ["BRASS_SCONCE_LIT", 6, FACE],
      ["WOOD_STOVE", 7, BACK],
      ["WOODEN_COUNTER", 8, BACK],
      ["WOODEN_SINK", 9, BACK],
      ["WINDOW_CURTAIN_A", 8, FACE],
      ["STOOL_DARK_BROWN", 7, 6],
      ["TABLE_ROUND", 8, 6],
      ["STOOL_DARK_BROWN", 9, 6],
      ["POTTED_TREE_PLANT", 9, 8],
    ],
  },
  "green-house": {
    name: "The Green House",
    description: "An empty home. A player can claim it and furnish it.",
    size: [9, 8],
    walls: LOGS,
    plot: "home",
    pieces: [
      ["WINDOW_CURTAIN_A", 2, FACE],
      ["BRASS_SCONCE_LIT", 4, FACE],
      ["WINDOW_CURTAIN_A", 6, FACE],
    ],
    areas: [{ name: "green-house-home", x: 1, y: 3, w: 7, h: 4, claim: true }],
  },
  "brown-house": {
    name: "The Brown House",
    description: "An empty home. A player can claim it and furnish it.",
    size: [9, 8],
    walls: LOGS,
    plot: "home",
    pieces: [
      ["WINDOW_CURTAIN_A", 2, FACE],
      ["BRASS_SCONCE_LIT", 4, FACE],
      ["WINDOW_CURTAIN_A", 6, FACE],
    ],
    areas: [{ name: "brown-house-home", x: 1, y: 3, w: 7, h: 4, claim: true }],
  },
};

function roomPlan(key: RoomKey): RoomPlan {
  const { name, description, size, walls, plot, rugs, tables, pieces, wares, areas } = INSIDES[key];
  const [width, height] = size;
  return {
    ...blankRoom({ key, name, width, height, walls, floor: "Boards", doorWidth: 1 }),
    description,
    ...(plot ? { plot } : {}),
    rugs: rugs ?? [],
    tables: tables ?? [],
    pieces: [...stamps(pieces), ...stamps(wares ?? []).map((ware) => ({ ...ware, on: true }))],
    areas: areas ?? [],
  };
}

/** The town as a saved map: the same one every time. */
export function starterTownPlan(): MapPlan {
  let plan: MapPlan = {
    ...ground(blankPlan("Starter Town", WIDTH, HEIGHT)),
    description:
      "A small town round a campfire: an inn, a Post Office, a shop, three houses and a pond.",
    summary: "A small town round a campfire.",
    buildings: Object.values(HOUSES),
    pieces: [
      ...stamps(PIECES),
      NOTICE_BOARD,
      ...HUNG.map(([key, prefab, col, up]) => {
        const { x, y } = HOUSES[key];
        return { prefab, x: x + col, y: y - up, anchor: y };
      }),
    ],
    spawn: [25, 26, 27, 28].map((x) => ({ x, y: 17 })),
    areas: AREAS,
  };
  for (const key of Object.keys(HOUSES) as RoomKey[]) {
    plan = addRoom(plan, roomPlan(key), freeDoor(plan, HOUSES[key]));
  }
  WOODS.forEach(([from, to, size], seed) => {
    plan = plantTrees(plan, { from, to, size }, { wood: "evergreens", apart: 2.1, seed });
  });
  // A crown that hides part of a road or the pond comes out again.
  const names = groundNames(plan.ground);
  const hidesGround = (piece: PlanPiece) => {
    const { x, y, w, h } = pieceBox(piece);
    return names.some((row, cy) =>
      row.some((name, cx) => name !== "Grass" && cx > x && cx < x + w && cy > y && cy < y + h),
    );
  };
  return {
    ...plan,
    pieces: plan.pieces.filter((piece) => !/^CONIFER_/u.test(piece.prefab) || !hidesGround(piece)),
  };
}
