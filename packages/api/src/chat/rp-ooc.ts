/**
 * The out-of-character half of the chat panel: one conversation for each room, one for
 * each town, one across all of them, private ones between two players, and what staff announce.
 *
 * It asks the server for what is new every few seconds. Nothing goes through the game
 * itself, so the same panel works whichever game shows it.
 */
import {
  SILENCE_FOR,
  type OocNow,
  type OocPerson,
  type OocReach,
  type SilenceFor,
} from "./rp-ooc-view.ts";
import { byId, el, fetchScreen, postScreen, roomTokenHeader } from "./rp-screen.ts";
import { askWhy, choice, closePopup, openPopup } from "./rp-popup.ts";

const ASK_MS = 2_500;
/** Nobody is looking at it, but it still has to say that something came in. */
const ASK_UNSEEN_MS = 6_000;
const READ_KEY = "mt_ooc_read";
const DISMISSED_KEY = "mt_announcement_seen";
/** The conversation of the town they are in. */
const TOWN = "";
/** The one of the room, and the one across all towns. No handle has a space in it. */
const ROOM = "this room";
const ALL = "all towns";
const reachOf = (to: string): OocReach | null =>
  to === ROOM ? "room" : to === TOWN ? "town" : to === ALL ? "all" : null;

/** When each conversation was last read: by its handle, and the common ones by
 * these marks. */
export type ReadMarks = Record<string, string>;

const townMark = ({ town }: Pick<OocNow, "town">) => `town ${town}`;
const roomMark = ({ room }: Pick<OocNow, "room">) => `room ${room}`;

interface Unread {
  room: number;
  town: number;
  /** Private messages waiting, by conversation. */
  threads: Record<string, number>;
}

/** What came in since each conversation was read. Never the reader's own lines. */
export function unreadIn(
  now: Pick<OocNow, "room" | "town" | "inRoom" | "lines" | "threads">,
  read: ReadMarks,
): Unread {
  const after = (key: string, lines: { isMine?: boolean; isRemoved?: boolean; at: string }[]) =>
    lines.filter((line) => !line.isMine && !line.isRemoved && line.at > (read[key] ?? "")).length;
  return {
    room: after(roomMark(now), now.inRoom),
    town: after(townMark(now), now.lines),
    threads: Object.fromEntries(
      now.threads.map(({ to, lines }) => [to, after(to, lines)] as const).filter(([, n]) => n > 0),
    ),
  };
}

/** The newest thing in a conversation. */
export const lastAt = (lines: { at: string }[]): string => lines[lines.length - 1]?.at ?? "";

