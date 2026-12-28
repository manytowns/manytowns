import {
  PACK_LPCT_DESERT_RUINS,
  PACK_LPCT_ROOFS,
  PACK_LPCT_VICTORIAN,
  importedColors,
} from "../../../packs/lpc-imported.ts";
import {
  LPCR_BUILDING_KIT,
  LPCR_ROOF,
  LPCR_WALL,
  PACK_LPCR_BUILDINGS,
} from "../../../packs/lpc-revised.ts";
import {
  LPCR_PANELED_HOUSE_BINDING,
  PACK_LPCR_PANELED_HOUSE,
} from "../../../packs/lpcr-paneled-house.ts";
import { BRICK_FRONTS, PACK_BRICK_FRONTS } from "../../../packs/brick-fronts.ts";
import { PROPS } from "../../../packs/prop-prefabs.ts";
import type { RoomBuilder } from "../../builder.ts";
import {
  paintMaterializedStaticExteriorV1,
  planMaterializedStaticExteriorV1,
} from "../../exteriors/materialized-static-exterior.ts";
import {
  cellMaskContains,
  cellMaskFromPoints,
  projectCellMaskToRoomFrame,
  type CellMaskFrameV1,
  type TilePointV1,
} from "../../spec/cell-mask.ts";
import { PANELED_HOUSE_EXTERIOR_PREFAB_V2 } from "../../spec/paneled-house-exterior-prefab.ts";
import { defineCases } from "../case.ts";
import { bandHasArt, bandIndex, collidesAt } from "../util.ts";

/**
 * HALL 4 — buildings (stampWangBuilding). Every wall/roof family and the
 * size/overlap constraints. Bays are 12x11; buildings anchor low enough
 * that facade+roof fit (yBase >= facadeRows + roofRows).
 */
const brick = (wall: string, roof: string, door?: keyof typeof PROPS) => ({
  wallColor: LPCR_WALL[wall]!,
  roofColor: LPCR_ROOF[roof]!,
  ...(door ? { door: { prefab: PROPS[door]!, col: 2 } } : {}),
});

/** Every brick building draws from this sheet; the other halls don't need it. */
function withFronts(r: RoomBuilder): RoomBuilder {
  if (!r.hasPack(BRICK_FRONTS)) r.registerPack(PACK_BRICK_FRONTS.pack);
  return r;
}

function rectPoints(x: number, y: number, width: number, height: number): TilePointV1[] {
  return Array.from({ length: width * height }, (_, index) => ({
    x: x + (index % width),
    y: y + Math.floor(index / width),
  }));
}

