import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  beginScreenshotSelection,
  nextScreenshotDimensions,
  resetScreenshotPreview,
  screenshotSelectionIsCurrent,
} from "../src/chat/rp-report.ts";
import {
  bugFingerprint,
  parsePlayerReportInput,
  reportSimilarity,
} from "../src/reports/player-service.ts";

const REPORT_PANEL_SOURCE = readFileSync(
  new URL("../src/chat/rp-report.ts", import.meta.url),
  "utf8",
);
const CONDUCT_PANEL_SOURCE = readFileSync(
  new URL("../src/chat/rp-conduct.ts", import.meta.url),
  "utf8",
);
const NEWS_PANEL_SOURCE = readFileSync(new URL("../src/chat/rp-news.ts", import.meta.url), "utf8");
const HOUSING_PANEL_SOURCE = readFileSync(
  new URL("../src/chat/rp-housing.ts", import.meta.url),
  "utf8",
);
const CHAT_ROUTE_SOURCE = readFileSync(new URL("../src/routes/chat.ts", import.meta.url), "utf8");

function sourceSection(source: string, start: string, end?: string): string {
  const startAt = source.indexOf(start);
  expect(startAt, `${start} source boundary`).toBeGreaterThanOrEqual(0);
  const endAt = end === undefined ? source.length : source.indexOf(end, startAt + start.length);
  expect(endAt, `${end ?? "EOF"} source boundary`).toBeGreaterThan(startAt);
  return source.slice(startAt, endAt);
}

