import { describe, expect, it } from "vitest";
import {
  ASSET_REQUEST_HANDOFF_SCHEMA_VERSION,
  AssetRequestHandoffValidationError,
  createAssetRequestHandoff,
  createAssetRequestHandoffArtifact,
  digestAssetRequestHandoff,
  serializeAssetRequestHandoff,
  validateApprovedAssetReview,
  type ApprovedAssetReview,
} from "./asset-request-handoff.ts";

const SOURCE_SHA = "B".repeat(64);

function directSourceReview(): ApprovedAssetReview {
  return {
    approval: "approved",
    route: "avatar_layer",
    curatorBrief:
      "  Create a brass diving helmet layer from the vetted source.\r\nKeep the silhouette readable at avatar scale.  ",
    provenance: {
      sourceLane: "direct_source",
      sourceUrls: [
        "https://OPENGAMEART.ORG:443/content/diving-helmet",
        "https://example.test/source-sheet.png",
      ],
      offeredLicenseIds: ["CC0-1.0", "CC-BY-4.0", "CC-BY-4.0"],
      electedLicenseId: "CC-BY-4.0",
      licenseEvidenceUrls: [
        "https://opengameart.org/content/diving-helmet#license",
        "https://creativecommons.org/licenses/by/4.0/",
      ],
      authors: ["Zed Studio", "  Ada   Artist  ", "Ada Artist"],
      attributionUrls: ["https://example.test/credits/zed", "https://example.test/credits/ada"],
      sourceSha256: SOURCE_SHA,
    },
  };
}

function expectInvalid(value: unknown, issueFragment: string): void {
  const result = validateApprovedAssetReview(value);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.issues.join(" ")).toContain(issueFragment);
  expect(() => createAssetRequestHandoffArtifact(value)).toThrow(
    AssetRequestHandoffValidationError,
  );
}