defineCases(
  {
    id: "buildings/paneled-house-exterior",
    hall: "buildings",
    title: "LPC Revised paneled house (materialized)",
    proves:
      "the curated 5x5 wooden exterior keeps its roof walk-behind, blocks the complete lower facade footprint, and recesses a two-cell collision-free doorway threshold",
    kind: "render",
    build: (r, o) => {
      // Keep the curated pack local to this hall/case so unrelated zoo maps
      // preserve their established tileset order and serialized bytes.
      r.registerPack(PACK_LPCR_PANELED_HOUSE.pack);
      const origin = { x: o.x + 3, y: o.y + 3 };
      const anchorRow = origin.y + 4;
      const frame: CellMaskFrameV1 = {
        coordinateSpace: "room",
        frameId: "room/gallery/paneled-house-exterior",
        x: 0,
        y: 0,
        width: r.width,
        height: r.height,
      };
      const collisionAuthority = projectCellMaskToRoomFrame(
        PANELED_HOUSE_EXTERIOR_PREFAB_V2.masks.collision,
        frame,
        origin,
      );
      const collisionPoints = collisionAuthority.spans.flatMap((span) =>
        Array.from({ length: span.endOffset - span.startOffset }, (_, index) => ({
          x: frame.x + span.startOffset + index,
          y: frame.y + span.rowOffset,
        })),
      );
      const plan = planMaterializedStaticExteriorV1({
        frame,
        pack: PACK_LPCR_PANELED_HOUSE.pack,
        binding: LPCR_PANELED_HOUSE_BINDING,
        origin,
        renderSlices: [
          {
            band: "above-props",
            anchorRow,
            mask: cellMaskFromPoints(frame, rectPoints(origin.x, origin.y, 5, 3)),
          },
          {
            band: "structures",
            anchorRow,
            mask: cellMaskFromPoints(frame, rectPoints(origin.x, origin.y + 3, 5, 2)),
          },
        ],
        collisionAuthority,
      });

      // The gallery is the semantic caller for this proof. It applies the
      // reviewed wall-base mask once; the renderer below remains paint-only.
      for (const point of collisionPoints) r.collide(point.x, point.y);
      paintMaterializedStaticExteriorV1(r, plan);
    },
    assert: (tmj, o) => {
      const x = o.x + 3;
      const y = o.y + 3;
      const anchorRow = y + 4;
      if (!bandHasArt(tmj, "above-props", x + 2, y + 1))
        throw new Error("paneled-house roof missing from its overhead depth slice");
      if (
        !bandHasArt(tmj, "structures", x, anchorRow) ||
        !bandHasArt(tmj, "structures", x + 3, anchorRow) ||
        !bandHasArt(tmj, "structures", x + 4, anchorRow)
      )
        throw new Error("paneled-house facade/entrance tiles missing from structures");
      if (bandIndex(tmj, `above-props@${anchorRow}`) < 0)
        throw new Error("paneled-house overhead slice has the wrong depth anchor");
      const expectedCollision = projectCellMaskToRoomFrame(
        PANELED_HOUSE_EXTERIOR_PREFAB_V2.masks.collision,
        {
          coordinateSpace: "room",
          frameId: "room/gallery/paneled-house-exterior",
          x: 0,
          y: 0,
          width: tmj.width,
          height: tmj.height,
        },
        { x, y },
      );
      for (let row = y; row < y + 7; row += 1) {
        for (let column = x; column < x + 5; column += 1) {
          if (
            collidesAt(tmj, column, row) !==
            cellMaskContains(expectedCollision, { x: column, y: row })
          ) {
            throw new Error(`paneled-house collision drifted at (${column},${row})`);
          }
        }
      }
    },
  },
  {
    id: "buildings/flat-brick",
    hall: "buildings",
    title: "flat-roof brick",
    proves: "the flat-roof brick family: wall plane (collided) + roof plane (above)",
    kind: "render",
    build: (r, o) =>
      r.stampWangBuilding(LPCR_BUILDING_KIT, o.x + 3, o.y + 8, 6, {
        facadeRows: 3,
        roofRows: 3,
        ...brick("Red Brick w/Shadow", "Gray Flat Roof", "DOOR_PANEL_BROWN"),
      }),
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "structures", o.x + 4, o.y + 8)) throw new Error("facade not painted");
      if (bandIndex(tmj, `above-props@${o.y + 8}`) < 0)
        throw new Error("roof not in the above group");
    },
  },
  {
    id: "buildings/adobe-mixed",
    hall: "buildings",
    title: "adobe (mixed-set joint)",
    proves: "adobe walls resolve through the mixed-set JOINT projection resolver",
    kind: "render",
    build: (r, o) =>
      r.stampWangBuilding(
        { ...LPCR_BUILDING_KIT, wallWang: "Adobe Walls (corners)" },
        o.x + 3,
        o.y + 8,
        5,
        {
          facadeRows: 3,
          roofRows: 2,
          wallColor: 3, // Adobe Stucco Wall
          roofColor: LPCR_ROOF["Dark Adobe Roof"]!,
          door: { prefab: PROPS.DOOR_STONE!, col: 2 },
        },
      ),
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "structures", o.x + 4, o.y + 6))
        throw new Error("adobe facade not painted");
      if (bandIndex(tmj, `above-props@${o.y + 8}`) < 0)
        throw new Error("adobe roof not in the above group");
    },
  },
  {
    id: "buildings/angled-roof",
    hall: "buildings",
    title: "native angled roof",
    proves: "the Angled Roof family projects through the joint resolver",
    kind: "render",
    build: (r, o) =>
      r.stampWangBuilding(
        { ...LPCR_BUILDING_KIT, roofWang: "Angled Roof (corners)" },
        o.x + 3,
        o.y + 8,
        6,
        {
          facadeRows: 3,
          roofRows: 3,
          wallColor: LPCR_WALL["Brown Brick w/Shadow"]!,
          roofColor: 4, // Brown Angled Roof
          door: { prefab: PROPS.DOOR_PANEL_AMBER!, col: 2 },
        },
      ),
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "structures", o.x + 4, o.y + 6))
        throw new Error("angled-roof facade not painted");
      if (bandIndex(tmj, `above-props@${o.y + 8}`) < 0)
        throw new Error("angled roof not in the above group");
    },
  },
  {
    id: "buildings/gable-crosspack",
    hall: "buildings",
    title: "cross-pack Zelda gable",
    proves: "LPC brick walls under an [LPC] Roofs gable (roofPack option)",
    kind: "render",
    build: (r, o) =>
      r.stampWangBuilding(
        {
          ...LPCR_BUILDING_KIT,
          roofPack: PACK_LPCT_ROOFS.pack.name,
          roofWang: "Terrains (legacy)",
        },
        o.x + 3,
        o.y + 8,
        6,
        {
          facadeRows: 3,
          roofRows: 4,
          wallColor: LPCR_WALL["Brown Brick w/Shadow"]!,
          roofColor: importedColors(PACK_LPCT_ROOFS, "Terrains (legacy)")["Roof_Zelda_Brown"]!,
          door: { prefab: PROPS.DOOR_RUSTIC_RED!, col: 2 },
        },
      ),
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "structures", o.x + 4, o.y + 6))
        throw new Error("gable facade not painted");
      // the cross-pack [LPC] Roofs gable still routes overhead
      if (bandIndex(tmj, `above-props@${o.y + 8}`) < 0)
        throw new Error("cross-pack gable not in the above group");
    },
  },
  {
    id: "buildings/roofless",
    hall: "buildings",
    title: "roofless enclosure",
    proves: "roofRows 0: the wall plane stands alone (walled pen / shell)",
    kind: "render",
    build: (r, o) =>
      r.stampWangBuilding(LPCR_BUILDING_KIT, o.x + 3, o.y + 8, 6, {
        facadeRows: 4,
        roofRows: 0,
        ...brick("Gray Brick w/Shadow", "Gray Flat Roof"),
      }),
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "structures", o.x + 4, o.y + 6))
        throw new Error("roofless wall plane not painted");
      // roofRows 0: NO overhead band — the wall stands alone (the whole point)
      if (bandIndex(tmj, `above-props@${o.y + 8}`) >= 0)
        throw new Error("roofless building wrongly grew an overhead roof");
    },
  },
  {
    id: "buildings/lit-focal",
    hall: "buildings",
    title: "A4 lit-window focal",
    proves: "lit windows are the luminance focal (wall-mount overlays, no collide)",
    kind: "render",
    build: (r, o) =>
      r.stampWangBuilding(LPCR_BUILDING_KIT, o.x, o.y + 8, 12, {
        facadeRows: 3,
        roofRows: 3,
        ...brick("Black Brick w/Shadow", "Orange Flat Roof", "DOOR_PANEL_GRAY"),
        door: { prefab: PROPS.DOOR_PANEL_GRAY!, col: 5 },
        windows: [
          { prefab: PROPS.WINDOW_LIT_A!, col: 2, rowsUp: 1 },
          { prefab: PROPS.WINDOW_LIT_B!, col: 9, rowsUp: 1 },
        ],
      }),
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "structures", o.x + 4, o.y + 6))
        throw new Error("lit-focal facade not painted");
      if (bandIndex(tmj, `above-props@${o.y + 8}`) < 0)
        throw new Error("lit-focal roof not in the above group");
      // lit windows are the luminance focal: wall-mount overlays on `props`
      // (the wall-mount CLASS's no-collide contract is proven by props/wall-mount)
      if (
        !bandHasArt(tmj, "props", o.x + 2, o.y + 6) ||
        !bandHasArt(tmj, "props", o.x + 9, o.y + 6)
      )
        throw new Error("lit window overlay not on props");
    },
  },
  {
    id: "buildings/depth-stack",
    hall: "buildings",
    title: "north/south building depth",
    proves: "a souther building renders in front of a norther one (row sort)",
    kind: "render",
    build: (r, o) => {
      r.stampWangBuilding(LPCR_BUILDING_KIT, o.x + 2, o.y + 5, 4, {
        facadeRows: 2,
        roofRows: 2,
        ...brick("White Brick w/Shadow", "Brown Flat Roof"),
      });
      r.stampWangBuilding(LPCR_BUILDING_KIT, o.x + 6, o.y + 9, 4, {
        facadeRows: 2,
        roofRows: 2,
        ...brick("Blue Brick w/Shadow", "Black Flat Roof"),
      });
    },
    assert: (tmj, o) => {
      const north = bandIndex(tmj, `structures@${o.y + 5}`);
      const south = bandIndex(tmj, `structures@${o.y + 9}`);
      if (!(north >= 0 && south > north))
        throw new Error(`south building must sort after north: ${north} vs ${south}`);
    },
  },
  {
    id: "buildings/victorian-walls",
    hall: "buildings",
    title: "victorian walls (owner-authored, roofless)",
    proves:
      "the owner-authored 'Victorian Walls' corner wangset resolves a rectangular building's facade — solid interior + edges + convex corners — with roofRows 0 (walls only, no roof set yet)",
    kind: "render",
    build: (r, o) => {
      const V = importedColors(PACK_LPCT_VICTORIAN, "Victorian Walls");
      r.stampWangBuilding(
        {
          pack: PACK_LPCT_VICTORIAN.pack.name,
          wallWang: "Victorian Walls",
          roofWang: "Victorian Walls", // unused at roofRows 0
        },
        o.x + 3,
        o.y + 9,
        6,
        {
          facadeRows: 4,
          roofRows: 0,
          wallColor: V["Red Brick Flat"] ?? 2,
          roofColor: 1,
        },
      );
    },
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "structures", o.x + 5, o.y + 9))
        throw new Error("victorian facade painted no structure art");
    },
  },
  {
    id: "buildings/victorian-gable",
    hall: "buildings",
    title: "victorian walls + cross-pack gable",
    proves:
      "the owner's victorian walls (no roof set of their own) complete into a full building under an [LPC] Roofs gable via roofPack",
    kind: "render",
    build: (r, o) => {
      const V = importedColors(PACK_LPCT_VICTORIAN, "Victorian Walls");
      r.stampWangBuilding(
        {
          pack: PACK_LPCT_VICTORIAN.pack.name,
          wallWang: "Victorian Walls",
          roofPack: PACK_LPCT_ROOFS.pack.name,
          roofWang: "Terrains (legacy)",
        },
        o.x + 3,
        o.y + 9,
        6,
        {
          facadeRows: 3,
          roofRows: 4,
          wallColor: V["Red Rimmed Black Brick"] ?? 3,
          roofColor: importedColors(PACK_LPCT_ROOFS, "Terrains (legacy)")["Roof_Zelda_Brown"]!,
        },
      );
    },
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "structures", o.x + 5, o.y + 9))
        throw new Error("victorian gable facade painted no art");
    },
  },
  {
    id: "buildings/desert-ruin",
    hall: "buildings",
    title: "desert-ruins masonry wangset",
    proves:
      "the imported [LPC] Desert Ruins 'desert' corner wangset resolves a brick ruin footprint + a separated roof island — each material transits only to empty (no inter-color tile)",
    kind: "render",
    build: (r, o) => {
      const ruins = importedColors(PACK_LPCT_DESERT_RUINS, "desert");
      const g = Array.from({ length: r.height + 1 }, () => new Array<number>(r.width + 1).fill(0));
      // brick ruin footprint — resolves brick corners + edges + fill vs empty
      for (let vy = o.y + 3; vy <= o.y + 8; vy++)
        for (let vx = o.x + 2; vx <= o.x + 7; vx++) g[vy]![vx] = ruins["brick"]!;
      // roof island, kept >=1 empty vertex clear (brick↔roof has no transition
      // tile — adjacency would THROW; this is the partial-family boundary)
      for (let vy = o.y + 3; vy <= o.y + 6; vy++)
        for (let vx = o.x + 9; vx <= o.x + 11; vx++) g[vy]![vx] = ruins["roof"]!;
      r.paintCornerTerrain(r.layer("structures"), PACK_LPCT_DESERT_RUINS.pack.name, "desert", g, {
        rect: { x: o.x, y: o.y, w: 12, h: 11 },
      });
    },
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "structures", o.x + 4, o.y + 5))
        throw new Error("desert-ruins masonry painted no structure art");
    },
  },
  {
    id: "buildings/undersize",
    hall: "buildings",
    title: "undersize → reject",
    proves: "below the minimum (w<3 / facade<2 / roof 1) THROWS",
    kind: "reject",
    rejects: /min size/i,
    build: (r, o) =>
      r.stampWangBuilding(LPCR_BUILDING_KIT, o.x + 3, o.y + 6, 2, {
        facadeRows: 3,
        roofRows: 3,
        ...brick("Red Brick w/Shadow", "Gray Flat Roof"),
      }),
  },
  {
    id: "buildings/overlap",
    hall: "buildings",
    title: "overlapping buildings → reject",
    proves: "two buildings sharing a cell is an identical-depth conflict → THROWS",
    kind: "reject",
    rejects: /identical-depth|conflict/i,
    build: (r, o) => {
      r.stampWangBuilding(LPCR_BUILDING_KIT, o.x + 2, o.y + 8, 5, {
        facadeRows: 3,
        roofRows: 3,
        ...brick("Red Brick w/Shadow", "Gray Flat Roof"),
      });
      r.stampWangBuilding(LPCR_BUILDING_KIT, o.x + 6, o.y + 8, 5, {
        facadeRows: 3,
        roofRows: 3,
        ...brick("Blue Brick w/Shadow", "Black Flat Roof"),
      });
    },
  },
  {
    id: "buildings/banded-v6",
    hall: "buildings",
    title: "banded: v6 storefront pyramid",
    proves:
      "stampBandedBuilding assembles the v6 locked grammar — pyramid hip w/ apex " +
      "finial, dentil cornice ON brick, quoined floor, cream storefront (11 rows, " +
      "exact bay height)",
    kind: "render",
    build: (r, o) =>
      withFronts(r).stampBandedBuilding(o.x + 3, o.y + 10, 5, {
        roofRecipe: "pyramid-hip",
        roofFamily: "slate-mauve",
        floors: [{ family: "brick-red" }],
        storefront: "storefront-cream",
      }),
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "structures", o.x + 5, o.y + 8))
        throw new Error("banded facade painted no field art");
      if (!bandHasArt(tmj, "structures-detail", o.x + 5, o.y + 4))
        throw new Error("cornice strip missing from the detail sublayer");
      if (bandIndex(tmj, `above-props@${o.y + 10}`) < 0)
        throw new Error("banded roof not in the above group");
    },
  },
  {
    id: "buildings/banded-dial",
    hall: "buildings",
    title: "banded: recolor + per-floor brick",
    proves:
      "the family dials — brown roof recolor stacked over the grey scaffold " +
      "(above-props-detail), a different brick family, and the second " +
      "storefront family, all from the one grammar",
    kind: "render",
    build: (r, o) =>
      withFronts(r).stampBandedBuilding(o.x + 3, o.y + 10, 5, {
        roofRecipe: "pyramid-hip",
        roofFamily: "brown-shingle",
        floors: [{ family: "brick-rose" }],
        storefront: "storefront-bluegrey",
      }),
    assert: (tmj, o) => {
      if (bandIndex(tmj, `above-props-detail@${o.y + 10}`) < 0)
        throw new Error("roof recolor sublayer missing for a non-zero family offset");
      if (!bandHasArt(tmj, "structures-detail", o.x + 3, o.y + 6))
        throw new Error("quoin overlay missing from the detail sublayer");
    },
  },
  {
    id: "buildings/mansard-lpcr",
    hall: "buildings",
    title: "lpcr mansard (pixel-derived)",
    proves:
      "the LPC-Revised mansard recipe — flat deck + composed fascia straddle + " +
      "gable slopes with flank rows overlapping the wall, trim on the detail " +
      "sublayer; derived pixel-exact from the upstream Test Landscape house",
    kind: "render",
    build: (r, o) =>
      withFronts(r).stampMansardBuilding(o.x + 1, o.y + 10, 9, {
        roofFamily: "shingle-bluegrey",
        floors: [{ family: "brick-red" }],
        storefront: "storefront-cream",
      }),
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "structures", o.x + 5, o.y + 8))
        throw new Error("mansard facade painted no field art");
      if (bandIndex(tmj, `above-props@${o.y + 10}`) < 0)
        throw new Error("mansard roof not in the above group");
      // the flank column overlaps the top wall row: roof + wall on one cell
      if (!bandHasArt(tmj, "above-props", o.x + 1, o.y + 5))
        throw new Error("mansard flank missing at the wall row");
    },
  },
  {
    id: "buildings/banded-width-reject",
    hall: "buildings",
    title: "banded: fixed-width recipe → reject",
    proves: "the pyramid-hip recipe refuses widths its 1-row ridge cannot span",
    kind: "reject",
    rejects: /width 4-5/,
    build: (r, o) =>
      withFronts(r).stampBandedBuilding(o.x + 2, o.y + 10, 8, {
        roofRecipe: "pyramid-hip",
        roofFamily: "slate-mauve",
        floors: [{ family: "brick-red" }],
      }),
  },
);
