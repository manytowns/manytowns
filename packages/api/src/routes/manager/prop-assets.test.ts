import { describe, expect, it } from "vitest";
import {
  PROP_ASSET_BULK_MAX_IDS,
  normalizePropAssetListQuery,
  parsePropAssetBulkForm,
  propAssetBulkErrorCode,
  parsePropAssetLicenseForm,
  parsePropAssetMetadataForm,
  parsePropAssetTransitionForm,
} from "./prop-assets.ts";

describe("world-prop manager form boundary", () => {
  it("keeps collection filters and selected row identity separate from mutation fields", () => {
    expect(
      normalizePropAssetListQuery({
        q: " chair ",
        origin: " core ",
        collection: "world-props",
        pack: "chairs",
        inclusion: "AWAITING-REVIEW",
        view: "GROUPS",
        selected: " row-2\u0000 ",
        page: "2",
      }),
    ).toMatchObject({
      q: "chair",
      origin: "core",
      collection: "world-props",
      pack: "chairs",
      inclusion: "awaiting-review",
      view: "groups",
      selectedId: "row-2",
      page: 2,
    });
    const unsupported = normalizePropAssetListQuery({ inclusion: "approved", view: "all" });
    expect(unsupported).not.toHaveProperty("inclusion");
    expect(unsupported).not.toHaveProperty("view");
  });

  it("normalizes filters and ignores unsupported enum values", () => {
    expect(
      normalizePropAssetListQuery({
        q: "  camp fire  ",
        category: "MT-CAMP-FIXTURE",
        status: "LIVE",
        tier: "GM",
        health: "pending",
        source: "STAFF",
        page: "3",
      }),
    ).toEqual({
      q: "camp fire",
      presentationCategory: "mt-camp-fixture",
      status: "live",
      tier: "gm",
      health: "pending",
      source: "staff",
      page: 3,
      pageSize: 60,
    });
    expect(
      normalizePropAssetListQuery({
        category: "not a rail",
        status: "deleted",
        tier: "member",
        health: "great",
        source: "vendor",
        page: "-4",
      }),
    ).toMatchObject({
      presentationCategory: undefined,
      status: undefined,
      tier: undefined,
      health: undefined,
      source: undefined,
      page: 1,
    });
  });

  it("accepts editable presentation fields but rejects engine and reserved tag shapes", () => {
    expect(
      parsePropAssetMetadataForm({
        expectedVersion: "2026-07-18T12:00:00.000Z",
        displayName: "  Rusted brazier  ",
        presentationCategory: "MT-CAMP-FIXTURES",
        tags: "fire, Winter, fire",
        tier: "staff",
      }),
    ).toEqual({
      ok: true,
      value: {
        expectedVersion: "2026-07-18T12:00:00.000Z",
        displayName: "Rusted brazier",
        presentationCategory: "mt-camp-fixtures",
        tags: ["fire", "Winter"],
        tier: "staff",
      },
    });
    expect(
      parsePropAssetMetadataForm({
        expectedVersion: "v1",
        displayName: "Brazier",
        presentationCategory: "fixtures",
        tags: "safe",
        tier: "public",
      }),
    ).toEqual({ ok: false, error: "Choose a category from the list." });
    expect(
      parsePropAssetMetadataForm({
        expectedVersion: "v1",
        displayName: "Brazier",
        presentationCategory: "mt-fixtures",
        tags: "sys:collision",
        tier: "public",
      }),
    ).toEqual({
      ok: false,
      error: "The sys: tag namespace is reserved for engine metadata.",
    });
  });

  it("validates additive license URLs and reasoned state changes", () => {
    expect(
      parsePropAssetLicenseForm({
        expectedVersion: "v1",
        kind: "url",
        value: "https://opengameart.org/example",
      }),
    ).toEqual({
      ok: true,
      value: {
        expectedVersion: "v1",
        addition: { kind: "url", value: "https://opengameart.org/example" },
      },
    });
    expect(
      parsePropAssetLicenseForm({
        expectedVersion: "v1",
        kind: "url",
        value: "javascript:alert(1)",
      }),
    ).toEqual({
      ok: false,
      error: "License URLs must be absolute HTTP(S) URLs without credentials.",
    });
    expect(parsePropAssetTransitionForm({ expectedVersion: "v1" }, "retire")).toEqual({
      ok: false,
      error: "A reason is required to retire a prop.",
    });
    expect(parsePropAssetTransitionForm({ expectedVersion: "v1" }, "spine-review")).toEqual({
      ok: false,
      error: "A reason is required to accept a changed compiler spine.",
    });
  });

  it("parses bulk transitions with deduped ids and no version token", () => {
    expect(
      parsePropAssetBulkForm({ ids: [" asset-1 ", "asset-2", "asset-1"], action: "PUBLISH" }),
    ).toEqual({
      ok: true,
      value: { ids: ["asset-1", "asset-2"], request: { action: "publish" } },
    });
    expect(parsePropAssetBulkForm({ ids: "asset-1", action: "disable" })).toEqual({
      ok: true,
      value: { ids: ["asset-1"], request: { action: "disable" } },
    });
  });

  it("parses valued bulk actions and validates each value shape", () => {
    expect(
      parsePropAssetBulkForm({ ids: ["a"], action: "set-category", category: "MT-ROCKS" }),
    ).toEqual({
      ok: true,
      value: { ids: ["a"], request: { action: "set-category", category: "mt-rocks" } },
    });
    expect(
      parsePropAssetBulkForm({ ids: ["a"], action: "set-category", category: "rocks" }),
    ).toMatchObject({ ok: false, code: "no-category" });
    expect(
      parsePropAssetBulkForm({ ids: ["a"], action: "add-search-tag", tag: " scrap " }),
    ).toEqual({
      ok: true,
      value: { ids: ["a"], request: { action: "add-search-tag", tag: "scrap" } },
    });
    expect(parsePropAssetBulkForm({ ids: ["a"], action: "add-search-tag", tag: "" })).toEqual({
      ok: false,
      code: "no-tag",
      error: "Type the search tag to add.",
    });
    expect(
      parsePropAssetBulkForm({ ids: ["a"], action: "add-search-tag", tag: "sys:collision" }),
    ).toMatchObject({ ok: false, code: "bad-tag" });
    expect(
      parsePropAssetBulkForm({ ids: ["a"], action: "add-search-tag", tag: "x".repeat(65) }),
    ).toEqual({
      ok: false,
      code: "bad-tag",
      error:
        "A search tag is one line of 64 characters or fewer, and cannot start with sys: (reserved).",
    });
    expect(parsePropAssetBulkForm({ ids: ["a"], action: "set-audience-tier", tier: "GM" })).toEqual(
      {
        ok: true,
        value: { ids: ["a"], request: { action: "set-audience-tier", tier: "gm" } },
      },
    );
    expect(
      parsePropAssetBulkForm({ ids: ["a"], action: "set-audience-tier", tier: "member" }),
    ).toEqual({ ok: false, code: "no-audience", error: "Choose who can use them." });
  });

  it("parses a bulk source review only with a usable note", () => {
    expect(
      parsePropAssetBulkForm({
        ids: ["a", "b"],
        action: "review-spine",
        reason: "  Restyled to the LPC guides; looked at each preview.  ",
      }),
    ).toEqual({
      ok: true,
      value: {
        ids: ["a", "b"],
        request: {
          action: "review-spine",
          reason: "Restyled to the LPC guides; looked at each preview.",
        },
      },
    });
    expect(parsePropAssetBulkForm({ ids: ["a"], action: "review-spine", reason: "   " })).toEqual({
      ok: false,
      code: "no-note",
      error: "Write a short note on what you checked before approving changed pictures.",
    });
    expect(parsePropAssetBulkForm({ ids: ["a"], action: "review-spine" })).toMatchObject({
      ok: false,
    });
    expect(
      parsePropAssetBulkForm({ ids: ["a"], action: "review-spine", reason: "x".repeat(1_001) }),
    ).toEqual({
      ok: false,
      code: "long-note",
      error: "Keep the review note to one line of 1,000 characters or fewer.",
    });
  });

  it("rejects empty, oversized, or unsupported bulk submissions", () => {
    expect(parsePropAssetBulkForm({ action: "publish" })).toEqual({
      ok: false,
      code: "none-selected",
      error: "Tick at least one prop first.",
    });
    expect(parsePropAssetBulkForm({ ids: ["a"], action: "delete-everything" })).toEqual({
      ok: false,
      code: "no-action",
      error: "Choose what to do with the ticked props.",
    });
    const tooMany = Array.from(
      { length: PROP_ASSET_BULK_MAX_IDS + 1 },
      (_, index) => `asset-${index}`,
    );
    expect(parsePropAssetBulkForm({ ids: tooMany, action: "publish" })).toEqual({
      ok: false,
      code: "too-many",
      error: `Tick ${PROP_ASSET_BULK_MAX_IDS} or fewer props at a time.`,
    });
    // Only a known code is ever read back from a redirect.
    expect(propAssetBulkErrorCode("no-note")).toBe("no-note");
    expect(propAssetBulkErrorCode("toString")).toBeUndefined();
    expect(propAssetBulkErrorCode(["no-note"])).toBeUndefined();
    expect(
      parsePropAssetBulkForm({
        ids: Array.from({ length: PROP_ASSET_BULK_MAX_IDS }, (_, index) => `asset-${index}`),
        action: "enable",
      }),
    ).toMatchObject({ ok: true });
  });
});