describe("asset request handoff", () => {
  it("projects an approved direct-source review into the versioned allowlist", () => {
    const artifact = createAssetRequestHandoffArtifact(directSourceReview());

    expect(artifact.handoff).toEqual({
      schemaVersion: ASSET_REQUEST_HANDOFF_SCHEMA_VERSION,
      route: "avatar_layer",
      curatorBrief:
        "Create a brass diving helmet layer from the vetted source.\nKeep the silhouette readable at avatar scale.",
      provenance: {
        sourceLane: "direct_source",
        sourceUrls: [
          "https://example.test/source-sheet.png",
          "https://opengameart.org/content/diving-helmet",
        ],
        offeredLicenseIds: ["CC-BY-4.0", "CC0-1.0"],
        electedLicenseId: "CC-BY-4.0",
        licenseEvidenceUrls: [
          "https://creativecommons.org/licenses/by/4.0/",
          "https://opengameart.org/content/diving-helmet#license",
        ],
        authors: ["Ada Artist", "Zed Studio"],
        attributionUrls: ["https://example.test/credits/ada", "https://example.test/credits/zed"],
        sourceSha256: "b".repeat(64),
      },
    });
    expect(JSON.parse(artifact.canonicalJson)).toEqual(artifact.handoff);
    expect(artifact.canonicalJson).toBe(
      `{"curatorBrief":"Create a brass diving helmet layer from the vetted source.\\nKeep the silhouette readable at avatar scale.","provenance":{"attributionUrls":["https://example.test/credits/ada","https://example.test/credits/zed"],"authors":["Ada Artist","Zed Studio"],"electedLicenseId":"CC-BY-4.0","licenseEvidenceUrls":["https://creativecommons.org/licenses/by/4.0/","https://opengameart.org/content/diving-helmet#license"],"offeredLicenseIds":["CC-BY-4.0","CC0-1.0"],"sourceLane":"direct_source","sourceSha256":"${"b".repeat(64)}","sourceUrls":["https://example.test/source-sheet.png","https://opengameart.org/content/diving-helmet"]},"route":"avatar_layer","schemaVersion":"asset-request-handoff@1"}`,
    );
    expect(artifact.sha256).toBe(
      "e78e2b22d6ee36d00ccdb0d3e5df93270cf786abeeca594a2f07b52ae0b8b27d",
    );
    expect(artifact.idempotencyKey).toBe(
      `${ASSET_REQUEST_HANDOFF_SCHEMA_VERSION}:${artifact.sha256}`,
    );
    expect(serializeAssetRequestHandoff(directSourceReview())).toBe(artifact.canonicalJson);
    expect(digestAssetRequestHandoff(directSourceReview())).toBe(artifact.sha256);
  });

  it("uses semantic canonicalization for stable digests and idempotency keys", () => {
    const first = createAssetRequestHandoffArtifact(directSourceReview());
    const reordered = directSourceReview();
    reordered.curatorBrief =
      "Create a brass diving helmet layer from the vetted source.\nKeep the silhouette readable at avatar scale.";
    reordered.provenance.sourceUrls = [...reordered.provenance.sourceUrls].reverse();
    reordered.provenance.offeredLicenseIds = ["CC-BY-4.0", "CC0-1.0"];
    reordered.provenance.licenseEvidenceUrls = [
      ...reordered.provenance.licenseEvidenceUrls,
    ].reverse();
    reordered.provenance.authors = ["Ada Artist", "Zed Studio"];
    reordered.provenance.attributionUrls = [...reordered.provenance.attributionUrls].reverse();
    reordered.provenance.sourceSha256 = SOURCE_SHA.toLowerCase();

    const second = createAssetRequestHandoffArtifact(reordered);
    expect(second).toEqual(first);
    expect(createAssetRequestHandoffArtifact(directSourceReview())).toEqual(first);
  });

  it("supports the world-prop reference lane without inventing a source digest", () => {
    const review = directSourceReview();
    const { sourceSha256: _sourceSha256, ...provenance } = review.provenance;
    const artifact = createAssetRequestHandoffArtifact({
      ...review,
      route: "world_prop",
      provenance: { ...provenance, sourceLane: "reference_only" },
    });

    expect(artifact.handoff.route).toBe("world_prop");
    expect(artifact.handoff.provenance.sourceLane).toBe("reference_only");
    expect(artifact.handoff.provenance).not.toHaveProperty("sourceSha256");
    expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each(["pending", "rejected", "unknown"])(
    "rejects an unapproved review status: %s",
    (approval) => {
      expectInvalid({ ...directSourceReview(), approval }, "review.approval");
    },
  );

  it("rejects a missing approval and unsupported routes or source lanes", () => {
    const { approval: _approval, ...missingApproval } = directSourceReview();
    expectInvalid(missingApproval, "review.approval");
    expectInvalid(
      { ...directSourceReview(), route: "audio_clip" },
      "review.route has an unsupported value",
    );
    const review = directSourceReview();
    expectInvalid(
      { ...review, provenance: { ...review.provenance, sourceLane: "automatic_import" } },
      "review.provenance.sourceLane has an unsupported value",
    );
  });

  it("rejects unsupported, no-redistribution, and unelected offered licenses", () => {
    const review = directSourceReview();
    expectInvalid(
      {
        ...review,
        provenance: {
          ...review.provenance,
          offeredLicenseIds: ["custom-no-redistribution"],
          electedLicenseId: "custom-no-redistribution",
        },
      },
      "review.provenance.offeredLicenseIds[0] has an unsupported value",
    );
    expectInvalid(
      {
        ...review,
        provenance: { ...review.provenance, electedLicenseId: "Made-Up-2.0" },
      },
      "review.provenance.electedLicenseId has an unsupported value",
    );
    expectInvalid(
      {
        ...review,
        provenance: {
          ...review.provenance,
          offeredLicenseIds: ["CC0-1.0"],
          electedLicenseId: "CC-BY-4.0",
        },
      },
      "review.provenance.electedLicenseId must be one of the offered licenses",
    );
  });

  it.each([
    ["licenseEvidenceUrls", "review.provenance.licenseEvidenceUrls"],
    ["authors", "review.provenance.authors"],
    ["attributionUrls", "review.provenance.attributionUrls"],
    ["sourceUrls", "review.provenance.sourceUrls"],
  ] as const)("rejects missing required provenance collection %s", (field, issue) => {
    const review = directSourceReview();
    expectInvalid({ ...review, provenance: { ...review.provenance, [field]: [] } }, issue);
    const missing = { ...review.provenance } as Record<string, unknown>;
    delete missing[field];
    expectInvalid({ ...review, provenance: missing }, issue);
  });

  it("requires a valid 64-hex source SHA-256 for direct-source entries", () => {
    const review = directSourceReview();
    const { sourceSha256: _sourceSha256, ...withoutSha } = review.provenance;
    expectInvalid(
      { ...review, provenance: withoutSha },
      "sourceSha256 is required for direct_source entries",
    );
    for (const sourceSha256 of ["f".repeat(63), "g".repeat(64), 123]) {
      expectInvalid(
        { ...review, provenance: { ...review.provenance, sourceSha256 } },
        "sourceSha256 must be a 64-character hexadecimal SHA-256",
      );
    }
  });

  it("rejects unsafe or malformed provenance URLs", () => {
    const review = directSourceReview();
    expectInvalid(
      {
        ...review,
        provenance: { ...review.provenance, sourceUrls: ["file:///tmp/source.png"] },
      },
      "sourceUrls[0] must use http or https",
    );
    expectInvalid(
      {
        ...review,
        provenance: {
          ...review.provenance,
          attributionUrls: ["https://token:secret@example.test/credit"],
        },
      },
      "attributionUrls[0] must not contain credentials",
    );
    expectInvalid(
      {
        ...review,
        provenance: { ...review.provenance, licenseEvidenceUrls: ["not a URL"] },
      },
      "licenseEvidenceUrls[0] must be a valid URL",
    );
  });

  it("fails closed on unknown raw intake and PII fields and never discloses them", () => {
    const forbidden = {
      reporter: "private-reporter-id",
      reporterAuthentikSub: "private-authentik-sub",
      persona: "Private Character Name",
      email: "player@example.test",
      body: "raw player report body",
      rawBody: "unreviewed body bytes",
      referenceUrl: "https://upload.example.test/private/reference.png",
      referenceImageUrl: "https://upload.example.test/private/raw.png",
      referenceImageRef: "opaque-private-upload-reference",
      room: "private-room-name",
      roomId: "private-room",
      coords: { x: 123, y: 456 },
      coordinates: { x: 321, y: 654 },
      userAgent: "SecretBrowser/1.0",
      github: { issueNumber: 42 },
      githubIssueNumber: 42,
      githubIssueUrl: "https://github.example.test/private/42",
    };

    for (const [field, privateValue] of Object.entries(forbidden)) {
      expectInvalid({ ...directSourceReview(), [field]: privateValue }, `review.${field}`);
    }

    const review = directSourceReview();
    expectInvalid(
      {
        ...review,
        provenance: { ...review.provenance, rawReferenceUrl: forbidden.referenceImageUrl },
      },
      "review.provenance.rawReferenceUrl is not allowed",
    );

    const artifact = createAssetRequestHandoffArtifact(directSourceReview());
    const rendered = JSON.stringify(artifact);
    for (const field of [...Object.keys(forbidden), "rawReferenceUrl", "approval"]) {
      expect(rendered).not.toContain(`"${field}"`);
    }
    for (const privateValue of Object.values(forbidden)) {
      if (typeof privateValue === "string") expect(rendered).not.toContain(privateValue);
    }
    expect(Object.keys(artifact.handoff).sort()).toEqual([
      "curatorBrief",
      "provenance",
      "route",
      "schemaVersion",
    ]);
    expect(Object.keys(artifact.handoff.provenance).sort()).toEqual([
      "attributionUrls",
      "authors",
      "electedLicenseId",
      "licenseEvidenceUrls",
      "offeredLicenseIds",
      "sourceLane",
      "sourceSha256",
      "sourceUrls",
    ]);
  });

  it("rejects unknown nested keys, empty briefs, and non-plain review objects", () => {
    const review = directSourceReview();
    expectInvalid(
      { ...review, provenance: { ...review.provenance, generatedAssetPath: "/tmp/output.png" } },
      "review.provenance.generatedAssetPath is not allowed",
    );
    expectInvalid({ ...review, curatorBrief: " \r\n " }, "review.curatorBrief must not be empty");
    expectInvalid(new Date(), "review must be a plain object");
  });

  it("keeps validation pure and does not mutate the approved review", () => {
    const review = directSourceReview();
    const before = structuredClone(review);
    const first = createAssetRequestHandoff(review);
    const second = createAssetRequestHandoff(review);

    expect(review).toEqual(before);
    expect(second).toEqual(first);
  });
});
