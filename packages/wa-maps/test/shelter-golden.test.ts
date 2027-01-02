import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PACK_LPCT_BRICKS } from "../packs/lpc-imported.ts";
import { PACK_LPCR_BRICK_EDGING } from "../packs/lpc-revised.ts";
import { rewritePackGeometry } from "../src/build-lib.ts";
import { buildShelter } from "./fixtures/shelter/source/shelter.ts";
import type { CompilerFingerprintV1 } from "../src/spec/compiler-fingerprint.ts";
import type { JsonGoldenArtifactV1, WamCompatibilityProfileV1 } from "../src/spec/schema-types.ts";
import type { TmjMap, TmjObjectLayer, TmjTileLayer } from "../src/tmj.ts";
import { assertRoomValid, reachabilityErrors } from "../src/validate.ts";
import type { WamFile } from "../src/wam.ts";
import { currentEntityCollections } from "../src/spec/validate-inputs.ts";

interface ShelterGoldenV1 {
  schemaVersion: "shelter-golden@1";
  sourceCompiler: CompilerFingerprintV1;
  tmj: JsonGoldenArtifactV1;
  wam: JsonGoldenArtifactV1;
  semanticAssertions: {
    roomSize: { width: 16; height: 12 };
    packOrder: ["lpcr-brick-edging", "lpct-bricks", "synthetic-test"];
    floorLayerObjectCount: 0;
    tmjDoorToLobbyObjectCount: 0;
    startMarkers: [{ x: 7; y: 2 }, { x: 8; y: 2 }];
    exitAreaName: "door-to-lobby";
    exitUrl: "../lobby/module-lobby.wam";
  };
}

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const GOLDEN_PATH = resolve(
  REPOSITORY_ROOT,
  "packages/wa-maps/test/fixtures/shelter/current/golden.json",
);
const golden = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as ShelterGoldenV1;
const compilerGolden = JSON.parse(
  readFileSync(
    resolve(
      REPOSITORY_ROOT,
      "packages/wa-maps/test/fixtures/compiler/current/compiler-fingerprint.json",
    ),
    "utf8",
  ),
) as CompilerFingerprintV1;

const EXPECTED_TMJ_PATH = "packages/wa-maps/test/fixtures/shelter/current/shelter.tmj" as const;
const EXPECTED_WAM_PATH = "packages/wa-maps/test/fixtures/shelter/current/shelter.wam" as const;
const SHELTER_PLAY_BASE_URL = "http://play.manytowns.localhost";
const SHELTER_MAPS_BASE_URL = "http://maps.manytowns.localhost";
const CURRENT_ENTITY_COLLECTIONS = currentEntityCollections(
  SHELTER_PLAY_BASE_URL,
  SHELTER_MAPS_BASE_URL,
);
const WAM_COMPATIBILITY_PROFILE: WamCompatibilityProfileV1 = {
  schemaVersion: "wam-compatibility-profile@1",
  topLevelKeyOrder: ["version", "mapUrl", "entities", "entityCollections", "areas", "metadata"],
  entityCollections: CURRENT_ENTITY_COLLECTIONS,
  vendorBeforeMetadata: true,
  goldenSource: golden.wam,
};

