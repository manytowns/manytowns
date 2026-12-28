import {
  LPCT_MESA_SCRAMBLE,
  LPCU_PROP_PREFABS,
  PACK_LPCT_MOUNTAINS,
  importedColors,
} from "../../../packs/lpc-imported.ts";
import type { RoomBuilder } from "../../builder.ts";
import {
  paintMaterializedCliffFaceV1,
  planMaterializedCliffFaceV1,
} from "../../lowering/materialized-cliff-face.ts";
import { cellMaskFromPoints, type CellMaskFrameV1 } from "../../spec/cell-mask.ts";
import { planImpassableCliffMassV1 } from "../../spec/elevation-planner.ts";
import { defineCases, type Origin } from "../case.ts";
import { bandHasArt, collidesAt } from "../util.ts";

/**
 * HALL 2 — elevation. Corner-terrain supplies the organic raised-ground art;
 * collision is applied separately according to what that shape represents.
 * A shelf blocks only its cliff edges, a ramped mound stays walkable, and a
 * true cliff uses stampPlateau's solid perimeter and face.
 */
const MTN = PACK_LPCT_MOUNTAINS.pack.name;
const MC = importedColors(PACK_LPCT_MOUNTAINS, "Terrains (legacy)");

function emptyGrid(r: RoomBuilder): number[][] {
  return Array.from({ length: r.height + 1 }, () => new Array<number>(r.width + 1).fill(0));
}
const paintElevation = (r: RoomBuilder, o: Origin, g: number[][]) =>
  r.paintCornerTerrain(r.layer("paths"), MTN, "Terrains (legacy)", g, {
    rect: { x: o.x, y: o.y, w: 12, h: 11 },
  });

const hasRaisedCorner = (g: number[][], x: number, y: number): boolean => {
  if (y < 0 || y + 1 >= g.length || x < 0 || x + 1 >= g[0]!.length) return false;
  return g[y]![x] !== 0 || g[y]![x + 1] !== 0 || g[y + 1]![x] !== 0 || g[y + 1]![x + 1] !== 0;
};

/** Block exposed N/E/W edges while leaving the southern slope accessible. */
const collideShelfEdges = (r: RoomBuilder, o: Origin, g: number[][]): void => {
  for (let y = o.y; y < o.y + 11; y++) {
    for (let x = o.x; x < o.x + 12; x++) {
      if (!hasRaisedCorner(g, x, y)) continue;
      const exposedNorth = !hasRaisedCorner(g, x, y - 1);
      const exposedWest = !hasRaisedCorner(g, x - 1, y);
      const exposedEast = !hasRaisedCorner(g, x + 1, y);
      if (exposedNorth || exposedWest || exposedEast) r.collideTerrain(x, y);
    }
  }
};

