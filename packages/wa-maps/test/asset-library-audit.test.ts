import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildAssetUsageAuditV1,
  type ExpectedCompiledAtlasV1,
} from "../src/asset-library/audit.ts";
import { FLIP_H, FLIP_V } from "../src/tmj.ts";
import {
  filesBelow,
  isPhysicalTilesetAtlasPath,
  readCompiledAtlasAuthority,
} from "../tools/report-asset-usage.ts";

const A = "a".repeat(64);
const B = "b".repeat(64);
const DIMENSIONS = { width: 64, height: 32 };
const BYTE_LENGTH = 128;

function authority(
  packName: string,
  sha256 = A,
  relativeTargetPath = `tilesets/${packName}.png`,
): ExpectedCompiledAtlasV1 {
  return {
    packName,
    relativeTargetPath,
    sha256,
    byteLength: BYTE_LENGTH,
    pixelDimensions: DIMENSIONS,
  };
}

function physical(directory: string, packName: string, sha256 = A, filename = `${packName}.png`) {
  return {
    directory,
    packName,
    targetPath: `${directory}/tilesets/${filename}`,
    sha256,
    byteLength: BYTE_LENGTH,
    pixelDimensions: DIMENSIONS,
  };
}

function tileset(firstgid: number, name: string, image = `tilesets/${name}.png`) {
  return { firstgid, tilecount: 10, name, image };
}

function map(tilesets: unknown[], layers: unknown[]) {
  return { tilesets, layers };
}

