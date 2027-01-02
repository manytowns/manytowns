import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildHub } from "./fixtures/legacy/source/hub.ts";
import { currentEntityCollections } from "../src/spec/validate-inputs.ts";
import { assertSemanticSchema } from "../src/spec/json-schema.ts";
import type { MapgenFixtureManifestV1 } from "../src/spec/schema-types.ts";

interface LegacyBuildFailureV1 {
  schemaVersion: "legacy-build-failure@1";
  fixtureId: "registry/legacy-empty-modules";
  stage: "room-construction";
  roomId: "hub/settlement";
  code: "legacy.room-placement-conflict";
  cause: { name: string; message: string };
}

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const manifest = JSON.parse(
  readFileSync(
    resolve(REPOSITORY_ROOT, "packages/wa-maps/test/fixtures/legacy/manifest.json"),
    "utf8",
  ),
) as MapgenFixtureManifestV1;
const manifestFixture = manifest.fixtures[0]!;
if (!manifestFixture || manifestFixture.expectedBuildOutcome.kind !== "expected-failure") {
  throw new Error("legacy fixture manifest must contain one expected failure");
}
const expectedFailure = manifestFixture.expectedBuildOutcome;
const failureArtifact = expectedFailure.exactFailureGolden;
const fixtureBytes = readFileSync(resolve(REPOSITORY_ROOT, failureArtifact.path));
const fixture = JSON.parse(fixtureBytes.toString("utf8")) as LegacyBuildFailureV1;

function executeLegacyFixture(): LegacyBuildFailureV1 {
  try {
    // The historical failure remains reproducible without a production town factory.
    buildHub({
      viewerUrl: "https://app.example.test/characters",
      lobbyUrl: "../lobby/module-lobby.wam",
      entityCollections: currentEntityCollections(
        "https://play.example.test",
        "https://maps.example.test",
      ),
    });
  } catch (error) {
    return {
      schemaVersion: "legacy-build-failure@1",
      fixtureId: "registry/legacy-empty-modules",
      stage: "room-construction",
      roomId: "hub/settlement",
      code: "legacy.room-placement-conflict",
      cause: {
        name: error instanceof Error ? error.name : "UnknownThrownValue",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
  throw new Error("legacy=true unexpectedly completed; update the fixture only after review");
}

describe("legacy compatibility failure", () => {
  it("locks the literal JsonGoldenArtifact record from the checked manifest", () => {
    expect(() => assertSemanticSchema("mapgen-fixture-manifest", manifest)).not.toThrow();
    expect(manifest).toEqual({
      schemaVersion: "mapgen-fixture-manifest@1",
      sourceCommitSha: "c05e062b77891ab98dc74172baa006d2fb9d4522",
      fixtures: [
        {
          id: "registry/legacy-empty-modules",
          purpose: "Executable compatibility record for the current legacy hub placement conflict",
          rollout: {
            schemaVersion: "rollout-flags@1",
            includeLegacyRooms: true,
            includeDevelopmentBlockout: false,
            shelterProvider: "legacy-oracle",
            registryAuthority: "legacy-build-all-rooms",
            publicationStrategy: "legacy-direct-upload",
          },
          modules: [],
          developmentBlockout: null,
          expectedBuildOutcome: {
            kind: "expected-failure",
            stage: "room-construction",
            roomId: "hub/settlement",
            code: "legacy.room-placement-conflict",
            exactFailureGolden: failureArtifact,
          },
        },
      ],
    });
    expect(failureArtifact).toEqual({
      path: "packages/wa-maps/test/fixtures/legacy/current-failure.json",
      sha256: "7202694cc721bbf269fce2f87251e57634dc0bcff4142492833f65af863ab3e0",
      byteLength: 387,
    });
    expect(fixtureBytes.byteLength).toBe(failureArtifact.byteLength);
    expect(createHash("sha256").update(fixtureBytes).digest("hex")).toBe(failureArtifact.sha256);
  });

  it("executes the real legacy path and reproduces the exact structured failure", () => {
    const actual = executeLegacyFixture();
    const expectedOutcome = expectedFailure;

    expect(actual).toMatchObject({
      fixtureId: manifestFixture.id,
      stage: expectedOutcome.stage,
      roomId: expectedOutcome.roomId,
      code: expectedOutcome.code,
    });
    expect(actual).toEqual(fixture);
    expect(`${JSON.stringify(actual, null, 2)}\n`).toBe(fixtureBytes.toString("utf8"));
  });
});