defineCases(
  {
    id: "elevation/cliff-cracked",
    hall: "elevation",
    title: "south-access cracked shelf",
    proves:
      "a slight raised shelf blocks its north/east/west cliff edges while remaining walkable from the south",
    kind: "render",
    build: (r, o) => {
      const g = emptyGrid(r);
      for (let vy = o.y + 3; vy <= o.y + 6; vy++)
        for (let vx = o.x + 3; vx <= o.x + 9; vx++) g[vy]![vx] = MC["Cliff_Earth_Cracked"]!;
      paintElevation(r, o, g);
      collideShelfEdges(r, o, g);
    },
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "paths", o.x + 5, o.y + 4)) throw new Error("cliff painted no art");
      if (!collidesAt(tmj, o.x + 5, o.y + 2))
        throw new Error("raised shelf must block its north edge");
      if (!collidesAt(tmj, o.x + 2, o.y + 4) || !collidesAt(tmj, o.x + 9, o.y + 4))
        throw new Error("raised shelf must block its west/east edges");
      if (collidesAt(tmj, o.x + 5, o.y + 4))
        throw new Error("raised shelf interior must remain walkable");
      if (collidesAt(tmj, o.x + 5, o.y + 6))
        throw new Error("raised shelf must be accessible from the south");
    },
  },
  {
    id: "elevation/mound-rock",
    hall: "elevation",
    title: "all-direction ramped mound",
    proves: "a compact mound with approaches on every side remains walkable",
    kind: "render",
    build: (r, o) => {
      const g = emptyGrid(r);
      r.paintPath(
        g,
        { x: o.x + 4, y: o.y + 5 },
        { x: o.x + 8, y: o.y + 6 },
        {
          width: 3,
          jitter: 1,
          color: MC["Mound_Rock_Grey"]!,
        },
      );
      paintElevation(r, o, g);
    },
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "paths", o.x + 5, o.y + 5)) throw new Error("rock mound painted no art");
      for (let y = o.y; y < o.y + 11; y++)
        for (let x = o.x; x < o.x + 12; x++)
          if (bandHasArt(tmj, "paths", x, y) && collidesAt(tmj, x, y))
            throw new Error(`all-direction ramped mound must be walkable at ${x},${y}`);
    },
  },
  {
    id: "elevation/cliff-large",
    hall: "elevation",
    title: "tall grey cliff",
    proves: "an explicit multi-row face reads unambiguously as a solid impassable cliff",
    kind: "render",
    build: (r, o) => {
      r.stampPlateau(LPCT_MESA_SCRAMBLE, o.x + 2, o.y + 1, 8, 2, {
        faceRows: 4,
      });
    },
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "paths", o.x + 5, o.y + 5))
        throw new Error("tall cliff face painted no art");
      if (!collidesAt(tmj, o.x + 5, o.y + 5)) throw new Error("tall cliff face must collide");
      if (!collidesAt(tmj, o.x + 5, o.y + 1)) throw new Error("tall cliff north rim must collide");
      if (!collidesAt(tmj, o.x + 2, o.y + 2) || !collidesAt(tmj, o.x + 9, o.y + 2))
        throw new Error("tall cliff west/east edges must collide");
    },
  },
  {
    id: "elevation/mesa-solid",
    hall: "elevation",
    title: "solid mesa (walls all sides, draws below)",
    proves:
      "a stampPlateau mesa is a SOLID raised block: it collides on all four sides (N rim + E/W edges + S face) AND renders entirely on a BELOW band, so the avatar always draws over it. A cliff is a wall you can't get behind — collision, not z-order, makes it impassable; routing the face above the player would clip the wall over an avatar standing in front",
    kind: "render",
    build: (r, o) => {
      // a rocky Scramble mesa: N rim + one walkable top row + a 3-row S face
      r.stampPlateau(LPCT_MESA_SCRAMBLE, o.x + 3, o.y + 2, 6, 2, {
        faceRows: 3,
      });
      // a crate on the LOWER level at the foot — in FRONT of the cliff, visible
      r.stampPrefab(LPCU_PROP_PREFABS.CRATE_SMALL!, o.x + 5, o.y + 7);
    },
    assert: (tmj, o) => {
      // 1. the mesa blocks from EVERY side, not just the front (S face + N rim
      //    + E/W top edges) — a half-cliff you can stroll onto is the bug
      if (!collidesAt(tmj, o.x + 5, o.y + 6)) throw new Error("S cliff face must collide");
      if (!collidesAt(tmj, o.x + 5, o.y + 2))
        throw new Error("N rim must collide (walkable from the back)");
      if (!collidesAt(tmj, o.x + 3, o.y + 3) || !collidesAt(tmj, o.x + 8, o.y + 3))
        throw new Error("E/W top edges must collide (walkable from the sides)");
      // 2. the face renders BELOW the avatar: it's on a below band, NOT in the
      //    above group — so an avatar/prop in front draws OVER it (a face above
      //    the player would clip over anyone standing at the foot)
      if (!bandHasArt(tmj, "paths", o.x + 5, o.y + 5))
        throw new Error("cliff face not painted on the below band");
      if (bandHasArt(tmj, "above-props", o.x + 5, o.y + 5))
        throw new Error("cliff face wrongly routed above the avatar plane");
      // 3. the foot prop is present and in front (props sorts after the face's
      //    below band; the avatar plane is above both — so it stays visible)
      if (!bandHasArt(tmj, "props", o.x + 5, o.y + 7)) throw new Error("foot prop missing");
    },
  },
  {
    id: "elevation/semantic-tall-cliff",
    hall: "elevation",
    title: "semantic reference plateau (hanging face)",
    proves:
      "the T8 semantic planner follows the upstream LPC terrain-then-wall model: an asset-native rim and walkable top, a disjoint south-hanging face, and one visual-aligned collision seam with ordinary ground immediately after the base",
    kind: "render",
    build: (r, o) => {
      const frame: CellMaskFrameV1 = {
        coordinateSpace: "room",
        frameId: "room/gallery/elevation-semantic-tall-cliff",
        x: 0,
        y: 0,
        width: r.width,
        height: r.height,
      };
      const cliffMask = cellMaskFromPoints(
        frame,
        Array.from({ length: 2 }, (_, rowOffset) =>
          Array.from({ length: 6 }, (_, columnOffset) => ({
            x: o.x + 3 + columnOffset,
            y: o.y + 1 + rowOffset,
          })),
        ).flat(),
      );
      const plan = planImpassableCliffMassV1({
        frame,
        cliffMask,
        faceProjection: {
          kind: "south-hanging-cliff-v2",
          placement: "below-top",
          rowCount: 3,
        },
      });
      paintMaterializedCliffFaceV1(
        r,
        planMaterializedCliffFaceV1({
          frame,
          projection: plan.faceProjection!,
          pack: PACK_LPCT_MOUNTAINS.pack,
          kit: LPCT_MESA_SCRAMBLE,
        }),
      );
      for (const span of plan.collisionMask.spans) {
        const y = frame.y + span.rowOffset;
        for (
          let x = frame.x + span.startOffset;
          x < frame.x + span.endOffset;
          x += 1
        ) {
          r.collide(x, y);
          r.markIntentionalCollision(x, y);
        }
      }
    },
    assert: (tmj, o) => {
      const mountains = tmj.tilesets.find(
        (tileset) => tileset.name === PACK_LPCT_MOUNTAINS.pack.name,
      );
      if (!mountains) throw new Error("semantic tall cliff did not register its mountains pack");
      const paths = tmj.layers.find(
        (layer) => layer.type === "tilelayer" && layer.name === "paths",
      );
      if (!paths || paths.type !== "tilelayer") throw new Error("semantic tall cliff has no paths");
      const sheetRowAt = (x: number, y: number): number => {
        const gid = paths.data[y * tmj.width + x]! & 0x1fffffff;
        return Math.floor((gid - mountains.firstgid) / mountains.columns);
      };
      if (sheetRowAt(o.x + 5, o.y + 1) !== LPCT_MESA_SCRAMBLE.rim.row) {
        throw new Error("semantic reference plateau rim role is missing");
      }
      if (sheetRowAt(o.x + 5, o.y + 2) !== LPCT_MESA_SCRAMBLE.top.rows[0]) {
        throw new Error("semantic reference plateau top role is missing");
      }
      if (sheetRowAt(o.x + 5, o.y + 3) !== LPCT_MESA_SCRAMBLE.face.lip) {
        throw new Error("semantic reference plateau lip role is missing");
      }
      if (sheetRowAt(o.x + 5, o.y + 4) !== LPCT_MESA_SCRAMBLE.face.strata[0]) {
        throw new Error("semantic reference plateau strata role is missing");
      }
      if (sheetRowAt(o.x + 5, o.y + 5) !== LPCT_MESA_SCRAMBLE.face.base) {
        throw new Error("semantic reference plateau base role is missing");
      }
      if (
        !collidesAt(tmj, o.x + 5, o.y + 1) ||
        !collidesAt(tmj, o.x + 3, o.y + 2) ||
        !collidesAt(tmj, o.x + 8, o.y + 2) ||
        !collidesAt(tmj, o.x + 5, o.y + 5)
      ) {
        throw new Error("semantic reference plateau lost its sealed collision seam");
      }
      if (collidesAt(tmj, o.x + 5, o.y + 2)) {
        throw new Error("semantic reference plateau top interior must remain walkable");
      }
      if (
        bandHasArt(tmj, "paths", o.x + 5, o.y + 6) ||
        collidesAt(tmj, o.x + 5, o.y + 6)
      ) {
        throw new Error("semantic reference plateau painted or collided after its base");
      }
    },
  },
);