/** "9:05 PM" today, "Tue 9:05 PM" before. */
export function sentAt(at: string, now = new Date()): string {
  const when = new Date(at);
  const isToday = when.toDateString() === now.toDateString();
  return when.toLocaleString([], {
    ...(isToday ? {} : { weekday: "short", month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Text with its web addresses set apart. Only https ones become links. */
export function splitLinks(body: string): { text: string; isLink: boolean }[] {
  return body
    .split(/(https:\/\/[^\s<>"]*[^\s<>".,;:!?)'\]])/u)
    .map((text, at) => ({ text, isLink: at % 2 === 1 }))
    .filter(({ text }) => text);
}

function stored<T>(key: string, otherwise: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? otherwise;
  } catch {
    return otherwise;
  }
}
function store(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Without storage, what was read is forgotten when the panel loads again.
  }
}

export interface OocHooks {
  /** This half is what the player is looking at. */
  isShown: () => boolean;
  onUnread: (count: { all: number; forMe: number }) => void;
  onSignedOut: () => void;
  /** Show this half of the panel. */
  show: () => void;
}

let hooks: OocHooks;
let now: OocNow | null = null;
let current = TOWN;
/** Somebody picked to write to, before there is a conversation. */
let picked: OocPerson | null = null;
let read: ReadMarks | null = null;
let isAsking = false;
let askAgain = false;
let failures = 0;
let timer: number | undefined;
/** What didn't go through, so that trying again can't send it twice. */
let unsent: { what: string; txn: string } | null = null;
const drafts = new Map<string, string>();

export const mutedNames = (): string[] => now?.muted ?? [];

/** The last thing somebody wrote to the player alone, for their inbox. */
export interface Talk {
  to: string;
  name: string;
  body: string;
  at: string;
  isNew: boolean;
}
let onTalks: () => void = () => {};
export function talks(): Talk[] {
  if (!now) return [];
  const { threads } = unreadIn(now, read ?? {});
  return now.threads.flatMap(({ to, name, lines }) => {
    const last = lines.findLast(({ isMine }) => !isMine);
    return last ? [{ to, name, body: last.body, at: last.at, isNew: to in threads }] : [];
  });
}
/** Hear each time they may have changed. */
export function watchTalks(changed: () => void): void {
  onTalks = changed;
  if (now) changed();
}
export function openTalk(to: string): void {
  hooks.show();
  showConversation(to);
}

const threadOf = (to: string) => now?.threads.find((thread) => thread.to === to);
const nameOf = (to: string) => threadOf(to)?.name ?? (picked?.to === to ? picked.name : "");

/** Ask now, and keep asking. */
export async function askNow(): Promise<void> {
  if (isAsking) {
    askAgain = true;
    return;
  }
  isAsking = true;
  window.clearTimeout(timer);
  let isSignedOut = false;
  try {
    const response = await fetch(`/chat/ooc/now${now ? `?rev=${now.rev}` : ""}`, {
      credentials: "include",
      headers: await roomTokenHeader(),
    });
    const body = (await response.json()) as Partial<OocNow> & { message?: string };
    if (response.ok) {
      failures = 0;
      say("");
      if (body.lines) {
        now = body as OocNow;
        draw();
      }
    } else if (response.status === 401) {
      isSignedOut = true;
    } else {
      throw new Error(response.status === 403 ? body.message : "");
    }
  } catch (error) {
    failures += 1;
    const reason = error instanceof Error && error.message.endsWith(".") ? error.message : "";
    if (reason || failures > 2) say(reason || "The chat is not answering. Trying again.");
  }
  isAsking = false;
  if (isSignedOut) return hooks.onSignedOut();
  if (askAgain) {
    askAgain = false;
    return askNow();
  }
  const wait = hooks.isShown() ? ASK_MS : ASK_UNSEEN_MS;
  timer = window.setTimeout(() => void askNow(), wait * Math.min(8, 1 + failures));
}

function say(message: string): void {
  const state = byId("rp-ooc-state");
  if (state.textContent !== message) state.textContent = message;
}

/** Write to everybody within reach. Answers with why not, or null once it went. */
export async function sendToAll(
  body: string,
  reach: OocReach,
  announce = false,
): Promise<string | null> {
  const what = JSON.stringify([body, reach, announce]);
  if (unsent?.what !== what) unsent = { what, txn: crypto.randomUUID() };
  const { txn } = unsent;
  const answer = await postScreen("/chat/ooc/send", { body, txn, reach, announce });
  if (!answer.ok) return answer.message;
  unsent = null;
  void askNow();
  return null;
}

/** Opening a conversation reads it. */
export function showConversation(to = current): void {
  const input = byId<HTMLInputElement>("rp-ooc-input");
  if (to !== current) {
    drafts.set(current, input.value);
    input.value = drafts.get(to) ?? "";
    current = to;
  }
  draw(true);
}

const markOf = (view: OocNow, to: string) =>
  to === TOWN ? townMark(view) : to === ROOM ? roomMark(view) : to;

function markRead(): void {
  // What goes on in all towns is never news.
  if (!now || !read || !hooks.isShown() || current === ALL) return;
  const common = current === TOWN ? now.lines : current === ROOM ? now.inRoom : null;
  const lines = common ?? threadOf(current)?.lines ?? [];
  const last = lastAt(lines);
  const mark = markOf(now, current);
  if (last <= (read[mark] ?? "")) return;
  read[mark] = last;
  store(READ_KEY, read);
}

function draw(isOpened = false): void {
  if (!now) return;
  read ??= stored<ReadMarks>(READ_KEY, {});
  for (const [mark, lines] of [
    [townMark(now), now.lines],
    [roomMark(now), now.inRoom],
  ] as const) {
    // What was said before somebody's first visit to a place isn't news to them.
    if (mark in read) continue;
    read[mark] = lastAt(lines);
    store(READ_KEY, read);
  }
  const isCommon = reachOf(current) !== null && (current !== ALL || now.allTowns !== null);
  // The conversation is gone. What they were writing there must not go to the town instead.
  if (!isCommon && !nameOf(current)) return showConversation(TOWN);
  markRead();
  const unread = unreadIn(now, read);
  drawAnnouncement(now);
  drawChips(now, unread);
  drawLines(now, isOpened);
  drawComposer(now);
  const forMe = Object.values(unread.threads).reduce((sum, count) => sum + count, 0);
  const isNews = now.announcement && stored(DISMISSED_KEY, 0) !== now.announcement.id;
  hooks.onUnread({ all: unread.room + unread.town + forMe, forMe: forMe + (isNews ? 1 : 0) });
  onTalks();
}

function drawAnnouncement({ announcement, isStaff }: OocNow): void {
  const bar = byId("rp-announcement");
  const isShown = announcement !== null && stored(DISMISSED_KEY, 0) !== announcement.id;
  bar.hidden = !isShown;
  if (!isShown || bar.dataset.id === String(announcement.id)) return;
  bar.dataset.id = String(announcement.id);
  const close = el("button", "rp-quiet", "×");
  close.type = "button";
  close.setAttribute("aria-label", "Close this announcement");
  close.addEventListener("click", () => {
    store(DISMISSED_KEY, announcement.id);
    draw();
  });
  bar.replaceChildren(el("p", "", el("b", "", "Staff: "), ...linked(announcement.body)));
  if (isStaff) {
    const takeDown = el("button", "rp-quiet", "Take down");
    takeDown.type = "button";
    takeDown.addEventListener(
      "click",
      () => void act("/chat/ooc/remove", { line: announcement.id }),
    );
    bar.append(takeDown);
  }
  bar.append(close);
}

/** The conversation last scrolled to, in a row too long for the panel. */
let inSight = "";

function drawChips({ threads, allTowns }: OocNow, unread: Unread): void {
  const chip = (to: string, label: string, count: number) => {
    const button = el("button", "rp-chip-button", label);
    button.type = "button";
    button.setAttribute("aria-pressed", String(to === current));
    if (count > 0) button.append(el("span", "rp-count", ` ${count > 99 ? "99+" : count} new`));
    button.addEventListener("click", () => showConversation(to));
    return button;
  };
  const newest = [...threads].sort((a, b) => (lastAt(a.lines) < lastAt(b.lines) ? 1 : -1));
  const chips = [
    chip(ROOM, "This room", unread.room),
    chip(TOWN, "Town", unread.town),
    ...(allTowns ? [chip(ALL, "All towns", 0)] : []),
    ...newest.map(({ to, name }) => chip(to, name, unread.threads[to] ?? 0)),
  ];
  if (picked && !threadOf(picked.to))
    chips.splice(allTowns ? 3 : 2, 0, chip(picked.to, picked.name, 0));
  const row = byId("rp-talks");
  const focused = [...row.children].indexOf(document.activeElement as Element);
  row.replaceChildren(...chips);
  (row.children[focused] as HTMLElement | undefined)?.focus();
  if (inSight === current) return;
  inSight = current;
  chips.find((one) => one.ariaPressed === "true")?.scrollIntoView({ block: "nearest" });
}

interface Row {
  key: string;
  build: () => HTMLElement;
}

/** Put the rows in the log, leaving the ones that didn't change alone for screen readers. */
function fillLog(log: HTMLElement, rows: Row[]): void {
  const old = new Map([...log.children].map((node) => [(node as HTMLElement).dataset.key, node]));
  const keep = rows.map(({ key, build }) => {
    const node = old.get(key) ?? build();
    (node as HTMLElement).dataset.key = key;
    return node;
  });
  for (const node of [...log.children]) if (!keep.includes(node)) node.remove();
  keep.forEach((node, at) => {
    if (log.children[at] !== node) log.insertBefore(node, log.children[at] ?? null);
  });
}

function drawLines(view: OocNow, isOpened: boolean): void {
  const log = byId("rp-ooc-log");
  const isAtEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  const thread = threadOf(current);
  const name = nameOf(current);
  const common = {
    [ROOM]: view.inRoom,
    [TOWN]: view.lines,
    [ALL]: view.allTowns?.lines,
  }[current];
  const kept = view.isVisitor
    ? "What you write is deleted a day after you were last here."
    : "Kept for 30 days.";
  const about =
    current === ROOM
      ? "Anybody in this room can read this, and so can whoever comes in within a day."
      : current === TOWN
        ? `Everybody in this town can read this, in any of its rooms. ${kept}`
        : current === ALL && !view.allTowns?.isOpen
          ? "Turned off. Only staff see this tab now."
          : current === ALL
            ? `Everybody in every town can read this. You aren't told about new messages here. ${kept}`
            : `Only you and ${name} can read this. It waits in their inbox if they aren't here.${
                thread?.as ? ` ${name} knows you here as ${thread.as}.` : ""
              }`;
  const rows: Row[] = [
    { key: `about ${current} ${about}`, build: () => el("p", "rp-system", about) },
    ...(common
      ? common.map((line) => ({
          key: JSON.stringify(line),
          build: () =>
            lineRow(line.name, line, line.to ? () => openMenu(line.name, line.to!, line) : null),
        }))
      : (thread?.lines ?? []).map((line) => ({
          key: `${current} ${line.id}`,
          build: () =>
            lineRow(
              line.isMine ? (thread!.as ?? view.name) : name,
              line,
              line.isMine ? null : () => openMenu(name, current),
            ),
        }))),
  ];
  fillLog(log, rows);
  if (isAtEnd || isOpened) log.scrollTop = log.scrollHeight;
}

function linked(body: string): (Node | string)[] {
  return splitLinks(body).map(({ text, isLink }) => {
    if (!isLink) return text;
    const link = el("a", "", text);
    link.href = text;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  });
}

function lineRow(
  name: string,
  line: { body: string; at: string; isMine?: boolean; isRemoved?: boolean; isSilenced?: boolean },
  menu: (() => void) | null,
): HTMLElement {
  const who = menu ? el("button", "rp-name", name) : el("span", "rp-name", name);
  if (menu) {
    (who as HTMLButtonElement).type = "button";
    who.setAttribute("aria-haspopup", "dialog");
    who.addEventListener("click", menu);
  }
  const when = el("time", "", sentAt(line.at));
  when.dateTime = line.at;
  const row = el("div", "rp-msg rp-ooc-line", who, " ", when);
  if (line.isMine) row.classList.add("rp-mine");
  if (line.isSilenced) row.append(" ", el("span", "rp-flag", "can't write"));
  if (line.isRemoved) row.append(" ", el("span", "rp-flag", "taken down by staff"));
  row.append(el("p", line.isRemoved ? "rp-taken" : "", ...linked(line.body)));
  return row;
}

function drawComposer({ silence, isStaff, allTowns }: OocNow): void {
  const input = byId<HTMLInputElement>("rp-ooc-input");
  const isAll = current === ALL;
  const isOff = isAll && !allTowns?.isOpen;
  const reach = reachOf(current);
  const isPrivate = reach === null;
  input.placeholder = isPrivate
    ? `Write to ${nameOf(current)}`
    : `Write to ${reach === "all" ? "all towns" : `this ${reach}`}`;
  input.setAttribute("aria-label", input.placeholder);
  byId("rp-ooc-form").hidden = silence !== null || isOff;
  byId("rp-ooc-private").hidden = !isPrivate;
  byId("rp-announce-row").hidden = !isStaff || current !== TOWN;
  byId("rp-all-row").hidden = !isStaff || !isAll;

  byId("rp-all-switch").textContent = isOff ? "Turn on for everybody" : "Turn off for everybody";
  const stopped = byId("rp-ooc-silence");
  stopped.hidden = silence === null;
  if (silence) {
    const until = silence.until ? `until ${sentAt(silence.until)}` : "until they lift it";
    stopped.textContent = `Staff have stopped you from writing here ${until}. Reason: ${silence.reason}`;
  }
}

async function submit(): Promise<void> {
  const input = byId<HTMLInputElement>("rp-ooc-input");
  const send = byId<HTMLButtonElement>("rp-ooc-send");
  const announce = byId<HTMLSelectElement>("rp-announce");
  const body = input.value.trim();
  if (!body || send.disabled) return;
  const to = current;
  send.disabled = true;
  let problem: string | null;
  const reach = reachOf(to);
  if (reach) {
    const asStaff = to === TOWN && now?.isStaff ? announce.value : "";
    problem = await sendToAll(body, asStaff === "all" ? "all" : reach, asStaff !== "");
    if (!problem) announce.value = "";
  } else {
    const answer = await postScreen("/chat/ooc/private", { to, body });
    problem = answer.ok ? null : answer.message;
    void askNow();
  }
  send.disabled = false;
  byId("rp-ooc-problem").textContent = problem ?? "";
  if (problem) return;
  drafts.delete(to);
  if (current === to && input.value.trim() === body) input.value = "";
  byId("rp-ooc-log").scrollTop = byId("rp-ooc-log").scrollHeight;
}

async function act(path: string, body: unknown): Promise<string | null> {
  const answer = await postScreen(path, body);
  await askNow();
  if (answer.ok) return null;
  openPopup("That didn't work", el("p", "", answer.message));
  return answer.message;
}

async function pickPerson(): Promise<void> {
  openPopup("Write to somebody", el("p", "", "Looking who is here."));
  const answer = await fetchScreen<{ people: OocPerson[] }>("/chat/ooc/people");
  const people = answer.state === "ok" ? answer.body.people : [];
  if (!byId<HTMLDialogElement>("rp-popup").open) return;
  openPopup(
    "Write to somebody",
    ...(people.length > 0
      ? people.map((person) => choice(person.name, () => writeTo(person)))
      : [
          el(
            "p",
            "",
            answer.state === "ok"
              ? "Nobody else is in this town now. You can also tap a name in the chat."
              : "The chat is not answering. Try again in a minute.",
          ),
        ]),
  );
}

function writeTo(person: OocPerson): void {
  picked = person;
  closePopup();
  hooks.show();
  showConversation(person.to);
  byId("rp-ooc-input").focus();
}

/** What can be done about a name. `line` is given for a line everybody can read. */
function openMenu(name: string, to: string, line?: OocNow["lines"][number]): void {
  const items: Node[] = [];
  if (line) items.push(choice("Message", () => writeTo({ to, name }), "Only the two of you."));
  items.push(
    choice(
      "Mute",
      () => void act("/chat/ooc/mute", { to }).then((problem) => problem ?? closePopup()),
      "You won't see what they write. They aren't told.",
    ),
    choice("Report", () => report(name, to, line), "Tell staff what happened."),
  );
  if (now?.isStaff && line) {
    if (!line.isRemoved) {
      items.push(
        choice(
          "Take this message down",
          () =>
            void act("/chat/ooc/remove", { line: line.id }).then(
              (problem) => problem ?? closePopup(),
            ),
          "Staff: nobody but its writer and staff will see it.",
        ),
      );
    }
    items.push(
      line.isSilenced
        ? choice(
            "Let them write again",
            () =>
              void act("/chat/ooc/silence", { line: line.id, length: "none" }).then(
                (problem) => problem ?? closePopup(),
              ),
            "Staff.",
          )
        : choice(
            "Stop them from writing",
            () => silence(name, line.id),
            "Staff: out of character only.",
          ),
    );
  }
  openPopup(name, ...items);
}

function report(name: string, to: string, line?: OocNow["lines"][number]): void {
  const note = el(
    "p",
    "",
    line
      ? "Staff will see this message with your report."
      : "Reporting lets staff read what you two wrote on the day of their last message to you.",
  );
  askWhy(
    `Report ${name}`,
    "What happened?",
    "Send to staff",
    async (reason) => {
      const answer = await postScreen(
        "/chat/ooc/report",
        line ? { line: line.id, reason } : { to, reason },
      );
      return answer.ok
        ? { ok: true, message: `Staff have your report about ${name}.` }
        : { ok: false, message: answer.message };
    },
    note,
  );
}

function silence(name: string, line: number): void {
  const length = el("select");
  for (const [value, label] of SILENCE_FOR) length.append(new Option(label, value));
  askWhy(
    `Stop ${name} from writing`,
    "Why? They will see this.",
    "Stop them",
    async (reason) => {
      const answer = await postScreen("/chat/ooc/silence", {
        line,
        length: length.value as SilenceFor,
        reason,
      });
      void askNow();
      return answer.ok
        ? { ok: true, message: `${name} can't write out of character now.` }
        : { ok: false, message: answer.message };
    },
    el("label", "", "For how long", length),
  );
}

export function startOoc(given: OocHooks): void {
  hooks = given;
  byId("rp-write-to").addEventListener("click", () => void pickPerson());
  byId("rp-ooc-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void submit();
  });
  byId("rp-all-switch").addEventListener(
    "click",
    () => void act("/chat/ooc/all-towns", { isOpen: !now?.allTowns?.isOpen }),
  );
  void askNow();
}
