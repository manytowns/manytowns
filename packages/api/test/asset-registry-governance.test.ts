import { describe, expect, it } from "vitest";
import {
  canHardDeleteAvatarRecord,
  guardAvatarAvailabilityTransition,
  guardAvatarModerationTransition,
  guardAvatarSourceSpineUpdate,
  seedAvatarRegistryRecord,
  validateAdditiveAvatarLicenseUpdate,
  validateAvatarDiscoveryTagUpdate,
  type AvatarManifestIdentity,
  type AvatarRegistryRecord,
} from "../src/asset-registry/index.ts";

const identity: AvatarManifestIdentity = {
  manifestKey: "test_hat",
  displayName: "Test Hat",
  presentationCategory: "headwear",
  typeName: "hat",
  region: "headwear",
  zPositions: [100],
  supportedBodyTypes: ["male"],
  requiredTags: [],
  sourceTags: ["hat"],
  variants: ["red", "blue"],
  matchBodyColor: false,
  forcesShareAlike: true,
};

const record = (overrides: Partial<AvatarRegistryRecord> = {}): AvatarRegistryRecord => ({
  ...seedAvatarRegistryRecord(identity, "baseline"),
  ...overrides,
});

describe("avatar license and tag governance", () => {
  it("accepts normalized additive attribution without allowing source license removal", () => {
    const current = {
      licenseShareAlike: true,
      licenseAdditions: [
        { kind: "author" as const, value: "Original Artist" },
        { kind: "url" as const, value: "https://example.test/source" },
      ],
    };
    expect(
      validateAdditiveAvatarLicenseUpdate(current, {
        licenseShareAlike: true,
        licenseAdditions: [
          ...current.licenseAdditions,
          { kind: "note", value: "  Added by staff  " },
        ],
      }),
    ).toEqual({
      ok: true,
      value: {
        licenseShareAlike: true,
        licenseAdditions: [...current.licenseAdditions, { kind: "note", value: "Added by staff" }],
      },
    });
    const stripped = validateAdditiveAvatarLicenseUpdate(current, {
      licenseShareAlike: false,
      licenseAdditions: [],
    });
    expect(stripped.ok).toBe(false);
    if (!stripped.ok) {
      expect(stripped.errors).toEqual(
        expect.arrayContaining([
          expect.stringContaining("share-alike"),
          expect.stringContaining("Original Artist"),
          expect.stringContaining("https://example.test/source"),
        ]),
      );
    }

    expect(
      validateAdditiveAvatarLicenseUpdate(
        { licenseShareAlike: false, licenseAdditions: [] },
        { licenseShareAlike: true, licenseAdditions: [] },
      ).ok,
    ).toBe(false);
    expect(
      validateAdditiveAvatarLicenseUpdate(current, {
        licenseShareAlike: true,
        licenseAdditions: [...current.licenseAdditions].reverse(),
      }).ok,
    ).toBe(false);
  });

  it("rejects unsafe attribution URLs", () => {
    const result = validateAdditiveAvatarLicenseUpdate(
      { licenseShareAlike: false, licenseAdditions: [] },
      {
        licenseShareAlike: false,
        licenseAdditions: [{ kind: "url", value: "javascript:alert(1)" }],
      },
    );
    expect(result).toEqual({
      ok: false,
      errors: ["Attribution URLs must use http or https and contain no credentials."],
    });
    expect(
      validateAdditiveAvatarLicenseUpdate(
        { licenseShareAlike: false, licenseAdditions: [] },
        {
          licenseShareAlike: false,
          licenseAdditions: [{ kind: "url", value: "https://user:secret@example.test/source" }],
        },
      ).ok,
    ).toBe(false);
    expect(
      validateAdditiveAvatarLicenseUpdate(
        { licenseShareAlike: false, licenseAdditions: [] },
        {
          licenseShareAlike: false,
          licenseAdditions: [{ kind: "note", value: "Line one\nLine two" }],
        },
      ).ok,
    ).toBe(true);
  });

  it("allows ordinary discovery retagging while keeping sys tags immutable", () => {
    expect(validateAvatarDiscoveryTagUpdate(["old"], ["new"])).toEqual({
      ok: true,
      value: ["new"],
    });
    expect(validateAvatarDiscoveryTagUpdate(["sys:locked", "old"], ["sys:locked", "new"])).toEqual({
      ok: true,
      value: ["sys:locked", "new"],
    });
    const removed = validateAvatarDiscoveryTagUpdate(["sys:locked"], []);
    const added = validateAvatarDiscoveryTagUpdate([], ["sys:forged"]);
    const caseBypass = validateAvatarDiscoveryTagUpdate([], ["SYS:forged"]);
    expect(removed.ok).toBe(false);
    expect(added.ok).toBe(false);
    expect(caseBypass.ok).toBe(false);
  });
});

