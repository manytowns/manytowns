import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/world-release.ts";
import {
  V5bHEvidenceError,
  classifyV5bHCandidateDelta,
  type V5bHEvidenceV1,
} from "../src/v5b-h-evidence.ts";

/**
 * Fast-path contract. The classifier decides whether an owner may
 * re-approve a candidate by delta attestation instead of a full packet
 * review, so the load-bearing property is NEGATIVE: nothing that changes the
 * reviewed corpus may ever read as green. These fixtures are hand-built
 * (not assembled through the production path) precisely so a future change to
 * evidence assembly cannot quietly weaken the classification contract.
 */

function ref(
  path: string,
  marker: string,
  mediaType: V5bHEvidenceV1["syntheticAtlas"]["mediaType"] = "image/png",
) {
  const bytes = Buffer.from(marker);
  return {
    path,
    mediaType,
    sha256: sha256Hex(bytes),
    byteLength: bytes.byteLength,
    pixelDimensions: mediaType === "image/png" ? { width: 64, height: 96 } : null,
  };
}

function approvedCandidate(): V5bHEvidenceV1 {
  return {
    schemaVersion: "v5b-h-evidence@1",
    gate: "V5b-H",
    claim: "production-art-and-elected-credit-byte-parity",
    fixtureProfile: "hydrated-production",
    publishable: true,
    status: "pass",
    authorizationReference: "review-session-a",
    source: {
      gitCommitSha: "a".repeat(40),
      compilerSourceTreeSha256: "b".repeat(64),
      generatorVersion: "wa-maps@1",
    },
    toolchain: {
      platform: "linux",
      architecture: "x64",
      nodeVersion: "v24.12.0",
      zlibVersion: "1.3.1",
      pngEncoder: "pngjs-sync-write-lockfile-pinned",
    },
    scope: {
      mapAtlases: "complete",
      electedCredits: "complete",
      wokaCollection: "complete",
      mtEntityCollection: "complete",
    },
    sourceInputs: [
      {
        kind: "atlas-source",
        logicalId: "fixture-pack",
        electedLicense: "CC-BY-SA-4.0",
        artifact: ref("assets/fixture-pack.png", "atlas-source"),
      },
      {
        kind: "credit-source",
        logicalId: "CREDITS-fixture.txt",
        electedLicense: "CC-BY-SA-4.0",
        artifact: ref("assets/CREDITS-fixture.txt", "credit", "text/plain"),
      },
    ],
    compiledAtlases: [
      {
        packName: "fixture-pack",
        sourcePath: "assets/fixture-pack.png",
        artifact: ref("tilesets/fixture-pack.build-1.png", "compiled"),
      },
    ],
    runtimeArtifacts: [
      { kind: "woka", artifact: ref("woka/survivor-1.png", "woka") },
      { kind: "mt-collection", artifact: ref("props/props/CRATE.png", "crate") },
    ],
    syntheticAtlas: ref("tilesets/synthetic.build-1.png", "synthetic"),
    lpcManifest: ref("runtime-data/world/lpc-collection.json", "manifest", "application/json"),
    closures: {
      consumerSha256: "c".repeat(64),
      inputSha256: "d".repeat(64),
      outputSha256: "e".repeat(64),
    },
    checks: ["atlases.production-parity", "credits.byte-parity", "woka.byte-parity"],
  };
}

/** Deep clone so a mutation in one fixture cannot leak into its pair. */
function freshCandidate(): V5bHEvidenceV1 {
  return JSON.parse(JSON.stringify(approvedCandidate())) as V5bHEvidenceV1;
}

