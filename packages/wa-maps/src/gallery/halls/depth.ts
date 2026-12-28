import {
  LPCR_BUILDING_KIT,
  LPCR_ROOF,
  LPCR_WALL,
  PACK_LPCR_TERRAIN,
} from "../../../packs/lpc-revised.ts";
import { PROPS } from "../../../packs/prop-prefabs.ts";
import { defineCases } from "../case.ts";
import { bandIndex } from "../util.ts";

/**
 * HALL 7 — depth & occlusion. Migrated from the retired
 * scenarios.test.ts: the placement gate's within-band row sort, cross-band
 * occlusion cycles, identical-depth overlaps, and footprint/feature
 * conflicts — each now a first-class gallery case.
 */
const FENCE = PACK_LPCR_TERRAIN.pack.name;
const fenceRun = (
  o: { x: number; y: number },
  x0: number,
  x1: number,
  y: number,
) =>
  Array.from({ length: x1 - x0 + 1 }, (_, i) => ({
    x: o.x + x0 + i,
    y: o.y + y,
  }));

defineCases(
  {
    id: "depth/within-band",
    hall: "depth",
    title: "prop behind prop",
    proves:
      "southern object row-sorts OVER the northern one, ignoring stamp order",
    kind: "render",
    build: (r, o) => {
      r.stampPrefab(PROPS.BARREL_STACK_HOOPED!, o.x + 3, o.y + 6); // north, first
      r.stampPrefab(PROPS.CRATE_DARKOAK_H!, o.x + 3, o.y + 8); // south, covers it
    },
    assert: (tmj, o) => {
      const n = bandIndex(tmj, `props@${o.y + 6}`);
      const s = bandIndex(tmj, `props@${o.y + 8}`);
      if (!(n >= 0 && s > n))
        throw new Error(`within-band sort wrong: north ${n} south ${s}`);
    },
  },
  {
    id: "depth/occlusion-cycle",
    hall: "depth",
    title: "canopy over forced-flat vehicle",
    proves:
      "forcing a tall vehicle entirely below recreates an undrawable canopy cycle → THROWS",
    kind: "reject",
    rejects: /occlusion/i,
    build: (r, o) => {
      r.stampPrefab(PROPS.TREE_BARE_TWIN_A!, o.x + 4, o.y + 6);
      r.stampPrefab(
        {
          ...PROPS.CAR_HATCH_RED_SIDE_E!,
          class: "prop",
          footprintRows: 1,
          overheadRows: 0,
        },
        o.x + 2,
        o.y + 7,
      );
    },
  },
  {
    id: "depth/identical-overlap",
    hall: "depth",
    title: "car overlapping a facade",
    proves:
      "two solid extents at the same band+row is ambiguous depth → THROWS",
    kind: "reject",
    rejects: /identical-depth|conflict/i,
    build: (r, o) => {
      r.stampWangBuilding(LPCR_BUILDING_KIT, o.x + 7, o.y + 7, 5, {
        facadeRows: 3,
        roofRows: 3,
        wallColor: LPCR_WALL["Red Brick w/Shadow"]!,
        roofColor: LPCR_ROOF["Gray Flat Roof"]!,
      });
      r.stampPrefab(PROPS.CAR_LIMO_SIDE_E!, o.x, o.y + 7);
    },
  },
  {
    id: "depth/footprint-on-feature",
    hall: "depth",
    title: "prop on the fence line",
    proves: "a colliding footprint on a fence cell → THROWS",
    kind: "reject",
    rejects: /conflict|feature/i,
    build: (r, o) => {
      r.paintEdgeFeature(FENCE, "Fences", fenceRun(o, 2, 9, 7), {
        color: 1,
        fallbacks: { 14: 6 },
      });
      r.stampPrefab(PROPS.BARREL_STACK_HOOPED!, o.x + 4, o.y + 7);
    },
  },
  {
    id: "depth/reverse-check",
    hall: "depth",
    title: "fence painted over a prop",
    proves:
      "painting a fence onto an existing footprint → THROWS (stamp-order hole closed)",
    kind: "reject",
    rejects: /conflict|feature/i,
    build: (r, o) => {
      r.stampPrefab(PROPS.BARREL_STACK_HOOPED!, o.x + 4, o.y + 7);
      r.paintEdgeFeature(FENCE, "Fences", fenceRun(o, 2, 9, 7), {
        color: 1,
        fallbacks: { 14: 6 },
      });
    },
  },
  {
    id: "depth/tree-behind-fence",
    hall: "depth",
    title: "tree behind a fence",
    proves: "a tree whose canopy clears the fence to its south is drawable",
    kind: "render",
    build: (r, o) => {
      r.paintEdgeFeature(FENCE, "Fences", fenceRun(o, 2, 9, 9), {
        color: 1,
        fallbacks: { 14: 6 },
      });
      r.stampPrefab(PROPS.TREE_BARE_TWIN_A!, o.x + 4, o.y + 4); // canopy clears
    },
    assert: (tmj, o) => {
      if (bandIndex(tmj, `above-flora@${o.y + 4}`) < 0)
        throw new Error("tree canopy not in the above group");
    },
  },
  {
    id: "depth/wall-course",
    hall: "depth",
    title: "wall course in front",
    proves: "a stone course (structures@row) occludes the building north of it",
    kind: "render",
    build: (r, o) => {
      r.stampWangBuilding(LPCR_BUILDING_KIT, o.x + 2, o.y + 7, 6, {
        facadeRows: 3,
        roofRows: 3,
        wallColor: LPCR_WALL["Red Brick w/Shadow"]!,
        roofColor: LPCR_ROOF["Gray Flat Roof"]!,
        door: { prefab: PROPS.DOOR_PANEL_BROWN!, col: 2 },
      });
      const course = Array.from({ length: r.height + 1 }, () =>
        new Array<number>(r.width + 1).fill(0),
      );
      for (let vx = o.x + 2; vx <= o.x + 8; vx++) course[o.y + 9]![vx] = 2;
      // wallCourse routes each cell to structures@<cellRow> (here @o.y+9),
      // so the handle's own @row is irrelevant — pass plain structures.
      r.paintCornerTerrain(
        r.layer("structures"),
        PACK_LPCR_TERRAIN.pack.name,
        "Walls",
        course,
        { rect: { x: o.x + 1, y: o.y + 7, w: 8, h: 3 }, wallCourse: true },
      );
    },
    assert: (tmj, o) => {
      const wall = bandIndex(tmj, `structures@${o.y + 7}`); // facade base row
      const crs = bandIndex(tmj, `structures@${o.y + 9}`); // course row (south)
      if (!(wall >= 0 && crs > wall))
        throw new Error(
          `course must sort after the building: wall ${wall} course ${crs}`,
        );
    },
  },
);
