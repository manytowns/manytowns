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
  buildingBox,
  layOverlay,
  paintGround,
  pieceBox,
  plantTrees,
  rectCorners,
} from "@manytowns/wa-maps/src/plan/edit.ts";
import { addRoom, blankRoom, freeDoor, layFloor } from "@manytowns/wa-maps/src/plan/edit-room.ts";
import { groundNames } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import type {
  MapPlan,
  PlanArea,
  PlanPiece,
  PlanPoint,
  PlanRect,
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

// ---- the buildings: a row along the road, and one house across it ----

/**
 * The inn and the shop share a wall and the Post Office is an alley away, so the
 * middle of town reads as a middle. The houses stand looser, each in its own garden.
 */
const HOUSES = {
  cottage: {
    kind: "timber",
    x: 4,
    y: 13,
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
    x: 14,
    y: 14,
    width: 6,
    depth: 1,
    roofRecipe: "side-gable",
    roofFamily: "cobalt",
    floors: [{ family: "brick-pale-mortar" }],
    storefront: "storefront-bluegrey",
    shopLit: true,
    door: { prefab: "DOOR_TOWN_BLUE", col: 1 },
    windows: { prefab: "WINDOW_SASH_NAVY_LIT" },
  },
  inn: {
    kind: "banded",
    x: 22,
    y: 14,
    width: 10,
    depth: 1,
    roofRecipe: "steep-hip-dormers",
    roofFamily: "slate-mauve",
    floors: [{ family: "brick-red" }, { family: "brick-red" }],
    storefront: "storefront-cream",
    shopLit: true,
    door: { prefab: "DOOR_TOWN_WHITE", col: 5, sign: "HANGING_SHOP_SIGN_INN" },
    windows: { prefab: "WINDOW_SASH_PALE_LIT" },
  },
  // Nobody trades here yet, so its windows are dark.
  shop: {
    kind: "banded",
    x: 32,
    y: 14,
    width: 6,
    depth: 1,
    roofRecipe: "side-gable",
    roofFamily: "brown-shingle",
    floors: [{ family: "brick-cream" }],
    storefront: "storefront-green",
    door: { prefab: "DOOR_TOWN_ORANGE", col: 1, sign: "HANGING_SHOP_SIGN_BAG" },
    windows: { prefab: "WINDOW_ARCHED_NAVY" },
  },
  // Two empty homes. Their windows are lit all the same, since somebody will move in.
  "green-house": {
    kind: "timber",
    x: 43,
    y: 15,
    width: 8,
    depth: 1,
    roofRecipe: "steep-gable",
    roofFamily: "tile-moss",
    floors: [{ family: "boards-green" }],
    door: { prefab: "DOOR_RUSTIC_GREEN", col: 3 },
    windows: { prefab: "WINDOW_LIT_A" },
  },
  "brown-house": {
    kind: "timber",
    x: 4,
    y: 31,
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

const SQUARE = { x: 27, y: 20 };
const POND = { x: 46, y: 29 };
/** The road past the row, the road south, and the lane to the brown house. */
const ROAD = 18;
const LANE = 34;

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

/** A way trodden from one point to the next, `size` tiles wide. */
const way = (size: number, ...points: readonly PlanPoint[]): PlanPoint[] =>
  points.slice(1).flatMap((to, i) => brushCorners(points[i]!, to, size));

/** Where the vegetables grow. */
const BEDS = [
  { x: 14, y: 28, w: 4, h: 3 },
  { x: 19, y: 28, w: 3, h: 3 },
] as const;

function ground(plan: MapPlan): MapPlan {
  const dirt = [
    ...way(3, { x: 0, y: ROAD }, { x: WIDTH, y: ROAD }),
    ...way(3, { x: SQUARE.x, y: ROAD }, { x: SQUARE.x, y: HEIGHT }),
    ...oval(SQUARE, 9, 5),
    // The market's ground, in front of the stalls and behind them.
    ...oval({ x: 17, y: 23 }, 6, 3),
    ...rectCorners({ x: 13, y: 20, w: 9, h: 5 }),
    // A path to every door.
    ...Object.values(HOUSES).flatMap((house) => {
      const x = house.x + house.door.col + 0.5;
      const south = house === HOUSES["brown-house"] ? LANE : ROAD;
      return way(2, { x, y: house.y + 1.5 }, { x, y: south });
    }),
    // The alley beside the inn.
    ...rectCorners({ x: 20, y: 13, w: 2, h: 5 }),
    ...way(2, { x: 7, y: LANE }, { x: 14, y: LANE }, { x: 20, y: LANE - 0.5 }, { x: 27, y: LANE }),
    // Down to the water, where people cut the corner.
    ...way(2, { x: 33, y: 22 }, { x: 35.5, y: 24.5 }, { x: 37, y: 28.5 }),
  ];
  const dry = paintGround(plan, dirt, "Dirt");
  const water = [
    ...oval(POND, 5, 3),
    ...oval({ x: 43, y: 29 }, 3, 2),
    ...oval({ x: 48, y: 28 }, 2, 2),
  ];
  const wet = paintGround(dry, water, "Shallow Water");
  const beds = BEDS.flatMap((bed) => rectCorners(bed));
  const dug = layOverlay(wet, "tracks", beds, "Dirt_Dark");
  // Every building stands on cobbles, which show as a rim round its foot. The fire has its own.
  const footings = Object.values(HOUSES).flatMap(({ x, y, width }) =>
    rectCorners({ x, y: y - 1, w: width, h: 2 }),
  );
  return layOverlay(
    dug,
    "paving",
    [...footings, ...oval({ x: SQUARE.x + 0.5, y: SQUARE.y }, 5.5, 3)],
    "Cobble_1_Grey",
  );
}

/** The kitchen garden behind the market, open to the lane. */
const FENCES: MapPlan["fences"] = [
  { kind: "Fence 4_Picket", x: 13, y: 27, w: 10, h: 1 },
  { kind: "Fence 4_Picket", x: 12, y: 27, w: 1, h: 5 },
  { kind: "Fence 4_Picket", x: 23, y: 27, w: 1, h: 5 },
  { kind: "Fence 4_Picket", x: 12, y: 32, w: 5, h: 1 },
  { kind: "Fence 4_Picket", x: 19, y: 32, w: 5, h: 1 },
];

// ---- what stands in the town ----

/** Notices on a post of its own, by the inn's door, where people arrive. */
const NOTICE_BOARD: PlanPiece = { prefab: "WOOD_SIGN_SQUARE_PAPERS", x: 30, y: 16, standing: true };

/** A row of one crop, a plant on every tile. */
const crop = (kind: string, x: number, y: number, many: number): Stamp[] =>
  Array.from({ length: many }, (_, i) => [`${kind}_CROP`, x + i, y]);

const PIECES: readonly Stamp[] = [
  // The square: a fire to sit round, with the road going past it.
  ["CAMPFIRE_B", 27, 20],
  ["WOOD_BENCH_RIGHT", 24, 20],
  ["WOOD_BENCH_LEFT", 30, 20],
  ["WOOD_BENCH", 26, 23],
  ["STACKED_FIREWOOD_B", 24, 22],
  ["STONE_WELL_A", 33, 21],
  ["SIGNPOST_A", 25, 28],
  // Lamps where ways meet, clear of doors and signs.
  ["IRON_STREET_LAMP_LIT", 12, 17],
  ["IRON_STREET_LAMP_LIT", 21, 16],
  ["IRON_STREET_LAMP_LIT", 38, 17],
  ["IRON_STREET_LAMP_LIT", 15, 26],
  ["IRON_STREET_LAMP_LIT", 25, 25],
  ["IRON_STREET_LAMP_LIT", 38, 26],
  ["IRON_STREET_LAMP_LIT", 11, 33],
  // The market: each stall its own mess, and room behind it for whoever sells.
  ["MARKET_STALL_BREAD", 12, 24],
  ["PRODUCE_CRATE_SQUASH", 14, 24],
  ["SACK_OAK_WIDE_A", 11, 23],
  ["MARKET_STALL_PRODUCE", 16, 23],
  ["PRODUCE_CRATE_CABBAGES_GREEN", 18, 23],
  ["PRODUCE_CRATE_TOMATOES", 18, 22],
  ["PRODUCE_CRATE_PEACHES", 15, 22],
  ["MARKET_STALL_CHEESE", 20, 23],
  ["BARREL_DARKOAK_B", 22, 22],
  // The alley, and what the row keeps outside.
  ["BARREL_DARKOAK_B", 20, 13],
  ["CRATE_DARKOAK_B", 21, 12],
  // The cottage's garden.
  ["STACKED_FIREWOOD_B", 10, 12],
  ["WATER_BARREL", 3, 13],
  ["SKEP_BEEHIVE", 12, 12],
  ["SHRUB_AN", 10, 14],
  ["FLOWERING_PLANT_W", 11, 14],
  ["FLOWERING_PLANT_AA", 12, 14],
  ["FLOWERING_PLANT_V", 3, 14],
  ["CHICKEN_PECKING_LEFT_A", 9, 16],
  ["CHICKEN_RIGHT", 11, 15],
  ["WOODEN_HANDCART_B", 1, 16],
  // The kitchen garden.
  ...crop("GREEN_CABBAGE", 14, 28, 4),
  ...crop("CARROT", 14, 29, 4),
  ...crop("PUMPKIN", 14, 30, 4),
  ...crop("TOMATO", 19, 28, 3),
  ...crop("GREEN_BEAN", 19, 30, 3),
  ["SCARECROW", 18, 29],
  ["PRODUCE_CRATE_CABBAGES_GREEN", 18, 31],
  // The green house's orchard, with the fruit in.
  ["RED_APPLE_TREE", 38, 13],
  ["YOUNG_APPLE_TREE", 40, 15],
  ["GREEN_APPLE_TREE", 42, 23],
  ["RED_APPLE_TREE", 45, 24],
  ["YELLOW_PEAR_TREE", 49, 23],
  ["FLOWERING_PLANT_AB", 42, 16],
  ["SHRUB_T", 51, 15],
  // The pond: a jetty, a boat and a bench to look at both.
  ["ROWING_BOAT_ON_WATER_LEFT", 43, 29],
  ["WOOD_BENCH_DOWN", 39, 25],
  ["GRASS_OR_REED_C", 41, 32],
  ["GRASS_OR_REED_H", 42, 32],
  ["GRASS_OR_REED_C", 50, 30],
  ["GRASS_OR_REED_H", 51, 29],
  ["GRASS_OR_REED_F", 51, 30],
  ["ROCK_R02C06", 44, 33],
  ["ROCK_R00C02", 50, 26],
  ["SHRUB_AC", 37, 32],
  // The oldest trees of the woods. The young ones stand round them.
  ["CONIFER_GREEN_2", 1, 6],
  ["CONIFER_GREEN_H", 5, 4],
  ["CONIFER_GREEN_L", 11, 6],
  ["CONIFER_GREEN_N", 17, 4],
  ["CONIFER_GREEN_H", 33, 4],
  ["CONIFER_GREEN_2", 38, 7],
  ["CONIFER_GREEN_L", 14, 37],
  ["CONIFER_GREEN_H", 20, 37],
  ["CONIFER_GREEN_N", 40, 37],
  // One big tree on the green.
  ["OASIS_TREE", 31, 29],
  ["FLOWERING_PLANT_R", 34, 29],
  ["FLOWERING_PLANT_M", 30, 29],
];

/** What stands or hangs on the fronts, by the building they hang on. */
const HUNG: readonly [house: RoomKey, prefab: string, col: number, up: number][] = [
  ["inn", "FLOWERBOX_D", 2, 0],
  ["inn", "FLOWERBOX_D", 3, 0],
  ["inn", "FLOWERBOX_D", 7, 0],
  ["inn", "FLOWERBOX_D", 8, 0],
  ["post-office", "MAILBOX_BANK", 3, 0],
];

const AREAS: readonly PlanArea[] = [
  { name: "campfire", x: 26, y: 19, w: 3, h: 2, sound: "sound-fire" },
];

/** Woods, a brush stroke at a time: thick along the edges, with nothing sprinkled on the green. */
const WOODS: readonly [from: PlanPoint, to: PlanPoint, size: number][] = [
  [{ x: 1, y: 3 }, { x: 20, y: 3 }, 6],
  [{ x: 34, y: 3 }, { x: 53, y: 3 }, 6],
  [{ x: 0, y: 5 }, { x: 0, y: 13 }, 5],
  [{ x: 53, y: 5 }, { x: 53, y: 14 }, 4],
  [{ x: 0, y: 23 }, { x: 0, y: 36 }, 6],
  [{ x: 0, y: 37 }, { x: 23, y: 37 }, 4],
  [{ x: 31, y: 36 }, { x: 53, y: 36 }, 5],
  [{ x: 53, y: 22 }, { x: 53, y: 36 }, 3],
];

// ---- the rooms ----

/** The first floor row below a back wall. Its face is the two rows above. */
const BACK = 3;
/** The same where a wall comes forward, beside a recess. */
const FORWARD = BACK + 3;

interface Inside {
  name: string;
  description: string;
  size: readonly [width: number, height: number];
  walls: string;
  /** What the floor is made of. Boards, if nothing is said. */
  floor?: string;
  /** The parts of the floor, where the room is more than a box. */
  shape?: readonly (PlanRect & { floor?: string })[];
  plot?: RoomPlan["plot"];
  rugs?: readonly RugPlan[];
  tables?: readonly TablePlan[];
  pieces: readonly Stamp[];
  /** Small things standing on the tables. */
  wares?: readonly Stamp[];
  areas?: readonly PlanArea[];
}

const INSIDES: Readonly<Record<RoomKey, Inside>> = {
  // A recess for the fire and one for the bar, with the tables between them and the door.
  inn: {
    name: "The Inn",
    description: "A warm room with a fire, a long bar and a game always set up.",
    size: [19, 13],
    walls: "wall.lpc.oak-beam",
    shape: [
      { x: 1, y: BACK, w: 7, h: 3 },
      { x: 11, y: BACK, w: 7, h: 3 },
      { x: 1, y: FORWARD, w: 17, h: 6 },
    ],
    rugs: [{ color: 1, x: 2, y: 4, w: 5, h: 3 }],
    tables: [
      { x: 12, y: 5, w: 6, h: 2 },
      { x: 2, y: 9, w: 4, h: 2 },
    ],
    pieces: [
      // The fire.
      ["WINDOW_CURTAIN_A", 1, BACK - 2],
      ["HEARTH_FIXTURE_S", 4, BACK - 2],
      ["HEARTH_FIXTURE_S", 4, BACK - 1],
      ["BRICK_HEARTH_BACK", 3, BACK],
      ["BRICK_HEARTH_BURNING_A", 4, BACK],
      ["BRICK_HEARTH_BACK", 5, BACK],
      ["STACKED_FIREWOOD_B", 6, BACK],
      ["ARMCHAIR_GREEN_E", 2, 5],
      ["ARMCHAIR_BROWN_W", 6, 5],
      ["SOFA_BROWN_N", 3, 7],
      ["GRANDFATHER_CLOCK", 9, FORWARD],
      // The bar: what is poured and cooked behind it, and seats before it.
      ["HOME_FURNISHING_BOOKCASE1", 11, BACK],
      ["HOUSEHOLD_OBJECT_BARRELSTACK", 13, BACK],
      ["HANGING_PANS", 15, BACK - 2],
      ["WOOD_STOVE", 15, BACK],
      ["WOODEN_COUNTER", 16, BACK],
      ["WOODEN_SINK", 17, BACK],
      ["BRASS_SCONCE_LIT", 13, BACK - 2],
      ["BAR_STOOL_BROWN", 12, 7],
      ["BAR_STOOL_BROWN", 13, 7],
      ["BAR_STOOL_BROWN", 15, 7],
      // Supper for whoever comes.
      ["STOOL_DARK_BROWN", 6, 9],
      ["STOOL_DARK_BROWN", 6, 10],
      ["PLANK_CHAIR_N", 3, 11],
      ["PLANK_CHAIR_N", 4, 11],
      // The game.
      ["CARD_TABLE_DARK", 13, 10],
      ["PLANK_CHAIR_S", 13, 9],
      ["PLANK_CHAIR_S", 14, 9],
      ["PLANK_CHAIR_N", 13, 11],
      ["PLANK_CHAIR_N", 14, 11],
      ["CANDLE_STAND_LIT_A", 16, 10],
      ["POTTED_TREE_PLANT", 17, 11],
    ],
    wares: [
      ["BREAD_BASKET", 13, 5],
      ["MUG_BLUE", 14, 5],
      ["HOUSEHOLD_OBJECT_PLATESTACK", 16, 5],
      ["TABLE_CANDLE_LIT_A", 2, 9],
      ["ROAST_CHICKEN", 3, 9],
      ["BREAD_LOAF_CUT", 4, 9],
    ],
    areas: [
      { name: "game-table", x: 12, y: 9, w: 4, h: 3 },
      { name: "hearth", x: 3, y: 3, w: 3, h: 2, sound: "sound-fire" },
    ],
  },
  // Stone where people wait, boards where the clerk works, and a wall of boxes.
  "post-office": {
    name: "The Post Office",
    description: "Letters go out from here, and everybody has a box for theirs.",
    size: [11, 12],
    walls: "wall.lpc.panel-white",
    floor: "Square_Brick_Grey",
    shape: [
      { x: 1, y: BACK, w: 5, h: 3, floor: "Boards" },
      { x: 1, y: FORWARD, w: 9, h: 5 },
    ],
    tables: [{ x: 1, y: 5, w: 4, h: 2 }],
    pieces: [
      ["WINDOW_CURTAIN_A", 1, BACK - 2],
      ["WOOD_CABINET_DRAWERS", 1, BACK],
      ["WOOD_CABINET_DRAWERS", 2, BACK],
      ["BRASS_SCONCE_LIT", 3, BACK - 2],
      ["SACK_OAK_A", 4, BACK],
      ["CRATE_DARKOAK_B", 5, BACK],
      ["MAILBOX_BANK", 6, FORWARD - 1],
      ["MAILBOX_BANK", 7, FORWARD - 1],
      ["MAILBOX_BANK", 8, FORWARD - 1],
      ["MAILBOX_BANK", 9, FORWARD - 1],
      ["BRASS_SCONCE_LIT", 8, FORWARD - 2],
      // Where people write.
      ["CARD_TABLE_CREAM", 7, 8],
      ["STOOL_DARK_BROWN", 7, 9],
      ["SACK_OAK_WIDE_A", 1, 10],
      ["POTTED_TREE_PLANT", 9, 10],
    ],
    wares: [
      ["TAN_GREY_PAPERS", 2, 5],
      ["TABLE_CANDLE_LIT_A", 4, 5],
      ["TAN_GREY_PAPERS", 8, 7],
    ],
    // Before the counter and the boxes, clear of the way in: a zone somebody arrives in is not
    // offered.
    areas: [{ name: "post-office", x: 1, y: 6, w: 9, h: 2 }],
  },
  shop: {
    name: "The Empty Shop",
    description: "Shelves, a counter and no shopkeeper yet. A player can claim it to trade from.",
    size: [11, 10],
    walls: "wall.lpc.simple-moulding",
    floor: "Square_Brick_Smoke",
    plot: "shop",
    tables: [{ x: 3, y: 5, w: 5, h: 2 }],
    pieces: [
      ["HOME_FURNISHING_BOOKCASE2", 1, BACK],
      ["BRASS_SCONCE_LIT", 4, BACK - 2],
      ["WINDOW_CURTAIN_A", 6, BACK - 2],
      ["WOOD_EMPTY_BOOKCASE", 8, BACK],
      ["WOOD_EMPTY_BOOKCASE", 9, BACK],
      ["CRATE_DARKOAK_B", 1, 7],
      ["BARREL_DARKOAK_C", 1, 8],
    ],
    areas: [{ name: "shop-floor", x: 1, y: 1, w: 9, h: 8, claim: true }],
  },
  // The bed in a corner of its own, the stove by the table.
  cottage: {
    name: "The Red Cottage",
    description: "A furnished home: a bed, a stove and a table for two.",
    size: [11, 11],
    walls: "wall.lpc.cabin",
    shape: [
      { x: 1, y: BACK, w: 4, h: 3 },
      { x: 1, y: FORWARD, w: 9, h: 4 },
    ],
    rugs: [{ color: 24, x: 1, y: 7, w: 2, h: 2 }],
    tables: [{ x: 7, y: 8, w: 2, h: 2 }],
    pieces: [
      ["WINDOW_CURTAIN_A", 3, BACK - 2],
      ["BED_DOUBLE_GREEN_S", 1, 5],
      ["END_TABLE_DARK_BROWN", 3, BACK],
      ["WOOD_STANDING_WARDROBE", 4, BACK],
      ["ARMCHAIR_GREEN_E", 1, 8],
      ["BASKET_LAUNDRY", 1, 9],
      ["HANGING_PANS", 6, FORWARD - 2],
      ["WOOD_STOVE", 6, FORWARD],
      ["WOODEN_COUNTER", 7, FORWARD],
      ["WOODEN_SINK", 8, FORWARD],
      ["HOME_FURNISHING_SHELVES", 9, FORWARD],
      ["BRASS_SCONCE_LIT", 8, FORWARD - 2],
      ["PLANK_CHAIR_E", 6, 9],
      ["PLANK_CHAIR_W", 9, 9],
    ],
    wares: [
      ["PIE", 7, 8],
      ["TABLE_CANDLE_LIT_A", 8, 8],
    ],
  },
  "green-house": {
    name: "The Green House",
    description: "An empty home. A player can claim it and furnish it.",
    size: [9, 8],
    walls: "wall.lpc.panel-white",
    plot: "home",
    pieces: [
      ["WINDOW_CURTAIN_A", 2, BACK - 2],
      ["BRASS_SCONCE_LIT", 4, BACK - 2],
      ["WINDOW_CURTAIN_A", 6, BACK - 2],
    ],
    areas: [{ name: "green-house-home", x: 1, y: 3, w: 7, h: 4, claim: true }],
  },
  "brown-house": {
    name: "The Brown House",
    description: "An empty home. A player can claim it and furnish it.",
    size: [9, 8],
    walls: "wall.lpc.pine-beam",
    floor: "Brick_Smoke",
    plot: "home",
    pieces: [
      ["WINDOW_CURTAIN_A", 1, BACK - 2],
      ["BRASS_SCONCE_LIT", 3, BACK - 2],
      ["WINDOW_CURTAIN_A", 5, BACK - 2],
    ],
    areas: [{ name: "brown-house-home", x: 1, y: 3, w: 7, h: 4, claim: true }],
  },
};

function roomPlan(key: RoomKey): RoomPlan {
  const { name, description, size, walls, floor = "Boards", shape, plot, ...inside } = INSIDES[key];
  const [width, height] = size;
  let room = blankRoom({ key, name, width, height, walls, floor, doorWidth: 1 });
  if (shape) {
    room = layFloor(room, { x: 0, y: 0, w: width, h: height }, false);
    for (const { floor: own, ...part } of shape) room = layFloor(room, part, true, own);
  }
  return {
    ...room,
    description,
    ...(plot ? { plot } : {}),
    rugs: inside.rugs ?? [],
    tables: inside.tables ?? [],
    pieces: [
      ...stamps(inside.pieces),
      ...stamps(inside.wares ?? []).map((ware) => ({ ...ware, on: true })),
    ],
    areas: inside.areas ?? [],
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
    fences: FENCES,
    // Nobody walks where a roof would hide them.
    closed: Object.values(HOUSES).map((house) => {
      const box = buildingBox(house);
      return { ...box, h: box.h - 4 };
    }),
    // The jetty.
    decks: [{ x: 38, y: 28, w: 5, h: 2 }],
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
    plan = plantTrees(plan, { from, to, size }, { wood: "evergreens", apart: 1.6, seed });
  });
  // A crown that hides part of a road or the pond comes out again.
  const names = groundNames(plan.ground);
  const hidesGround = (piece: PlanPiece) => {
    const { x, y, w, h } = pieceBox(piece);
    return names.some((row, cy) =>
      row.some((name, cx) => name !== "Grass" && cx > x && cx < x + w && cy > y && cy < y + h),
    );
  };
  const conifer = (piece: PlanPiece) => piece.prefab.startsWith("CONIFER_");
  const wood = plan.pieces.filter((piece) => conifer(piece) && !hidesGround(piece));
  const grown = wood.filter((tree) => pieceBox(tree).h >= 3);
  // Young trees stand by grown ones. Alone they are dots on the grass.
  const alone = (tree: PlanPiece) =>
    grown.every((old) => Math.hypot(old.x - tree.x, old.y - tree.y) > 4);
  return {
    ...plan,
    pieces: [
      ...plan.pieces.filter((piece) => !conifer(piece)),
      ...wood.filter((tree) => !alone(tree)),
    ],
  };
}
