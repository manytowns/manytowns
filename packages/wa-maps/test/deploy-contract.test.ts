import { describe, expect, it } from "vitest";
import {
  assertVersionedScripts,
  assertVersionedTilesets,
  pngDimensions,
} from "../src/deploy-contract.ts";

describe("map deployment cache contract", () => {
  it("requires every mutable tileset URL to carry the current build id", () => {
    const tmj = {
      tilesets: [
        {
          image: "tilesets/terrain.build-1.png",
          imagewidth: 1088,
          imageheight: 1088,
        },
        {
          image: "tilesets/props.build-1.png",
          imagewidth: 544,
          imageheight: 374,
        },
      ],
    };

    expect(assertVersionedTilesets(tmj, "build-1")).toHaveLength(2);
    tmj.tilesets[1]!.image = "tilesets/props.stale.png";
    expect(() => assertVersionedTilesets(tmj, "build-1")).toThrow(/not versioned/);
  });

  it("requires every room-script URL to carry the current build id", () => {
    const tmj = {
      properties: [{ name: "script", value: "mainstreet.build-1.js" }],
    };

    expect(assertVersionedScripts(tmj, "build-1")).toEqual(["mainstreet.build-1.js"]);
    tmj.properties[0]!.value = "mainstreet.stale.js";
    expect(() => assertVersionedScripts(tmj, "build-1")).toThrow(/not versioned/);
  });

  it("reads dimensions from the PNG IHDR used by the live deploy check", () => {
    const bytes = new Uint8Array(24);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(bytes.buffer);
    view.setUint32(16, 2176);
    view.setUint32(20, 3264);

    expect(pngDimensions(bytes)).toEqual({ width: 2176, height: 3264 });
    expect(() => pngDimensions(new Uint8Array(24))).toThrow(/not a PNG/);
  });
});
