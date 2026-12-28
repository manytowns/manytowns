import { describe, expect, it } from "vitest";
import {
  AVATAR_ASSET_ADMIN_PAGE_SIZE,
  type AvatarAssetDetail,
  type AvatarAssetDriftEntry,
  type AvatarAssetListFilter,
  type AvatarAssetListResult,
  type AvatarAssetSummary,
} from "./avatar-assets.ts";
import {
  avatarAssetBackQuery,
  renderAvatarBulkDisableConfirmation,
  renderAvatarAssetDetail,
  renderAvatarAssetList,
  renderAvatarAssetRow,
} from "./avatar-assets-page.ts";

const filter: AvatarAssetListFilter = {
  q: "",
  presentationCategory: undefined,
  status: undefined,
  tier: undefined,
  source: undefined,
  health: undefined,
  page: 1,
  pageSize: AVATAR_ASSET_ADMIN_PAGE_SIZE,
};

const emptyDrift = { missingRegistry: [], orphaned: [], immutableSpine: [] };

function summary(overrides: Partial<AvatarAssetSummary> = {}): AvatarAssetSummary {
  return {
    id: "asset-1",
    manifestKey: "torso_coat_dust",
    displayName: "Dust coat",
    presentationCategory: "outerwear",
    tags: ["winter"],
    availabilityState: "live",
    moderationState: "live",
    tier: "public",
    source: "compiler",
    typeName: "clothes",
    wearerCount: 7,
    healthStatus: "healthy",
    version: "row-v1",
    updatedAt: "2026-07-18T12:00:00.000Z",
    ...overrides,
  };
}

function list(
  items: AvatarAssetSummary[],
  overrides: Partial<AvatarAssetListResult> = {},
): AvatarAssetListResult {
  return {
    items,
    total: items.length,
    page: 1,
    pageSize: AVATAR_ASSET_ADMIN_PAGE_SIZE,
    drift: emptyDrift,
    ...overrides,
  };
}

function detail(overrides: Partial<AvatarAssetDetail> = {}): AvatarAssetDetail {
  return {
    ...summary(),
    aliases: [],
    region: "torso",
    publishedAt: "2026-07-18T11:00:00.000Z",
    sourceTags: ["coat"],
    requiredTags: [],
    supportedBodyTypes: ["male", "female"],
    zPositions: [50, 70],
    variants: ["brown", "black"],
    licenseShareAlike: true,
    licenseAddl: [{ kind: "author", value: "LPC contributor" }],
    canDeleteDraft: false,
    auditHistory: [
      {
        id: "audit-1",
        action: "metadata",
        actor: "staff@example.test",
        field: "displayName",
        oldValue: "Coat",
        newValue: "Dust coat",
        reason: null,
        at: "2026-07-18T12:00:00.000Z",
      },
    ],
    ...overrides,
  };
}

