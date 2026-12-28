import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { canonicalBrowserOrigin } from "../browser-origin.ts";
import type { ApiConfig } from "../config.ts";
import { stack } from "../../../theme/src/index.ts";
import { theme, THEME_URL } from "../theme.ts";
import { esc } from "./_layout.ts";

const { colors, fonts } = theme.values("pages");

const NEWS_ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="News board">
  <rect width="64" height="64" rx="8" fill="#141210"/>
  <rect x="9" y="10" width="46" height="38" rx="3" fill="#242019" stroke="#d99a3d" stroke-width="3"/>
  <path d="M16 19h20v7H16zm0 13h32v3H16zm0 7h25v3H16z" fill="#d8cfc0"/>
  <path d="M19 48v7m26-7v7" stroke="#7da46a" stroke-width="4"/>
</svg>`;

/**
 * Public co-website shell for a placed News Board object. The shell contains no
 * player or release data: it waits for the game's iframe API, reads the
 * signed room token, and lets the existing /chat/news.json gate resolve both.
 */
export function kioskNewsHtml(config: ApiConfig, nonce: string): string {
  const playOrigin = canonicalBrowserOrigin(config.playUrl);
  const iframeApiUrl = new URL("/iframe_api.js", playOrigin).toString();
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Settlement News — ${esc(config.brandName)}</title>
<style nonce="${esc(nonce)}">
  ${theme.faces("pages", THEME_URL)}
  :root { color-scheme:dark; --do-bg:${colors.ground}; --do-panel:${colors.panel}; --do-line:${colors.line};
          --do-line-2:${colors.edge}; --do-ink:${colors.ink}; --do-dim-strong:${colors.quietStrong};
          --do-amber:${colors.accent}; --do-on-amber:${colors.onAccent};
          --do-amber-border:color-mix(in srgb,var(--do-amber) 55%,transparent);
          --do-amber-wash:color-mix(in srgb,var(--do-amber) 7%,transparent); --radius-xs:2px; --radius-lg:5px;
          --border-hairline:1px solid var(--do-line); --text-size-xs:.66rem;
          --text-size-sm:.72rem; --tracking-label:.08em; }
  * { box-sizing:border-box; margin:0; }
  body { background:var(--do-bg); color:var(--do-ink); font:15px/1.5 ${stack(fonts.body!)}; max-width:720px;
         margin:0 auto; padding:1.5rem 1rem 3rem; }
  .kiosk-news { display:flex; flex-direction:column; gap:.7rem; }
  .kiosk-news-head { border-bottom:1px dashed var(--do-line); padding-bottom:.55rem; }
  .kiosk-news-head h1 { margin:0; }
  .kiosk-news-status { color:var(--do-dim-strong); }
  .kiosk-news-list { display:flex; flex-direction:column; gap:.6rem; }
  .kiosk-news-live { display:flex; align-items:baseline; justify-content:space-between; gap:.7rem;
                     border:1px solid var(--do-amber-border); border-radius:var(--radius-lg);
                     background:var(--do-amber-wash); padding:.55rem .7rem; }
  .kiosk-news-live-label { color:var(--do-dim-strong); text-transform:uppercase;
                           font-size:var(--text-size-xs); letter-spacing:var(--tracking-label); }
  .kiosk-news-live-version { color:var(--do-amber); font-weight:700; }
  .kiosk-news h2 { font-size:1rem; margin-bottom:.45rem; }
  .kiosk-word, .kiosk-section { display:flex; flex-direction:column; gap:.6rem; margin-bottom:.8rem; }
  .kiosk-sections { display:flex; flex-direction:column; gap:.7rem; }
  .kiosk-word[hidden], .kiosk-sections[hidden] { display:none; }
  .kiosk-word-earlier summary { cursor:pointer; color:var(--do-amber); padding:.45rem 0; }
  .kiosk-word-earlier[open] { display:flex; flex-direction:column; gap:.6rem; }
  .kiosk-news a { color:var(--do-amber); }
  .kiosk-news-when { color:var(--do-ink); }
  .kiosk-news-card { border:var(--border-hairline); border-left:3px solid var(--do-line-2);
                     border-radius:var(--radius-lg); background:var(--do-panel); padding:.7rem; }
  .kiosk-news-card[data-current="true"] { border-left-color:var(--do-amber); }
  .kiosk-news-meta { display:flex; align-items:baseline; flex-wrap:wrap; gap:.35rem;
                     color:var(--do-dim-strong); font-size:var(--text-size-sm); }
  .kiosk-news-version { color:var(--do-amber); font-weight:700; }
  .kiosk-news-current { color:var(--do-on-amber); background:var(--do-amber);
                        border-radius:var(--radius-xs); padding:0 .3rem; text-transform:uppercase;
                        font-size:var(--text-size-xs); letter-spacing:var(--tracking-label); }
  .kiosk-news-title { color:var(--do-ink); font-weight:700; margin-top:.25rem; }
  .kiosk-news-body { color:var(--do-ink); margin-top:.25rem; white-space:pre-wrap; overflow-wrap:anywhere; }
</style>
</head>
<body>
<main class="kiosk-news" data-kiosk-shell="news-board-v1" aria-labelledby="kiosk-news-title">
  <div class="kiosk-news-head">
    <h1 id="kiosk-news-title">Settlement News</h1>
    <p id="kiosk-news-status" class="kiosk-news-status" role="status">Checking the notice board&hellip;</p>
  </div>
  <section id="kiosk-word" class="kiosk-word" aria-live="polite" hidden></section>
  <div id="kiosk-sections" class="kiosk-sections" hidden></div>
  <section id="kiosk-news-list" class="kiosk-news-list" aria-live="polite"></section>
</main>
<script src="${esc(iframeApiUrl)}"></script>
<script nonce="${esc(nonce)}">
(() => {
  "use strict";
  const status = document.getElementById("kiosk-news-status");
  const list = document.getElementById("kiosk-news-list");
  const word = document.getElementById("kiosk-word");
  const sections = document.getElementById("kiosk-sections");

  // 0.10 for 0.10.0; 0.10.1 stays as it is.
  const shownVersion = (version) => version.replace(/^(\\d+\\.\\d+)\\.0$/, "$1");
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const showStatus = (message) => {
    status.textContent = message;
    status.hidden = false;
  };

  // Always the reader's own clock, with the zone named so nobody has to guess.
  const when = (iso, options) => new Date(iso).toLocaleString([], options);
  const day = { weekday:"short", month:"short", day:"numeric" };
  const dayAndTime = { ...day, hour:"numeric", minute:"2-digit" };
  const formats = { "":dayAndTime, zone:{ ...dayAndTime, timeZoneName:"short" }, day };
  const withTimes = (text) => text.replace(/\\{(\\d{4}-[^ }]+Z)(?: (zone|day))?\\}/gu,
    (_, iso, format = "") => when(iso, formats[format]));

  const wordCard = (line) => {
    const card = element("article", "kiosk-news-card");
    card.append(
      element("div", "kiosk-news-body", line.text),
      element("div", "kiosk-news-meta",
        when(line.at, { weekday:"short", hour:"numeric", minute:"2-digit" })),
    );
    return card;
  };

  let earlier;
  const renderWord = (lines) => {
    const wasOpen = earlier?.open === true;
    word.textContent = "";
    word.hidden = lines.length === 0;
    if (word.hidden) return;
    word.append(element("h2", "", "Word in town"), ...lines.slice(0, 5).map(wordCard));
    if (lines.length > 5) {
      earlier = element("details", "kiosk-word-earlier");
      earlier.open = wasOpen;
      earlier.append(element("summary", "", "Earlier (" + (lines.length - 5) + ")"),
        ...lines.slice(5).map(wordCard));
      word.append(earlier);
    }
  };

  const linkTo = (url, text) => {
    const link = element("a", "", text);
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  };

  // The game's own sections (EventRules.news), as it words them.
  const itemCard = (item) => {
    const card = element("article", "kiosk-news-card");
    card.dataset.current = String(item.isNow === true);
    const meta = element("div", "kiosk-news-meta");
    if (item.tag) meta.append(element("span", "kiosk-news-version", item.tag));
    if (item.note) meta.append(element("span", "", item.note));
    if (item.isNow) meta.append(element("span", "kiosk-news-current", "On now"));
    const title = element("div", "kiosk-news-title", item.link ? undefined : item.title);
    if (item.link) title.append(linkTo(item.link, item.title));
    card.append(meta, title);
    if (item.when) card.append(element("div", "kiosk-news-when", withTimes(item.when)));
    if (item.text) card.append(element("div", "kiosk-news-body", item.text));
    if (item.small) card.append(element("div", "kiosk-news-status", withTimes(item.small)));
    return card;
  };

  const renderSections = (rows) => {
    sections.textContent = "";
    sections.hidden = rows.length === 0;
    for (const { title, items, empty, more } of rows) {
      const section = element("section", "kiosk-section");
      section.append(element("h2", "", title), ...items.map(itemCard));
      if (items.length === 0 && empty) section.append(element("p", "kiosk-news-status", empty));
      if (more) section.append(linkTo(more.url, more.label));
      sections.append(section);
    }
  };

  const render = (feed) => {
    renderWord(feed.word ?? []);
    renderSections(feed.sections ?? []);
    list.textContent = "";
    const notes = Array.isArray(feed.notes) ? feed.notes : [];
    const liveVersion = typeof feed.live?.releaseVersion === "string" ? feed.live.releaseVersion : null;
    if (liveVersion) {
      const live = element("div", "kiosk-news-live");
      live.append(
        element("span", "kiosk-news-live-label", "Live now"),
        element("span", "kiosk-news-live-version", shownVersion(liveVersion)),
      );
      list.append(live);
    }
    if (feed.notesAvailable === false) {
      showStatus("Settlement news is unavailable right now.");
      return;
    }
    if (notes.length === 0) {
      // With something else on the board, it isn't empty.
      if (word.hidden) showStatus("No notices have been posted yet.");
      else status.hidden = true;
      return;
    }
    status.hidden = true;
    for (const note of notes) {
      if (!note || typeof note.releaseVersion !== "string" || typeof note.title !== "string" || typeof note.body !== "string") continue;
      const current = liveVersion !== null && note.releaseVersion === liveVersion;
      const card = element("article", "kiosk-news-card");
      card.dataset.current = String(current);
      const meta = element("div", "kiosk-news-meta");
      meta.append(element("span", "kiosk-news-version", shownVersion(note.releaseVersion)));
      if (typeof note.publishedAt === "string") {
        const publishedAt = new Date(note.publishedAt);
        if (!Number.isNaN(publishedAt.getTime())) {
          meta.append(element("time", "", publishedAt.toLocaleDateString()));
        }
      }
      if (current) meta.append(element("span", "kiosk-news-current", "Live now"));
      card.append(
        meta,
        element("div", "kiosk-news-title", note.title),
        element("div", "kiosk-news-body", note.body),
      );
      list.append(card);
    }
    if (list.childElementCount === 0) showStatus("No readable notices were returned.");
  };

  // What is on the board now. An unchanged answer leaves it alone, and one bad read keeps it up.
  let shown = "";
  const load = async () => {
    try {
      if (!window.WA?.onInit) throw new Error("The game is unavailable");
      await window.WA.onInit();
      const roomToken = window.WA.player?.userRoomToken;
      if (!roomToken) throw new Error("Room token unavailable");
      const response = await fetch("/chat/news.json", {
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        headers: { "X-Room-Token": roomToken },
      });
      if (response.status === 401 || response.status === 403) {
        showStatus("Re-enter the world to read this board.");
        return;
      }
      if (!response.ok) throw new Error("News request failed");
      const answer = await response.text();
      if (answer === shown) return;
      render(JSON.parse(answer));
      shown = answer;
    } catch {
      if (shown) return;
      showStatus("The notice board could not be reached. Try again in a moment.");
    }
  };

  void load();
  setInterval(() => void load(), 30_000);
})();
</script>
</body>
</html>`;
}

export function registerKioskRoutes(app: FastifyInstance, config: ApiConfig): void {
  const playOrigin = canonicalBrowserOrigin(config.playUrl);
  app.get("/kiosk/news", async (_request, reply) => {
    const nonce = randomBytes(18).toString("base64");
    return reply
      .type("text/html")
      .header("cache-control", "no-store")
      .header("referrer-policy", "no-referrer")
      .header("x-content-type-options", "nosniff")
      .header(
        "Content-Security-Policy",
        `default-src 'none'; script-src 'nonce-${nonce}' ${playOrigin}; connect-src 'self'; style-src 'nonce-${nonce}'; img-src 'none'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' ${playOrigin}`,
      )
      .send(kioskNewsHtml(config, nonce));
  });

  app.get("/kiosk/news.svg", async (_request, reply) =>
    reply
      .type("image/svg+xml")
      .header("cache-control", "public, max-age=86400")
      .header("content-security-policy", "default-src 'none'; sandbox")
      .header("x-content-type-options", "nosniff")
      .send(NEWS_ICON),
  );
}
