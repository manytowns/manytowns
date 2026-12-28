import {
  PACK_LPCT_STREET,
  importedColors,
} from "../../../packs/lpc-imported.ts";
import {
  LPCR_TERRAIN_COLOR,
  PACK_LPCR_TERRAIN,
} from "../../../packs/lpc-revised.ts";
import type { RoomBuilder } from "../../builder.ts";
import { defineCases, type Origin } from "../case.ts";
import { accentResolved, bandGid, bandHasArt } from "../util.ts";

/**
 * HALL 1 — terrain (ground wang). The soil/water/road systems through the
 * shape classes they must resolve, the de-flatten variant fill, and the
 * ONE illegal combo (three materials at a cell) that must throw. Each bay
 * paints a Dirt-filled sub-grid (so every cell resolves pairwise) with its
 * accent, rect-limited to the bay.
 */
const C = LPCR_TERRAIN_COLOR;
const LPC = PACK_LPCR_TERRAIN.pack.name;

/** A bay-sized vertex grid filled with Dirt (the base every accent transits to). */
function dirtGrid(r: RoomBuilder): number[][] {
  return Array.from({ length: r.height + 1 }, () =>
    new Array<number>(r.width + 1).fill(C["Dirt"]!),
  );
}
const paintBay = (
  r: RoomBuilder,
  o: Origin,
  grid: number[][],
  set = "Summer Terrain",
) =>
  r.paintCornerTerrain(r.layer("ground"), LPC, set, grid, {
    rect: { x: o.x, y: o.y, w: 12, h: 11 },
  });

