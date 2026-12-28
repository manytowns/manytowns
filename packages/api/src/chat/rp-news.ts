/**
 * Release news browser module for the chat co-website.
 *
 * This module owns the News tab only. It answers the one question the release
 * pipeline could not previously answer for a player — "what changed, and am I
 * playing it?" — by rendering staff-authored notes against the live version.
 *
 * It deliberately duplicates the small helpers it shares with rp-report rather
 * than importing them: /chat/mod/:name.js transpiles each module in isolation
 * (isolatedModules), so a cross-module import would be served as an unresolved
 * bare specifier. Bodies are staff-authored plain text and are always written
 * with textContent.
 */

type WaLike = any; // eslint-disable-line @typescript-eslint/no-explicit-any
declare global {
  interface Window {
    WA?: WaLike;
    __rpStub?: WaLike;
  }
}

export interface ReleaseNoteView {
  releaseVersion: string;
  title: string;
  body: string;
  publishedAt: string | null;
}

export interface NewsFeed {
  notes: ReleaseNoteView[];
  notesAvailable: boolean;
  live: { releaseVersion: string; buildId?: string } | null;
  staffView: boolean;
}

const NEWS_STYLE = `
#rp-news-view{flex:1;overflow-y:auto;min-height:0;padding:.5rem .6rem;display:flex;flex-direction:column;gap:.55rem}
.rp-news-live{border:1px solid var(--do-line);border-left:2px solid var(--do-amber);border-radius:5px;background:var(--do-panel);padding:.45rem .55rem}
.rp-news-live-label{color:var(--do-dim);font-size:9px;text-transform:uppercase;letter-spacing:.1em}
.rp-news-live-version{color:var(--do-amber);font-weight:700;font-size:15px}
.rp-news-live-build{color:var(--do-dim);font-size:10px;overflow-wrap:anywhere}
.rp-news-entry{border:1px solid var(--do-line);border-radius:5px;background:var(--do-panel);padding:.55rem}
.rp-news-entry.rp-news-current{border-color:var(--do-line-2);background:var(--do-panel-2)}
.rp-news-head{display:flex;align-items:baseline;gap:.4rem;flex-wrap:wrap}
.rp-news-version{color:var(--do-amber);font-weight:700}
.rp-news-date{color:var(--do-dim);font-size:9px;text-transform:uppercase;letter-spacing:.06em}
.rp-news-badge{font-size:8px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--do-on-amber);background:var(--do-amber);border-radius:3px;padding:0 .3rem}
.rp-news-title{color:var(--do-ink);font-weight:700;margin-top:.2rem;overflow-wrap:anywhere}
.rp-news-body{color:var(--do-ink);margin-top:.25rem;white-space:pre-wrap;overflow-wrap:anywhere}
.rp-news-empty{color:var(--do-dim);font-size:10px;font-style:italic}
.rp-news-unread-dot{display:inline-block;width:6px;height:6px;margin-left:.3rem;border-radius:50%;
background:var(--do-amber);vertical-align:middle}
`;

export const NEWS_LAST_SEEN_KEY = "manytowns.rp.news.lastSeenVersion";

const wa = (): WaLike | undefined =>
  typeof window === "undefined" ? undefined : (window.WA ?? window.__rpStub);
let roomToken: string | undefined;

const ready: Promise<void> = (async () => {
  const api = wa();
  if (!api?.onInit) return;
  try {
    await api.onInit();
    roomToken = api.player?.userRoomToken;
  } catch {
    roomToken = undefined;
  }
})();

function headers(): Record<string, string> {
  return roomToken ? { "X-Room-Token": roomToken } : {};
}

/** 0.10 for 0.10.0; 0.10.1 stays as it is. */
export const shownVersion = (version: string): string =>
  version.trim().replace(/^(\d+\.\d+)\.0$/u, "$1");

export function newestPublishedVersion(notes: ReleaseNoteView[]): string | null {
  return notes.find((note) => note.publishedAt !== null)?.releaseVersion ?? null;
}

export function isNewsUnread(
  newestVersion: string | null,
  lastSeenVersion: string | null,
): boolean {
  return newestVersion !== null && newestVersion !== lastSeenVersion;
}

export interface NewsRequestTracker {
  begin(): number;
  invalidate(): void;
  isCurrent(request: number): boolean;
}

/**
 * Give each asynchronous News refresh a monotonic identity. Opening or leaving
 * the tab invalidates older work so a slow startup request cannot restore the
 * unread dot, render stale notes, or overwrite a newer last-seen version.
 */
