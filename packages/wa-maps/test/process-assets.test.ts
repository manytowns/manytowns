import { describe, expect, it } from "vitest";
import { PNG } from "pngjs";
import {
  downscaleAtlas,
  extrudeAtlas,
  repackSheetBytes,
  retoneToPalette,
} from "../src/process-assets.ts";

/** Build a PNG from a per-pixel RGBA function, for deterministic assertions. */
function makePng(
  w: number,
  h: number,
  at: (x: number, y: number) => [number, number, number, number],
): PNG {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) << 2;
      const [r, g, b, a] = at(x, y);
      png.data[i] = r;
      png.data[i + 1] = g;
      png.data[i + 2] = b;
      png.data[i + 3] = a;
    }
  }
  return png;
}

const px = (png: PNG, x: number, y: number): [number, number, number, number] => {
  const i = (y * png.width + x) << 2;
  return [png.data[i]!, png.data[i + 1]!, png.data[i + 2]!, png.data[i + 3]!];
};

describe("repackSheetBytes", () => {
  it("uses captured bytes without reopening the source pathname", () => {
    const source = makePng(2, 1, (x) => (x === 0 ? [10, 20, 30, 255] : [40, 50, 60, 255]));
    const repacked = repackSheetBytes(
      {
        image: "/source/path/must-not-be-opened.png",
        tileSize: 1,
        columns: 2,
        rows: 1,
        margin: 0,
        spacing: 0,
      },
      2,
      PNG.sync.write(source),
    );

    expect([repacked.width, repacked.height]).toEqual([4, 2]);
    expect(px(repacked, 0, 0)).toEqual([10, 20, 30, 255]);
    expect(px(repacked, 3, 1)).toEqual([40, 50, 60, 255]);
  });
});

describe("downscaleAtlas (BOX area-average, alpha-weighted)", () => {
  it("should average RGB weighted by alpha; alpha by plain area", () => {
    // 2x2 -> 1x1: (0,0,0,0),(100,...,100),(200,...,200),(60,...,60)
    // alpha = plain mean (0+100+200+60)/4 = 90
    // rgb   = alpha-weighted (0*0+100*100+200*200+60*60)/(0+100+200+60) = 149
    const vals = [0, 100, 200, 60];
    const src = makePng(2, 2, (x, y) => {
      const v = vals[y * 2 + x]!;
      return [v, v, v, v];
    });
    const out = downscaleAtlas(src, 2);
    expect([out.width, out.height]).toEqual([1, 1]);
    expect(px(out, 0, 0)).toEqual([149, 149, 149, 90]);
  });

  it("should not bleed a transparent pixel's dead RGB into an edge (fringe)", () => {
    // 3 opaque soil pixels + 1 fully-transparent BLACK pixel. A straight
    // average would darken the block toward black (the fringe bug on the
    // szadi alpha-fade soil edges); alpha-weighted keeps the soil color.
    const src = makePng(2, 2, (x, y) => (x === 0 && y === 0 ? [0, 0, 0, 0] : [120, 90, 60, 255]));
    const out = downscaleAtlas(src, 2);
    expect(px(out, 0, 0)).toEqual([120, 90, 60, 191]);
  });

  it("should emit a fully-clear pixel for an all-transparent block", () => {
    const src = makePng(2, 2, () => [200, 10, 250, 0]);
    const out = downscaleAtlas(src, 2);
    expect(px(out, 0, 0)).toEqual([0, 0, 0, 0]);
  });

  it("should keep blocks independent across a 4x4 -> 2x2", () => {
    // each 2x2 quadrant a solid color -> each output pixel is that color
    const src = makePng(4, 4, (x, y) => {
      const q = (y < 2 ? 0 : 2) + (x < 2 ? 0 : 1); // 0..3
      const v = [10, 20, 30, 40][q]!;
      return [v, v, v, 255];
    });
    const out = downscaleAtlas(src, 2);
    expect([out.width, out.height]).toEqual([2, 2]);
    expect(px(out, 0, 0)).toEqual([10, 10, 10, 255]);
    expect(px(out, 1, 0)).toEqual([20, 20, 20, 255]);
    expect(px(out, 0, 1)).toEqual([30, 30, 30, 255]);
    expect(px(out, 1, 1)).toEqual([40, 40, 40, 255]);
  });

  it("should return the same image at factor 1", () => {
    const src = makePng(2, 2, () => [1, 2, 3, 4]);
    expect(downscaleAtlas(src, 1)).toBe(src);
  });

  it("should reject a factor that does not divide the atlas", () => {
    const src = makePng(3, 3, () => [0, 0, 0, 0]);
    expect(() => downscaleAtlas(src, 2)).toThrow(/not divisible/);
  });

  it("should reject a non-integer factor", () => {
    const src = makePng(4, 4, () => [0, 0, 0, 0]);
    expect(() => downscaleAtlas(src, 1.5)).toThrow(/positive integer/);
  });
});

