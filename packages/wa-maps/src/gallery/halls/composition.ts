import { PACK_LPCT_FLOORS } from "../../../packs/lpc-imported.ts";
import {
  LPCR_BUILDING_KIT,
  LPCR_ROOF,
  LPCR_TERRAIN_COLOR,
  LPCR_WALL,
  PACK_LPCR_TERRAIN,
} from "../../../packs/lpc-revised.ts";
import { PROPS } from "../../../packs/prop-prefabs.ts";
import { VIGNETTES } from "../../composition/vignettes.ts";
import { LPCU_PROP_PREFABS } from "../../../packs/lpc-imported.ts";
import { defineCases } from "../case.ts";
import { assertBandArt, collidesAt } from "../util.ts";

/**
 * HALL 6 — composition / vignettes ("frozen verbs"). Each recipe is
 * an ANCHORED cluster: the host is stamped first, then the vignette, whose
 * anchor kind is verified at stamp time (an unanchored cluster THROWS).
 */
const C = LPCR_TERRAIN_COLOR;
const LPC = PACK_LPCR_TERRAIN.pack.name;

defineCases(
  {
    id: "composition/barrels-3p1",
    hall: "composition",
    title: "3+1 barrels at a facade",
    proves: "the 3+1 cluster anchored one tile south of a facade corner",
    kind: "render",
    build: (r, o) => {
      r.stampWangBuilding(LPCR_BUILDING_KIT, o.x + 2, o.y + 6, 5, {
        facadeRows: 3,
        roofRows: 3,
        wallColor: LPCR_WALL["Red Brick w/Shadow"]!,
        roofColor: LPCR_ROOF["Gray Flat Roof"]!,
        door: { prefab: PROPS.DOOR_PANEL_BROWN!, col: 3 },
      });
      r.stampVignette(VIGNETTES.BARRELS_3P1, o.x + 2, o.y + 7);
    },
    assert: (tmj, o) =>
      assertBandArt(tmj, [
        ["structures", o.x + 2, o.y + 4], // facade wall the cluster tucks against
        ["props", o.x + 2, o.y + 7], // the 3+1 barrel cluster
      ]),
  },
  {
    id: "composition/loading-door",
    hall: "composition",
    title: "unloading at a door",
    proves: "crates + barrel flank a doorway (door anchor, apron kept clear)",
    kind: "render",
    build: (r, o) => {
      r.stampWangBuilding(LPCR_BUILDING_KIT, o.x + 2, o.y + 5, 7, {
        facadeRows: 3,
        roofRows: 3,
        wallColor: LPCR_WALL["Brown Brick w/Shadow"]!,
        roofColor: LPCR_ROOF["Brown Flat Roof"]!,
        door: { prefab: PROPS.DOOR_RUSTIC_BLUE!, col: 3 },
      });
      r.stampVignette(VIGNETTES.LOADING_DOOR, o.x + 5, o.y + 5);
    },
    assert: (tmj, o) =>
      assertBandArt(tmj, [
        ["structures", o.x + 2, o.y + 3], // facade wall
        ["props", o.x + 3, o.y + 7], // barrel set in front of the facade
      ]),
  },
  {
    id: "composition/feature-end",
    hall: "composition",
    title: "prop plugs a fence end",
    proves: "a barrel marks a linear feature's terminal (feature-end anchor)",
    kind: "render",
    build: (r, o) => {
      r.paintEdgeFeature(
        LPC,
        "Fences",
        Array.from({ length: 6 }, (_, i) => ({ x: o.x + 2 + i, y: o.y + 5 })),
        { color: 1, fallbacks: { 14: 6 } },
      );
      r.stampVignette(VIGNETTES.PLUG_FEATURE_END, o.x + 8, o.y + 5);
    },
    assert: (tmj, o) =>
      assertBandArt(tmj, [
        ["structures", o.x + 3, o.y + 5], // the fence run on structures
        ["props", o.x + 8, o.y + 6], // barrel plugging the terminal
      ]),
  },
  {
    id: "composition/campsite-patch",
    hall: "composition",
    title: "campsite on a patch",
    proves: "a camp anchored ON a soil patch (patch anchor, never bare base)",
    kind: "render",
    build: (r, o) => {
      const g = Array.from({ length: r.height + 1 }, () =>
        new Array<number>(r.width + 1).fill(0),
      );
      for (let vy = o.y + 4; vy <= o.y + 9; vy++)
        for (let vx = o.x + 3; vx <= o.x + 9; vx++) g[vy]![vx] = C["Grass"]!;
      r.paintCornerTerrain(r.layer("paths"), LPC, "Summer Terrain", g, {
        rect: { x: o.x + 2, y: o.y + 3, w: 9, h: 7 },
      });
      r.stampVignette(VIGNETTES.CAMPSITE, o.x + 5, o.y + 6);
    },
    assert: (tmj, o) =>
      assertBandArt(tmj, [
        ["paths", o.x + 5, o.y + 6], // the soil patch...
        ["props", o.x + 5, o.y + 6], // ...with the campfire ON it (never bare base)
      ]),
  },
  {
    id: "composition/rug-lounge",
    hall: "composition",
    title: "rug-anchored lounge",
    proves: "furniture on a Rugs decal, chairs facing the round table",
    kind: "render",
    build: (r, o) => {
      const rug = Array.from({ length: r.height + 1 }, () =>
        new Array<number>(r.width + 1).fill(0),
      );
      for (let vy = o.y + 5; vy <= o.y + 8; vy++)
        for (let vx = o.x + 4; vx <= o.x + 7; vx++) rug[vy]![vx] = 1;
      r.paintCornerTerrain(
        r.layer("decals"),
        PACK_LPCT_FLOORS.pack.name,
        "Rugs",
        rug,
        {
          rect: { x: o.x + 3, y: o.y + 4, w: 6, h: 6 },
        },
      );
      r.stampVignette(VIGNETTES.RUG_LOUNGE, o.x + 4, o.y + 5);
    },
    assert: (tmj, o) =>
      assertBandArt(tmj, [
        ["decals", o.x + 5, o.y + 6], // the painted Rugs decal...
        ["props", o.x + 5, o.y + 6], // ...with the round table ON it
      ]),
  },
  {
    id: "composition/free-floating",
    hall: "composition",
    title: "unanchored cluster → reject",
    proves: "a cluster with no host within reach THROWS (A2 anchor lint)",
    kind: "reject",
    rejects: /free-floating|anchor/i,
    build: (r, o) => r.stampVignette(VIGNETTES.BARRELS_3P1, o.x + 5, o.y + 5),
  },
  {
    id: "composition/staff-overlay-host",
    hall: "composition",
    title: "staff-scriptable prop host",
    proves: "compiler stamps the prop and collision while staff own scripted areas",
    kind: "render",
    build: (r, o) => {
      r.stampPrefab(LPCU_PROP_PREFABS.TABLE_ROUND!, o.x + 5, o.y + 6);
    },
    assert: (tmj, o) => {
      assertBandArt(tmj, [["props", o.x + 5, o.y + 6]]);
      if (!collidesAt(tmj, o.x + 5, o.y + 6))
        throw new Error("interactive prop footprint should collide");
    },
  },
);
