import { describe, expect, it } from "vitest";
import {
  assertDevelopmentBlockoutCapture,
  assertRolloutPolicy,
  createCheckedModuleFixtureInput,
  createProductionModuleInput,
  normalizeExternalModuleInput,
  normalizeRolloutFlags,
  type ExternalModuleSnapshotV1,
  type RolloutFlagsV1,
} from "../../src/spec/rollout-flags.ts";

const SHA_A = "aa".repeat(32);

function module(overrides: Partial<ExternalModuleSnapshotV1> = {}): ExternalModuleSnapshotV1 {
  return {
    schemaVersion: "external-module@1",
    moduleId: "00000000-0000-4000-8000-000000000001",
    eventId: "00000000-0000-4000-8000-000000000010",
    name: "Alpha Module",
    description: "A deterministic fixture.",
    wave: 1,
    capacity: 6,
    waRoomSlug: "maps/modules/alpha.wam",
    moduleLaunchUrl: null,
    ...overrides,
  };
}

function rollout(overrides: Partial<RolloutFlagsV1> = {}): RolloutFlagsV1 {
  return {
    schemaVersion: "rollout-flags@1",
    includeLegacyRooms: true,
    includeDevelopmentBlockout: false,
    shelterProvider: "legacy-oracle",
    registryAuthority: "legacy-build-all-rooms",
    publicationStrategy: "legacy-direct-upload",
    ...overrides,
  };
}

describe("captured rollout flags", () => {
  it("strictly accepts the corrected, closed flag set", () => {
    expect(normalizeRolloutFlags(rollout())).toEqual(rollout());
  });

  it("rejects the deleted externalModuleMode authority", () => {
    expect(() =>
      normalizeRolloutFlags({ ...rollout(), externalModuleMode: "checked-fixture" }),
    ).toThrow(/rollout\.externalModuleMode: unknown field/);
  });

  it("requires blockout presence to match its captured flag", () => {
    expect(() => assertDevelopmentBlockoutCapture(rollout(), true)).toThrow(
      /must be null when includeDevelopmentBlockout is false/,
    );
    expect(() =>
      assertDevelopmentBlockoutCapture(rollout({ includeDevelopmentBlockout: true }), false),
    ).toThrow(/is required when includeDevelopmentBlockout is true/);
  });
});