describe("avatar asset manager pages", () => {
  it("links page tools to the cross-asset registry change feed", () => {
    const html = renderAvatarAssetList(list([summary()]), filter);

    expect(html).toContain(
      '<p class="page-tools"><a class="mini-link" href="/manager/assets/registry-changes">Recent registry changes →</a></p>',
    );
  });

  it("renders a positive live badge, safe quick toggle, filters, and drift", () => {
    const result = list(
      [
        summary({
          id: "asset/<one>",
          displayName: '<script>alert("x")</script>',
          tags: ["<unsafe>"],
        }),
      ],
      {
        drift: {
          missingRegistry: [{ manifestKey: "missing_<layer>", detail: "catalog only" }],
          orphaned: [{ manifestKey: "orphaned_layer", assetId: "asset/<one>" }],
          immutableSpine: [{ manifestKey: "changed_layer", detail: "slot changed" }],
        },
      },
    );
    const html = renderAvatarAssetList(result, filter);

    expect(html).toContain('class="status status-active"');
    expect(html).toContain(">live</span>");
    expect(html).toContain("<th>Preview</th>");
    expect(html).toContain(
      'src="/manager/assets/avatars/preview/torso_coat_dust" alt="" loading="lazy" width="64" height="64"',
    );
    expect(html).toContain("/manager/assets/avatars/asset%2F%3Cone%3E/disable");
    expect(html).toContain(
      'aria-label="Disable &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"',
    );
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    // Published availability is a segmented Live⇄Disabled toggle: the current state
    // is a filled segment, and the disabling direction carries a confirm.
    expect(html).toContain('class="seg-toggle"');
    expect(html).toContain('<span class="seg-on seg-live" aria-current="true">Live</span>');
    expect(html).toContain("data-confirm=");
    expect(html).toContain("7 players currently wear this.");
    expect(html).not.toContain('<script>alert("x")</script>');
    expect(html).toContain("missing registry");
    expect(html).toContain("orphaned");
    expect(html).toContain("immutable spine");
    expect(html).toContain("missing_&lt;layer&gt;");
    expect(html).toContain('<option value="outerwear">outerwear</option>');
    expect(html).not.toContain('<div class="field');
    expect(html).toContain('href="/manager/assets/avatars/asset%2F%3Cone%3E">manage</a>');
  });

  it("renders the filter form as a toolbar with a health facet that persists values", () => {
    const html = renderAvatarAssetList(list([summary()]), {
      ...filter,
      q: "dust",
      health: "invalid",
    });

    expect(html).toContain('class="toolbar"');
    expect(html).not.toContain(
      'class="fields local-character-form">\n    <label class="field"><span class="flabel">Search</span>',
    );
    expect(html).toContain('<span class="flabel">Health</span>');
    expect(html).toContain('<select name="health"><option value="">all health states</option>');
    expect(html).toContain('<option value="healthy">healthy</option>');
    expect(html).toContain('<option value="pending">pending</option>');
    expect(html).toContain('<option value="invalid" selected>invalid</option>');
    expect(html).toContain('<option value="orphaned">orphaned</option>');
    expect(html).toContain('value="dust"');
    expect(html).toContain('<span class="flabel">Picker category</span>');
    expect(html).not.toContain("Presentation category");
  });

  it("threads the list context through manage links as a whitelisted back param", () => {
    const threaded: AvatarAssetListFilter = { ...filter, q: "dust", status: "live", page: 2 };
    const html = renderAvatarAssetList(list([summary()], { total: 130, page: 2 }), threaded);

    const back = "q%3Ddust%26status%3Dlive%26page%3D2";
    expect(html).toContain(`href="/manager/assets/avatars/asset-1?back=${back}">manage</a>`);
    expect(html).toContain(
      `href="/manager/assets/avatars/asset-1?back=${back}"><b>Dust coat</b></a>`,
    );
    expect(html).toContain(
      `class="corner-act" href="/manager/assets/avatars/asset-1?back=${back}"`,
    );
    // Health survives serialization for both back context and pagination.
    const health = renderAvatarAssetList(list([summary()], { total: 130 }), {
      ...filter,
      health: "invalid",
    });
    expect(health).toContain('href="/manager/assets/avatars/asset-1?back=health%3Dinvalid"');
    expect(health).toContain('href="/manager/assets/avatars?health=invalid&amp;page=2"');
  });

  it("whitelists back params against the list serializer only", () => {
    expect(avatarAssetBackQuery("q=dust&status=live&page=2")).toBe("q=dust&status=live&page=2");
    expect(avatarAssetBackQuery("evil=1&q=dust&status=nope")).toBe("q=dust");
    expect(avatarAssetBackQuery("//evil.example/path")).toBe("");
    expect(avatarAssetBackQuery(undefined)).toBe("");
    expect(avatarAssetBackQuery("q=" + "a".repeat(600))).toBe("");

    const html = renderAvatarAssetDetail(detail(), { back: "evil=1&q=dust" });
    expect(html).toContain('href="/manager/assets/avatars?q=dust">← Avatars</a>');
    expect(html).not.toContain("evil");
  });

  it("restores the back context on the detail back link and every mutation form", () => {
    const html = renderAvatarAssetDetail(detail({ canDeleteDraft: true }), {
      back: "q=dust&page=2",
    });
    const back = "back=q%3Ddust%26page%3D2";

    expect(html).toContain('href="/manager/assets/avatars?q=dust&amp;page=2">← Avatars</a>');
    expect(html).toContain(`/manager/assets/avatars/asset-1/metadata?${back}`);
    expect(html).toContain(`/manager/assets/avatars/asset-1/disable?${back}`);
    expect(html).toContain(`/manager/assets/avatars/asset-1/revoke?${back}`);
    expect(html).toContain(`/manager/assets/avatars/asset-1/retire?${back}`);
    expect(html).toContain(`/manager/assets/avatars/asset-1/delete?${back}`);
    // The license section now renders through the shared partial and threads the
    // same back context as every other mutation form.
    expect(html).toContain(`action="/manager/assets/avatars/asset-1/license?${back}"`);
  });

  it("collapses drift into a disclosure below the asset rows with an in-sync chip", () => {
    const html = renderAvatarAssetList(list([summary()]), filter);

    expect(html).toContain('<details id="drift">');
    expect(html).toContain('<span class="status status-active">in sync</span>');
    expect(html.indexOf('id="drift"')).toBeGreaterThan(html.indexOf("prop-assets-table"));
    expect(html.indexOf('id="drift"')).toBeGreaterThan(html.indexOf("</table>"));
  });

  it("paginates drift past the 50-row truncation with its own query param", () => {
    const orphaned: AvatarAssetDriftEntry[] = Array.from({ length: 60 }, (_, index) => ({
      manifestKey: `orphan_${String(index + 1).padStart(2, "0")}`,
    }));
    const drifted = list([summary()], { drift: { ...emptyDrift, orphaned } });

    const first = renderAvatarAssetList(drifted, filter);
    expect(first).toContain('<span class="status status-warn">60 drift records</span>');
    expect(first).toContain("orphan_01");
    expect(first).toContain("orphan_50");
    expect(first).not.toContain("orphan_51");
    expect(first).toContain('rel="next" href="/manager/assets/avatars?driftPage=2#drift"');
    expect(first).toContain("drift page 1 of 2");
    expect(first).not.toContain('<details id="drift" open>');

    const second = renderAvatarAssetList(drifted, filter, { driftPage: "2" });
    expect(second).toContain('<details id="drift" open>');
    expect(second).toContain("orphan_51");
    expect(second).toContain("orphan_60");
    expect(second).not.toContain("orphan_50");
    expect(second).toContain('rel="prev" href="/manager/assets/avatars#drift"');
    expect(second).toContain("drift page 2 of 2");

    const clamped = renderAvatarAssetList(drifted, filter, { driftPage: "999" });
    expect(clamped).toContain("drift page 2 of 2");
  });

  it("renders no health chip when healthy and no rust for the draft state", () => {
    const healthyLive = renderAvatarAssetList(list([summary()]), filter);
    expect(healthyLive).not.toContain(">healthy</span>");
    expect(healthyLive).not.toContain("status-warn");

    const draft = renderAvatarAssetList(
      list([summary({ availabilityState: "draft", moderationState: "draft" })]),
      filter,
    );
    expect(draft).toContain('class="status status-triaged"');
    expect(draft).toContain(">draft</span>");
    expect(draft).not.toContain("status-warn");

    const blocked = renderAvatarAssetList(list([summary({ healthStatus: "invalid" })]), filter);
    expect(blocked).toContain(">policy blocked</span>");
    expect(blocked).toContain('<span class="status status-warn">invalid</span>');

    const pending = renderAvatarAssetList(list([summary({ healthStatus: "pending" })]), filter);
    expect(pending).toContain('<span class="status status-triaged">pending</span>');
  });

  it("renders compact time elements instead of raw ISO timestamps", () => {
    const html = renderAvatarAssetDetail(detail());

    expect(html).toContain('<time datetime="2026-07-18T11:00:00.000Z">');
    expect(html).toContain('<time datetime="2026-07-18T12:00:00.000Z">');
    expect(html).toContain("Jul 18, 2026");
    expect(html).not.toContain(">2026-07-18T12:00:00.000Z</time>");
    expect(html).not.toContain(">2026-07-18T11:00:00.000Z</time>");
    // Audit history rows use the same idiom.
    expect(html).toContain('<td><time datetime="2026-07-18T12:00:00.000Z">');
  });

  it("shows escaped display-name aliases in their stored history order", () => {
    const html = renderAvatarAssetDetail(
      detail({ aliases: ['Original "Dust" coat', "<legacy coat>"] }),
    );

    expect(html).toContain('<span class="flabel">Alias history</span>');
    expect(html).toContain("<code>Original &quot;Dust&quot; coat</code>");
    expect(html).toContain("<code>&lt;legacy coat&gt;</code>");
    expect(html.indexOf("Original &quot;Dust&quot; coat")).toBeLessThan(
      html.indexOf("&lt;legacy coat&gt;"),
    );
    expect(html).toContain("Previous display names remain searchable.");
    expect(html).not.toContain("<legacy coat>");
  });

  it("applies the corner-overlay grammar to list thumbnails", () => {
    const live = renderAvatarAssetList(list([summary()]), filter);
    expect(live).toContain('class="prop-thumb corner-host"');
    expect(live).toContain(
      'class="corner-act" href="/manager/assets/avatars/asset-1" aria-label="Manage Dust coat">✎</a>',
    );
    expect(live).not.toContain("corner-act-tl");

    const draft = renderAvatarAssetList(
      list([summary({ availabilityState: "draft", moderationState: "draft" })]),
      filter,
    );
    expect(draft).toContain('corner-act corner-act-tl" role="img" aria-label="draft"');

    const retired = renderAvatarAssetList(
      list([summary({ availabilityState: "retired" })]),
      filter,
    );
    expect(retired).toContain('aria-label="retired"');
    expect(retired).toContain("✕");

    const blocked = renderAvatarAssetList(list([summary({ healthStatus: "invalid" })]), filter);
    expect(blocked).toContain('aria-label="policy blocked (invalid)"');
    expect(blocked).toContain("⚠");
  });

  it("marks quick actions for row swaps and offers inline restore on retired rows", () => {
    const live = renderAvatarAssetRow(summary(), filter);
    expect(live).toContain("data-swap-row");
    expect(live).toContain("/manager/assets/avatars/asset-1/disable?returnTo=list");

    const retired = renderAvatarAssetRow(summary({ availabilityState: "retired" }), filter);
    expect(retired).toContain("/manager/assets/avatars/asset-1/restore?returnTo=list");
    expect(retired).toContain('aria-label="Restore Dust coat">restore</button>');
    expect(retired).toContain("data-swap-row");

    const threaded = renderAvatarAssetRow(summary(), { ...filter, q: "dust", page: 3 });
    expect(threaded).toContain(
      "/manager/assets/avatars/asset-1/disable?q=dust&amp;page=3&amp;returnTo=list",
    );
  });

  it("keeps the 72px preview table sizing and surfaces wearer counts", () => {
    const html = renderAvatarAssetList(list([summary()]), filter);

    expect(html).toContain('<table class="prop-assets-table">');
    expect(html).toContain(
      '<thead><tr><th><span class="sr-only">Select</span></th><th>Preview</th><th>Avatar layer</th><th>Slot</th><th>Picker category</th><th>Wearers</th><th>Audience</th><th>Status</th><th></th></tr></thead>',
    );
    expect(html).not.toContain("<th>Source</th>");
    expect((html.match(/<th>/gu) ?? []).length).toBe(9);
    expect(html).toContain("<td>7</td>");
    // Source identity rides the slot cell instead of its own column.
    expect(html).toContain(
      // Slot shows the immutable catalog slot only; source (compiler/staff) is a
      // filter + a detail-page fact, not a badge crammed into this column.
      "<td><code>clothes</code></td>",
    );
    expect(AVATAR_ASSET_ADMIN_PAGE_SIZE).toBe(60);
  });

  it("renders repeated-key bulk controls and a PRG outcome notice", () => {
    const html = renderAvatarAssetList(list([summary()]), filter, {
      bulk: {
        updated: 2,
        skipped: 2,
        reason: "last public fallback",
        failures: [
          {
            id: "asset-1",
            manifestKey: "torso_<coat>",
            displayName: "Dust <coat>",
            reason: "fallback required",
          },
          {
            id: "asset-2",
            manifestKey: "torso_field_jacket",
            displayName: "Field jacket",
            reason: "changed concurrently",
          },
        ],
      },
    });

    expect(html).toContain(
      '<input type="checkbox" name="ids" value="asset-1" form="avatar-bulk-form" aria-label="Select Dust coat">',
    );
    expect(html).toContain('id="avatar-bulk-form"');
    expect(html.indexOf('id="avatar-bulk-form"')).toBeGreaterThan(html.indexOf("</table>"));
    expect(html).toContain('<option value="set-category">set category</option>');
    expect(html).toContain('<option value="add-search-tag">add search tag</option>');
    expect(html).toContain('<option value="set-audience-tier">set audience tier</option>');
    expect(html).toContain('class="err-note" role="alert"');
    expect(html).toContain("Bulk action: 2 updated · 2 skipped — last public fallback.");
    expect(html).toContain("Dust &lt;coat&gt;");
    expect(html).toContain("torso_&lt;coat&gt;");
    expect(html).toContain("<code>asset-1</code>: fallback required");
    expect(html).not.toContain("Dust <coat>");
    expect(html).toContain("Field jacket");
    expect(html).toContain("<code>asset-2</code>: changed concurrently");
  });

  it("renders a server-side bulk-disable confirmation with repeated ids", () => {
    const html = renderAvatarBulkDisableConfirmation(
      [summary({ id: "asset-1", wearerCount: 1 }), summary({ id: "asset-2", wearerCount: 9 })],
      ["asset-1", "missing", "asset-2"],
      { ...filter, status: "live", page: 2 },
    );

    expect(html).toContain("1 player currently wears this.");
    expect(html).toContain("9 players currently wear this.");
    expect(html).toContain("Wearer count unavailable.");
    expect(html).toContain('<input type="hidden" name="ids" value="asset-1">');
    expect(html).toContain('<input type="hidden" name="ids" value="missing">');
    expect(html).toContain('<input type="hidden" name="ids" value="asset-2">');
    expect(html).toContain('action="/manager/assets/avatars/bulk?status=live&amp;page=2"');
    expect(html).toContain('<input type="hidden" name="confirm" value="1">');
  });

  it("shows the current wearer count in detail and in the disable confirmation", () => {
    const html = renderAvatarAssetDetail(detail({ wearerCount: 12 }));

    expect(html).toContain("<span>wearers <b>12</b></span>");
    expect(html).toContain('<p class="dim">12 players currently wear this.</p>');
    expect(html).toContain(
      'data-confirm="12 players currently wear this. Disable this avatar layer?"',
    );
  });

  it("renders a draft's publish, reasoned retire, and guarded staff-delete controls", () => {
    const html = renderAvatarAssetDetail(
      detail({
        source: "staff",
        moderationState: "draft",
        availabilityState: "draft",
        publishedAt: null,
        canDeleteDraft: true,
        tier: "staff",
      }),
    );

    expect(html).toContain("/manager/assets/avatars/asset-1/publish");
    expect(html).toContain("<h2>Preview</h2>");
    expect(html).toContain(
      'src="/manager/assets/avatars/preview/torso_coat_dust" alt="Preview of Dust coat" loading="eager"',
    );
    expect(html).toContain('href="/manager/assets/avatars">← Avatars</a>');
    expect(html).toContain("/manager/assets/avatars/asset-1/delete");
    expect(html).toContain('name="confirm" pattern="DELETE"');
    expect(html).toContain("/manager/assets/avatars/asset-1/retire");
    expect(html).toContain("Retirement reason");
    expect(html).toContain('<option value="outerwear" selected>outerwear</option>');
    expect(html).toContain('<option value="staff" selected>staff</option>');
    expect(html).toContain('class="mini-btn mini-btn-danger"');
    expect(html).not.toContain('<div class="field');
    // Detail layout uses the explicit-placement grid, not the auto-placing sheet grid.
    expect(html).toContain('class="detail-grid"');
    expect(html).toContain('class="panel panel-side"');
    expect(html).toContain('class="panel panel-main"');
    expect(html).not.toContain("sheet-grid");
    expect(html).toContain('<span class="flabel">Picker category</span>');
  });

  it("keeps catalog fields read-only and license facts append-only", () => {
    const html = renderAvatarAssetDetail(
      detail({
        sourceTags: ["engine:<tag>"],
        requiredTags: ["coat"],
        licenseAddl: [
          { kind: "author", value: '<img src=x onerror="alert(1)">' },
          { kind: "url", value: "javascript:alert(2)" },
        ],
        auditHistory: [
          {
            id: "audit-x",
            action: "license_add",
            actor: "<staff>",
            field: "licenseAddl",
            oldValue: [],
            newValue: [{ kind: "author", value: "<bad>" }],
            reason: "<reason>",
            at: "2026-07-18T12:00:00.000Z",
          },
        ],
      }),
    );

    expect(html).toContain("Immutable catalog spine");
    expect(html).toContain("engine:&lt;tag&gt;");
    expect(html).not.toContain('name="sourceTags"');
    expect(html).not.toContain('name="requiredTags"');
    expect(html).toContain('action="/manager/assets/avatars/asset-1/license"');
    expect(html).not.toContain('href="javascript:alert(2)"');
    expect(html).toContain("javascript:alert(2)");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain("&lt;staff&gt;");
    expect(html).toContain("&lt;reason&gt;");
  });

  it("shows cache-acceleration failures without hiding the committed success", () => {
    const html = renderAvatarAssetDetail(detail(), {
      saved: "1",
      refreshPending: "1",
    });
    expect(html).toContain("Presentation metadata saved");
    expect(html).toContain("global avatar-cache refresh is pending");
    expect(html).toContain("signed avatar URLs remain policy-safe");
  });

  it("offers revocation to published active assets while drafts remain reason-retirable", () => {
    const live = renderAvatarAssetDetail(detail());
    expect(live).toContain("/manager/assets/avatars/asset-1/disable");
    expect(live).toContain("/manager/assets/avatars/asset-1/revoke");
    expect(live).toContain("Approval-revocation reason");
    expect(live).toContain("Revoke approval");
    expect(live).toContain("/manager/assets/avatars/asset-1/retire");
    expect(live).not.toContain("/manager/assets/avatars/asset-1/delete");

    const revoked = renderAvatarAssetDetail(
      detail({ moderationState: "draft", availabilityState: "draft" }),
      { transition: "revoke" },
    );
    expect(revoked).toContain("/manager/assets/avatars/asset-1/publish");
    expect(revoked).not.toContain("/manager/assets/avatars/asset-1/revoke");
    expect(revoked).toContain("/manager/assets/avatars/asset-1/retire");
    expect(revoked).toContain("Approval revoked");
    expect(revoked).not.toContain("Asset retired");
  });

  it("explains catalog-health blocks without offering impossible publish or enable actions", () => {
    const draft = renderAvatarAssetDetail(
      detail({
        availabilityState: "draft",
        moderationState: "draft",
        healthStatus: "invalid",
      }),
    );
    expect(draft).toContain("policy-blocked while catalog health is invalid");
    expect(draft).not.toContain("/manager/assets/avatars/asset-1/publish");

    const disabled = renderAvatarAssetDetail(
      detail({ availabilityState: "disabled", healthStatus: "orphaned" }),
    );
    expect(disabled).toContain("policy-blocked while catalog health is orphaned");
    expect(disabled).toContain("preview unavailable");
    expect(disabled).not.toContain("/manager/assets/avatars/preview/");
    expect(disabled).not.toContain("/manager/assets/avatars/asset-1/enable");

    const live = renderAvatarAssetDetail(detail({ healthStatus: "orphaned" }));
    expect(live).toContain("/manager/assets/avatars/asset-1/disable");
  });

  it("distinguishes published and never-published restore destinations", () => {
    const published = renderAvatarAssetDetail(detail({ availabilityState: "retired" }));
    expect(published).toContain("/manager/assets/avatars/asset-1/restore");
    expect(published).toContain("Restore to disabled");
    expect(published).not.toContain("/manager/assets/avatars/asset-1/retire");

    const neverPublished = renderAvatarAssetDetail(
      detail({
        availabilityState: "retired",
        moderationState: "draft",
        publishedAt: null,
      }),
    );
    expect(neverPublished).toContain("Restore to draft");
    expect(neverPublished).not.toContain("Restore to disabled");

    const revokedRetired = renderAvatarAssetDetail(
      detail({ availabilityState: "retired", moderationState: "draft" }),
    );
    expect(revokedRetired).toContain("Restore to draft");
    expect(revokedRetired).not.toContain("Restore to disabled");

    const restoredPublished = renderAvatarAssetDetail(detail({ availabilityState: "disabled" }), {
      transition: "restore",
    });
    expect(restoredPublished).toContain("Asset restored to disabled");
    const restoredDraft = renderAvatarAssetDetail(
      detail({ availabilityState: "draft", moderationState: "draft", publishedAt: null }),
      { transition: "restore" },
    );
    expect(restoredDraft).toContain("Never-published asset restored to draft");
    const restoredRevoked = renderAvatarAssetDetail(
      detail({ availabilityState: "draft", moderationState: "draft" }),
      { transition: "restore" },
    );
    expect(restoredRevoked).toContain("Revoked asset restored to draft");
  });
});