describe("avatar state transition guards", () => {
  it("requires approval and healthy source before going live", () => {
    expect(
      guardAvatarAvailabilityTransition("draft", "live", {
        moderationState: "draft",
        healthStatus: "healthy",
      }),
    ).toEqual({
      ok: false,
      errors: ["An avatar asset cannot go live before moderation approval."],
    });
    expect(
      guardAvatarAvailabilityTransition("draft", "live", {
        moderationState: "live",
        healthStatus: "pending",
      }),
    ).toEqual({
      ok: false,
      errors: ["An avatar asset cannot go live unless its catalog health is healthy."],
    });
    expect(
      guardAvatarAvailabilityTransition("draft", "live", {
        moderationState: "live",
        healthStatus: "healthy",
      }),
    ).toEqual({ ok: true, value: "live" });
  });

  it("makes retirement and restore reasoned, with restore returning disabled first", () => {
    expect(
      guardAvatarAvailabilityTransition("live", "retired", {
        moderationState: "live",
        healthStatus: "healthy",
      }).ok,
    ).toBe(false);
    expect(
      guardAvatarAvailabilityTransition("live", "retired", {
        moderationState: "live",
        healthStatus: "healthy",
        reason: "broken art",
      }),
    ).toEqual({ ok: true, value: "retired" });
    expect(
      guardAvatarAvailabilityTransition("retired", "live", {
        moderationState: "live",
        healthStatus: "healthy",
        reason: "restored",
      }).ok,
    ).toBe(false);
    expect(
      guardAvatarAvailabilityTransition("retired", "disabled", {
        moderationState: "live",
        healthStatus: "healthy",
      }),
    ).toEqual({ ok: true, value: "disabled" });
    expect(
      guardAvatarAvailabilityTransition("retired", "draft", {
        moderationState: "draft",
        healthStatus: "healthy",
      }),
    ).toEqual({ ok: true, value: "draft" });
  });

  it("requires reasoned approval revocation and healthy approval", () => {
    expect(guardAvatarModerationTransition("draft", "live", { healthStatus: "invalid" }).ok).toBe(
      false,
    );
    expect(guardAvatarModerationTransition("live", "draft", { healthStatus: "healthy" }).ok).toBe(
      false,
    );
    expect(
      guardAvatarModerationTransition("live", "draft", {
        healthStatus: "healthy",
        reason: "moderation takedown",
      }),
    ).toEqual({ ok: true, value: "draft" });
  });

  it("allows hard delete only for never-published staff drafts", () => {
    expect(
      canHardDeleteAvatarRecord(
        record({ source: "staff", availabilityState: "draft", moderationState: "draft" }),
        false,
      ),
    ).toBe(true);
    expect(
      canHardDeleteAvatarRecord(
        record({ source: "compiler", availabilityState: "draft", moderationState: "draft" }),
        false,
      ),
    ).toBe(false);
    expect(
      canHardDeleteAvatarRecord(
        record({ source: "staff", availabilityState: "draft", moderationState: "draft" }),
        true,
      ),
    ).toBe(false);
  });

  it("blocks slot and every other source-spine edit while allowing presentation metadata", () => {
    const current = record();
    expect(
      guardAvatarSourceSpineUpdate(current, {
        ...current,
        displayName: "Renamed",
        presentationCategory: "accessories",
        tags: ["search"],
      }).ok,
    ).toBe(true);
    for (const proposed of [
      { ...current, typeName: "hair" },
      { ...current, source: "staff" as const },
      { ...current, licenseShareAlike: false },
    ]) {
      expect(guardAvatarSourceSpineUpdate(current, proposed).ok).toBe(false);
    }
  });
});
