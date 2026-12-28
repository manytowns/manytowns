import {
  PACK_LPCT_BRICKS,
  PACK_LPCT_FENCE_MED,
  importedColors,
} from "../../../packs/lpc-imported.ts";
import { defineCases, type Origin } from "../case.ts";
import { assertBandArt, bandHasArt, collidesAt } from "../util.ts";

/**
 * HALL 3 — linear features (fences/walls). N/S runs once
 * rendered bare receding POSTS, no rail; they are routed to the
 * medieval 4-sided fences (fence_medieval, Tiled-upgraded to modern EDGE
 * wangsets), which carry real rails between posts on ALL sides. Every topology
 * is rendered so any wrong mask is visible, and the mask-matrix PROBE asserts
 * every mask 1-15 resolves to a real tile (these sets are full-coverage) with
 * mask 0 (isolated) on the documented fallback.
 *
 * Edge-wang masks: N=1 E=2 S=4 W=8. A vertical run's cells are mask 5 (N+S
 * mid), 1 (N-only, south end), 4 (S-only, north end).
 */
const FENCE = PACK_LPCT_FENCE_MED.pack.name;
const WOOD_SET = "Fence 4_Picket"; // alternating-post rails
const HEAVY_SET = "Fence 9_Palisades"; // a heavier stockade, for contrast
const wood = { color: 1 }; // full mask coverage — no fallbacks needed

const cell = (o: Origin, x: number, y: number) => ({ x: o.x + x, y: o.y + y });
const hrun = (o: Origin, x0: number, x1: number, y: number) =>
  Array.from({ length: x1 - x0 + 1 }, (_, i) => cell(o, x0 + i, y));
const vrun = (o: Origin, x: number, y0: number, y1: number) =>
  Array.from({ length: y1 - y0 + 1 }, (_, i) => cell(o, x, y0 + i));
const ring = (o: Origin, x0: number, y0: number, x1: number, y1: number) => {
  const cells: { x: number; y: number }[] = [];
  for (let x = x0; x <= x1; x++) {
    cells.push(cell(o, x, y0));
    cells.push(cell(o, x, y1));
  }
  for (let y = y0 + 1; y < y1; y++) {
    cells.push(cell(o, x0, y));
    cells.push(cell(o, x1, y));
  }
  return cells;
};