export function createNewsRequestTracker(): NewsRequestTracker {
  let generation = 0;
  return {
    begin() {
      generation += 1;
      return generation;
    },
    invalidate() {
      generation += 1;
    },
    isCurrent(request) {
      return request === generation;
    },
  };
}

/** Leaving News cancels its load; unrelated tab clicks must not cancel startup unread work. */
export function invalidateNewsLoadOnLeave(
  newsWasOpen: boolean,
  requests: NewsRequestTracker,
): void {
  if (newsWasOpen) requests.invalidate();
}

function lastSeenVersion(): string | null {
  try {
    return window.localStorage.getItem(NEWS_LAST_SEEN_KEY);
  } catch {
    return null;
  }
}

function rememberSeenVersion(version: string): void {
  try {
    window.localStorage.setItem(NEWS_LAST_SEEN_KEY, version);
  } catch {
    // Private browsing and storage policy may disable localStorage. The tab
    // remains usable; only its device-local unread memory is unavailable.
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Render a publish timestamp as a plain date, or nothing at all.
 *
 * An unparseable date renders as absent rather than "Invalid Date": a wrong
 * date next to a version number reads as a claim about when players got it.
 */
export function formatPublishedAt(value: string | null): string {
  if (!value) return "";
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return "";
  return at.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function renderLive(feed: NewsFeed): HTMLElement | null {
  if (!feed.live) return null;
  const box = el("div", "rp-news-live");
  box.append(
    el("div", "rp-news-live-label", "Live now"),
    el("div", "rp-news-live-version", shownVersion(feed.live.releaseVersion)),
  );
  // Staff-only: the build id is what receipts and the release ledger print, so
  // staff can tie this surface back to a ceremony without leaving the game.
  if (feed.live.buildId) {
    box.append(el("div", "rp-news-live-build", `build ${feed.live.buildId}`));
  }
  return box;
}

function renderNote(note: ReleaseNoteView, live: string | null): HTMLElement {
  const current = live !== null && note.releaseVersion === live;
  const card = el("article", `rp-news-entry${current ? " rp-news-current" : ""}`);
  const head = el("div", "rp-news-head");
  head.append(el("span", "rp-news-version", shownVersion(note.releaseVersion)));
  const date = formatPublishedAt(note.publishedAt);
  if (date) head.append(el("span", "rp-news-date", date));
  if (current) head.append(el("span", "rp-news-badge", "You are playing this"));
  card.append(head, el("div", "rp-news-title", note.title), el("div", "rp-news-body", note.body));
  return card;
}

export function renderFeed(root: HTMLElement, feed: NewsFeed): void {
  root.textContent = "";
  const live = renderLive(feed);
  if (live) root.append(live);
  if (!feed.notesAvailable) {
    root.append(el("div", "rp-news-empty", "Release notes are unavailable right now."));
    return;
  }
  if (!feed.notes.length) {
    root.append(el("div", "rp-news-empty", "No release notes have been published yet."));
    return;
  }
  const liveVersion = feed.live?.releaseVersion ?? null;
  for (const note of feed.notes) root.append(renderNote(note, liveVersion));
}

type NewsLoadResult =
  { kind: "ok"; feed: NewsFeed } | { kind: "auth-required" } | { kind: "unavailable" };

async function fetchNews(): Promise<NewsLoadResult> {
  await ready;
  try {
    const response = await fetch("/chat/news.json", {
      credentials: "include",
      headers: headers(),
    });
    if (response.status === 401 || response.status === 403) return { kind: "auth-required" };
    if (!response.ok) throw new Error("news unavailable");
    const data = (await response.json()) as Partial<NewsFeed>;
    return {
      kind: "ok",
      feed: {
        notes: Array.isArray(data.notes) ? data.notes : [],
        notesAvailable: data.notesAvailable !== false,
        live: data.live ?? null,
        staffView: data.staffView === true,
      },
    };
  } catch {
    return { kind: "unavailable" };
  }
}

async function loadNews(request: number): Promise<NewsFeed | null> {
  const root = document.getElementById("rp-news-view");
  if (!root) return null;
  const result = await fetchNews();
  if (!newsRequests.isCurrent(request)) return null;
  if (result.kind === "ok") {
    renderFeed(root, result.feed);
    return result.feed;
  }
  root.textContent = "";
  root.append(
    el(
      "div",
      "rp-news-empty",
      result.kind === "auth-required"
        ? "Sign in again to read the latest release notes."
        : "Release notes are unavailable right now.",
    ),
  );
  return null;
}

type PanelView = "chat" | "travel" | "housing" | "report" | "news";

function syncTabState(selected: PanelView): void {
  for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>(".rp-tab"))) {
    const active = button.dataset.view === selected;
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  }
}

function installNewsSurface(): void {
  if (!document.getElementById("rp-news-style")) {
    const style = el("style");
    style.id = "rp-news-style";
    style.textContent = NEWS_STYLE;
    document.head.append(style);
  }
  if (!document.querySelector('.rp-tab[data-view="news"]')) {
    const tab = el("button", "rp-tab", "News");
    tab.type = "button";
    tab.dataset.view = "news";
    tab.id = "rp-tab-news";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", "false");
    tab.setAttribute("aria-controls", "rp-news-view");
    // Until there is some.
    tab.hidden = true;
    const unreadDot = el("span", "rp-news-unread-dot");
    unreadDot.hidden = true;
    unreadDot.setAttribute("aria-hidden", "true");
    tab.append(unreadDot);
    document.querySelector(".tabs")?.append(tab);
  }
  if (!document.getElementById("rp-news-view")) {
    const view = el("div");
    view.id = "rp-news-view";
    view.setAttribute("role", "tabpanel");
    view.setAttribute("aria-labelledby", "rp-tab-news");
    view.hidden = true;
    // Anchor to the travel view so the panel order stays Chat, Travel, News
    // regardless of which optional modules are present.
    const travel = document.getElementById("rp-travel-view");
    if (travel) travel.insertAdjacentElement("afterend", view);
    else document.body.append(view);
  }
}

let newsIsOpen = false;
const newsRequests = createNewsRequestTracker();

function setNewsTab(isShown: boolean): void {
  const tab = document.getElementById("rp-tab-news");
  if (tab) tab.hidden = !isShown;
}

function setUnreadState(unread: boolean): void {
  const tab = document.querySelector<HTMLButtonElement>('.rp-tab[data-view="news"]');
  const dot = tab?.querySelector<HTMLElement>(".rp-news-unread-dot");
  if (!tab || !dot) return;
  dot.hidden = !unread;
  tab.setAttribute("aria-label", unread ? "News, unread" : "News");
}

async function refreshUnreadState(): Promise<void> {
  const request = newsRequests.begin();
  const result = await fetchNews();
  if (!newsRequests.isCurrent(request) || result.kind !== "ok" || newsIsOpen) return;
  const newest = newestPublishedVersion(result.feed.notes);
  setNewsTab(result.feed.notes.length > 0);
  setUnreadState(isNewsUnread(newest, lastSeenVersion()));
}

async function activateNews(): Promise<void> {
  const request = newsRequests.begin();
  newsIsOpen = true;
  setUnreadState(false);
  document.getElementById("rp-chat-view")?.toggleAttribute("hidden", true);
  document.getElementById("rp-travel-view")?.toggleAttribute("hidden", true);
  document.getElementById("rp-housing-view")?.toggleAttribute("hidden", true);
  document.getElementById("rp-report-view")?.toggleAttribute("hidden", true);
  document.getElementById("rp-news-view")?.toggleAttribute("hidden", false);
  syncTabState("news");
  // Reload on every open: a release can land while the panel is sitting there.
  const feed = await loadNews(request);
  if (!newsRequests.isCurrent(request)) return;
  const newest = feed ? newestPublishedVersion(feed.notes) : null;
  if (newest) rememberSeenVersion(newest);
  setUnreadState(false);
}

function wireTabs(): void {
  installNewsSurface();
  // Capture at the document so rp-travel's per-button handler — wired only to
  // the two tabs present at load — never has to know about this one. Clicks on
  // other tabs are NOT stopped, so rp-report still sees them and syncs state.
  document.addEventListener(
    "click",
    (event) => {
      const button = (event.target as Element | null)?.closest<HTMLElement>(".rp-tab");
      if (!button) return;
      if (button.dataset.view === "news") {
        event.stopPropagation();
        void activateNews();
      } else {
        invalidateNewsLoadOnLeave(newsIsOpen, newsRequests);
        newsIsOpen = false;
        document.getElementById("rp-news-view")?.toggleAttribute("hidden", true);
      }
    },
    true,
  );
  void refreshUnreadState();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireTabs);
  else wireTabs();
}
