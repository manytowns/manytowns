import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildRgbaDuplicateReportV1,
  findRgbaDuplicatesV1,
} from "../src/asset-library/duplicates.ts";
import { filesBelow, isCompiledTilesetAtlasPath } from "../tools/report-asset-duplicates.ts";

function resource(
  id: string,
  width: number,
  height: number,
  rgba: number[],
  allowedTransforms: Array<
    | "identity"
    | "rotate-90"
    | "rotate-180"
    | "rotate-270"
    | "flip-x"
    | "flip-y"
    | "flip-diagonal"
    | "flip-antidiagonal"
  > = ["identity"],
) {
  return { id, width, height, rgba: Uint8Array.from(rgba), allowedTransforms };
}

describe("asset-library exact duplicate evidence", () => {
  it("reports exact RGBA identity", () => {
    const rgba = [1, 2, 3, 255, 4, 5, 6, 255];
    expect(findRgbaDuplicatesV1([resource("b", 2, 1, rgba), resource("a", 2, 1, rgba)])).toEqual([
      expect.objectContaining({
        leftId: "a",
        rightId: "b",
        kind: "exact-rgba",
        leftTransform: "identity",
        rightTransform: "identity",
      }),
    ]);
  });

  it("normalizes dead RGB beneath fully transparent pixels", () => {
    const report = findRgbaDuplicatesV1([
      resource("a", 1, 1, [255, 0, 0, 0]),
      resource("b", 1, 1, [0, 200, 100, 0]),
    ]);
    expect(report[0]).toMatchObject({
      kind: "transparent-rgb-normalized",
      leftTransform: "identity",
      rightTransform: "identity",
    });
  });

  it("uses each resource's independently declared transform witness", () => {
    const left = resource("left", 2, 1, [255, 0, 0, 255, 0, 0, 255, 255], ["identity", "flip-x"]);
    const rightUnsafe = resource("right", 2, 1, [0, 0, 255, 255, 255, 0, 0, 255], ["identity"]);
    expect(
      findRgbaDuplicatesV1([{ ...left, allowedTransforms: ["identity"] }, rightUnsafe]),
    ).toEqual([]);
    expect(findRgbaDuplicatesV1([left, rightUnsafe])[0]).toMatchObject({
      kind: "declared-safe-transform",
      leftTransform: "flip-x",
      rightTransform: "identity",
    });
  });

  it("supports declared-safe rectangular quarter turns", () => {
    const left = resource(
      "left",
      2,
      1,
      [255, 0, 0, 255, 0, 0, 255, 255],
      ["identity", "rotate-90"],
    );
    const right = resource(
      "right",
      1,
      2,
      [255, 0, 0, 255, 0, 0, 255, 255],
      ["identity", "rotate-90"],
    );
    expect(findRgbaDuplicatesV1([left, right])[0]).toMatchObject({
      kind: "declared-safe-transform",
      leftTransform: "rotate-90",
      rightTransform: "identity",
    });
  });

  it("finds a rectangular quarter turn declared only by the right-hand resource", () => {
    const target = resource("a-target", 1, 2, [255, 0, 0, 255, 0, 0, 255, 255], ["identity"]);
    const source = resource(
      "z-source",
      2,
      1,
      [255, 0, 0, 255, 0, 0, 255, 255],
      ["identity", "rotate-90"],
    );
    const expected = [
      expect.objectContaining({
        leftId: "a-target",
        rightId: "z-source",
        kind: "declared-safe-transform",
        leftTransform: "identity",
        rightTransform: "rotate-90",
      }),
    ];
    expect(findRgbaDuplicatesV1([target, source])).toEqual(expected);
    expect(findRgbaDuplicatesV1([source, target])).toEqual(expected);
    expect(buildRgbaDuplicateReportV1([source, target]).transformPairs).toEqual(expected);
  });

  it("matches a canonical orbit using different safe transforms on both resources", () => {
    const left = resource("left", 2, 1, [255, 0, 0, 255, 0, 0, 255, 255], ["identity", "flip-x"]);
    const right = resource(
      "right",
      1,
      2,
      [0, 0, 255, 255, 255, 0, 0, 255],
      ["identity", "rotate-270"],
    );
    expect(findRgbaDuplicatesV1([right, left])).toEqual([
      expect.objectContaining({
        leftId: "left",
        rightId: "right",
        leftTransform: "flip-x",
        rightTransform: "rotate-270",
      }),
    ]);
  });

  it("rejects malformed pixel buffers", () => {
    expect(() => findRgbaDuplicatesV1([resource("bad", 2, 2, [1, 2, 3, 4])])).toThrow(
      /has 4 bytes, expected 16/,
    );
  });

  it("groups large exact sets without emitting every pair", () => {
    const rgba = [1, 2, 3, 255];
    const report = buildRgbaDuplicateReportV1([
      resource("a", 1, 1, rgba),
      resource("b", 1, 1, rgba),
      resource("c", 1, 1, rgba),
    ]);
    expect(report.groups).toEqual([
      expect.objectContaining({ kind: "exact-rgba", resourceIds: ["a", "b", "c"] }),
    ]);
    expect(report.transformPairs).toEqual([]);
  });

  it("keeps a large compact exact group linear instead of expanding all pairs", () => {
    const resourceCount = 4_096;
    const report = buildRgbaDuplicateReportV1(
      Array.from({ length: resourceCount }, (_, index) =>
        resource(`tile-${index.toString().padStart(4, "0")}`, 1, 1, [1, 2, 3, 255]),
      ),
    );
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]).toMatchObject({ kind: "exact-rgba" });
    expect(report.groups[0]!.resourceIds).toHaveLength(resourceCount);
    expect(report.transformPairs).toEqual([]);
  });
});

describe("compiled duplicate report path hardening", () => {
  it("rejects a symbolic link supplied as the audit root", () => {
    const temporaryRoot = mkdtempSync(join(tmpdir(), "wa-duplicate-report-"));
    try {
      const realRoot = join(temporaryRoot, "real-dist");
      const linkedRoot = join(temporaryRoot, "linked-dist");
      mkdirSync(realRoot);
      writeFileSync(join(realRoot, "atlas.png"), "fixture");
      symlinkSync(realRoot, linkedRoot, "dir");
      expect(filesBelow(realRoot)).toEqual([join(realRoot, "atlas.png")]);
      expect(() => filesBelow(linkedRoot)).toThrow(/refuses symbolic link/);
    } finally {
      rmSync(temporaryRoot, { recursive: true, force: true });
    }
  });

  it("matches an exact tilesets directory component", () => {
    expect(isCompiledTilesetAtlasPath(join("room", "tilesets", "atlas.png"))).toBe(true);
    expect(isCompiledTilesetAtlasPath(join("room", "nottilesets", "atlas.png"))).toBe(false);
    expect(isCompiledTilesetAtlasPath(join("room", "tilesets-old", "atlas.png"))).toBe(false);
  });
});