describe("player report trust and deployment contract", () => {
  it("clears screenshot preview state without a pointer-only acknowledgement gate", () => {
    const preview = { hidden: false, width: 640, height: 480 };
    resetScreenshotPreview(preview);
    expect(preview).toEqual({ hidden: true, width: 0, height: 0 });

    const panelSource = readFileSync(new URL("../src/chat/rp-report.ts", import.meta.url), "utf8");
    expect(panelSource).toMatch(
      /getElementById\("rp-report-form"\).*\.reset\(\);\s+clearScreenshotSelection\(\);/u,
    );
    expect(panelSource).toMatch(/if \(!bug\) \{[\s\S]*?clearScreenshotSelection\(\);/u);
    expect(panelSource).not.toContain("rp-report-shot-confirm");
  });

  it("accepts common image selections but normalizes every upload to bounded PNG", () => {
    const panelSource = readFileSync(new URL("../src/chat/rp-report.ts", import.meta.url), "utf8");
    const routeSource = readFileSync(new URL("../src/routes/reports.ts", import.meta.url), "utf8");
    expect(panelSource).toContain('new Set(["image/png", "image/jpeg", "image/webp"])');
    expect(panelSource).toContain("image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp");
    expect(panelSource).toMatch(/canvas\.toBlob\(resolve, "image\/png"\)/u);
    expect(panelSource).toMatch(/"content-type": "image\/png"/u);
    expect(routeSource).toMatch(/app\.addContentTypeParser\(\s*"image\/png"/u);
    expect(routeSource).not.toMatch(/app\.addContentTypeParser\(\s*"image\/(?:jpeg|webp)"/u);

    expect(nextScreenshotDimensions(4096, 2048, 32 * 1024 * 1024)).toEqual({
      width: 1843,
      height: 921,
    });
    expect(nextScreenshotDimensions(480, 320, 9 * 1024 * 1024)).toBeNull();
    expect(panelSource).toMatch(
      /context\.drawImage\(normalized, 0, 0, next\.width, next\.height\)/u,
    );
    expect(panelSource).toMatch(
      /if \(type === "bug" && screenshotReady && data\.captureId\) \{\s+try \{[\s\S]*?screenshotUploaded = false;[\s\S]*?getElementById\("rp-report-form"\)/u,
    );
  });

  it("uses labeled segmented controls, live feedback, and complete tab semantics", () => {
    const panelSource = readFileSync(new URL("../src/chat/rp-report.ts", import.meta.url), "utf8");
    expect(panelSource).toContain('input.name = "rp-report-type"');
    expect(panelSource).toContain('input.defaultChecked = value === "bug"');
    expect(panelSource).toContain("labelNode.htmlFor = input.id");
    // The live region is passive by default (polite status) and only escalates to
    // an assertive alert for errors, so routine "Sending…"/success updates do not
    // interrupt a screen-reader user mid-utterance.
    expect(panelSource).toContain('status.setAttribute("role", "status")');
    expect(panelSource).toContain('status.setAttribute("aria-live", "polite")');
    expect(panelSource).toContain(
      'node.setAttribute("role", tone === "error" ? "alert" : "status")',
    );
    expect(panelSource).toContain(
      'node.setAttribute("aria-live", tone === "error" ? "assertive" : "polite")',
    );
    expect(panelSource).toContain("font-size:.75rem");
    expect(panelSource).toContain('tab.setAttribute("aria-controls"');
    expect(panelSource).toContain('tab.setAttribute("role", "tab")');
    expect(panelSource).toContain('panel?.setAttribute("role", "tabpanel")');
    expect(panelSource).toContain('event.key === "ArrowRight"');
    expect(panelSource).toContain(":focus-visible");
    expect(panelSource).toContain("loadMyReports()");
  });

  it("invalidates an older screenshot decode when the selection changes", async () => {
    const older = beginScreenshotSelection();
    let release!: () => void;
    const decoded = new Promise<void>((resolve) => {
      release = resolve;
    });
    const staleContinuation = (async () => {
      await decoded;
      return screenshotSelectionIsCurrent(older);
    })();

    const newer = beginScreenshotSelection();
    release();
    await expect(staleContinuation).resolves.toBe(false);
    expect(screenshotSelectionIsCurrent(newer)).toBe(true);

    const panelSource = readFileSync(new URL("../src/chat/rp-report.ts", import.meta.url), "utf8");
    expect(panelSource).toMatch(
      /await new Promise<void>[\s\S]*?if \(!screenshotSelectionIsCurrent\(selection\) \|\| reportType\(\) !== "bug"\) return;/u,
    );
  });

  it("accepts only namespaced, finite SDK coordinates and ignores context lookalikes", () => {
    const parsed = parsePlayerReportInput({
      type: "bug",
      title: "A valid report title",
      body: "A sufficiently detailed description of the broken behavior.",
      category: "movement",
      reporterAuthentikSub: "forged",
      persona: "forged",
      roomId: "forged",
      buildId: "forged",
      userAgent: "forged",
      coords: { x: 99, y: 99 },
      context: { coords: { x: 88, y: 88 }, roomId: "forged", buildId: "forged" },
      capture: { coords: { x: 1.23456, y: -2.34567 }, roomId: "ignored", buildId: "ignored" },
    });
    expect(parsed).toEqual({
      ok: true,
      value: {
        type: "bug",
        title: "A valid report title",
        body: "A sufficiently detailed description of the broken behavior.",
        category: "movement",
        confirmedDistinct: false,
        assetRoute: null,
        placementUse: null,
        referenceImageRef: null,
        licenseNote: null,
        diagnostics: null,
        clientCoords: { x: 1.235, y: -2.346 },
      },
    });

    const invalid = parsePlayerReportInput({
      type: "bug",
      title: "A valid report title",
      body: "A sufficiently detailed description of the broken behavior.",
      category: "movement",
      capture: { coords: { x: Number.POSITIVE_INFINITY, y: 2 } },
    });
    expect(invalid.ok && invalid.value.clientCoords).toBeNull();
  });

  it("uses a stable exact-content fingerprint within signed room/build context", () => {
    const report = {
      type: "bug" as const,
      title: "Door transition traps the player",
      body: "Walking through the north door leaves the player on a black screen.",
      category: "movement",
    };
    expect(bugFingerprint(report, { roomId: null, buildId: null })).toBeNull();
    const context = { roomId: "maps/demo/mainstreet.wam", buildId: "served-build-1" };
    const first = bugFingerprint(report, context);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(
      bugFingerprint({ ...report, title: "  DOOR transition traps the player!! " }, context),
    ).toBe(first);
    expect(
      bugFingerprint({ ...report, body: `${report.body} It recovers after refresh.` }, context),
    ).not.toBe(first);
  });

  it("accepts a three-character bug title and defaults its optional category", () => {
    expect(
      parsePlayerReportInput({
        type: "bug",
        title: "Lag",
        body: "The room freezes for several seconds when I enter.",
        category: "",
      }),
    ).toMatchObject({ ok: true, value: { title: "Lag", category: "general" } });
    expect(
      parsePlayerReportInput({
        type: "bug",
        title: "No",
        body: "The room freezes for several seconds when I enter.",
      }),
    ).toEqual({ ok: false, error: "title must be 3 to 120 characters" });
  });

  it("ignores and clears hidden asset-only fields after a type switch", () => {
    expect(
      parsePlayerReportInput({
        type: "bug",
        title: "Lag",
        body: "The room freezes for several seconds when I enter.",
        referenceImageRef: "file:///hidden-stale-value",
        assetKind: "unsure",
        placement: { stale: true },
        licenseNote: { stale: true },
      }),
    ).toMatchObject({
      ok: true,
      value: {
        referenceImageRef: null,
        licenseNote: null,
        assetRoute: null,
        placementUse: null,
      },
    });
    const panelSource = readFileSync(new URL("../src/chat/rp-report.ts", import.meta.url), "utf8");
    expect(panelSource).toMatch(
      /\.\.\.\(type === "asset" \? \{ referenceImageRef, assetKind, placement \} : \{\}\)/u,
    );
    expect(panelSource).toContain('category: type === "asset" ? "" : category');
    expect(panelSource).toContain('toggleAttribute("hidden", asset)');
    expect(panelSource).not.toContain('id = "rp-report-license"');
    expect(panelSource).toMatch(/if \(!asset\) \{[\s\S]*?reference\.value = ""/u);
  });

  it("scores a same-story request above an unrelated one without auto-merging", () => {
    const query = "Please let us sort the player request board by votes";
    const matching = reportSimilarity(
      query,
      "Sort the player request board",
      "Players need vote-count and recent sorting.",
    );
    const unrelated = reportSimilarity(
      query,
      "Add a rusted water pump",
      "The settlement needs another world prop.",
    );
    expect(matching).toBeGreaterThan(0.38);
    expect(unrelated).toBeLessThan(matching);
  });

  it("accepts plain-language unsure assets as explicitly manual classification", () => {
    const base = {
      type: "asset",
      title: "Add a rusted water pump",
      body: "The settlement needs a recognizable communal water source.",
      placement: "Beside the repair yard.",
      category: "caller-controlled category",
      licenseNote: "caller-controlled source claim",
    };
    expect(parsePlayerReportInput(base)).toMatchObject({ ok: false });
    expect(parsePlayerReportInput({ ...base, assetKind: "prop" })).toMatchObject({
      ok: true,
      value: {
        category: "prop / general",
        assetRoute: "world_prop",
        licenseNote: null,
      },
    });
    expect(parsePlayerReportInput({ ...base, assetKind: "unsure" })).toMatchObject({
      ok: true,
      value: {
        category: "unsure / general",
        assetRoute: null,
        licenseNote: null,
      },
    });
  });
});

describe("Report-tab intent split contract", () => {
  it("opens on the exact two-intent chooser and keeps the three feedback types unchanged", () => {
    const chooser = sourceSection(
      REPORT_PANEL_SOURCE,
      "function showIntentChooser",
      "type PanelView",
    );
    const cards = [
      ...chooser.matchAll(/intentCard\(\s*"(feedback|conduct)",\s*"([^"]+)",\s*"([^"]+)"/gu),
    ].map((match) => match.slice(1));
    expect(cards).toEqual([
      [
        "feedback",
        "Something's broken, or I have an idea",
        "Bugs, feature ideas, art requests. May become a public issue others can vote on.",
      ],
      [
        "conduct",
        "Report a player",
        "Harassment, impersonation, cheating. Private: only staff see it.",
      ],
    ]);
    expect([...chooser.matchAll(/intentCard\(/gu)]).toHaveLength(2);
    expect(chooser).not.toContain("rp-report-form");

    const feedback = sourceSection(
      REPORT_PANEL_SOURCE,
      "function buildFeedbackView",
      "function setIntentSelection",
    );
    const feedbackTypeChoices = sourceSection(
      feedback,
      "for (const [value, label] of [",
      "] as const)",
    );
    const types = [...feedbackTypeChoices.matchAll(/\["([^"]+)", "([^"]+)"\]/gu)].map((match) =>
      match.slice(1),
    );
    expect(types).toEqual([
      ["bug", "Bug"],
      ["feature", "Feature idea"],
      ["asset", "Art or object"],
    ]);
    expect(feedback).toContain('input.name = "rp-report-type"');
    expect(feedback).not.toContain('["conduct"');
  });

  it("physically replaces the shared mount and does not eagerly load feedback data", () => {
    const activateFeedback = sourceSection(
      REPORT_PANEL_SOURCE,
      "function activateFeedback",
      "function intentCard",
    );
    const intentCard = sourceSection(
      REPORT_PANEL_SOURCE,
      "function intentCard",
      "function showIntentChooser",
    );
    const chooser = sourceSection(
      REPORT_PANEL_SOURCE,
      "function showIntentChooser",
      "type PanelView",
    );
    const activateReport = sourceSection(
      REPORT_PANEL_SOURCE,
      "async function activateReport",
      "function wireTabs",
    );
    const mountConduct = sourceSection(CONDUCT_PANEL_SOURCE, "export function mountConductView");

    expect(activateFeedback).toContain("target.replaceChildren(buildFeedbackView())");
    expect(intentCard).toMatch(
      /if \(intent === "feedback"\) activateFeedback\(target\);[\s\S]*?mountConductView\(target\);/u,
    );
    expect(mountConduct).toContain("target.replaceChildren(buildSurface())");
    expect(activateFeedback).not.toContain("target.append(buildFeedbackView())");
    expect(mountConduct).not.toContain("target.append(buildSurface())");
    expect(activateReport).toMatch(
      /^async function activateReport\(\): Promise<void> \{\s+showIntentChooser\(\);/u,
    );

    const feedbackLoaders = [
      "loadMyReports()",
      "loadPublicReports()",
      "loadNotifications()",
      "loadRoadmap()",
      "loadDispatches()",
      "recordPresence()",
    ];
    for (const loader of feedbackLoaders) {
      expect(activateFeedback, loader).toContain(loader);
      expect(chooser, loader).not.toContain(loader);
      expect(activateReport, loader).not.toContain(loader);
    }
  });

  it("resets to the chooser on every Report-tab entry and evicts the prior intent", () => {
    const chooser = sourceSection(
      REPORT_PANEL_SOURCE,
      "function showIntentChooser",
      "type PanelView",
    );
    const activateReport = sourceSection(
      REPORT_PANEL_SOURCE,
      "async function activateReport",
      "function wireTabs",
    );
    const activateFeedback = sourceSection(
      REPORT_PANEL_SOURCE,
      "function activateFeedback",
      "function intentCard",
    );
    const mountConduct = sourceSection(CONDUCT_PANEL_SOURCE, "export function mountConductView");

    expect(activateReport.match(/showIntentChooser\(\)/gu)).toHaveLength(1);
    expect(chooser).toContain("root.replaceChildren(chooser, mount)");
    expect(chooser).not.toContain("root.childElementCount");
    expect(activateFeedback).toContain("target.replaceChildren(buildFeedbackView())");
    expect(mountConduct).toContain("target.replaceChildren(buildSurface())");
  });

  it("keeps conduct inside the five-tab model and preserves complete tab semantics", () => {
    expect(REPORT_PANEL_SOURCE).toContain(
      'type PanelView = "chat" | "travel" | "housing" | "report" | "news";',
    );
    const install = sourceSection(
      REPORT_PANEL_SOURCE,
      "function installReportSurface",
      "async function activateReport",
    );
    expect(install).toContain('tab.dataset.view = "report"');
    expect(install).not.toContain('tab.dataset.view = "conduct"');
    expect(CONDUCT_PANEL_SOURCE).not.toContain('data-view="conduct"');
    expect(
      [...CHAT_ROUTE_SOURCE.matchAll(/<button class="rp-tab" data-view="([^"]+)"/gu)].map(
        (match) => match[1],
      ),
    ).toEqual(["chat", "travel", "inbox"]);
    expect(
      [REPORT_PANEL_SOURCE, NEWS_PANEL_SOURCE, HOUSING_PANEL_SOURCE, CONDUCT_PANEL_SOURCE].flatMap(
        (source) =>
          [...source.matchAll(/tab\.dataset\.view = "([^"]+)"/gu)].map((match) => match[1]),
      ),
    ).toEqual(["report", "news", "housing"]);

    const semantics = sourceSection(
      REPORT_PANEL_SOURCE,
      "function configureTabSemantics",
      "function installReportSurface",
    );
    expect(semantics).toContain(
      'const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>(".rp-tab"));',
    );
    expect(semantics).toContain('tab.setAttribute("role", "tab")');
    expect(semantics).toContain('tab.setAttribute("aria-controls", `rp-${view}-view`)');
    expect(semantics).toContain('panel?.setAttribute("role", "tabpanel")');
    expect(semantics).toContain('panel?.setAttribute("aria-labelledby", tab.id)');
    expect(semantics).toContain('event.key === "ArrowRight"');
    expect(semantics).toContain('event.key === "ArrowLeft"');
    expect(semantics).toContain('event.key === "Home"');
    expect(semantics).toContain('event.key === "End"');
  });
});