describe("external module input authority", () => {
  it("normalizes NFC, sorts rows, and verifies the canonical row digest", () => {
    const production = createProductionModuleInput([
      module({
        moduleId: "00000000-0000-4000-8000-000000000002",
        name: "Cafe\u0301 Module",
        waRoomSlug: "maps/modules/zeta.wam",
      }),
      module(),
    ]);

    expect(production.modules.map((entry) => entry.waRoomSlug)).toEqual([
      "maps/modules/alpha.wam",
      "maps/modules/zeta.wam",
    ]);
    expect(production.modules[1]?.name).toBe("Café Module");
    expect(production.rowsSha256).toBe(
      "56f4b802198039f4e2729cbba73c2491fc12ada04d4b4b331d1dfc8d30a15286",
    );
    expect(normalizeExternalModuleInput(production)).toEqual(production);
  });

  it("constructs a digest-pinned checked fixture as the sole offline authority", () => {
    const fixture = createCheckedModuleFixtureInput({
      fixturePath: "packages/wa-maps/test/fixtures/modules.json",
      fixtureSha256: SHA_A,
      modules: [module()],
    });

    expect(fixture).toMatchObject({
      mode: "checked-fixture",
      fixtureSha256: SHA_A,
      fixturePath: "packages/wa-maps/test/fixtures/modules.json",
    });
    expect(normalizeExternalModuleInput(fixture)).toEqual(fixture);
  });

  it("rejects stale row digests and second-authority fields", () => {
    const production = createProductionModuleInput([module()]);
    expect(() =>
      normalizeExternalModuleInput({ ...production, rowsSha256: "00".repeat(32) }),
    ).toThrow(/rowsSha256.*does not match normalized modules/);
    expect(() => normalizeExternalModuleInput({ ...production, fixtureSha256: SHA_A })).toThrow(
      /moduleInput\.fixtureSha256: unknown field/,
    );
  });

  it("rejects unsafe storage paths, duplicate IDs, and database-only extras", () => {
    expect(() =>
      createProductionModuleInput([module({ waRoomSlug: "maps/../escape.wam" })]),
    ).toThrow(/waRoomSlug/);
    expect(() =>
      createProductionModuleInput([module(), module({ waRoomSlug: "maps/modules/other.wam" })]),
    ).toThrow(/duplicate moduleId/);
    expect(() =>
      createProductionModuleInput([{ ...module(), databaseUrl: "postgres://secret" }]),
    ).toThrow(/databaseUrl: unknown field/);
    expect(() =>
      createProductionModuleInput([
        module({ moduleLaunchUrl: "https://embedded-secret@example.test/launch" }),
      ]),
    ).toThrow(/must remain null/);
    expect(() => createProductionModuleInput([module({ name: "bad\ud800" })])).toThrow(
      /unpaired high surrogate/,
    );
    expect(
      createProductionModuleInput([module({ wave: Number.MAX_SAFE_INTEGER })]).modules[0]?.wave,
    ).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => createProductionModuleInput([module({ wave: -1 })])).toThrow(
      /0\.\.9007199254740991/,
    );
    expect(() =>
      createProductionModuleInput([module({ waRoomSlug: "maps/custom/module.wam" })]),
    ).toThrow(/maps\/modules\/<basename>\.wam/);
  });

  it("rejects sparse or unbounded module input arrays", () => {
    const sparse = new Array<ExternalModuleSnapshotV1>(1);
    expect(() => createProductionModuleInput(sparse)).toThrow(/sparse rows/);

    expect(() =>
      createCheckedModuleFixtureInput({
        fixturePath: `fixtures/${"é".repeat(260)}.json`,
        fixtureSha256: SHA_A,
        modules: [],
      }),
    ).toThrow(/512 UTF-8 bytes/);
  });
});

describe("rollout policy gates", () => {
  it("fails closed for production fixtures, blockouts, and unapproved primary authorities", () => {
    const fixture = createCheckedModuleFixtureInput({
      fixturePath: "packages/wa-maps/test/fixtures/modules.json",
      fixtureSha256: SHA_A,
      modules: [],
    });
    expect(() =>
      assertRolloutPolicy({
        executionMode: "production",
        rollout: rollout({
          includeDevelopmentBlockout: true,
          shelterProvider: "semantic-primary",
          registryAuthority: "world-spec-primary",
          publicationStrategy: "two-phase-rollback",
        }),
        moduleInput: fixture,
      }),
    ).toThrow(
      /cannot include the development blockout.*production-db.*Shelter equivalence.*registry parity.*failure-test gate/,
    );
  });

  it("accepts production primary authorities only with explicit completed gates", () => {
    expect(() =>
      assertRolloutPolicy({
        executionMode: "production",
        rollout: rollout({
          shelterProvider: "semantic-primary",
          registryAuthority: "world-spec-primary",
          publicationStrategy: "two-phase-rollback",
        }),
        moduleInput: createProductionModuleInput([]),
        gates: {
          shelterEquivalencePassed: true,
          registryPrimaryParityPassed: true,
          twoPhaseRollbackFailureTestsPassed: true,
        },
      }),
    ).not.toThrow();
  });

  it.each(["test", "offline-development"] as const)(
    "%s requires a digest-pinned checked fixture",
    (executionMode) => {
      expect(() =>
        assertRolloutPolicy({
          executionMode,
          rollout: rollout(),
          moduleInput: createProductionModuleInput([]),
        }),
      ).toThrow(/digest-pinned checked fixture/);
    },
  );
});