describe("asset-library usage audit", () => {
  it("separates available, registered, GID-used, and directory-emitted packs", () => {
    const report = buildAssetUsageAuditV1({
      expectedCompiledAtlases: [authority("unused"), authority("props", B), authority("terrain")],
      rooms: [
        {
          path: "fixtures/a",
          tmj: map(
            [tileset(1, "terrain", "tilesets/terrain.png?v=build-1"), tileset(11, "props")],
            [
              {
                type: "group",
                layers: [
                  { type: "tilelayer", data: [1, (FLIP_H | 11) >>> 0] },
                  {
                    type: "objectgroup",
                    objects: [{ gid: (FLIP_V | 12) >>> 0 }, { name: "not-a-tile" }],
                  },
                ],
              },
            ],
          ),
        },
        {
          path: "fixtures/b",
          tmj: map([tileset(1, "terrain")], [{ type: "tilelayer", data: [1] }]),
        },
      ],
      physicalArtifacts: [
        physical("fixtures", "terrain"),
        physical("fixtures", "props", B),
        physical("fixtures", "unused"),
      ],
    });

    expect(report.availablePacks).toEqual(["props", "terrain", "unused"]);
    expect(report.neverRegisteredPacks).toEqual(["unused"]);
    expect(report.neverGidUsedPacks).toEqual(["unused"]);
    expect(report.registeredButNeverGidUsedPacks).toEqual([]);
    expect(report.rooms[0]).toEqual({
      roomPath: "fixtures/a",
      outputDirectory: "fixtures",
      registeredPacks: ["terrain", "props"],
      gidUsedPacks: ["terrain", "props"],
      unusedRegisteredPacks: [],
    });
    expect(report.outputDirectories).toEqual([
      {
        directory: "fixtures",
        registeredPacks: ["props", "terrain"],
        gidUsedPacks: ["props", "terrain"],
        physicallyEmittedPacks: ["props", "terrain", "unused"],
        registeredArtifacts: [
          { packName: "props", targetPath: "fixtures/tilesets/props.png" },
          { packName: "terrain", targetPath: "fixtures/tilesets/terrain.png" },
        ],
        physicalArtifacts: [
          {
            packName: "props",
            targetPath: "fixtures/tilesets/props.png",
            sha256: B,
            byteLength: BYTE_LENGTH,
            pixelDimensions: DIMENSIONS,
          },
          {
            packName: "terrain",
            targetPath: "fixtures/tilesets/terrain.png",
            sha256: A,
            byteLength: BYTE_LENGTH,
            pixelDimensions: DIMENSIONS,
          },
          {
            packName: "unused",
            targetPath: "fixtures/tilesets/unused.png",
            sha256: A,
            byteLength: BYTE_LENGTH,
            pixelDimensions: DIMENSIONS,
          },
        ],
        missingRegisteredArtifacts: [],
        extraPhysicalArtifacts: [
          {
            packName: "unused",
            targetPath: "fixtures/tilesets/unused.png",
            sha256: A,
            byteLength: BYTE_LENGTH,
            pixelDimensions: DIMENSIONS,
          },
        ],
      },
    ]);
  });

  it("reports an embedded pack registered without any live GID", () => {
    const report = buildAssetUsageAuditV1({
      expectedCompiledAtlases: [authority("props"), authority("terrain")],
      rooms: [
        {
          path: "fixtures/unused-registration",
          tmj: map(
            [tileset(1, "terrain"), tileset(11, "props")],
            [{ type: "tilelayer", data: [1] }],
          ),
        },
      ],
      physicalArtifacts: [],
    });

    expect(report.rooms[0]!.unusedRegisteredPacks).toEqual(["props"]);
    expect(report.registeredButNeverGidUsedPacks).toEqual(["props"]);
    expect(report.outputDirectories[0]!.missingRegisteredArtifacts).toEqual([
      { packName: "props", targetPath: "fixtures/tilesets/props.png" },
      { packName: "terrain", targetPath: "fixtures/tilesets/terrain.png" },
    ]);
  });

  it("rejects GIDs that resolve through no embedded range", () => {
    expect(() =>
      buildAssetUsageAuditV1({
        expectedCompiledAtlases: [authority("terrain")],
        rooms: [
          {
            path: "fixtures/bad-gid",
            tmj: map([tileset(10, "terrain")], [{ type: "tilelayer", data: [1] }]),
          },
        ],
        physicalArtifacts: [],
      }),
    ).toThrow(/GID 1 resolves to no embedded tileset/);
  });

  it("rejects two atlas authorities claiming one relative target", () => {
    expect(() =>
      buildAssetUsageAuditV1({
        expectedCompiledAtlases: [
          authority("a", A, "tilesets/collision.png"),
          authority("b", B, "tilesets/collision.png"),
        ],
        rooms: [],
        physicalArtifacts: [],
      }),
    ).toThrow(/already authorized for pack "a"/);
  });

  it("rejects different registered identities sharing one image path", () => {
    expect(() =>
      buildAssetUsageAuditV1({
        expectedCompiledAtlases: [
          authority("a", A, "tilesets/shared.png"),
          authority("b", B, "tilesets/shared.png"),
        ],
        rooms: [
          {
            path: "fixtures/a",
            tmj: map([tileset(1, "a", "tilesets/shared.png")], [{ type: "tilelayer", data: [1] }]),
          },
          {
            path: "fixtures/b",
            tmj: map([tileset(1, "b", "tilesets/shared.png")], [{ type: "tilelayer", data: [1] }]),
          },
        ],
        physicalArtifacts: [],
      }),
    ).toThrow(/already authorized for pack "a"/);
  });

  it("rejects a registration outside the declared available-pack authority", () => {
    expect(() =>
      buildAssetUsageAuditV1({
        expectedCompiledAtlases: [authority("declared")],
        rooms: [
          {
            path: "fixtures/unknown",
            tmj: map([tileset(1, "ghost")], [{ type: "tilelayer", data: [1] }]),
          },
        ],
        physicalArtifacts: [],
      }),
    ).toThrow(/registers pack "ghost" outside expectedCompiledAtlases/);
  });

  it("binds one pack to one exact target across registration and emission", () => {
    expect(() =>
      buildAssetUsageAuditV1({
        expectedCompiledAtlases: [authority("terrain", A, "tilesets/expected.png")],
        rooms: [
          {
            path: "fixtures/room",
            tmj: map(
              [tileset(1, "terrain", "tilesets/expected.png")],
              [{ type: "tilelayer", data: [1] }],
            ),
          },
        ],
        physicalArtifacts: [physical("fixtures", "terrain", A, "wrong.png")],
      }),
    ).toThrow(/compiled target mismatch.*expected "tilesets\/expected.png"/);
  });

  it("rejects one pack registered at different targets in a shared output directory", () => {
    expect(() =>
      buildAssetUsageAuditV1({
        expectedCompiledAtlases: [authority("terrain")],
        rooms: [
          {
            path: "fixtures/a",
            tmj: map([tileset(1, "terrain", "tilesets/a.png")], [{ type: "tilelayer", data: [1] }]),
          },
          {
            path: "fixtures/b",
            tmj: map([tileset(1, "terrain", "tilesets/b.png")], [{ type: "tilelayer", data: [1] }]),
          },
        ],
        physicalArtifacts: [],
      }),
    ).toThrow(/compiled authority requires "tilesets\/terrain.png"/);
  });

  it("rejects exact digest drift from the independent compiled authority", () => {
    const room = (directory: string) => ({
      path: `${directory}/room`,
      tmj: map([tileset(1, "terrain")], [{ type: "tilelayer", data: [1] }]),
    });
    expect(() =>
      buildAssetUsageAuditV1({
        expectedCompiledAtlases: [authority("terrain")],
        rooms: [room("a"), room("b")],
        physicalArtifacts: [physical("a", "terrain"), physical("b", "terrain", B)],
      }),
    ).toThrow(new RegExp(`compiled digest mismatch.*expected ${A}, received ${B}`));
  });

  it("rejects a physical target attributed to the wrong registered pack", () => {
    expect(() =>
      buildAssetUsageAuditV1({
        expectedCompiledAtlases: [authority("props"), authority("terrain")],
        rooms: [
          {
            path: "fixtures/room",
            tmj: map([tileset(1, "terrain")], [{ type: "tilelayer", data: [1] }]),
          },
        ],
        physicalArtifacts: [physical("fixtures", "props", A, "terrain.png")],
      }),
    ).toThrow(/target is registered to pack "terrain"/);
  });

  it("reports exact byte-length and decoded-dimension authority mismatches", () => {
    const wrongLength = physical("fixtures", "terrain");
    wrongLength.byteLength += 1;
    expect(() =>
      buildAssetUsageAuditV1({
        expectedCompiledAtlases: [authority("terrain")],
        rooms: [],
        physicalArtifacts: [wrongLength],
      }),
    ).toThrow(/compiled byte length mismatch.*expected 128, received 129/);

    const wrongDimensions = physical("fixtures", "terrain");
    wrongDimensions.pixelDimensions = { width: 63, height: 32 };
    expect(() =>
      buildAssetUsageAuditV1({
        expectedCompiledAtlases: [authority("terrain")],
        rooms: [],
        physicalArtifacts: [wrongDimensions],
      }),
    ).toThrow(/compiled dimensions mismatch.*expected 64x32, received 63x32/);
  });
});