function readArtifact(artifact: JsonGoldenArtifactV1): Buffer {
  return readFileSync(resolve(REPOSITORY_ROOT, artifact.path));
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function tileLayers(map: TmjMap): TmjTileLayer[] {
  return map.layers.flatMap((layer) =>
    layer.type === "group"
      ? layer.layers.filter((child): child is TmjTileLayer => child.type === "tilelayer")
      : layer.type === "tilelayer"
        ? [layer]
        : [],
  );
}

function objectLayers(map: TmjMap): TmjObjectLayer[] {
  return map.layers.flatMap((layer) =>
    layer.type === "group"
      ? layer.layers.filter((child): child is TmjObjectLayer => child.type === "objectgroup")
      : layer.type === "objectgroup"
        ? [layer]
        : [],
  );
}

function buildLegacyShelterOracle(): {
  tmj: TmjMap;
  wam: WamFile;
  tmjBytes: Buffer;
  wamBytes: Buffer;
} {
  // Match build.ts: art-pack geometry is rewritten before any room is built.
  rewritePackGeometry([PACK_LPCR_BRICK_EDGING, PACK_LPCT_BRICKS]);
  const { tmj, wam } = buildShelter({
    backUrl: golden.semanticAssertions.exitUrl,
    entityCollections: CURRENT_ENTITY_COLLECTIONS,
  });
  return {
    tmj,
    wam,
    tmjBytes: Buffer.from(JSON.stringify(tmj, null, 1)),
    wamBytes: Buffer.from(JSON.stringify(wam, null, 1)),
  };
}

describe("Shelter compatibility golden", () => {
  it("locks the checked-in raw bytes and normative artifact records first", () => {
    expect(Object.keys(golden)).toEqual([
      "schemaVersion",
      "sourceCompiler",
      "tmj",
      "wam",
      "semanticAssertions",
    ]);
    expect(golden.schemaVersion).toBe("shelter-golden@1");
    expect(golden.tmj.path).toBe(EXPECTED_TMJ_PATH);
    expect(golden.wam.path).toBe(EXPECTED_WAM_PATH);
    expect(golden.sourceCompiler).toMatchObject({
      schemaVersion: "compiler-fingerprint@1",
      packageVersion: "0.0.1",
    });
    expect(golden.sourceCompiler).toEqual(compilerGolden);
    expect(golden.sourceCompiler.sourceTreeSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(golden.semanticAssertions).toEqual({
      roomSize: { width: 16, height: 12 },
      packOrder: ["lpcr-brick-edging", "lpct-bricks", "synthetic-test"],
      floorLayerObjectCount: 0,
      tmjDoorToLobbyObjectCount: 0,
      startMarkers: [
        { x: 7, y: 2 },
        { x: 8, y: 2 },
      ],
      exitAreaName: "door-to-lobby",
      exitUrl: "../lobby/module-lobby.wam",
    });

    for (const artifact of [golden.tmj, golden.wam]) {
      expect(Object.keys(artifact)).toEqual(["path", "sha256", "byteLength"]);
      const bytes = readArtifact(artifact);
      expect(bytes.byteLength).toBe(artifact.byteLength);
      expect(sha256(bytes)).toBe(artifact.sha256);
    }
  });

  it("requires the retained legacy oracle to reproduce the exact checked-in TMJ and WAM", () => {
    const candidate = buildLegacyShelterOracle();

    expect(candidate.tmjBytes).toEqual(readArtifact(golden.tmj));
    expect(candidate.wamBytes).toEqual(readArtifact(golden.wam));
    expect(sha256(candidate.tmjBytes)).toBe(golden.tmj.sha256);
    expect(sha256(candidate.wamBytes)).toBe(golden.wam.sha256);
    expect(() => assertRoomValid("interiors/shelter", candidate.tmj, candidate.wam)).not.toThrow();
  });

  it("locks WAM key order, collection order, and the WAM-only lobby door", () => {
    const tmj = JSON.parse(readArtifact(golden.tmj).toString("utf8")) as TmjMap;
    const wam = JSON.parse(readArtifact(golden.wam).toString("utf8")) as WamFile;
    const wamKeys = Object.keys(wam);

    expect(WAM_COMPATIBILITY_PROFILE.goldenSource).toEqual(golden.wam);
    expect(wamKeys).toEqual(WAM_COMPATIBILITY_PROFILE.topLevelKeyOrder);
    const vendorIndex = wamKeys.indexOf("vendor");
    const metadataIndex = wamKeys.indexOf("metadata");
    if (vendorIndex >= 0 && metadataIndex >= 0) expect(vendorIndex).toBeLessThan(metadataIndex);
    expect(WAM_COMPATIBILITY_PROFILE.vendorBeforeMetadata).toBe(true);
    expect(wam.entityCollections).toEqual(WAM_COMPATIBILITY_PROFILE.entityCollections);

    const floorLayers = objectLayers(tmj).filter((layer) => layer.name === "floorLayer");
    const tmjDoorObjects = objectLayers(tmj).flatMap((layer) =>
      layer.objects.filter((object) => object.name === golden.semanticAssertions.exitAreaName),
    );
    const wamDoors = wam.areas.filter(
      (area) => area.name === golden.semanticAssertions.exitAreaName,
    );

    expect(floorLayers).toHaveLength(1);
    expect(floorLayers[0]?.objects).toEqual([]);
    expect(floorLayers[0]?.objects).toHaveLength(golden.semanticAssertions.floorLayerObjectCount);
    expect(tmjDoorObjects).toHaveLength(golden.semanticAssertions.tmjDoorToLobbyObjectCount);
    expect(wamDoors).toHaveLength(1);
    expect(wamDoors[0]?.properties).toEqual([
      {
        id: "9cfd3aac-f694-564d-9234-6c243b0555ea",
        type: "exit",
        url: golden.semanticAssertions.exitUrl,
        areaName: "",
      },
    ]);
  });

  it("proves both one-cell spawn markers reach the lobby exit independently", () => {
    const tmj = JSON.parse(readArtifact(golden.tmj).toString("utf8")) as TmjMap;
    const wam = JSON.parse(readArtifact(golden.wam).toString("utf8")) as WamFile;
    const startLayer = tileLayers(tmj).find((layer) => layer.name === "start");
    if (!startLayer) throw new Error("Shelter golden has no start layer");

    const markers = startLayer.data.flatMap((gid, index) =>
      gid === 0 ? [] : [{ x: index % tmj.width, y: Math.floor(index / tmj.width), gid, index }],
    );
    expect(markers.map(({ x, y }) => ({ x, y }))).toEqual(golden.semanticAssertions.startMarkers);

    const proofs = markers.map((marker) => {
      const candidate = structuredClone(tmj);
      const candidateStart = tileLayers(candidate).find((layer) => layer.name === "start");
      if (!candidateStart) throw new Error("Shelter candidate has no start layer");
      candidateStart.data.fill(0);
      candidateStart.data[marker.index] = marker.gid;
      return {
        candidate: { x: marker.x, y: marker.y },
        markerCellCount: candidateStart.data.filter((gid) => gid !== 0).length,
        reachabilityErrors: reachabilityErrors(candidate, wam),
      };
    });

    expect(proofs).toEqual([
      {
        candidate: { x: 7, y: 2 },
        markerCellCount: 1,
        reachabilityErrors: [],
      },
      {
        candidate: { x: 8, y: 2 },
        markerCellCount: 1,
        reachabilityErrors: [],
      },
    ]);
  });

  it("locks the remaining Shelter semantic assertions without normalizing output", () => {
    const tmj = JSON.parse(readArtifact(golden.tmj).toString("utf8")) as TmjMap;
    const wam = JSON.parse(readArtifact(golden.wam).toString("utf8")) as WamFile;

    expect({ width: tmj.width, height: tmj.height }).toEqual(golden.semanticAssertions.roomSize);
    expect(tmj.tilesets.map((tileset) => tileset.name)).toEqual(
      golden.semanticAssertions.packOrder,
    );
    expect(wam.areas.map((area) => area.name)).toEqual([golden.semanticAssertions.exitAreaName]);
    expect(tmj.properties?.some((property) => property.name === "buildId")).toBe(false);
  });
});
