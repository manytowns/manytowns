/**
 * A small street to begin a map from: a road, three houses, one with a room in it, and trees round
 * them. Like the starter town it belongs to no setting. Unlike it, this is nobody's town yet: it is
 * made for each new map, under the name staff give it.
 */
import type { BuildingRecord } from "@manytowns/wa-maps/packs/building-bands.ts";
import {
  blankPlan,
  brushCorners,
  layOverlay,
  paintGround,
  plantTrees,
} from "@manytowns/wa-maps/src/plan/edit.ts";
import { addRoom, blankRoom, freeDoor } from "@manytowns/wa-maps/src/plan/edit-room.ts";
import type { MapPlan, PlanPoint } from "@manytowns/wa-maps/src/plan/map-plan.ts";

const WIDTH = 40;
const HEIGHT = 28;
const ROAD = 18;

const COTTAGE = {
  kind: "timber",
  x: 6,
  y: 14,
  width: 6,
  depth: 1,
  roofRecipe: "steep-gable",
  roofFamily: "tile-rust",
  floors: [{ family: "boards-rust" }],
  door: { prefab: "DOOR_RUSTIC_RED", col: 2 },
  windows: { prefab: "WINDOW_LIT_C" },
} as const satisfies BuildingRecord;

const HOUSES = [
  COTTAGE,
  {
    kind: "banded",
    x: 17,
    y: 14,
    width: 5,
    depth: 1,
    roofRecipe: "pyramid-hip",
    roofFamily: "brown-shingle",
    floors: [{ family: "brick-rose" }],
    storefront: "storefront-tan",
    door: { prefab: "DOOR_TOWN_ORANGE", col: 2 },
    windows: { prefab: "WINDOW_ARCHED_NAVY_LIT" },
  },
  {
    kind: "timber",
    x: 27,
    y: 14,
    width: 6,
    depth: 1,
    roofRecipe: "steep-gable",
    roofFamily: "tile-moss",
    floors: [{ family: "boards-green" }],
    door: { prefab: "DOOR_RUSTIC_GREEN", col: 2 },
    windows: { prefab: "WINDOW_LIT_A" },
  },
] as const satisfies readonly BuildingRecord[];

const PIECES = [
  ["IRON_STREET_LAMP_LIT", 14, 16],
  ["IRON_STREET_LAMP_LIT", 24, 16],
  ["WOOD_BENCH", 26, 16],
  ["BARREL_DARKOAK_B", 13, 14],
  ["FLOWERING_PLANT_A", 6, 15],
  ["FLOWERING_PLANT_C", 32, 15],
] as const;

const WOODS: readonly [from: PlanPoint, to: PlanPoint, size: number][] = [
  [{ x: 2, y: 4 }, { x: 38, y: 4 }, 7],
  [{ x: 2, y: 25 }, { x: 38, y: 25 }, 5],
  [{ x: 37, y: 5 }, { x: 37, y: 12 }, 4],
];

/** The street under this name. The road leads out to `road`, when there is a town to lead to. */
export function starterStreetPlan(name: string, road?: string): MapPlan {
  let plan = blankPlan(name, WIDTH, HEIGHT);
  const dirt = [
    ...brushCorners({ x: 0, y: ROAD }, { x: 34, y: ROAD }, 3),
    ...HOUSES.flatMap((house) => {
      const x = house.x + house.door.col + 0.5;
      return brushCorners({ x, y: house.y + 1.5 }, { x, y: ROAD - 1 }, 2);
    }),
  ];
  const footings = HOUSES.flatMap(({ x, y, width }) =>
    [y - 1, y, y + 1].flatMap((cy) =>
      Array.from({ length: width + 1 }, (_, i) => ({ x: x + i, y: cy })),
    ),
  );
  plan = {
    ...layOverlay(paintGround(plan, dirt, "Dirt"), "paving", footings, "Cobble_1_Grey"),
    buildings: [...HOUSES],
    pieces: PIECES.map(([prefab, x, y]) => ({ prefab, x, y })),
    spawn: [17, 18, 19].map((x) => ({ x, y: ROAD })),
  };
  const room = blankRoom({
    key: "cottage",
    name: "The Cottage",
    width: 11,
    height: 10,
    walls: "wall.lpc.cabin",
    floor: "Boards",
    doorWidth: 1,
  });
  plan = withWayOut(addRoom(plan, room, freeDoor(plan, COTTAGE)), road, {
    x: 1,
    y: ROAD - 1,
    w: 1,
    h: 2,
  });
  WOODS.forEach(([from, to, size], seed) => {
    plan = plantTrees(plan, { from, to, size }, { wood: "evergreens", apart: 2.1, seed });
  });
  return plan;
}

/** The map with a first way out, to `road`, when there is a town to lead to. */
export function withWayOut(
  plan: MapPlan,
  road: string | undefined,
  at = { x: Math.floor(plan.width / 2) - 1, y: plan.height - 2, w: 3, h: 1 },
): MapPlan {
  if (!road) return plan;
  return { ...plan, areas: [...plan.areas, { name: "way-out", ...at, exit: { url: road } }] };
}