defineCases(
  {
    id: "terrain/blob",
    hall: "terrain",
    title: "single-material blob",
    proves: "a Grass island resolves corners + edges + fill against Dirt",
    kind: "render",
    build: (r, o) => {
      const g = dirtGrid(r);
      for (let vy = o.y + 3; vy <= o.y + 7; vy++)
        for (let vx = o.x + 3; vx <= o.x + 9; vx++) g[vy]![vx] = C["Grass"]!;
      paintBay(r, o, g);
    },
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "ground", o.x + 5, o.y + 5))
        throw new Error("blob painted no ground art");
    },
  },
  {
    id: "terrain/ring-notch",
    hall: "terrain",
    title: "ring with inner notch",
    proves: "a hollow ring exercises the concave inner-corner tiles",
    kind: "render",
    build: (r, o) => {
      const g = dirtGrid(r);
      // Grass, not Light Till: Light Till is a PARTIAL family (no single-
      // corner-vs-dirt tile), so a concave ring throws — a real coverage
      // finding the hall pins. Grass has full corner coverage.
      for (let vy = o.y + 2; vy <= o.y + 8; vy++)
        for (let vx = o.x + 2; vx <= o.x + 9; vx++)
          if (vy <= o.y + 3 || vy >= o.y + 7 || vx <= o.x + 3 || vx >= o.x + 8)
            g[vy]![vx] = C["Grass"]!;
      paintBay(r, o, g);
    },
    assert: (tmj, o) => {
      // the grass ring resolved transition tiles (not left as dirt base)...
      if (!accentResolved(tmj, "ground", [[o.x + 1, o.y + 2]]))
        throw new Error("ring wall did not resolve grass tiles");
      // ...and the inner notch stayed a Dirt hole (concave corners kept it open)
      if (accentResolved(tmj, "ground", [[o.x + 5, o.y + 4]]))
        throw new Error("inner notch filled instead of staying base dirt");
    },
  },
  {
    id: "terrain/path-bend-t",
    hall: "terrain",
    title: "path bend + T",
    proves: "paintPath resolves a bend, a T-junction, and width variation",
    kind: "render",
    build: (r, o) => {
      const g = dirtGrid(r);
      r.paintPath(
        g,
        { x: o.x + 2, y: o.y + 2 },
        { x: o.x + 6, y: o.y + 6 },
        {
          width: 2,
          color: C["Sand"]!,
        },
      );
      r.paintPath(
        g,
        { x: o.x + 6, y: o.y + 6 },
        { x: o.x + 10, y: o.y + 5 },
        {
          width: 2.5,
          color: C["Sand"]!,
        },
      );
      r.paintPath(
        g,
        { x: o.x + 6, y: o.y + 6 },
        { x: o.x + 6, y: o.y + 9 },
        {
          width: 2,
          color: C["Sand"]!,
        },
      );
      paintBay(r, o, g);
    },
    assert: (tmj, o) => {
      // the Sand road resolved over Dirt at a bend cell (not left flat dirt)
      if (!accentResolved(tmj, "ground", [[o.x + 6, o.y + 6]]))
        throw new Error("path bend did not resolve sand tiles");
    },
  },
  {
    id: "terrain/variant-fill",
    hall: "terrain",
    title: "de-flatten variant fill",
    proves: "a Grass field hash-picks fill variants (not one flat tile)",
    kind: "render",
    build: (r, o) => {
      const g = dirtGrid(r);
      for (let vy = o.y + 2; vy <= o.y + 9; vy++)
        for (let vx = o.x + 2; vx <= o.x + 10; vx++) g[vy]![vx] = C["Grass"]!;
      paintBay(r, o, g);
    },
    assert: (tmj, o) => {
      // the field must use MORE than one gid (variants), not a flat slab
      const w = tmj.width;
      const ground = tmj.layers.find(
        (l): l is import("../../tmj.ts").TmjTileLayer =>
          l.type === "tilelayer" && l.name === "ground",
      )!;
      const gids = new Set<number>();
      for (let vy = o.y + 4; vy <= o.y + 7; vy++)
        for (let vx = o.x + 4; vx <= o.x + 8; vx++)
          gids.add(ground.data[vy * w + vx] ?? 0);
      if (gids.size < 2)
        throw new Error("grass field is a flat single tile (no variants)");
    },
  },
  {
    id: "terrain/two-material",
    hall: "terrain",
    title: "pairwise transition",
    proves: "a Grass/Dirt boundary resolves the shared transition edge",
    kind: "render",
    build: (r, o) => {
      const g = dirtGrid(r);
      for (let vy = o.y + 2; vy <= o.y + 9; vy++)
        for (let vx = o.x + 2; vx <= o.x + 6; vx++) g[vy]![vx] = C["Grass"]!;
      paintBay(r, o, g);
    },
    assert: (tmj, o) => {
      // the Grass half resolved (transition edge painted)...
      if (!accentResolved(tmj, "ground", [[o.x + 2, o.y + 3]]))
        throw new Error("grass half did not resolve");
      // ...while the Dirt half stayed base (the boundary is a real seam)
      if (accentResolved(tmj, "ground", [[o.x + 9, o.y + 4]]))
        throw new Error("dirt half wrongly resolved a non-base tile");
    },
  },
  {
    id: "terrain/three-material",
    hall: "terrain",
    title: "three materials → reject",
    proves: "Grass+Sand+Dirt meeting at one cell has no tile → THROWS",
    kind: "reject",
    rejects: /no tile for wangid/i,
    build: (r, o) => {
      const g = dirtGrid(r);
      // a 2x2 corner where grass, sand, and dirt all touch one vertex
      g[o.y + 4]![o.x + 4] = C["Grass"]!;
      g[o.y + 4]![o.x + 5] = C["Sand"]!;
      // (o.y+5, o.x+4)/(o.y+5, o.x+5) stay Dirt → the shared vertex sees 3
      paintBay(r, o, g);
    },
  },
  {
    id: "terrain/water-containment",
    hall: "terrain",
    title: "water in a sand hollow",
    proves: "Shallow Water fully ringed by Sand (Summer ships no water↔dirt)",
    kind: "render",
    build: (r, o) => {
      const g = dirtGrid(r);
      for (let vy = o.y + 3; vy <= o.y + 8; vy++)
        for (let vx = o.x + 2; vx <= o.x + 10; vx++) g[vy]![vx] = C["Sand"]!;
      for (let vy = o.y + 5; vy <= o.y + 6; vy++)
        for (let vx = o.x + 4; vx <= o.x + 8; vx++)
          g[vy]![vx] = C["Shallow Water"]!;
      paintBay(r, o, g);
    },
    assert: (tmj, o) => {
      // both accents resolved (sand ring + water pool, over the dirt border)...
      if (!accentResolved(tmj, "ground", [[o.x + 2, o.y + 4]]))
        // sand ring
        throw new Error("sand hollow did not resolve");
      if (!accentResolved(tmj, "ground", [[o.x + 5, o.y + 5]]))
        // water pool
        throw new Error("water pool did not resolve");
      // ...and water is a DISTINCT material from its sand ring (containment)
      if (
        bandGid(tmj, "ground", o.x + 5, o.y + 5) ===
        bandGid(tmj, "ground", o.x + 2, o.y + 4)
      )
        throw new Error("water and sand resolved to the same tile");
    },
  },
  {
    id: "terrain/fill-only-slab",
    hall: "terrain",
    title: "fill-only street slab",
    proves: "the asphalt family (fill variants, no edges) paints as a panel",
    kind: "render",
    build: (r, o) => {
      const SC = importedColors(PACK_LPCT_STREET, "Terrains (legacy)");
      const sc = SC["street"] ?? 1;
      const g = Array.from({ length: r.height + 1 }, () =>
        new Array<number>(r.width + 1).fill(0),
      );
      // fill-only family has NO edge tiles: every rect cell must be uniformly
      // street, so the accent vertices extend one PAST the rect's far cells
      // (cell x needs vertex x+1) — else a rect-edge cell sees street+none.
      for (let vy = o.y + 3; vy <= o.y + 9; vy++)
        for (let vx = o.x + 2; vx <= o.x + 11; vx++) g[vy]![vx] = sc;
      r.paintCornerTerrain(
        r.layer("paths"),
        PACK_LPCT_STREET.pack.name,
        "Terrains (legacy)",
        g,
        { rect: { x: o.x + 2, y: o.y + 3, w: 9, h: 6 } },
      );
    },
    assert: (tmj, o) => {
      // the fill-only street family paints a solid panel on `paths` (border is
      // bare, so any painted cell is a resolved street tile, not base)
      if (!accentResolved(tmj, "paths", [[o.x + 5, o.y + 5]]))
        throw new Error("street slab painted no paths art");
    },
  },
  {
    id: "terrain/skipbase-feather",
    hall: "terrain",
    title: "skipBase feather",
    proves: "soil feathered over an intact base paints only its own cells",
    kind: "render",
    build: (r, o) => {
      const g = Array.from({ length: r.height + 1 }, () =>
        new Array<number>(r.width + 1).fill(1),
      );
      r.paintPath(
        g,
        { x: o.x + 3, y: o.y + 4 },
        { x: o.x + 9, y: o.y + 6 },
        {
          width: 3,
          jitter: 1,
          color: 2,
        },
      );
      // skipBase: only the accent (Grass) cells write; the Dirt base cells are
      // left transparent so the ground beneath shows through. The base to skip
      // is Dirt (color 3), NOT the default 1 — Grass is 1 here, so without
      // skipBaseColor skipBase would strip the accent (the builder.ts:1801 bug).
      r.paintCornerTerrain(
        r.layer("paths"),
        PACK_LPCR_TERRAIN.pack.name,
        "Summer Terrain",
        g.map((row) => row.map((v) => (v === 2 ? C["Grass"]! : C["Dirt"]!))),
        {
          rect: { x: o.x, y: o.y, w: 12, h: 11 },
          skipBase: true,
          skipBaseColor: C["Dirt"],
        },
      );
    },
    assert: (tmj, o) => {
      // the feathered soil wrote on the path line...
      if (!bandHasArt(tmj, "paths", o.x + 6, o.y + 5))
        throw new Error("feathered soil did not paint the accent line");
      // ...and left the off-line base cells TRANSPARENT (skipBase skipped Dirt,
      // not Grass — the whole point of the fix)
      if (bandHasArt(tmj, "paths", o.x + 1, o.y + 1))
        throw new Error("skipBase wrote a base cell (should leave it clear)");
    },
  },
);
