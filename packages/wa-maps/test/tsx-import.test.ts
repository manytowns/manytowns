import { describe, expect, it } from "vitest";
import { parseTsx, toWangSetDefs } from "../src/tsx-import.ts";

const FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<tileset version="1.10" tiledversion="1.10.2" name="fixture" tilewidth="32" tileheight="32" tilecount="16" columns="4">
 <image source="fixture.png" width="128" height="128"/>
 <tile id="3">
  <animation><frame tileid="3" duration="200"/><frame tileid="7" duration="200"/></animation>
 </tile>
 <terraintypes>
  <terrain name="Grass" tile="-1"/>
  <terrain name="Dirt" tile="-1"/>
 </terraintypes>
 <tile id="5" terrain="0,0,1,1"/>
 <tile id="6" terrain=",,0,0"/>
 <wangsets>
  <wangset name="Ground" type="corner" tile="-1">
   <wangcolor name="Grass" color="#00ff00" tile="-1" probability="1"/>
   <wangcolor name="Dirt" color="#885500" tile="-1" probability="1"/>
   <wangtile tileid="0" wangid="0,1,0,1,0,1,0,1"/>
   <wangtile tileid="1" wangid="0,2,0,2,0,2,0,2"/>
   <wangtile tileid="2" wangid="0,1,0,2,0,2,0,1"/>
  </wangset>
  <wangset name="Fence" type="edge" tile="-1">
   <wangcolor name="Wood" color="#aa8855" tile="-1" probability="1"/>
   <wangtile tileid="4" wangid="1,0,1,0,0,0,0,0"/>
  </wangset>
  <wangset name="Roof" type="mixed" tile="-1">
   <wangcolor name="Slate" color="#445566" tile="-1" probability="1"/>
   <wangtile tileid="8" wangid="1,1,1,1,1,1,1,1"/>
   <wangtile tileid="9" wangid="1,1,0,1,1,1,0,1"/>
   <wangtile tileid="10" wangid="1,0,1,0,1,0,1,0"/>
  </wangset>
 </wangsets>
</tileset>`;

describe("parseTsx", () => {
  const parsed = parseTsx(FIXTURE);

  it("reads tileset geometry and image", () => {
    expect(parsed.name).toBe("fixture");
    expect(parsed.tileWidth).toBe(32);
    expect(parsed.tileCount).toBe(16);
    expect(parsed.columns).toBe(4);
    expect(parsed.image).toEqual({
      source: "fixture.png",
      width: 128,
      height: 128,
    });
  });

  it("reads all wangsets with types, colors, tiles", () => {
    expect(parsed.wangSets.map((s) => [s.name, s.type, s.tiles.length])).toEqual([
      ["Ground", "corner", 3],
      ["Fence", "edge", 1],
      ["Roof", "mixed", 3],
      ["Terrains (legacy)", "corner", 2],
    ]);
    expect(parsed.wangSets[0]!.colors).toEqual(["Grass", "Dirt"]);
    expect(parsed.wangSets[0]!.tiles[2]).toEqual({
      tileId: 2,
      wangId: [0, 1, 0, 2, 0, 2, 0, 1],
    });
  });

  it("counts animated tiles without importing them", () => {
    expect(parsed.animatedTiles).toBe(1);
  });

  it("converts legacy terraintypes to a corner wangset", () => {
    const legacy = parsed.wangSets.find((s) => s.name === "Terrains (legacy)")!;
    expect(legacy.type).toBe("corner");
    expect(legacy.colors).toEqual(["Grass", "Dirt"]);
    // terrain="0,0,1,1" = tl,tr,bl,br -> wangId [top,TR,right,BR,bottom,BL,left,TL]
    expect(legacy.tiles.find((t) => t.tileId === 5)!.wangId).toEqual([0, 1, 0, 2, 0, 2, 0, 1]);
    // blank corners = none (0)
    expect(legacy.tiles.find((t) => t.tileId === 6)!.wangId).toEqual([0, 0, 0, 1, 0, 1, 0, 0]);
  });

  it("rejects malformed wangids", () => {
    expect(() => parseTsx(FIXTURE.replace('wangid="0,1,0,1,0,1,0,1"', 'wangid="0,1"'))).toThrow(
      /malformed wangid/,
    );
  });
});

describe("toWangSetDefs (mixed projection)", () => {
  const sets = toWangSetDefs(parseTsx(FIXTURE).wangSets);

  it("passes corner and edge sets through verbatim", () => {
    expect(sets.find((s) => s.name === "Ground")?.type).toBe("corner");
    expect(sets.find((s) => s.name === "Fence")?.tiles[0]!.wangId).toEqual([
      1, 0, 1, 0, 0, 0, 0, 0,
    ]);
  });

  it("projects a mixed set into corner and edge views", () => {
    const corners = sets.find((s) => s.name === "Roof (corners)")!;
    const edges = sets.find((s) => s.name === "Roof (edges)")!;
    // tile 8 (all-1s) survives both projections
    expect(corners.tiles.map((t) => t.tileId)).toContain(8);
    expect(edges.tiles.map((t) => t.tileId)).toContain(8);
    // corner view zeroes the even slots
    expect(corners.tiles.find((t) => t.tileId === 8)!.wangId).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
    // tile 10 has edge data only -> drops from the corner view
    expect(corners.tiles.map((t) => t.tileId)).not.toContain(10);
    expect(edges.tiles.map((t) => t.tileId)).toContain(10);
    // identical projections become variants: tiles 8 and 9 share the corner
    // key [0,1,0,1,0,1,0,1] — both must be present for hash-picking
    const key = [0, 1, 0, 1, 0, 1, 0, 1].join(",");
    const variants = corners.tiles.filter((t) => t.wangId.join(",") === key);
    expect(variants.map((t) => t.tileId).sort()).toEqual([8, 9]);
  });
});
