/**
 * Release-notes unit surface: version ordering, staff input validation, the
 * public /version.json read, and the panel/manager contracts that are not
 * observable through a single HTTP call.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createLiveReleaseVersionResolver,
  parseLiveReleaseVersion,
} from "../src/live-release-version.ts";
import {
  orderNotesByVersion,
  parseReleaseNoteInput,
  releaseVersionSortKey,
  ReleaseNoteInputError,
  shownVersion,
} from "../src/release-notes.ts";
import {
  createNewsRequestTracker,
  formatPublishedAt,
  invalidateNewsLoadOnLeave,
  isNewsUnread,
  newestPublishedVersion,
  shownVersion as shownVersionInNews,
} from "../src/chat/rp-news.ts";
import { CHAT_MODULES } from "../src/routes/chat.ts";
import { renderReleasesPage } from "../src/routes/manager/releases-page.ts";

const chatSource = readFileSync(new URL("../src/routes/chat.ts", import.meta.url), "utf8");
const newsSource = readFileSync(new URL("../src/chat/rp-news.ts", import.meta.url), "utf8");

function projection(releaseVersion: string, buildId: string) {
  return {
    schemaVersion: "world-release-public-version@1",
    releaseVersion,
    gitSha: "a".repeat(40),
    buildId,
  };
}

describe("the version people see", () => {
  it("leaves out a last .0, and nothing else", () => {
    for (const show of [shownVersion, shownVersionInNews]) {
      expect(["0.10.0", "0.10.1", "1.0.0", "0.9.10", "odd"].map(show)).toEqual([
        "0.10",
        "0.10.1",
        "1.0",
        "0.9.10",
        "odd",
      ]);
    }
  });

  it("does the same on the News Board", () => {
    const board = readFileSync(new URL("../src/routes/kiosk.ts", import.meta.url), "utf8");
    expect(board).toContain(String.raw`version.replace(/^(\\d+\\.\\d+)\\.0$/, "$1")`);
  });
});

describe("release-note ordering", () => {
  it("orders by version, not by publish date", () => {
    // A note published late for an older version must still sort below the
    // newer one: the player-visible "live" label is semver-max, so a
    // date-ordered feed would disagree with it after any out-of-order publish.
    const ordered = orderNotesByVersion([
      { releaseVersion: "0.1.2", publishedAt: "2026-08-05" },
      { releaseVersion: "0.2.0", publishedAt: "2026-07-01" },
      { releaseVersion: "0.1.10", publishedAt: "2026-08-06" },
    ]);
    expect(ordered.map((note) => note.releaseVersion)).toEqual(["0.2.0", "0.1.10", "0.1.2"]);
  });

  it("compares numerically, so 0.1.10 outranks 0.1.9", () => {
    expect(releaseVersionSortKey("0.1.10")).toEqual([0, 1, 10]);
    expect(
      orderNotesByVersion([{ releaseVersion: "0.1.9" }, { releaseVersion: "0.1.10" }]),
    ).toEqual([{ releaseVersion: "0.1.10" }, { releaseVersion: "0.1.9" }]);
  });

  it("sorts unparseable versions last without throwing", () => {
    expect(releaseVersionSortKey("main")).toEqual([-1, -1, -1]);
    const ordered = orderNotesByVersion([
      { releaseVersion: "nightly" },
      { releaseVersion: "0.0.1" },
    ]);
    expect(ordered.map((note) => note.releaseVersion)).toEqual(["0.0.1", "nightly"]);
  });

  it("does not mutate the input array", () => {
    const input = [{ releaseVersion: "0.1.1" }, { releaseVersion: "0.2.0" }];
    orderNotesByVersion(input);
    expect(input.map((note) => note.releaseVersion)).toEqual(["0.1.1", "0.2.0"]);
  });
});

describe("staff release-note input", () => {
  const valid = {
    releaseVersion: " 0.1.2 ",
    title: "  Travel remembers where you were  ",
    body: "  The Travel tab reopens on your last settlement.  ",
    published: true,
    authoredByPlayerId: "player-1",
  };

  it("trims and accepts a well-formed note", () => {
    expect(parseReleaseNoteInput(valid)).toEqual({
      releaseVersion: "0.1.2",
      title: "Travel remembers where you were",
      body: "The Travel tab reopens on your last settlement.",
      published: true,
      authoredByPlayerId: "player-1",
    });
  });

  it("rejects a version that is not exactly x.y.z", () => {
    for (const releaseVersion of ["0.1", "0.1.2.3", "v0.1.2", "0.1.2-rc1", ""]) {
      expect(() => parseReleaseNoteInput({ ...valid, releaseVersion })).toThrow(
        ReleaseNoteInputError,
      );
    }
  });

  it("rejects empty and over-long title or body", () => {
    expect(() => parseReleaseNoteInput({ ...valid, title: "   " })).toThrow(ReleaseNoteInputError);
    expect(() => parseReleaseNoteInput({ ...valid, title: "x".repeat(121) })).toThrow(
      ReleaseNoteInputError,
    );
    expect(() => parseReleaseNoteInput({ ...valid, body: "" })).toThrow(ReleaseNoteInputError);
    expect(() => parseReleaseNoteInput({ ...valid, body: "x".repeat(4_001) })).toThrow(
      ReleaseNoteInputError,
    );
  });

  it("treats anything other than boolean true as not published", () => {
    // The form sends a string; only the route's own checkbox decoding may
    // decide "published". A truthy "0" must never publish by accident.
    expect(parseReleaseNoteInput({ ...valid, published: "0" }).published).toBe(false);
    expect(parseReleaseNoteInput({ ...valid, published: undefined }).published).toBe(false);
  });
});

describe("live release version", () => {
  it("accepts only a complete, well-formed projection", () => {
    expect(parseLiveReleaseVersion({ releaseVersion: "0.1.2", buildId: "abc123" })).toEqual({
      releaseVersion: "0.1.2",
      buildId: "abc123",
    });
    expect(parseLiveReleaseVersion({ releaseVersion: "0.1.2" })).toBeNull();
    expect(parseLiveReleaseVersion({ releaseVersion: "0.1", buildId: "abc" })).toBeNull();
    expect(parseLiveReleaseVersion({ releaseVersion: "0.1.2", buildId: "a/../b" })).toBeNull();
    expect(parseLiveReleaseVersion(null)).toBeNull();
    expect(parseLiveReleaseVersion([{ releaseVersion: "0.1.2", buildId: "abc" }])).toBeNull();
  });

  it("reads the deploy-written projection file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mt-version-"));
    try {
      writeFileSync(join(dir, "version.json"), JSON.stringify(projection("0.1.2", "abc123")));
      const resolve = createLiveReleaseVersionResolver({
        versionFilePath: join(dir, "version.json"),
      });
      expect(await resolve()).toEqual({ releaseVersion: "0.1.2", buildId: "abc123" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports unknown rather than guessing when the projection is unavailable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mt-version-"));
    try {
      const path = join(dir, "version.json");
      // Missing file, malformed JSON, a subset without the projection schema,
      // and an over-large file must all degrade to "unknown", never to a guess.
      const cases: (string | null)[] = [
        null,
        "{not json",
        JSON.stringify({ releaseVersion: "0.1.2", buildId: "abc123" }),
        JSON.stringify({ ...projection("0.1.2", "abc123"), pad: "x".repeat(9_000) }),
      ];
      for (const contents of cases) {
        rmSync(path, { force: true });
        if (contents !== null) writeFileSync(path, contents);
        const resolve = createLiveReleaseVersionResolver({ versionFilePath: path });
        expect(await resolve()).toBeNull();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("caches within the TTL and observes a new deploy after it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mt-version-"));
    try {
      const path = join(dir, "version.json");
      let now = 1_000;
      writeFileSync(path, JSON.stringify(projection("0.1.2", "one")));
      const resolve = createLiveReleaseVersionResolver({
        versionFilePath: path,
        ttlMs: 60_000,
        now: () => now,
      });
      expect(await resolve()).toEqual({ releaseVersion: "0.1.2", buildId: "one" });
      writeFileSync(path, JSON.stringify(projection("0.1.3", "two")));
      expect(await resolve()).toEqual({ releaseVersion: "0.1.2", buildId: "one" });
      now += 60_001;
      expect(await resolve()).toEqual({ releaseVersion: "0.1.3", buildId: "two" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("answers concurrent reads consistently", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mt-version-"));
    try {
      const path = join(dir, "version.json");
      writeFileSync(path, JSON.stringify(projection("0.1.2", "b")));
      const resolve = createLiveReleaseVersionResolver({ versionFilePath: path, ttlMs: 0 });
      const [first, second] = await Promise.all([resolve(), resolve()]);
      expect(first).toEqual(second);
      expect(first).toEqual({ releaseVersion: "0.1.2", buildId: "b" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("news panel contract", () => {
  it("loads rp-news before rp-report so the new tab gets tab semantics", () => {
    // rp-report's configureTabSemantics() snapshots the tab list ONCE. A tab
    // installed after it runs gets no role, aria-controls, or arrow-key
    // navigation, so this ordering is load-bearing, not cosmetic.
    const news = chatSource.indexOf('src="/chat/mod/rp-news.js"');
    const report = chatSource.indexOf('src="/chat/mod/rp-report.js"');
    expect(news).toBeGreaterThan(-1);
    expect(report).toBeGreaterThan(news);
  });

  it("serves rp-news from the module allow-list", () => {
    expect(CHAT_MODULES.has("rp-news")).toBe(true);
  });

  it("routes tab clicks by their actual view instead of collapsing to chat", () => {
    // Collapsing an unknown view to "chat" would mark Chat selected whenever a
    // later-added tab is opened.
    const reportSource = readFileSync(new URL("../src/chat/rp-report.ts", import.meta.url), "utf8");
    expect(reportSource).toContain('syncTabState((button.dataset.view ?? "chat") as PanelView)');
    expect(reportSource).toContain(
      'type PanelView = "chat" | "travel" | "housing" | "report" | "news"',
    );
  });

  it("imports nothing at all, so it needs no specifier rewriting", () => {
    // Narrow on purpose: this only says rp-news is import-free. The general
    // rule — that a served module may not reach outside the flat /chat/mod
    // namespace — is enforced by execution in chat-public-routes-contract, and
    // by toBrowserEsm() at serve time. A `../` import passed the earlier
    // `"\.\/"`-only version of this check while still breaking in the browser.
    expect(newsSource).not.toMatch(/^\s*import\s/mu);
  });

  it("builds every node with textContent and never innerHTML", () => {
    expect(newsSource).not.toContain("innerHTML");
    expect(newsSource).toContain("node.textContent = text");
  });

  it("authenticates with the room token and stops asserting a version it cannot read", () => {
    expect(newsSource).toContain('"X-Room-Token": roomToken');
    expect(newsSource).toContain("const current = live !== null && note.releaseVersion === live");
  });

  it("renders no date rather than an invalid one", () => {
    // A wrong date beside a version reads as a claim about when players got it.
    expect(formatPublishedAt(null)).toBe("");
    expect(formatPublishedAt("not-a-date")).toBe("");
    expect(formatPublishedAt("2026-08-04T18:00:00Z")).not.toBe("");
  });

  it("marks only a newer published release as unread", () => {
    const notes = [
      {
        releaseVersion: "0.1.3",
        title: "Current",
        body: "Current body",
        publishedAt: "2026-08-05T18:00:00Z",
      },
      {
        releaseVersion: "0.1.2",
        title: "Earlier",
        body: "Earlier body",
        publishedAt: "2026-08-04T18:00:00Z",
      },
    ];
    expect(newestPublishedVersion(notes)).toBe("0.1.3");
    expect(isNewsUnread("0.1.3", null)).toBe(true);
    expect(isNewsUnread("0.1.3", "0.1.2")).toBe(true);
    expect(isNewsUnread("0.1.3", "0.1.3")).toBe(false);
    expect(isNewsUnread(null, "0.1.2")).toBe(false);
  });

  it("ignores draft-shaped notes when choosing the unread marker", () => {
    expect(
      newestPublishedVersion([
        { releaseVersion: "0.1.3", title: "Draft", body: "Draft body", publishedAt: null },
        {
          releaseVersion: "0.1.2",
          title: "Published",
          body: "Published body",
          publishedAt: "2026-08-04T18:00:00Z",
        },
      ]),
    ).toBe("0.1.2");
  });

  it("checks unread state on install and clears it when News opens", () => {
    expect(newsSource).toContain("void refreshUnreadState()");
    expect(newsSource).toContain("setUnreadState(false)");
    expect(newsSource).toContain("rememberSeenVersion(newest)");
  });

  it("discards startup and activation work after a newer lifecycle transition", () => {
    const requests = createNewsRequestTracker();
    const startup = requests.begin();

    invalidateNewsLoadOnLeave(false, requests);
    expect(requests.isCurrent(startup)).toBe(true);

    const firstOpen = requests.begin();

    expect(requests.isCurrent(startup)).toBe(false);
    expect(requests.isCurrent(firstOpen)).toBe(true);

    invalidateNewsLoadOnLeave(true, requests);
    expect(requests.isCurrent(firstOpen)).toBe(false);

    const secondOpen = requests.begin();
    const newestOpen = requests.begin();
    expect(requests.isCurrent(secondOpen)).toBe(false);
    expect(requests.isCurrent(newestOpen)).toBe(true);
  });

  it("guards rendering and last-seen writes with the active request", () => {
    expect(newsSource).toContain("if (!newsRequests.isCurrent(request)) return null");
    expect(newsSource).toContain("const feed = await loadNews(request)");
    expect(newsSource).toContain("invalidateNewsLoadOnLeave(newsIsOpen, newsRequests)");
  });
});

describe("manager releases page", () => {
  const note = {
    id: "n1",
    releaseVersion: "0.1.2",
    title: "Travel remembers where you were",
    body: "The Travel tab reopens on your last settlement.",
    publishedAt: new Date("2026-08-04T18:00:00Z"),
    authoredByPlayerId: "p1",
    lastEditedByPlayerId: null,
    createdAt: new Date("2026-08-04T17:00:00Z"),
    updatedAt: new Date("2026-08-04T18:00:00Z"),
  };

  it("pre-fills a new note with the live version", () => {
    const html = renderReleasesPage([], {
      live: { releaseVersion: "0.1.3", buildId: "abc123" },
    });
    expect(html).toContain('name="releaseVersion" value="0.1.3"');
    expect(html).toContain("Write release notes");
  });

  it("says the live version is unknown instead of leaving it blank", () => {
    const html = renderReleasesPage([], { live: null });
    expect(html).toContain("could not be read from the release service");
    expect(html).toContain('name="releaseVersion" value=""');
  });

  it("keeps the submitted draft when a save is rejected", () => {
    const html = renderReleasesPage([note], {
      live: null,
      error: "Version must be exactly x.y.z, for example 0.1.2.",
      draft: { releaseVersion: "0.1", title: "Kept", body: "Also kept", published: true },
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain('name="releaseVersion" value="0.1"');
    expect(html).toContain('name="title" value="Kept"');
    expect(html).toContain(">Also kept</textarea>");
    // Nothing is out under that version, so both ways to save it are offered again.
    expect(html).toContain('name="published" value="0">Save as a draft</button>');
    expect(html).toContain('name="published" value="1">Publish to players</button>');
  });

  it("offers a note that is out to be changed or taken back", () => {
    const draft = { releaseVersion: note.releaseVersion, title: "T", body: "B", published: true };
    const html = renderReleasesPage([note], { live: null, draft });
    expect(html).toContain('name="published" value="1">Save changes</button>');
    expect(html).toContain('name="published" value="0">Take back to a draft</button>');
    expect(html).not.toContain("Publish to players");
  });

  it("escapes staff-authored text", () => {
    const html = renderReleasesPage([{ ...note, title: '<img src=x onerror="alert(1)">' }], {
      live: null,
    });
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
  });

  it("distinguishes published notes from drafts", () => {
    const html = renderReleasesPage(
      [note, { ...note, releaseVersion: "0.1.3", publishedAt: null }],
      {
        live: null,
      },
    );
    expect(html).toContain('<span class="status status-active">published</span>');
    expect(html).toContain('<span class="status status-dead">draft</span>');
  });

  it("offers no delete — unpublishing is the retraction", () => {
    const html = renderReleasesPage([note], { live: null });
    expect(html.toLowerCase()).not.toContain(">delete<");
  });
});