describe("asset usage report path hardening", () => {
  it("rejects a symbolic link supplied as the report root", () => {
    const temporaryRoot = mkdtempSync(join(tmpdir(), "wa-asset-usage-report-"));
    try {
      const realRoot = join(temporaryRoot, "real-dist");
      const linkedRoot = join(temporaryRoot, "linked-dist");
      mkdirSync(realRoot);
      writeFileSync(join(realRoot, "map.tmj"), "{}");
      symlinkSync(realRoot, linkedRoot, "dir");
      expect(filesBelow(realRoot)).toEqual([join(realRoot, "map.tmj")]);
      expect(() => filesBelow(linkedRoot)).toThrow(/refuses symbolic-link root/);
    } finally {
      rmSync(temporaryRoot, { recursive: true, force: true });
    }
  });

  it("matches only a direct PNG child of an exact tilesets directory", () => {
    expect(isPhysicalTilesetAtlasPath(join("room", "tilesets", "atlas.png"))).toBe(true);
    expect(isPhysicalTilesetAtlasPath(join("room", "nottilesets", "atlas.png"))).toBe(false);
    expect(isPhysicalTilesetAtlasPath(join("room", "tilesets", "nested", "atlas.png"))).toBe(false);
    expect(isPhysicalTilesetAtlasPath(join("room", "tilesets", "atlas.jpg"))).toBe(false);
  });

  it("rejects a symbolic-link compiled-atlas authority", () => {
    const temporaryRoot = mkdtempSync(join(tmpdir(), "wa-atlas-authority-"));
    try {
      const authorityPath = join(temporaryRoot, "authority.json");
      const linkPath = join(temporaryRoot, "authority-link.json");
      writeFileSync(
        authorityPath,
        JSON.stringify({ schemaVersion: "compiled-atlas-authority@1", atlases: [] }),
      );
      symlinkSync(authorityPath, linkPath, "file");
      expect(readCompiledAtlasAuthority(authorityPath)).toEqual([]);
      expect(() => readCompiledAtlasAuthority(linkPath)).toThrow(/symbolic-link authority/);
    } finally {
      rmSync(temporaryRoot, { recursive: true, force: true });
    }
  });
});
