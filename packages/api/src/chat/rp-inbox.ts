/**
 * The panel's inbox: what happened to the player out of character while they looked elsewhere.
 * A line opens the screen it is about. The game around the panel has its button and its count
 * (rpgjs/src/client/ui.ts), and says when something new comes in.
 *
 * What the server knows comes with /chat/inbox.json (inbox.ts); private messages come from the
 * chat in this same panel.
 */
import { openTalk, sentAt, splitLinks, talks, watchTalks, type Talk } from "./rp-ooc.ts";
import { byId, el, fetchScreen, postScreen, wa } from "./rp-screen.ts";

export interface InboxItem {
  id: string;
  at: string;
  text: string;
  /** A second line. `{2026-12-26T20:00:00.000Z}` in it stands for the reader's own time. */
  about: string;
  /** A screen under /chat, or the way there. Without it there is nothing more to see. */
  opens?: string;
  /** How a screen of the game's own opens: its title, and where. */
  frame?: readonly [title: string, position: "center" | "left"];
  /** `about` is what staff wrote, all of it. */
  isMessage?: true;
}
export interface InboxView {
  /** Up to when they have seen it. "" for never. */
  seenAt: string;
  items: InboxItem[];
}
export type InboxLine = InboxItem & { isNew: boolean; talk?: string };

const ASK_MS = 30_000;
const TOLD_KEY = "mt_inbox_told";
const TITLES: Record<string, NonNullable<InboxItem["frame"]>> = {
  "/chat/keys": ["Inventory", "center"],
  "/chat/game-table": ["Tournaments", "center"],
};

