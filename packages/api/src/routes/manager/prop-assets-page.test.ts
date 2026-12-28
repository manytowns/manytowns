import { describe, expect, it } from "vitest";
import type { PropPresentationCategory } from "../../asset-registry/prop-taxonomy.ts";
import { renderLicenseSurfacing } from "./license-block.ts";
import {
  PROP_ASSET_ADMIN_PAGE_SIZE,
  type PropAssetDetail,
  type PropAssetDriftSummary,
  type PropAssetListFilter,
  type PropAssetListResult,
  type PropAssetSummary,
} from "./prop-assets.ts";
import {
  propAssetPageNumbers,
  renderPropAssetDetail,
  renderPropAssetList,
} from "./prop-assets-page.ts";

const filter: PropAssetListFilter = {
  q: "",
  presentationCategory: undefined,
  status: undefined,
  tier: undefined,
  health: undefined,
  source: undefined,
  page: 1,
  pageSize: PROP_ASSET_ADMIN_PAGE_SIZE,
};

const categories: PropPresentationCategory[] = [
  {
    id: "mt-rocks",
    label: "Rocks & Stone",
    order: 20,
    description: "Natural rocks and stone features.",
  },
  {
    id: "mt-camp-fixture",
    label: "Camp & Fire",
    order: 10,
    description: "Camp fixtures and controlled flame sources.",
  },
];

function summary(overrides: Partial<PropAssetSummary> = {}): PropAssetSummary {
  return {
    id: "asset-1",
    manifestKey: "mt:reviewed-camp:BRAZIER_BOWL_UNLIT",
    sourceName: "BRAZIER_BOWL_UNLIT",
    displayName: "Brazier Bowl Unlit",
    presentationCategory: "mt-camp-fixture",
    tags: ["fire", "camp"],
    availabilityState: "live",
    moderationState: "live",
    tier: "public",
    source: "compiler",
    healthStatus: "healthy",
    healthReasons: [],
    imagePath: "props/reviewed-camp/BRAZIER_BOWL_UNLIT.png",
    imageUrl:
      "https://maps.example.test/maps/collections/props/props/reviewed-camp/BRAZIER_BOWL_UNLIT.png",
    className: "prop",
    widthTiles: 2,
    heightTiles: 2,
    currentSourceSpineSha256: "a".repeat(64),
    reviewedSourceSpineSha256: "a".repeat(64),
    version: "row-v1",
    updatedAt: "2026-07-18T12:00:00.000Z",
    ...overrides,
  };
}

function detail(overrides: Partial<PropAssetDetail> = {}): PropAssetDetail {
  return {
    ...summary(),
    aliases: [],
    packName: "props-reviewed-camp",
    footprintRows: 1,
    footprint: { x: 0, width: 2 },
    collisionGrid: [
      [0, 0],
      [1, 1],
    ],
    sourceTags: ["campfire", "light-source"],
    licenseShareAlike: true,
    electedLicense: "CC-BY-SA-3.0",
    licenseAddl: [],
    publishedAt: "2026-07-18T11:00:00.000Z",
    auditHistory: [],
    ...overrides,
  };
}

function inSyncDrift(itemCount = 1): PropAssetDriftSummary {
  return {
    missingRegistry: [],
    orphaned: [],
    sourceSpine: [],
    servedCatalog: {
      state: "current",
      expectedItemCount: itemCount,
      itemCount,
      differenceCount: 0,
      drift: [],
    },
  };
}

function listResult(
  items: PropAssetSummary[],
  drift: PropAssetDriftSummary = inSyncDrift(items.length),
): PropAssetListResult {
  return {
    items,
    categories: ["mt-camp-fixture", "mt-rocks"],
    total: items.length,
    page: 1,
    pageSize: 60,
    drift,
  };
}

function utcStamp(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(iso));
}

