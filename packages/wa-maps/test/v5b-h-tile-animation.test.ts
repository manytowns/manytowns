import { describe, expect, it } from "vitest";
import { verifyTmjTilesetTiles } from "../src/v5b-h-evidence.ts";

const check = (tiles: unknown) => () =>
  verifyTmjTilesetTiles({ tiles, tilecount: 10, label: "tiles", path: "millbrook.tmj" });

const flame = (...frames: unknown[]) => [{ id: 3, animation: frames }];

describe("release evidence: per-tile records", () => {
  it("accepts a flame that flickers between tiles of its own tileset", () => {
    expect(check(flame({ tileid: 3, duration: 200 }, { tileid: 9, duration: 200 }))).not.toThrow();
    expect(check([{ id: 1, properties: [] }])).not.toThrow();
  });

  it("refuses art or shapes the reviewed atlas does not hold", () => {
    expect(check([{ id: 1, image: "other.png" }])).toThrow(/alternate art or geometry/);
    expect(check([{ id: 1, objectgroup: {} }])).toThrow(/alternate art or geometry/);
    expect(
      check([{ id: 1, image: "other.png", animation: [{ tileid: 1, duration: 200 }] }]),
    ).toThrow(/alternate art or geometry/);
  });

  it("refuses frames outside the tileset, malformed frames and empty animations", () => {
    for (const frame of [
      { tileid: 10, duration: 200 },
      { tileid: -1, duration: 200 },
      { tileid: 3, duration: 0 },
      { tileid: 3 },
      { tileid: 3, duration: 200, image: "other.png" },
    ]) {
      expect(check(flame(frame))).toThrow(/stay inside its evidence-bound tileset/);
    }
    expect(check(flame())).toThrow(/needs a tile/);
    expect(check([{ id: 10, animation: [{ tileid: 3, duration: 200 }] }])).toThrow(/needs a tile/);
  });
});