/** Everything in it, the newest first. */
export function inboxLines({ seenAt, items }: InboxView, private_: Talk[]): InboxLine[] {
  return [
    ...items.map((item) => ({ ...item, isNew: item.at > seenAt })),
    ...private_.map(({ to, name, body, at, isNew }) => ({
      ...{ id: `talk ${to}`, at, text: `${name} wrote to you`, about: body, talk: to, isNew },
    })),
  ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** "Sat, Dec 26, 9:30 PM" for each moment in it. */
export const withTimes = (text: string): string =>
  text.replace(/\{(\d{4}-[^}]+Z)\}/gu, (_, at: string) =>
    new Date(at).toLocaleString([], {
      ...{ weekday: "short", month: "short", day: "numeric" },
      ...{ hour: "numeric", minute: "2-digit" },
    }),
  );

const WEEK_MS = 6 * 24 * 60 * 60_000;
/** "9:05 PM" today, "Tue" this week, "Dec 3" before. */
export function shortly(at: string, now = new Date()): string {
  const when = new Date(at);
  if (when.toDateString() === now.toDateString()) return sentAt(at, now);
  const isThisWeek = now.getTime() - when.getTime() < WEEK_MS;
  return when.toLocaleDateString(
    [],
    isThisWeek ? { weekday: "short" } : { month: "short", day: "numeric" },
  );
}

/** What to say of the lines that came in since `told`; null for nothing. */
export function newsSince(lines: InboxLine[], told: string): string | null {
  const fresh = lines.filter(({ at, isNew }) => isNew && at > told);
  if (fresh.length > 1) return `${fresh.length} new things in your inbox.`;
  const [one] = fresh;
  if (!one) return null;
  // What somebody wrote may be long, or not for whoever looks over their shoulder.
  return one.isMessage || one.talk ? `${one.text}.` : `${one.text}. ${withTimes(one.about)}.`;
}

let view: InboxView = { seenAt: "", items: [] };
let isRead = false;
let problem = "";
/** The staff message that is open. */
let opened: string | null = null;
/** What was new when they opened it stays marked until they leave. */
const wasNew = new Set<string>();
let drawn = "";

const pane = () => byId("rp-inbox-view");
const isShown = () => !pane().hidden && document.visibilityState === "visible" && isOnScreen;
let isOnScreen = true;

function told(at?: string): string {
  try {
    if (at) localStorage.setItem(TOLD_KEY, at);
    return localStorage.getItem(TOLD_KEY) ?? "";
  } catch {
    return at ?? "";
  }
}

function update(): void {
  if (!isRead) return;
  const lines = inboxLines(view, talks());
  if (isShown()) {
    for (const { id, isNew } of lines) if (isNew) wasNew.add(id);
    const newest = view.items[0]?.at ?? "";
    if (newest > view.seenAt) {
      view.seenAt = newest;
      void postScreen("/chat/inbox/seen", { until: newest });
    }
  }
  const news = newsSince(lines, told());
  const last = lines[0]?.at ?? "";
  if (last > told()) told(last);
  const others = view.items.filter(({ at }) => at > view.seenAt).length;
  window.parent.postMessage(
    {
      type: "manytowns-inbox",
      count: others + talks().filter(({ isNew }) => isNew).length,
      // The chat's own count has the private messages.
      others,
      ...(news && !isShown() ? { news } : {}),
    },
    "*",
  );
  draw(lines);
}

function draw(lines: InboxLine[]): void {
  if (pane().hidden) return;
  const message = lines.find(({ id }) => id === opened);
  const what = JSON.stringify([message ?? lines, problem, [...wasNew]]);
  // Left alone while nothing changed, for a screen reader and for whoever is on a line.
  if (what === drawn) return;
  drawn = what;
  if (message) return drawMessage(message);
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.line;
  pane().replaceChildren(
    el("h2", "", "Inbox"),
    el("p", "rp-dimmed", "Out of character. Kept for 30 days."),
    el("p", "rp-problem", problem),
    ...(lines.length > 0
      ? [el("ul", "", ...lines.map(row))]
      : [el("p", "", "Nothing here yet. Mail, messages and changes to your games show up here.")]),
  );
  pane()
    .querySelector<HTMLElement>(`[data-line="${CSS.escape(focused ?? "none")}"]`)
    ?.focus();
}

function row(line: InboxLine): HTMLElement {
  const isNew = line.isNew || wasNew.has(line.id);
  const opens = Boolean(line.opens || line.isMessage || line.talk);
  const node = el(opens ? "button" : "div", isNew ? "rp-line rp-new" : "rp-line");
  if (opens) {
    (node as HTMLButtonElement).type = "button";
    node.dataset.line = line.id;
    node.addEventListener("click", () => void open(line));
  }
  const when = el("time", "", shortly(line.at));
  when.dateTime = line.at;
  node.append(
    el("b", "", line.text, ...(isNew ? [el("span", "rp-unseen", " (new)")] : [])),
    when,
    el("span", "rp-about", withTimes(line.about)),
  );
  return el("li", "", node);
}

function drawMessage({ about, at }: InboxLine): void {
  const back = el("button", "rp-quiet", "← Inbox");
  back.type = "button";
  back.addEventListener("click", () => {
    const from = opened;
    opened = null;
    update();
    pane()
      .querySelector<HTMLElement>(`[data-line="${CSS.escape(from!)}"]`)
      ?.focus();
  });
  const body = el("p", "rp-message");
  for (const { text, isLink } of splitLinks(about)) {
    if (!isLink) body.append(text);
    else {
      const link = el("a", "", text);
      link.href = text;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      body.append(link);
    }
  }
  pane().replaceChildren(
    back,
    el("h2", "", "A message from staff"),
    el("p", "rp-dimmed", sentAt(at)),
    body,
    el("p", "rp-dimmed", "To answer, call a Guide under Help."),
  );
  back.focus();
}

async function open({ id, opens, talk, frame }: InboxLine): Promise<void> {
  if (talk) {
    byId("rp-tab-chat").click();
    openTalk(talk);
    return;
  }
  if (!opens) {
    opened = id;
    return update();
  }
  if (opens === "post office") return leadToPost();
  const [title, position] = frame ?? TITLES[opens]!;
  wa()?.ui?.modal?.openModal?.({
    ...{ title, position, src: location.origin + opens },
    ...{ allow: null, allowApi: true },
  });
}

/** The green arrow, or where to go first. */
async function leadToPost(): Promise<void> {
  const room = encodeURIComponent(String(wa()?.room?.id ?? ""));
  const read = await fetchScreen<{ places: { id: string }[] }>(`/chat/places.json?roomUrl=${room}`);
  const post =
    read.state === "ok" ? read.body.places.find(({ id }) => id === "zone:Post Office") : undefined;
  const lead = wa()?.room?.lead;
  problem = "";
  if (post && lead) lead.to(post);
  else {
    problem =
      read.state === "ok"
        ? "There's no Post Office in this town. Go to one that has it under Travel."
        : "We couldn't look up the way. Try again in a minute.";
  }
  update();
}

async function ask(): Promise<void> {
  const read = await fetchScreen<InboxView>("/chat/inbox.json");
  if (read.state === "ok") {
    const { seenAt } = view;
    view = read.body;
    // What was just seen here may not have reached the server yet.
    if (seenAt > view.seenAt) view.seenAt = seenAt;
    isRead = true;
    problem = "";
  } else if (!isRead) {
    problem = "The inbox isn't loading. We'll keep trying.";
    draw([]);
  }
  update();
}

function start(): void {
  // Capture at the document, like the other tabs: the first two know only of each other.
  document.addEventListener(
    "click",
    (event) => {
      const tab = (event.target as Element | null)?.closest<HTMLElement>(".rp-tab");
      if (!tab) return;
      const isMine = tab.dataset.view === "inbox";
      if (isMine) {
        event.stopPropagation();
        for (const other of document.querySelectorAll<HTMLElement>('[role="tabpanel"]')) {
          other.hidden = other !== pane();
        }
        byId("rp-chat-view").hidden = true;
        for (const one of document.querySelectorAll(".rp-tab")) {
          one.setAttribute("aria-selected", String(one === tab));
        }
        opened = null;
      } else wasNew.clear();
      pane().hidden = !isMine;
      // The way back is over it.
      document.querySelector<HTMLElement>(".hdr")!.hidden = isMine && window.parent !== window;
      drawn = "";
      if (isMine) void ask();
      update();
    },
    true,
  );
  new IntersectionObserver((entries) => {
    isOnScreen = entries[entries.length - 1]!.isIntersecting;
    update();
  }).observe(document.body);
  document.addEventListener("visibilitychange", update);
  watchTalks(update);
  void ask();
  setInterval(() => void ask(), ASK_MS);
}

if (typeof document !== "undefined" && document.getElementById("rp-inbox-view")) start();