describe("world-prop manager pages", () => {
  it("renders a toolbar-filtered, bulk-selectable inventory with quick swap actions", () => {
    const result: PropAssetListResult = {
      items: [summary({ id: "asset/<one>", displayName: "<unsafe>", tags: ["<tag>"] })],
      categories: ["mt-camp-fixture", "mt-rocks"],
      total: 1,
      page: 1,
      pageSize: 60,
      drift: {
        missingRegistry: [{ manifestKey: "mt:test:MISSING" }],
        orphaned: [],
        sourceSpine: [{ manifestKey: "mt:test:CHANGED", detail: "compiler spine changed" }],
        servedCatalog: {
          state: "stale",
          expectedItemCount: 2,
          itemCount: 1,
          differenceCount: 1,
          detail: "one item is missing",
          drift: [{ manifestKey: "mt:test:MISSING", detail: "missing from the served catalog" }],
        },
      },
    };
    const html = renderPropAssetList(result, filter, { categories });

    expect(html).toContain('loading="lazy"');
    expect(html).toContain("/manager/assets/props/asset%2F%3Cone%3E/disable");
    expect(html).toContain('aria-label="Disable &lt;unsafe&gt;"');
    expect(html).toContain("&lt;unsafe&gt;");
    expect(html).not.toContain("<unsafe>");
    expect(html).toContain("missing registry");
    expect(html).toContain("spine review");
    expect(html).toContain("Served prop collection");
    expect(html).toContain("1 served / 2 expected");
    expect(html).toContain('<option value="mt-camp-fixture">Camp &amp; Fire</option>');
    expect(html).not.toContain('<div class="field');
    // The picture and the name both open the prop; there is no third "manage" link.
    expect(html).toContain(
      '<a class="row-name" href="/manager/assets/props/asset%2F%3Cone%3E"><b>&lt;unsafe&gt;</b></a>',
    );
    expect(html).toContain(
      '<a class="prop-thumb" href="/manager/assets/props/asset%2F%3Cone%3E" tabindex="-1" aria-hidden="true">',
    );
    expect(html).not.toContain(">manage</a>");

    // C2: toolbar filter bar (Apply primary, clear link, no stacked form). Every
    // prop comes from the art build, so there is no Source filter to offer.
    expect(html).toContain('class="toolbar"');
    expect(html).toContain(
      '<button class="mini-btn mini-btn-primary" type="submit">Apply</button>',
    );
    expect(html).not.toContain('name="source"');
    expect(html).toContain('<span class="flabel">Category</span>');
    expect(html).toContain('<option value="draft">not published</option>');
    expect(html).toContain('<option value="pending">awaiting review</option>');
    expect(html).not.toContain("local-character-form");

    // C8 — leading checkbox column tied to the post-table bulk form
    // (autocomplete off: a reloaded list must not restore ticks onto other rows)
    expect(html).toContain(
      '<label class="tick"><input type="checkbox" name="ids" value="asset/&lt;one&gt;" form="prop-bulk-form" autocomplete="off" aria-label="Select &lt;unsafe&gt;"></label>',
    );
    expect(html).toContain('id="prop-bulk-form"');
    expect(html.indexOf('class="prop-assets-table"')).toBeLessThan(
      html.indexOf('id="prop-bulk-form"'),
    );
    // Select all: a header box for the page, hidden until the script that works it runs.
    expect(html).toContain(
      '<input type="checkbox" data-select-all="prop-bulk-form" aria-label="Tick all 1 on this page" hidden>',
    );

    // C7 — the quick action form participates in the row-swap contract
    expect(html).toContain("data-swap-row");

    // C3 — drift disclosure sits BELOW the asset rows it used to interrupt
    expect(html).toContain('<details id="prop-drift">');
    expect(html).toContain('<summary class="mini-btn">Catalog check');
    expect(html.indexOf('class="prop-assets-table"')).toBeLessThan(html.indexOf('id="prop-drift"'));

    // Rows are kept short: no id, no category code, and the audience only as plain text.
    expect(html).not.toContain("mt:reviewed-camp:BRAZIER_BOWL_UNLIT");
    expect(html).not.toContain("<code>mt-camp-fixture</code>");
    expect(html).toContain("<td>Camp &amp; Fire<br><code>&lt;tag&gt;</code></td>");
    expect(html).toContain("<td>2&times;2 tiles</td>");
    expect(html).toContain('<td><span class="dim">public</span></td>');
    expect(html).toContain("<b>1</b> prop</p>");

    // C4/C11 — one merged Status cell; healthy renders no chip, live is plain dim text
    expect(html).toContain('<span class="dim">live</span>');
    expect(html).not.toContain('class="status status-active"');
    expect(html).not.toContain('status-source">healthy');
  });

  it("threads the active list context through the row links and drift inspect", () => {
    const paged: PropAssetListFilter = { ...filter, status: "draft", page: 2 };
    const html = renderPropAssetList(
      listResult([summary({ availabilityState: "draft", moderationState: "draft" })], {
        ...inSyncDrift(1),
        servedCatalog: {
          state: "stale",
          expectedItemCount: 1,
          itemCount: 0,
          differenceCount: 1,
          drift: [],
        },
        orphaned: [{ manifestKey: "mt:test:GONE", assetId: "asset-9" }],
      }),
      paged,
      { categories },
    );

    expect(html).toContain(
      '<a class="row-name" href="/manager/assets/props/asset-1?back=status%3Ddraft%26page%3D2">',
    );
    expect(html).toContain(
      '<a class="prop-thumb" href="/manager/assets/props/asset-1?back=status%3Ddraft%26page%3D2" tabindex="-1" aria-hidden="true">',
    );
    expect(html).toContain(
      'href="/manager/assets/props/asset-9?back=status%3Ddraft%26page%3D2">inspect</a>',
    );
    // The quick action keeps its returnTo=list threading alongside the filter.
    expect(html).toContain("/publish?status=draft&amp;page=2&amp;returnTo=list");
    // Re-render keeps filter values selected in the toolbar.
    expect(html).toContain('<option value="draft" selected>not published</option>');
  });

  it("gives chips only to exceptional states and never rusts a draft", () => {
    const draftHtml = renderPropAssetList(
      listResult([summary({ availabilityState: "draft", moderationState: "draft" })]),
      filter,
      { categories },
    );
    expect(draftHtml).toContain('class="status status-triaged"');
    expect(draftHtml).toContain(">not published</span>");
    expect(draftHtml).not.toContain('class="status status-warn" title');

    const liveHtml = renderPropAssetList(listResult([summary()]), filter, { categories });
    expect(liveHtml).toContain('<span class="dim">live</span>');
    // Nothing is drawn over a picture any more: the state is the Status cell's job.
    for (const html of [draftHtml, liveHtml]) expect(html).not.toContain("corner-act");

    const blockedHtml = renderPropAssetList(
      listResult([summary({ healthStatus: "invalid", healthReasons: ["bad spine"] })]),
      filter,
      { categories },
    );
    expect(blockedHtml).toContain(">placement blocked</span>");
    // A prop builders cannot place shows no lit "Live" switch.
    expect(blockedHtml).not.toContain("seg-toggle");

    const retiredHtml = renderPropAssetList(
      listResult([summary({ availabilityState: "retired" })]),
      filter,
      { categories },
    );
    expect(retiredHtml).toContain('class="status status-retired"');

    // Only a narrowed audience earns a chip.
    const gmHtml = renderPropAssetList(listResult([summary({ tier: "gm" })]), filter, {
      categories,
    });
    expect(gmHtml).toContain('<span class="status status-source">GM only</span>');
  });

  it("says so when a prop awaiting review is also disabled", () => {
    const html = renderPropAssetList(
      listResult([
        summary({
          healthStatus: "pending",
          availabilityState: "disabled",
          currentSourceSpineSha256: "b".repeat(64),
        }),
      ]),
      filter,
      { categories },
    );
    // Both states show: approval alone will not put it back in use.
    expect(html).toContain(">awaiting review</span> <span");
    expect(html).toContain('class="status status-inactive"');
    expect(html).toContain(">disabled</span>");
    // The row offers the way to the review, not a switch it cannot honour.
    expect(html).toContain('href="/manager/assets/props/asset-1#review">look closer</a>');
    expect(html).not.toContain("seg-toggle");
  });

  it("paginates the reconciliation disclosure past the former 50-row truncation", () => {
    const drift: PropAssetDriftSummary = {
      ...inSyncDrift(1),
      missingRegistry: Array.from({ length: 60 }, (_, index) => ({
        manifestKey: `mt:test:MISSING-${String(index).padStart(2, "0")}`,
      })),
    };
    const first = renderPropAssetList(listResult([summary()], drift), filter, { categories });
    expect(first).toContain("mt:test:MISSING-00");
    expect(first).toContain("mt:test:MISSING-49");
    expect(first).not.toContain("mt:test:MISSING-50");
    expect(first).toContain("page 1 of 2");
    expect(first).toContain("driftPage=2");
    expect(first).toContain('<details id="prop-drift">');
    expect(first).not.toContain('<details id="prop-drift" open>');
    expect(first).not.toContain("Showing the first");

    const second = renderPropAssetList(listResult([summary()], drift), filter, {
      categories,
      driftPage: 2,
    });
    expect(second).toContain('<details id="prop-drift" open>');
    expect(second).not.toContain("mt:test:MISSING-49");
    expect(second).toContain("mt:test:MISSING-59");
    expect(second).toContain("page 2 of 2");
    expect(second).toContain('rel="prev" href="/manager/assets/props#prop-drift"');
  });

  it("summarizes reconciliation state in the disclosure control", () => {
    const inSync = renderPropAssetList(listResult([summary()]), filter, { categories });
    expect(inSync).toContain(
      '<summary class="mini-btn">Catalog check <span class="dim">(for engineers)</span> <span class="status status-active">in sync</span></summary>',
    );

    const drifted = renderPropAssetList(
      listResult([summary()], {
        ...inSyncDrift(1),
        missingRegistry: [{ manifestKey: "mt:test:MISSING" }],
        servedCatalog: {
          state: "stale",
          expectedItemCount: 2,
          itemCount: 1,
          differenceCount: 1,
          drift: [],
        },
      }),
      filter,
      { categories },
    );
    expect(drifted).toContain(
      '<span class="dim">(for engineers)</span> <span class="status status-warn">1 drift record</span>',
    );
  });

  it("says what a bulk action did, and every reason it skipped a prop", () => {
    const html = renderPropAssetList(listResult([summary()]), filter, {
      categories,
      bulk: {
        updated: 3,
        skipped: 2,
        action: "publish",
        reason: "1 already published; 1 retired",
      },
    });
    expect(html).toContain(
      '<p class="ok-note" role="status"><b>3</b> props published. 2 skipped: 1 already published; 1 retired.</p>',
    );

    const one = renderPropAssetList(listResult([summary()]), filter, {
      categories,
      bulk: { updated: 1, skipped: 0, action: "review-spine" },
    });
    expect(one).toContain('<p class="ok-note" role="status"><b>1</b> prop approved.</p>');

    const allSkipped = renderPropAssetList(listResult([summary()]), filter, {
      categories,
      bulk: { updated: 0, skipped: 4, action: "disable", reason: "4 <retired>" },
    });
    expect(allSkipped).toContain(
      '<p class="err-note" role="alert"><b>Nothing was changed.</b> 4 skipped: 4 &lt;retired&gt;.</p>',
    );

    // A refused submission shows its own sentence and nothing about a stale list.
    const refused = renderPropAssetList(listResult([summary()]), filter, {
      categories,
      error: { title: "Nothing was changed.", message: "Tick at least one prop first." },
    });
    expect(refused).toContain(
      '<p class="err-note" role="alert"><b>Nothing was changed.</b> Tick at least one prop first.</p>',
    );
  });

  it("names what is waiting on staff, where to find it, and how to clear it", () => {
    const pending = (id: string) =>
      summary({
        id,
        healthStatus: "pending",
        healthReasons: ["immutable source spine changed; explicit staff review is required"],
        currentSourceSpineSha256: "b".repeat(64),
      });
    const drift = {
      ...inSyncDrift(3),
      sourceSpine: [
        { manifestKey: "mt:reviewed-camp:A", assetId: "asset/<p1>" },
        { manifestKey: "mt:reviewed-camp:B", assetId: "asset-p2" },
        { manifestKey: "mt:reviewed-camp:C", assetId: "asset-elsewhere" },
      ],
    };
    const html = renderPropAssetList(
      {
        ...listResult(
          [pending("asset/<p1>"), summary({ id: "asset-ok" }), pending("asset-p2")],
          drift,
        ),
        unpublishedCount: 12,
        newCount: 12,
      },
      { ...filter, q: "bowl" },
      { categories },
    );

    // The chip says what staff can do, not only what is blocked.
    expect(html).toContain(">awaiting review</span>");
    expect(html).toContain("builders cannot place it until staff approve the change");
    expect(html).not.toContain(">placement blocked</span>");

    // The counts cover the whole catalog and link to the filter that lists them.
    expect(html).toContain(
      '<p class="notes" role="status"><b>3</b> props have a changed picture and are awaiting review. Builders cannot place them until someone approves the change. <a href="/manager/assets/props?health=pending">Show them</a></p>',
    );
    expect(html).toContain(
      '<p class="notes" role="status"><b>12</b> props are new and not published yet, so builders cannot use them. <a href="/manager/assets/props?status=draft">Show them</a></p>',
    );

    // One bulk bar does the approving: there is no second form that ignores the ticks.
    expect(html.match(/<form method="post" action="\/manager\/assets\/props\/bulk/gu)).toHaveLength(
      1,
    );
    expect(html).not.toContain('type="hidden" name="ids"');
    // Outside the review view the pictures stay small and no action is preselected.
    expect(html).toContain('<table class="prop-assets-table">');
    expect(html).not.toContain(" selected>approve the changed picture</option>");

    // On the pending filter: the count stays, the link to itself becomes the next
    // step, the pictures are large enough to judge, and approving is preselected.
    const filtered = renderPropAssetList(
      listResult([pending("asset-p2")], { ...drift, sourceSpine: [drift.sourceSpine[1]!] }),
      { ...filter, health: "pending" },
      { categories },
    );
    expect(filtered).toContain(
      "<b>1</b> prop has a changed picture and is awaiting review. Builders cannot place it until someone approves the change. Look it over below",
    );
    expect(filtered).not.toContain("Show it");
    expect(filtered).toContain('<table class="prop-assets-table prop-assets-review">');
    expect(filtered).toContain('class="prop-thumb prop-thumb-lg"');
    // A 2x2-tile picture (64px) is doubled, by a whole number, into the 128px box.
    expect(filtered).toContain('loading="lazy" width="128" height="128">');
    expect(filtered).toMatch(
      /<option value="review-spine"[^>]* selected>approve the changed picture</u,
    );

    // On the unpublished filter, publishing is preselected.
    const drafts = renderPropAssetList(
      {
        ...listResult([summary({ availabilityState: "draft" })]),
        unpublishedCount: 1,
        newCount: 1,
      },
      { ...filter, status: "draft" },
      { categories },
    );
    expect(drafts).toContain("<b>1</b> prop is new and not published yet");
    expect(drafts).toMatch(/<option value="publish"[^>]* selected>publish</u);

    // What an update brought can go out together. Drafts that staff took back are not in it.
    const updated = renderPropAssetList(
      { ...listResult([summary()]), unpublishedCount: 14, newCount: 12 },
      filter,
      { categories },
    );
    expect(updated).toContain("<b>14</b> props are not published yet");
    expect(updated).toContain('action="/manager/assets/props/publish-new"');
    expect(updated).toContain(">Publish all 12 new props</button>");

    // Nothing waiting: neither note is rendered.
    const calm = renderPropAssetList(listResult([summary()]), filter, { categories });
    expect(calm).not.toContain('<p class="notes" role="status">');
    expect(calm).not.toContain("not published yet");
  });

  it("offers one bulk bar whose value boxes name the action they belong to", () => {
    const html = renderPropAssetList(listResult([summary()]), filter, { categories });
    expect(html).toContain(
      '<form method="post" action="/manager/assets/props/bulk" id="prop-bulk-form" class="toolbar bulk-bar" data-bulk-form autocomplete="off" aria-label="Bulk actions">',
    );
    for (const option of [
      "publish",
      "enable",
      "disable",
      "set-category",
      "add-search-tag",
      "set-audience-tier",
      "review-spine",
    ]) {
      expect(html).toContain(`<option value="${option}" data-confirm-template="`);
    }
    // Each action carries the question asked before it runs ({n} = how many).
    expect(html).toContain(
      'data-confirm-template="Disable {n}? Builders cannot add them to maps until someone enables them again. Copies already on maps stay.">disable</option>',
    );
    expect(html).toContain(">approve the changed picture</option>");
    // Each value box is tied to its action, so the script can show only that one;
    // without the script all four stay visible and their labels say what they are for.
    expect(html).toContain(
      '<label class="field" data-bulk-for="set-category"><span class="flabel">Category to move to</span>',
    );
    expect(html).toContain('<option value="mt-camp-fixture">Camp &amp; Fire</option>');
    expect(html).toContain(
      '<label class="field" data-bulk-for="add-search-tag"><span class="flabel">Search tag to add</span><input name="tag" maxlength="64"></label>',
    );
    expect(html).toContain('<option value="gm">GM only</option>');
    expect(html).toContain(
      '<label class="field bulk-note" data-bulk-for="review-spine"><span class="flabel">Review note: what did you check?</span><input name="reason" maxlength="1000"></label>',
    );
    // The count and the counted button label are filled in by the script.
    expect(html).toContain('<p class="bulk-count" data-selected-count hidden></p>');
    expect(html).toContain(
      '<button class="mini-btn mini-btn-primary" type="submit" data-selected-label="Apply to {n} ticked">Apply to the ticked props</button>',
    );

    // The bulk form action itself carries the current list context.
    const paged = renderPropAssetList(
      listResult([summary()]),
      { ...filter, page: 3 },
      { categories },
    );
    expect(paged).toContain('action="/manager/assets/props/bulk?page=3"');
  });

  it("offers numbered pages, so the far end is one press away", () => {
    expect(propAssetPageNumbers(1, 1)).toEqual([1]);
    expect(propAssetPageNumbers(1, 27)).toEqual([1, 2, 3, null, 27]);
    expect(propAssetPageNumbers(14, 27)).toEqual([1, null, 12, 13, 14, 15, 16, null, 27]);
    expect(propAssetPageNumbers(26, 27)).toEqual([1, null, 24, 25, 26, 27]);

    const html = renderPropAssetList(
      { ...listResult([summary()]), total: 1_585, page: 14 },
      { ...filter, page: 14, q: "oak" },
      { categories },
    );
    expect(html).toContain("<b>1,585</b> props &middot; page 14 of 27</p>");
    expect(html).toContain('<b aria-current="page">14</b>');
    expect(html).toContain(
      '<a class="mini-link" href="/manager/assets/props?q=oak&amp;page=27" aria-label="Page 27">27</a>',
    );
    expect(html).toContain(
      '<a class="mini-link" href="/manager/assets/props?q=oak" aria-label="Page 1">1</a>',
    );
    expect(html).toContain('rel="prev" href="/manager/assets/props?q=oak&amp;page=13"');
  });

  it("keeps geometry read-only and separates category from search tags", () => {
    const html = renderPropAssetDetail(detail(), {}, { categories });

    // The facts nobody edits are folded away, and still read-only.
    expect(html).toContain(
      '<details class="panel panel-full"><summary><b>Technical details</b> <span class="dim">(read-only, from the art build)</span></summary>',
    );
    expect(html).toContain("id <code>mt:reviewed-camp:BRAZIER_BOWL_UNLIT</code>");
    expect(html).toContain("collision <code>00 / 11</code>");
    expect(html).not.toContain('name="collisionGrid"');
    expect(html).not.toContain('name="className"');
    expect(html).toContain('<select name="presentationCategory" required>');
    expect(html).toContain('<option value="mt-camp-fixture" selected>Camp &amp; Fire</option>');
    expect(html).toContain('<option value="mt-rocks">Rocks &amp; Stone</option>');
    expect(html).not.toContain("choose a category");
    expect(html.indexOf('value="mt-camp-fixture"')).toBeLessThan(html.indexOf('value="mt-rocks"'));
    expect(html).not.toContain('name="newPresentationCategory"');
    expect(html).toContain("The category is the tab builders find it under.");
    expect(html).toContain('<span class="flabel">Search tags (separate with commas)</span>');
    expect(html).toContain('action="/manager/assets/props/asset-1/license"');
    expect(html).toContain("CC-BY-SA-3.0");
    expect(html).toContain("share-alike required");
    expect(html).toContain("The art build's copy matches the one last approved.");
    expect(html).not.toContain('id="review"');
    expect(html).not.toContain('<div class="field');
    expect(html).toContain('href="/manager/assets/props">&larr; Props</a>');
    // A 2x2-tile picture (64px) is shown five times its size so it can be judged.
    expect(html).toContain('loading="eager" width="320" height="320">');
    // Disabling asks first here too, as the list's own switch does.
    expect(html).toContain('data-confirm="Disable Brazier Bowl Unlit? Builders cannot add it');
    // Unpublish and retire wait behind a fold, each with a line on what it does.
    expect(html).toContain(
      '<details><summary class="mini-btn">Take it out of use for longer</summary>',
    );
    expect(html).toContain("Unpublish: it becomes a draft again");
    expect(html).toContain("Retire: out of use for good.");

    // Explicit detail placement: destructive forms live in the main column, never the rail.
    expect(html).toContain('<div class="detail-grid">');
    expect(html).toContain('class="panel panel-side"');
    expect(html).toContain('class="panel panel-main"');
    expect(html).toContain('class="panel panel-full"');
    expect(html).not.toContain("sheet-grid");
  });

  it("shows escaped display-name aliases in their stored history order", () => {
    const html = renderPropAssetDetail(
      detail({ aliases: ["Old & Weathered Brazier", "<brazier prototype>"] }),
      {},
      { categories },
    );

    expect(html).toContain('<span class="flabel">Earlier names</span>');
    expect(html).toContain("<code>Old &amp; Weathered Brazier</code>");
    expect(html).toContain("<code>&lt;brazier prototype&gt;</code>");
    expect(html.indexOf("Old &amp; Weathered Brazier")).toBeLessThan(
      html.indexOf("&lt;brazier prototype&gt;"),
    );
    expect(html).toContain("Search still finds the prop by these.");
    expect(html).not.toContain("<brazier prototype>");
    // No earlier names, no empty heading.
    expect(renderPropAssetDetail(detail(), {}, { categories })).not.toContain("Earlier names");
  });

  it("calls presentation_category plainly Category on both pages", () => {
    const listHtml = renderPropAssetList(listResult([summary()]), filter, { categories });
    const detailHtml = renderPropAssetDetail(detail(), {}, { categories });
    expect(listHtml).toContain('<span class="flabel">Category</span>');
    expect(listHtml).toContain("<th>Category</th>");
    expect(detailHtml).toContain('<span class="flabel">Category</span>');
    for (const html of [listHtml, detailHtml]) {
      expect(html).not.toContain("Picker category");
      expect(html).not.toContain("Editor category");
      expect(html).not.toContain("world prop");
      expect(html).not.toContain("ompiler spine");
    }
  });

  it("restores the threaded list context on the back link and every detail form action", () => {
    const html = renderPropAssetDetail(detail(), {}, { categories, back: "status=draft&page=2" });
    expect(html).toContain('href="/manager/assets/props?status=draft&amp;page=2">&larr; Props</a>');
    expect(html).toContain(
      'action="/manager/assets/props/asset-1/metadata?back=status%3Ddraft%26page%3D2"',
    );
    expect(html).toContain(
      'action="/manager/assets/props/asset-1/retire?back=status%3Ddraft%26page%3D2"',
    );
    expect(html).toContain(
      'action="/manager/assets/props/asset-1/license?back=status%3Ddraft%26page%3D2"',
    );
    expect(html).toContain(
      'action="/manager/assets/props/asset-1/disable?back=status%3Ddraft%26page%3D2"',
    );
  });

  it("renders compact machine-readable timestamps in the facts and audit table", () => {
    const html = renderPropAssetDetail(
      detail({
        auditHistory: [
          {
            id: "audit-1",
            action: "metadata_updated",
            actor: "staff",
            field: "displayName",
            oldValue: "Old",
            newValue: "New",
            at: "2026-07-17T09:30:00.000Z",
          },
        ],
      }),
      {},
      { categories },
    );
    expect(html).toContain(
      `<time datetime="2026-07-18T12:00:00.000Z">${utcStamp("2026-07-18T12:00:00.000Z")}</time>`,
    );
    expect(html).toContain(
      `<time datetime="2026-07-18T11:00:00.000Z">${utcStamp("2026-07-18T11:00:00.000Z")}</time>`,
    );
    expect(html).toContain(
      `<time datetime="2026-07-17T09:30:00.000Z">${utcStamp("2026-07-17T09:30:00.000Z")}</time>`,
    );
    expect(html).not.toContain(">2026-07-18T12:00:00.000Z</time>");
  });

  it("asks for a listed category when a prop is still filed under an old one", () => {
    const html = renderPropAssetDetail(
      detail({ presentationCategory: "mt-legacy" }),
      {},
      { categories },
    );

    // The old category is named in a note, never offered as a choice.
    expect(html).not.toContain('value="mt-legacy"');
    expect(html).toContain("filed under an old category (Legacy)");
    // The select starts on an empty choice, so the browser asks for one...
    expect(html).toContain(
      '<select name="presentationCategory" required><option value="" selected>choose a category&hellip;</option><option value="mt-camp-fixture">Camp &amp; Fire</option>',
    );
    expect(html).not.toContain('<option value="mt-camp-fixture" selected');

    // ...and a save refused for want of one comes back the same way: it used to
    // come back with the first listed category chosen, ready to be saved by mistake.
    const refused = renderPropAssetDetail(
      detail({ presentationCategory: "mt-legacy" }),
      {},
      {
        categories,
        error: { title: "Invalid prop change", message: "Choose a category from the list." },
        submitted: {
          form: "metadata",
          displayName: "Renamed",
          presentationCategory: "",
          tags: "",
          tier: "gm",
        },
      },
    );
    expect(refused).toContain('<option value="" selected>choose a category&hellip;</option>');
    expect(refused).not.toContain('<option value="mt-camp-fixture" selected');
    expect(refused).toContain('value="Renamed"');
    expect(refused).toContain("Nothing was saved. What you typed is still in the form below.");
  });

  it("shares one license-surfacing partial between page and block", () => {
    const partial = renderLicenseSurfacing({
      actionPath: "/manager/assets/props/asset-1/license",
      hiddenVersion: '<input type="hidden" name="expectedVersion" value="row-v1">',
      electedLicense: "CC-BY-SA-3.0",
      shareAlike: true,
      additions: [],
      provenanceNote: "Compiler-owned election; exact shipped attribution remains authoritative.",
    });
    const detailHtml = renderPropAssetDetail(detail(), {}, { categories });
    expect(detailHtml).toContain(partial);

    const populated = renderLicenseSurfacing({
      actionPath: "/x/license",
      hiddenVersion: '<input type="hidden" name="expectedVersion" value="v9">',
      electedLicense: "CC0",
      shareAlike: false,
      additions: [
        { kind: "url", value: "https://opengameart.org/example" },
        { kind: "note", value: "<verbatim>" },
      ],
      submitted: { licenseKind: "author", value: "bluecarrot16" },
      provenanceNote: "Compiler-owned election; exact shipped attribution remains authoritative.",
    });
    expect(populated).toContain('<div class="panel panel-full"><h2>License surfacing</h2>');
    expect(populated).toContain('<span class="status status-source">CC0</span>');
    expect(populated).not.toContain("share-alike required");
    expect(populated).toContain(
      '<a href="https://opengameart.org/example" rel="noopener noreferrer">',
    );
    expect(populated).toContain("&lt;verbatim&gt;");
    expect(populated).toContain('<option value="author" selected>author</option>');
    expect(populated).toContain(">bluecarrot16</textarea>");
  });

  it("leads a changed prop's page with its approval and says what disabling keeps", () => {
    const html = renderPropAssetDetail(
      detail({
        healthStatus: "pending",
        healthReasons: ["compiler spine changed"],
        currentSourceSpineSha256: "b".repeat(64),
      }),
      { transition: "disable" },
    );

    expect(html).toContain("copies already on maps stay");
    expect(html).toContain("Builders cannot place this prop until its changed picture is approved");
    expect(html).toContain("/manager/assets/props/asset-1/review-spine");
    expect(html).toContain(">Approve the changed picture</button>");
    // The approval comes before the picture and the forms, where the list's link lands.
    expect(html.indexOf('id="review"')).toBeGreaterThan(-1);
    expect(html.indexOf('id="review"')).toBeLessThan(html.indexOf("<h2>Preview</h2>"));
    expect(html).not.toContain("/manager/assets/props/asset-1/enable");
  });

  it("shows only the fields a history entry changed", () => {
    const html = renderPropAssetDetail(
      detail({
        auditHistory: [
          {
            id: "audit-2",
            action: "metadata_update",
            actor: "Review Staff",
            fromState: { displayName: "Old <name>", tier: "public", tags: ["a"] },
            toState: { displayName: "New name", tier: "public", tags: ["a"] },
            reason: "Fixed the name",
            at: "2026-07-17T09:30:00.000Z",
          },
          {
            id: "audit-1",
            action: "manifest_baseline",
            toState: { displayName: "Old <name>", tier: "public" },
            at: "2026-07-16T09:30:00.000Z",
          },
        ],
      }),
      {},
      { categories },
    );
    // Reason comes before Change, and the unchanged fields are left out.
    expect(html).toContain(
      "<th>When (UTC)</th><th>Who</th><th>Action</th><th>Reason</th><th>Change</th>",
    );
    expect(html).toContain(
      "<td>Fixed the name</td><td><code>displayName</code>: Old &lt;name&gt; &rarr; New name</td>",
    );
    expect(html).not.toContain("<code>tier</code>");
    expect(html).toContain('<span class="dim">first recorded</span>');
  });

  it("renders an explicit placeholder instead of an empty image request for an orphan", () => {
    const orphan = summary({
      imagePath: "",
      imageUrl: "",
      healthStatus: "orphaned",
      healthReasons: ["missing from manifest"],
    });
    const listHtml = renderPropAssetList(listResult([orphan]), filter);
    const detailHtml = renderPropAssetDetail(
      detail({
        ...orphan,
        sourceName: "missing from compiler manifest",
        packName: "missing from compiler manifest",
        sourceTags: [],
        electedLicense: "source unavailable",
      }),
    );

    expect(listHtml).toContain("source image unavailable");
    expect(detailHtml).toContain("source image unavailable");
    expect(listHtml).not.toContain('src=""');
    expect(detailHtml).not.toContain('src=""');
    // The way into the prop survives a missing thumbnail.
    expect(listHtml).toContain(
      '<a class="prop-thumb prop-thumb-missing" href="/manager/assets/props/asset-1" tabindex="-1" aria-hidden="true">&mdash;</a>',
    );
  });

  it("never claims all sources are in sync when the served catalog is unverified", () => {
    const html = renderPropAssetList(
      listResult([summary()], {
        ...inSyncDrift(1),
        servedCatalog: {
          state: "malformed",
          expectedItemCount: 1,
          itemCount: null,
          differenceCount: 0,
          detail: "served catalog failed strict structural validation",
          drift: [],
        },
      }),
      filter,
    );

    expect(html).toContain("unverified (malformed)");
    expect(html).not.toContain(">in sync<");
  });
});