defineCases(
  {
    id: "fence/straight-h",
    hall: "fences",
    title: "horizontal run",
    proves: "an E-W run resolves ends + middles (masks 2, 8, 10)",
    kind: "render",
    build: (r, o) =>
      r.paintEdgeFeature(FENCE, WOOD_SET, hrun(o, 2, 9, 5), wood),
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "structures", o.x + 5, o.y + 5))
        throw new Error("horizontal run painted no art");
    },
  },
  {
    id: "fence/straight-v",
    hall: "fences",
    title: "vertical run (real N/S rails)",
    // The medieval picket set has real N-S rail tiles (masks 1/4/5),
    // so a vertical run is a proper fence, not the old LPCR receding posts.
    proves: "a N-S run resolves masks 1/4/5 to real rail tiles (4-sided fence)",
    kind: "render",
    build: (r, o) =>
      r.paintEdgeFeature(FENCE, WOOD_SET, vrun(o, 5, 2, 9), wood),
    assert: (tmj, o) => {
      if (!bandHasArt(tmj, "structures", o.x + 5, o.y + 5))
        throw new Error("vertical run painted no art");
    },
  },
  {
    id: "fence/corner",
    hall: "fences",
    title: "L corner",
    proves: "a right-angle turn resolves the corner mask (3/6/9/12)",
    kind: "render",
    build: (r, o) =>
      r.paintEdgeFeature(
        FENCE,
        WOOD_SET,
        [...hrun(o, 3, 8, 3), ...vrun(o, 3, 4, 8)],
        wood,
      ),
    assert: (tmj, o) =>
      assertBandArt(tmj, [
        ["structures", o.x + 3, o.y + 3], // the corner mask
        ["structures", o.x + 8, o.y + 3], // the E end of the run
        ["structures", o.x + 3, o.y + 8], // the S end of the leg
      ]),
  },
  {
    id: "fence/t-stub",
    hall: "fences",
    title: "T junction",
    proves: "a stub off a run resolves the T mask (7/11/13/14)",
    kind: "render",
    build: (r, o) =>
      r.paintEdgeFeature(
        FENCE,
        WOOD_SET,
        [...hrun(o, 2, 9, 4), ...vrun(o, 5, 5, 8)],
        wood,
      ),
    assert: (tmj, o) =>
      assertBandArt(tmj, [
        ["structures", o.x + 5, o.y + 4], // the T junction on the run
        ["structures", o.x + 2, o.y + 4], // the W run end
        ["structures", o.x + 5, o.y + 8], // the stub S end
      ]),
  },
  {
    id: "fence/cross",
    hall: "fences",
    title: "4-way cross (palisade)",
    proves: "a full cross resolves the all-neighbors mask (15), heavy style",
    kind: "render",
    build: (r, o) =>
      r.paintEdgeFeature(
        FENCE,
        HEAVY_SET,
        [...hrun(o, 2, 9, 5), ...vrun(o, 5, 2, 9)],
        { color: 1 },
      ),
    assert: (tmj, o) =>
      assertBandArt(tmj, [
        ["structures", o.x + 5, o.y + 5], // the 4-way center (mask 15)
        ["structures", o.x + 2, o.y + 5], // W arm end
        ["structures", o.x + 9, o.y + 5], // E arm end
        ["structures", o.x + 5, o.y + 2], // N arm end
        ["structures", o.x + 5, o.y + 9], // S arm end
      ]),
  },
  {
    id: "fence/ring",
    hall: "fences",
    title: "enclosure ring (STRESS)",
    proves: "a full rectangle: 4 corners + all 4 runs incl. the N/S sides",
    kind: "render",
    build: (r, o) =>
      r.paintEdgeFeature(FENCE, WOOD_SET, ring(o, 2, 2, 9, 9), wood),
    assert: (tmj, o) => {
      // every side must have painted art (corners + both N/S + both E/W)
      for (const [x, y] of [
        [5, 2],
        [5, 9],
        [2, 5],
        [9, 5],
      ] as const)
        if (!bandHasArt(tmj, "structures", o.x + x, o.y + y))
          throw new Error(`ring side (${x},${y}) unpainted`);
    },
  },
  {
    id: "fence/isolated-post",
    hall: "fences",
    title: "isolated post",
    proves: "a lone cell (mask 0) resolves via the default fallback",
    kind: "render",
    build: (r, o) =>
      r.paintEdgeFeature(FENCE, HEAVY_SET, [cell(o, 6, 5)], { color: 1 }),
    assert: (tmj, o) => {
      // the lone cell (mask 0) must resolve to the fallback tile AND collide
      assertBandArt(tmj, [["structures", o.x + 6, o.y + 5]]);
      if (!collidesAt(tmj, o.x + 6, o.y + 5))
        throw new Error("isolated post should collide");
    },
  },
  {
    id: "fence/two-bases",
    hall: "fences",
    title: "same run, two bases",
    proves: "a run reads on dirt AND on dark pavers (contrast regression)",
    kind: "render",
    build: (r, o) => {
      const BC = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
      const pad = Array.from({ length: r.height + 1 }, () =>
        new Array<number>(r.width + 1).fill(0),
      );
      for (let vy = o.y + 6; vy <= o.y + 10; vy++)
        for (let vx = o.x + 1; vx <= o.x + 11; vx++)
          pad[vy]![vx] = BC["Pavers_Grey"] ?? 1;
      r.paintCornerTerrain(
        r.layer("paths"),
        PACK_LPCT_BRICKS.pack.name,
        "Terrains (legacy)",
        pad,
        { rect: { x: o.x, y: o.y + 5, w: 12, h: 6 } },
      );
      r.paintEdgeFeature(FENCE, WOOD_SET, hrun(o, 2, 9, 3), wood); // on dirt
      r.paintEdgeFeature(FENCE, WOOD_SET, hrun(o, 2, 9, 8), wood); // on pavers
    },
    assert: (tmj, o) => {
      assertBandArt(tmj, [
        ["structures", o.x + 5, o.y + 3], // the run on dirt
        ["structures", o.x + 5, o.y + 8], // the run on pavers
        ["paths", o.x + 5, o.y + 8], // the paver base under the lower run
      ]);
      if (bandHasArt(tmj, "paths", o.x + 5, o.y + 3))
        throw new Error("upper run should be on bare dirt, not pavers");
    },
  },
  {
    id: "fence/mask-matrix",
    hall: "fences",
    title: "mask coverage matrix",
    proves:
      "the medieval picket + palisade sets cover every mask 1-15 (mask 0 → fallback)",
    kind: "probe",
    probe: () => {
      const unresolved: string[] = [];
      for (const setName of [WOOD_SET, HEAVY_SET]) {
        const set = PACK_LPCT_FENCE_MED.pack.wangSets.find(
          (s) => s.name === setName,
        )!;
        const has = (mask: number) => {
          const want = [
            mask & 1 ? 1 : 0,
            0,
            mask & 2 ? 1 : 0,
            0,
            mask & 4 ? 1 : 0,
            0,
            mask & 8 ? 1 : 0,
            0,
          ].join(",");
          return set.tiles.some((t) => t.wangId.join(",") === want);
        };
        for (let mask = 1; mask < 16; mask++)
          if (!has(mask)) unresolved.push(`${setName} mask ${mask} (no tile)`);
        // mask 0 (isolated) always falls back to a straight segment (mask 2)
        if (!has(2)) unresolved.push(`${setName} mask 0 fallback 2 missing`);
      }
      if (unresolved.length)
        throw new Error(
          `fence mask coverage gaps:\n  ${unresolved.join("\n  ")}`,
        );
    },
  },
);
