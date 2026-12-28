import { LPCU_PROP_PREFABS } from "../../../packs/lpc-imported.ts";
import {
  LPCR_BUILDING_KIT,
  LPCR_ROOF,
  LPCR_TERRAIN_COLOR,
  LPCR_WALL,
  PACK_LPCR_TERRAIN,
} from "../../../packs/lpc-revised.ts";
import { PROPS } from "../../../packs/prop-prefabs.ts";
import type { TmjMap, TmjTileLayer } from "../../tmj.ts";
import { defineCases } from "../case.ts";
import { bandHasArt, bandIndex, flatLayers } from "../util.ts";

/**
 * HALL 5 — props & prefabs (stampPrefab class routing). Each class routes
 * to its taxonomy layers and splits (or not) into the above band; footprint
 * collision is footprint-only (never the whole extent).
 */
function collidesAt(tmj: TmjMap, x: number, y: number): boolean {
  const w = tmj.width;
  const coll = flatLayers(tmj).find((l: TmjTileLayer) => l.name === "collisions");
  return !!coll && (coll.data[y * w + x] ?? 0) !== 0;
}

const C = LPCR_TERRAIN_COLOR;
const LPC = PACK_LPCR_TERRAIN.pack.name;

defineCases(
  {
    id: "props/flora-canopy",
    hall: "props",
    title: "canopy walk-behind",
    proves: "a wide canopy over a narrow trunk: canopy above-flora, trunk collides",
    kind: "render",
    build: (r, o) => r.stampPrefab(PROPS.TREE_BARE_GHOST!, o.x + 4, o.y + 8),
    assert: (tmj, o) => {
      if (bandIndex(tmj, `above-flora@${o.y + 8}`) < 0)
        throw new Error("canopy not in the above group");
      // footprint is inset (cols 0-3 of a 5-wide trunk) — the east columns of
      // the extent must be walkable (canopy overhangs, no collision there)
      if (collidesAt(tmj, o.x + 4 + 4, o.y + 8))
        throw new Error("canopy east column wrongly collides");
      if (!collidesAt(tmj, o.x + 4 + 1, o.y + 8)) throw new Error("trunk should collide");
    },
  },
  {
    id: "props/overhead-split",
    hall: "props",
    title: "overhead split",
    proves: "a tall prop splits: overhead rows above the avatar, base below",
    kind: "render",
    build: (r, o) => r.stampPrefab(PROPS.TREE_BARE_SCRAG!, o.x + 4, o.y + 8),
    assert: (tmj, o) => {
      if (bandIndex(tmj, `above-flora@${o.y + 8}`) < 0)
        throw new Error("overhead rows not in the above group");
      if (!bandHasArt(tmj, "flora", o.x + 5, o.y + 8)) throw new Error("base rows not on flora");
    },
  },
  {
    id: "props/vehicle-depth",
    hall: "props",
    title: "vehicle footprint + occlusion",
    proves: "a vehicle collides its two body rows and its upper row occludes an avatar behind it",
    kind: "render",
    build: (r, o) => r.stampPrefab(PROPS.CAR_SEDAN_MAROON_SIDE_E!, o.x + 3, o.y + 7),
    assert: (tmj, o) => {
      if (bandIndex(tmj, `above-props@${o.y + 7}`) < 0)
        throw new Error("vehicle upper row must occlude behind the avatar");
      if (!collidesAt(tmj, o.x + 5, o.y + 7)) throw new Error("vehicle base row should collide");
      if (!collidesAt(tmj, o.x + 5, o.y + 6)) throw new Error("vehicle body row should collide");
      if (collidesAt(tmj, o.x + 5, o.y + 5))
        throw new Error("vehicle overhead row should remain walkable");
    },
  },
  {
    id: "props/wall-mount",
    hall: "props",
    title: "wall-mounted facade set",
    proves:
      "multiple window variants mount on a real facade without splitting or clearing host collision",
    kind: "render",
    build: (r, o) =>
      r.stampWangBuilding(LPCR_BUILDING_KIT, o.x + 1, o.y + 9, 10, {
        facadeRows: 3,
        roofRows: 0,
        wallColor: LPCR_WALL["Brown Brick w/Shadow"]!,
        roofColor: LPCR_ROOF["Brown Flat Roof"]!,
        windows: [
          { prefab: PROPS.WINDOW_CURTAIN_A!, col: 2, rowsUp: 1 },
          { prefab: PROPS.WINDOW_LIT_A!, col: 5, rowsUp: 1 },
          { prefab: PROPS.WINDOW_DARKOAK_A!, col: 7, rowsUp: 1 },
        ],
      }),
    assert: (tmj, o) => {
      for (const x of [o.x + 3, o.x + 6, o.x + 8]) {
        if (!bandHasArt(tmj, "props", x, o.y + 8))
          throw new Error(`window at ${x} did not mount on props`);
        if (!collidesAt(tmj, x, o.y + 9))
          throw new Error(`window at ${x} cleared its host wall collision`);
      }
      if (bandIndex(tmj, `above-props@${o.y + 9}`) >= 0)
        throw new Error("wall-mount must not split above");
    },
  },
  {
    id: "props/prop-collides",
    hall: "props",
    title: "prop footprint collides",
    proves: "a plain prop collides its footprint and stamps on props",
    kind: "render",
    build: (r, o) => {
      r.stampPrefab(PROPS.BARREL_DARKOAK_A!, o.x + 3, o.y + 7);
      r.stampPrefab(PROPS.CRATE_DARKOAK_H!, o.x + 7, o.y + 8);
    },
    assert: (tmj, o) => {
      if (!collidesAt(tmj, o.x + 3, o.y + 7)) throw new Error("barrel footprint should collide");
    },
  },
  {
    id: "props/desert-scatter",
    hall: "props",
    title: "desert scatter (beach-desert)",
    proves:
      "walkable crater terrain composes with a clean split tree, bones, skull, and cactus using semantic collision",
    kind: "render",
    build: (r, o) => {
      r.stampPrefab(PROPS.SAND_CRATER!, o.x + 2, o.y + 4);
      r.stampPrefab(PROPS.TREE_BARE_SCRAG!, o.x + 2, o.y + 10);
      r.stampPrefab(PROPS.BONE_RIBCAGE!, o.x + 6, o.y + 10);
      r.stampPrefab(PROPS.SKULL_RAM!, o.x + 8, o.y + 7);
      r.stampPrefab(PROPS.CACTUS_SAGUARO!, o.x + 10, o.y + 10);
    },
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "props", o.x + 6, o.y + 10))
        throw new Error("desert scatter painted no prop art");
      if (collidesAt(tmj, o.x + 3, o.y + 4)) throw new Error("sand crater must remain walkable");
      if (!bandHasArt(tmj, "flora", o.x + 3, o.y + 10))
        throw new Error("desert tree painted no clean trunk");
      if (!collidesAt(tmj, o.x + 3, o.y + 10))
        throw new Error("desert tree trunk should collide");
    },
  },
  {
    id: "props/rock-solid",
    hall: "props",
    title: "solid rock vs a signpost",
    proves:
      "the solid policy: a rock collides its WHOLE silhouette (footprintRows = height), so its top rows collide too — unlike a tree's single-row trunk; a thin signpost stays a 1-row footprint",
    kind: "render",
    build: (r, o) => {
      r.stampPrefab(PROPS.ROCK_R00C08!, o.x + 3, o.y + 9); // 4x3 rock pile
      r.stampPrefab(PROPS.SIGNPOST_A!, o.x + 9, o.y + 8);
    },
    assert: (tmj, o) => {
      // solid: base AND top row of the 3-tall rock both collide
      if (!collidesAt(tmj, o.x + 4, o.y + 9)) throw new Error("rock base should collide");
      if (!collidesAt(tmj, o.x + 4, o.y + 7))
        throw new Error("rock not solid: its top row must collide (footprintRows=h)");
    },
  },
  {
    id: "props/campfire-decor",
    hall: "props",
    title: "occupied campsite",
    proves:
      "a terrain patch hosts a fire with north/south chairs facing inward and practical camp clutter",
    kind: "render",
    build: (r, o) => {
      const patch = Array.from({ length: r.height + 1 }, () =>
        new Array<number>(r.width + 1).fill(0),
      );
      for (let vy = o.y + 4; vy <= o.y + 9; vy++)
        for (let vx = o.x + 3; vx <= o.x + 9; vx++) patch[vy]![vx] = C["Grass"]!;
      r.paintCornerTerrain(r.layer("paths"), LPC, "Summer Terrain", patch, {
        rect: { x: o.x + 2, y: o.y + 3, w: 9, h: 8 },
      });
      r.stampPrefab(LPCU_PROP_PREFABS.CAMPFIRE_LIT!, o.x + 6, o.y + 7);
      r.stampPrefab(LPCU_PROP_PREFABS.CHAIR_S!, o.x + 6, o.y + 5);
      r.stampPrefab(LPCU_PROP_PREFABS.CHAIR_N!, o.x + 6, o.y + 9);
      r.stampPrefab(PROPS.KETTLE_CAMP!, o.x + 7, o.y + 7);
      r.stampPrefab(PROPS.BASKET_DARKOAK_A!, o.x + 4, o.y + 7);
      r.stampPrefab(LPCU_PROP_PREFABS.CRATE_SMALL!, o.x + 9, o.y + 8);
      r.stampPrefab(PROPS.SACK_DARKOAK_A!, o.x + 3, o.y + 8);
    },
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "paths", o.x + 6, o.y + 7))
        throw new Error("campsite painted no terrain patch");
      if (!bandHasArt(tmj, "props", o.x + 6, o.y + 7))
        throw new Error("campfire painted no prop art");
      if (!bandHasArt(tmj, "props", o.x + 6, o.y + 5))
        throw new Error("north chair painted no prop art");
      if (!bandHasArt(tmj, "props", o.x + 6, o.y + 9))
        throw new Error("south chair painted no prop art");
      if (!collidesAt(tmj, o.x + 6, o.y + 7)) throw new Error("campfire footprint should collide");
    },
  },
);