describe("retoneWithLut (rank-preserving)", () => {
  it("maps exact LUT hits by position and falls back for misses", async () => {
    const { retoneWithLut } = await import("../src/process-assets.ts");
    const { PNG } = await import("pngjs");
    const png = new PNG({ width: 3, height: 1 });
    // px0 = exact source color, px1 = off-palette blend, px2 = transparent
    const set = (i: number, r: number, g: number, b: number, a = 255) => {
      png.data[i * 4] = r;
      png.data[i * 4 + 1] = g;
      png.data[i * 4 + 2] = b;
      png.data[i * 4 + 3] = a;
    };
    set(0, 100, 200, 50);
    set(1, 101, 199, 51); // near-miss (AA blend)
    set(2, 0, 0, 0, 0);
    const lut = {
      source: [[100, 200, 50]] as [number, number, number][],
      target: [[60, 90, 40]] as [number, number, number][],
    };
    const palette: [number, number, number][] = [
      [60, 90, 40],
      [200, 20, 20],
    ];
    retoneWithLut(png, lut, palette);
    expect([png.data[0], png.data[1], png.data[2]]).toEqual([60, 90, 40]);
    // blend falls back to nearest target-palette color (the green, not red)
    expect([png.data[4], png.data[5], png.data[6]]).toEqual([60, 90, 40]);
    expect(png.data[11]).toBe(0); // transparency untouched
  });
});

describe("retoneToPalette (Oklab nearest snap)", () => {
  const palette: [number, number, number][] = [
    [20, 20, 20], // near-black
    [200, 40, 40], // red
  ];
  it("snaps every opaque pixel to a palette color, leaving transparency", () => {
    // two opaque pixels (a luma range) + a transparent one
    const src = makePng(3, 1, (x) =>
      x === 0 ? [180, 30, 30, 255] : x === 1 ? [40, 40, 40, 255] : [0, 0, 0, 0],
    );
    retoneToPalette(src, palette);
    for (const x of [0, 1]) {
      const [r, g, b, a] = px(src, x, 0);
      expect(a).toBe(255);
      expect(palette).toContainEqual([r, g, b]); // snapped to A palette color
    }
    expect(px(src, 2, 0)[3]).toBe(0); // transparent pixel untouched
  });

  it("keeps a color where it was when the rest of the sheet changes, if the range is pinned", () => {
    const grays = [20, 60, 100, 140, 180].map((v): [number, number, number] => [v, v, v]);
    const middle = (darkest: number, range?: readonly [number, number]) => {
      const sheet = makePng(100, 1, (x) => {
        const v = x < 10 ? darkest : x < 60 ? 120 : 220;
        return [v, v, v, 255];
      });
      return px(retoneToPalette(sheet, grays, range), 30, 0)[0];
    };
    expect(middle(100)).not.toBe(middle(5));
    expect(middle(100, [0.2, 0.9])).toBe(middle(5, [0.2, 0.9]));
  });
});

describe("extrudeAtlas (1px seam-bleed)", () => {
  it("wraps each tile in a 1px border that duplicates its edge", () => {
    // one 2x2 tile: (x,y) -> distinct color
    const tile = makePng(2, 2, (x, y) => [x * 100, y * 100, 50, 255]);
    const out = extrudeAtlas(tile, 2, 2, 1, 1);
    expect([out.width, out.height]).toEqual([4, 4]); // 2 + 2*EXTRUSION
    // interior is the source tile, inset by 1
    expect(px(out, 1, 1)).toEqual([0, 0, 50, 255]); // src (0,0)
    expect(px(out, 2, 2)).toEqual([100, 100, 50, 255]); // src (1,1)
    // borders duplicate the nearest edge pixel...
    expect(px(out, 0, 1)).toEqual([0, 0, 50, 255]); // left bleed = src (0,0)
    expect(px(out, 1, 0)).toEqual([0, 0, 50, 255]); // top bleed  = src (0,0)
    // ...and the corners duplicate the corner pixel
    expect(px(out, 0, 0)).toEqual([0, 0, 50, 255]); // TL = src (0,0)
    expect(px(out, 3, 3)).toEqual([100, 100, 50, 255]); // BR = src (1,1)
  });
});
