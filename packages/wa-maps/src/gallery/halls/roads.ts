import {
  LPC_ROAD_DARK,
  LPC_ROAD_LIGHT,
} from "../../../packs/lpc-roads.ts";
import { roadSurfaceCells } from "../../builder/stamps/roads.ts";
import { defineCases } from "../case.ts";
import {
  assertBandArt,
  bandHasArt,
  collidesAt,
  layerIndex,
} from "../util.ts";

const line = (
  from: { x: number; y: number },
  to: { x: number; y: number },
): { x: number; y: number }[] => {
  const cells = [];
  const dx = Math.sign(to.x - from.x);
  const dy = Math.sign(to.y - from.y);
  if (dx !== 0 && dy !== 0) throw new Error("road gallery lines must be orthogonal");
  for (
    let x = from.x, y = from.y;
    x !== to.x + dx || y !== to.y + dy;
    x += dx, y += dy
  )
    cells.push({ x, y });
  return cells;
};

const ROAD_BAY = { w: 20, h: 17 } as const;

const assertWalkable = (
  tmj: import("../../tmj.ts").TmjMap,
  cells: readonly (readonly [number, number])[],
) => {
  for (const [x, y] of cells)
    if (collidesAt(tmj, x, y))
      throw new Error(`road/paving unexpectedly collides at (${x},${y})`);
};

defineCases(
  {
    id: "roads/straight",
    hall: "roads",
    title: "default dashed local road",
    proves: "the default dashed local street leaves at least two walkable tiles per lane",
    kind: "render",
    size: ROAD_BAY,
    build: (r, o) =>
      r.paintRoadNetwork(
        LPC_ROAD_DARK,
        line({ x: o.x + 4, y: o.y + 8 }, { x: o.x + 15, y: o.y + 8 }),
        { width: 5 },
      ),
    assert: (tmj, o) => {
      assertBandArt(tmj, [
        ["paths", o.x + 9, o.y + 8],
        ["sidewalks", o.x + 9, o.y + 5],
        ["decals", o.x + 9, o.y + 8],
      ]);
      if (
        !(
          layerIndex(tmj, "paths") < layerIndex(tmj, "sidewalks") &&
          layerIndex(tmj, "sidewalks") < layerIndex(tmj, "decals")
        )
      )
        throw new Error("road layers are not paths -> sidewalks -> decals");
      assertWalkable(tmj, [
        [o.x + 9, o.y + 6],
        [o.x + 9, o.y + 10],
      ]);
    },
  },
  {
    id: "roads/arterial-dashed",
    hall: "roads",
    title: "wide dashed arterial",
    proves: "a larger street leaves three tiles per lane and alternates a dashed center divider",
    kind: "render",
    size: ROAD_BAY,
    build: (r, o) =>
      r.paintRoadNetwork(
        LPC_ROAD_DARK,
        line({ x: o.x + 5, y: o.y + 8 }, { x: o.x + 14, y: o.y + 8 }),
        { width: 7, markingStyle: "dashed" },
      ),
    assert: (tmj, o) => {
      assertBandArt(tmj, [
        ["paths", o.x + 9, o.y + 5],
        ["sidewalks", o.x + 9, o.y + 4],
        ["decals", o.x + 5, o.y + 8],
      ]);
      assertWalkable(tmj, [
        [o.x + 9, o.y + 5],
        [o.x + 9, o.y + 11],
      ]);
    },
  },
  {
    id: "roads/bend",
    hall: "roads",
    title: "light-asphalt bend",
    proves: "a dashed divider follows both straight runs but clears the bend itself",
    kind: "render",
    size: ROAD_BAY,
    build: (r, o) =>
      r.paintRoadNetwork(
        LPC_ROAD_LIGHT,
        [
          ...line({ x: o.x + 5, y: o.y + 4 }, { x: o.x + 14, y: o.y + 4 }),
          ...line({ x: o.x + 14, y: o.y + 4 }, { x: o.x + 14, y: o.y + 12 }),
        ],
        { width: 5 },
      ),
    assert: (tmj, o) => {
      assertBandArt(tmj, [
        ["paths", o.x + 14, o.y + 4],
        ["sidewalks", o.x + 17, o.y + 8],
        ["decals", o.x + 10, o.y + 4],
      ]);
      if (bandHasArt(tmj, "decals", o.x + 14, o.y + 4))
        throw new Error("dashed road marking unexpectedly crosses the bend");
      assertWalkable(tmj, [[o.x + 14, o.y + 4]]);
    },
  },
  {
    id: "roads/t-junction",
    hall: "roads",
    title: "T junction",
    proves: "three connected arms leave the intersection clear while dashes stop on approach",
    kind: "render",
    size: ROAD_BAY,
    build: (r, o) =>
      r.paintRoadNetwork(
        LPC_ROAD_DARK,
        [
          ...line({ x: o.x + 9, y: o.y + 4 }, { x: o.x + 9, y: o.y + 12 }),
          ...line({ x: o.x + 9, y: o.y + 8 }, { x: o.x + 15, y: o.y + 8 }),
        ],
        { width: 5 },
      ),
    assert: (tmj, o) => {
      assertBandArt(tmj, [
        ["paths", o.x + 9, o.y + 8],
        ["sidewalks", o.x + 6, o.y + 8],
        ["decals", o.x + 9, o.y + 6],
      ]);
      if (bandHasArt(tmj, "decals", o.x + 9, o.y + 8))
        throw new Error("road marking unexpectedly crosses the T intersection");
      assertWalkable(tmj, [[o.x + 9, o.y + 8]]);
    },
  },
  {
    id: "roads/cross",
    hall: "roads",
    title: "four-way junction",
    proves: "four connected arms keep the intersection clear and preserve the curb boundary",
    kind: "render",
    size: ROAD_BAY,
    build: (r, o) =>
      r.paintRoadNetwork(
        LPC_ROAD_DARK,
        [
          ...line({ x: o.x + 4, y: o.y + 8 }, { x: o.x + 15, y: o.y + 8 }),
          ...line({ x: o.x + 9, y: o.y + 4 }, { x: o.x + 9, y: o.y + 12 }),
        ],
        { width: 5 },
      ),
    assert: (tmj, o) => {
      assertBandArt(tmj, [
        ["paths", o.x + 9, o.y + 8],
        ["sidewalks", o.x + 6, o.y + 5],
        ["decals", o.x + 6, o.y + 8],
      ]);
      if (bandHasArt(tmj, "decals", o.x + 9, o.y + 8))
        throw new Error("road marking unexpectedly crosses the four-way intersection");
      assertWalkable(tmj, [[o.x + 9, o.y + 8]]);
    },
  },
  {
    id: "roads/paved-plaza",
    hall: "roads",
    title: "paved plaza",
    proves: "the sidewalk corner grammar also forms a standalone walkable paved area",
    kind: "render",
    size: ROAD_BAY,
    build: (r, o) =>
      r.paintPavedArea(
        LPC_ROAD_DARK.sidewalk!,
        roadSurfaceCells([{ x: o.x + 9, y: o.y + 8 }], 7),
      ),
    assert: (tmj, o) => {
      assertBandArt(tmj, [["sidewalks", o.x + 9, o.y + 8]]);
      if (layerIndex(tmj, "paths") !== -1)
        throw new Error("standalone plaza unexpectedly painted asphalt");
      assertWalkable(tmj, [[o.x + 9, o.y + 8]]);
    },
  },
);
