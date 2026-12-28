import { describe, expect, it } from "vitest";
import {
  AVATAR_ASSET_BULK_MAX_IDS,
  AVATAR_ASSET_ADMIN_PAGE_SIZE,
  normalizeAvatarAssetListQuery,
  parseAvatarAssetBulkForm,
  parseAvatarAssetDeleteDraftForm,
  parseAvatarAssetLicenseForm,
  parseAvatarAssetMetadataForm,
  parseAvatarAssetTransitionForm,
} from "./avatar-assets.ts";

describe("avatar asset manager form boundary", () => {
  it("pages at the shared asset-surface size", () => {
    expect(AVATAR_ASSET_ADMIN_PAGE_SIZE).toBe(60);
    expect(AVATAR_ASSET_BULK_MAX_IDS).toBe(200);
  });

  it("parses repeated bulk ids and action-specific values", () => {
    expect(
      parseAvatarAssetBulkForm({
        ids: ["asset-1", "asset-2", "asset-1"],
        action: "set-category",
        category: "outerwear",
      }),
    ).toEqual({
      ok: true,
      value: {
        ids: ["asset-1", "asset-2"],
        request: { action: "set-category", category: "outerwear" },
      },
    });
    expect(
      parseAvatarAssetBulkForm({
        ids: "asset-1",
        action: "add-search-tag",
        tag: " layered ",
      }),
    ).toEqual({
      ok: true,
      value: { ids: ["asset-1"], request: { action: "add-search-tag", tag: "layered" } },
    });
    expect(
      parseAvatarAssetBulkForm({
        ids: "asset-1",
        action: "set-audience-tier",
        tier: "GM",
      }),
    ).toEqual({
      ok: true,
      value: { ids: ["asset-1"], request: { action: "set-audience-tier", tier: "gm" } },
    });
  });

  it("rejects empty, oversized, and unsafe bulk submissions", () => {
    expect(parseAvatarAssetBulkForm({ action: "disable" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("Select at least one"),
    });
    expect(
      parseAvatarAssetBulkForm({
        ids: Array.from({ length: AVATAR_ASSET_BULK_MAX_IDS + 1 }, (_, index) => `a-${index}`),
        action: "disable",
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("200 or fewer") });
    expect(
      parseAvatarAssetBulkForm({ ids: "asset-1", action: "set-category", category: "unsafe" }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("presentation category") });
    expect(
      parseAvatarAssetBulkForm({ ids: "asset-1", action: "add-search-tag", tag: "sys:locked" }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("sys:") });
  });

  it("normalizes only supported list filters", () => {
    expect(
      normalizeAvatarAssetListQuery({
        q: "  dust coat  ",
        category: "outerwear",
        status: "disabled",
        tier: "GM",
        source: "compiler",
        health: "Invalid",
        page: "3",
      }),
    ).toEqual({
      q: "dust coat",
      presentationCategory: "outerwear",
      status: "disabled",
      tier: "gm",
      source: "compiler",
      health: "invalid",
      page: 3,
      pageSize: AVATAR_ASSET_ADMIN_PAGE_SIZE,
    });

    expect(
      normalizeAvatarAssetListQuery({
        category: "invented-region",
        status: "enabled",
        tier: "superadmin",
        source: "upload",
        health: "great",
        page: "-2",
      }),
    ).toEqual({
      q: "",
      presentationCategory: undefined,
      status: undefined,
      tier: undefined,
      source: undefined,
      health: undefined,
      page: 1,
      pageSize: AVATAR_ASSET_ADMIN_PAGE_SIZE,
    });
  });

  it("normalizes editable metadata while preserving the immutable catalog boundary", () => {
    const parsed = parseAvatarAssetMetadataForm({
      expectedVersion: "row-v4",
      displayName: "  Dust Coat  ",
      presentationCategory: "outerwear",
      tags: "winter, Brown\nwinter, layered",
      tier: "staff",
    });
    expect(parsed).toEqual({
      ok: true,
      value: {
        expectedVersion: "row-v4",
        displayName: "Dust Coat",
        presentationCategory: "outerwear",
        tags: ["winter", "Brown", "layered"],
        tier: "staff",
      },
    });
    expect("slot" in (parsed.ok ? parsed.value : {})).toBe(false);
    expect("sourceTags" in (parsed.ok ? parsed.value : {})).toBe(false);
    expect("requiredTags" in (parsed.ok ? parsed.value : {})).toBe(false);
  });

  it("rejects reserved tags, invented categories, and unknown tiers", () => {
    expect(
      parseAvatarAssetMetadataForm({
        expectedVersion: "v1",
        displayName: "Dust Coat",
        presentationCategory: "outerwear",
        tags: "Sys : collision",
        tier: "public",
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("sys:") });
    expect(
      parseAvatarAssetMetadataForm({
        expectedVersion: "v1",
        displayName: "Dust Coat",
        presentationCategory: "closet",
        tags: "",
        tier: "public",
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("presentation category") });
    expect(
      parseAvatarAssetMetadataForm({
        expectedVersion: "v1",
        displayName: "Dust Coat",
        presentationCategory: "outerwear",
        tags: "",
        tier: "moderator",
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("audience tier") });
  });

  it("accepts one typed append-only license fact and rejects unsafe URLs", () => {
    expect(
      parseAvatarAssetLicenseForm({
        expectedVersion: "v2",
        kind: "author",
        value: "  LPC contributor  ",
      }),
    ).toEqual({
      ok: true,
      value: {
        expectedVersion: "v2",
        addition: { kind: "author", value: "LPC contributor" },
      },
    });
    expect(
      parseAvatarAssetLicenseForm({
        expectedVersion: "v2",
        kind: "url",
        value: "javascript:alert(1)",
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("HTTP(S)") });
    expect(
      parseAvatarAssetLicenseForm({
        expectedVersion: "v2",
        kind: "license",
        value: "",
      }),
    ).toMatchObject({ ok: false });
  });

  it("keeps retirement, revocation, and draft deletion reasons distinct", () => {
    expect(
      parseAvatarAssetTransitionForm({ expectedVersion: "v3", reason: "" }, "retire"),
    ).toMatchObject({ ok: false, error: expect.stringContaining("reason") });
    expect(
      parseAvatarAssetTransitionForm(
        { expectedVersion: "v3", reason: "source takedown" },
        "retire",
      ),
    ).toEqual({
      ok: true,
      value: { expectedVersion: "v3", reason: "source takedown" },
    });
    expect(parseAvatarAssetTransitionForm({ expectedVersion: "v3", reason: "" }, "revoke")).toEqual(
      { ok: false, error: "A reason is required to revoke approval." },
    );
    expect(
      parseAvatarAssetTransitionForm(
        { expectedVersion: "v3", reason: "moderation takedown" },
        "revoke",
      ),
    ).toEqual({
      ok: true,
      value: { expectedVersion: "v3", reason: "moderation takedown" },
    });
    expect(
      parseAvatarAssetDeleteDraftForm({
        expectedVersion: "v3",
        reason: "duplicate staff draft",
        confirm: "delete",
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("DELETE") });
    expect(
      parseAvatarAssetDeleteDraftForm({
        expectedVersion: "v3",
        reason: "duplicate staff draft",
        confirm: "DELETE",
      }),
    ).toEqual({
      ok: true,
      value: { expectedVersion: "v3", reason: "duplicate staff draft" },
    });
  });
});