describe("V5b-H candidate delta (fast path)", () => {
  it("classifies an identical pair as green with no deltas at all", () => {
    const delta = classifyV5bHCandidateDelta(approvedCandidate(), freshCandidate());

    expect(delta.verdict).toBe("green");
    expect(delta.identity).toEqual([]);
    expect(delta.content).toEqual([]);
    expect(delta.environment).toEqual([]);
    expect(delta.posture).toEqual([]);
  });

  it("classifies a pure re-prep at a later commit as green, naming the identity move", () => {
    const candidate = freshCandidate();
    candidate.source.gitCommitSha = "f".repeat(40);
    candidate.source.compilerSourceTreeSha256 = "9".repeat(64);
    candidate.authorizationReference = "review-session-b";

    const delta = classifyV5bHCandidateDelta(approvedCandidate(), candidate);

    expect(delta.verdict).toBe("green");
    expect(delta.content).toEqual([]);
    // Identity movement is reported, never hidden: a compiler-source change
    // with identical outputs is exactly what the owner attests around.
    expect(delta.identity.map((entry) => entry.field)).toEqual([
      "source.gitCommitSha",
      "source.compilerSourceTreeSha256",
      "authorizationReference",
    ]);
  });

  it.each([
    [
      "a rehashed source input",
      (c: V5bHEvidenceV1) => (c.sourceInputs[0]!.artifact.sha256 = "0".repeat(64)),
    ],
    [
      "a rehashed compiled atlas",
      (c: V5bHEvidenceV1) => (c.compiledAtlases[0]!.artifact.sha256 = "0".repeat(64)),
    ],
    [
      "a rehashed runtime artifact",
      (c: V5bHEvidenceV1) => (c.runtimeArtifacts[0]!.artifact.sha256 = "0".repeat(64)),
    ],
    ["a changed byte length", (c: V5bHEvidenceV1) => (c.sourceInputs[0]!.artifact.byteLength += 1)],
    [
      "changed pixel dimensions",
      (c: V5bHEvidenceV1) =>
        (c.compiledAtlases[0]!.artifact.pixelDimensions = { width: 1, height: 1 }),
    ],
    [
      "a re-pathed artifact",
      (c: V5bHEvidenceV1) => (c.runtimeArtifacts[0]!.artifact.path = "woka/renamed.png"),
    ],
    [
      "a changed elected license",
      (c: V5bHEvidenceV1) => (c.sourceInputs[0]!.electedLicense = "CC0-1.0"),
    ],
    [
      "a changed atlas source path",
      (c: V5bHEvidenceV1) => (c.compiledAtlases[0]!.sourcePath = "assets/other.png"),
    ],
    [
      "a rehashed synthetic atlas",
      (c: V5bHEvidenceV1) => (c.syntheticAtlas.sha256 = "0".repeat(64)),
    ],
    ["a rehashed LPC manifest", (c: V5bHEvidenceV1) => (c.lpcManifest.sha256 = "0".repeat(64))],
    ["a moved output closure", (c: V5bHEvidenceV1) => (c.closures.outputSha256 = "0".repeat(64))],
  ])("classifies %s as red", (_label, mutate) => {
    const candidate = freshCandidate();
    mutate(candidate);

    const delta = classifyV5bHCandidateDelta(approvedCandidate(), candidate);

    expect(delta.verdict).toBe("red");
    expect(delta.content.length).toBeGreaterThan(0);
  });

  it("classifies an added or removed corpus entry as red, naming the absent side", () => {
    const added = freshCandidate();
    added.runtimeArtifacts.push({ kind: "woka", artifact: ref("woka/survivor-2.png", "extra") });
    const addedDelta = classifyV5bHCandidateDelta(approvedCandidate(), added);
    expect(addedDelta.verdict).toBe("red");
    expect(addedDelta.content).toContainEqual(
      expect.objectContaining({
        field: "runtime-artifact:woka:woka/survivor-2.png",
        approved: "(absent)",
      }),
    );

    const removed = freshCandidate();
    removed.runtimeArtifacts.pop();
    const removedDelta = classifyV5bHCandidateDelta(approvedCandidate(), removed);
    expect(removedDelta.verdict).toBe("red");
    expect(removedDelta.content).toContainEqual(
      expect.objectContaining({
        field: "runtime-artifact:mt-collection:props/props/CRATE.png",
        candidate: "(absent)",
      }),
    );
  });

  it.each([
    ["a node upgrade", (c: V5bHEvidenceV1) => (c.toolchain.nodeVersion = "v24.13.0")],
    ["a zlib change", (c: V5bHEvidenceV1) => (c.toolchain.zlibVersion = "1.3.2")],
    ["an architecture change", (c: V5bHEvidenceV1) => (c.toolchain.architecture = "arm64")],
  ])("classifies %s with an identical corpus as amber", (_label, mutate) => {
    const candidate = freshCandidate();
    mutate(candidate);

    const delta = classifyV5bHCandidateDelta(approvedCandidate(), candidate);

    expect(delta.verdict).toBe("amber");
    expect(delta.content).toEqual([]);
    expect(delta.environment.length).toBe(1);
  });

  it("classifies a posture change as amber, including a reordered check list", () => {
    const reordered = freshCandidate();
    reordered.checks = [...reordered.checks].reverse();
    const reorderedDelta = classifyV5bHCandidateDelta(approvedCandidate(), reordered);
    expect(reorderedDelta.verdict).toBe("amber");
    expect(reorderedDelta.posture.map((entry) => entry.field)).toEqual(["checks"]);

    const dropped = freshCandidate();
    dropped.checks = dropped.checks.slice(0, 1);
    expect(classifyV5bHCandidateDelta(approvedCandidate(), dropped).verdict).toBe("amber");
  });

  it("never lets a corpus change hide behind an environment change", () => {
    const candidate = freshCandidate();
    candidate.toolchain.nodeVersion = "v24.13.0";
    candidate.sourceInputs[0]!.artifact.sha256 = "0".repeat(64);

    const delta = classifyV5bHCandidateDelta(approvedCandidate(), candidate);

    expect(delta.verdict).toBe("red");
    expect(delta.environment.length).toBe(1);
    expect(delta.content.length).toBe(1);
  });

  it("rejects a candidate whose corpus keys collide instead of silently pairing them", () => {
    const candidate = freshCandidate();
    candidate.runtimeArtifacts.push({ ...candidate.runtimeArtifacts[0]! });

    expect(() => classifyV5bHCandidateDelta(approvedCandidate(), candidate)).toThrow(
      V5bHEvidenceError,
    );
  });
});
