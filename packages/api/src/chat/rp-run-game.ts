/**
 * In-game run-the-game browser module: the schedule as staff change it.
 *
 * Runs in the page served at /chat/game/run, reached from the Game night screen. The
 * server checks every change and answers with one line to show; this only draws.
 */
import {
  byId,
  closeOnEscape,
  el,
  fetchScreen,
  postScreen,
  redraw,
  showScreenMessage,
} from "./rp-screen.ts";
import {
  byDay,
  clockRange,
  dayKey,
  dayName,
  gameDays,
  placeOf,
  type ItemState,
} from "./rp-schedule.ts";

export interface RunItem {
  id: string;
  kind: "module" | "scene" | "social" | "break" | "meeting";
  name: string;
  place: string | null;
  /** The group a meeting is open to, as the game names it; "" for none. */
  openTo?: string;
  state: ItemState;
  startsAt: string | null;
  endsAt: string | null;
  door: number | null;
  runner: string | null;
  /** Null when it has no limit. */
  capacity: number | null;
  players: Array<{ id: string; name: string }>;
  outcome: string | null;
  /** Somebody ended it, so it can be opened again. */
  ended: boolean;
}

/** What the town hears of this game, and where. */
export interface WordView {
  /** The game's name; it may be over, and its lines still up on the board. */
  game: string;
  board: boolean;
  caller: boolean;
  schedule: boolean;
  intro: string;
  callers: Array<{ key: string; name: string }>;
  callerKey: string | null;
  usual: Array<{ text: string; isOn: boolean }>;
  added: string[];
  lines: Array<{ id: string; name: string; text: string; at: string }>;
}

export interface RunView {
  now: string;
  game: {
    name: string;
    startsAt: string;
    endsAt: string;
    announcement: string | null;
    doors: number;
    troubles: string[];
    items: RunItem[];
    /** Who a meeting can be open to, under a heading each: [value, name]. */
    groups: ReadonlyArray<{
      label: string;
      options: ReadonlyArray<readonly [value: string, name: string]>;
    }>;
  } | null;
  /** Published games that could be set up here. */
  upcoming: ReadonlyArray<{ source: string; name: string; by: string; startsAt: string }>;
  people: string[];
  word: WordView | null;
  /** How many players are in the game. */
  here?: number;
  own?: GameRunPart;
}

/** What the game's own rules put on the page. */
export interface GameRunPart {
  /** Its other screens for staff. */
  links: ReadonlyArray<{
    label: string;
    opens: string;
    /** After the engine's own. */
    isLast?: boolean;
  }>;
  /** By item of the schedule. */
  items: Readonly<Record<string, ItemPart>>;
}
export interface ItemPart {
  /** Shown while it has no time. */
  note?: string;
  /** How it stands once it is over, in place of "Done". */
  state?: string;
  link?: { label: string; opens: string; isDue: boolean };
}

// ── Pure helpers ────────────────────────────────────────────────────────────

/** How a row stands, in a word or two. */
export function rowLabel(item: RunItem, now: string, own?: ItemPart): string {
  if (item.state === "over") return own?.state ?? "Done";
  if (item.state === "cancelled") return "Cancelled";
  if (item.state === "on") return item.endsAt && item.endsAt < now ? "Running over" : "On now";
  if (item.kind === "meeting") return `${item.players.length} listed`;
  if (item.kind !== "module") return "";
  return item.capacity ? `${item.players.length} of ${item.capacity}` : `${item.players.length} in`;
}

// ── Screen ──────────────────────────────────────────────────────────────────

const POLL_MS = 30_000;
let view: RunView | undefined;
let openRow = "";
/** The button pressed once and waiting to be pressed again. */
let sure = "";
/** The box of the town's line that is being changed. */
let editing = "";
let note: { text: string; bad: boolean } | undefined;

async function change(body: Record<string, unknown>, done: string[] = []): Promise<void> {
  const answer = await postScreen<{ message: string; view: RunView }>("/chat/game/run", body);
  if (answer.ok) {
    view = answer.body.view;
    note = { text: answer.body.message, bad: false };
    // What was sent is no longer half-typed.
    if (done.includes(editing)) editing = "";
    for (const id of done) document.getElementById(id)?.removeAttribute("id");
  } else {
    note = { text: answer.message, bad: true };
  }
  sure = "";
  redraw(render);
}

/** A button; with `ask`, the first press only turns it into that question. */
function press(
  label: string,
  id: string,
  act: () => void,
  { ask, cls = "", title }: { ask?: string; cls?: string; title?: string } = {},
): HTMLButtonElement {
  const asking = ask !== undefined && sure === id;
  const node = el("button", asking ? "sure" : cls, asking ? ask : label);
  node.type = "button";
  node.id = id;
  if (title && !asking) node.setAttribute("aria-label", title);
  node.addEventListener("click", () => {
    if (ask && !asking) {
      sure = id;
      redraw(render);
    } else act();
  });
  return node;
}

function input(id: string, attributes: Record<string, string>): HTMLInputElement {
  const node = el("input");
  node.id = id;
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function select(
  id: string,
  options: Array<readonly [value: string, label: string]>,
  value: string,
): HTMLSelectElement {
  const node = el(
    "select",
    "",
    ...options.map(([key, label]) => {
      const option = el("option", "", label);
      option.value = key;
      return option;
    }),
  );
  node.id = id;
  node.value = value;
  node.dataset.was = value;
  return node;
}

const field = (label: string, control: HTMLElement, cls = "") => el("label", cls, label, control);

/** A day of the game and a time on it, and the moment they make together. */
function whenFields(id: string, startsAt: string | null) {
  const days = gameDays(view!.game!);
  const start = startsAt ? new Date(startsAt) : null;
  const own = startsAt ? dayKey(startsAt) : days[0]!;
  const two = (value: number) => String(value).padStart(2, "0");
  const day = select(
    `${id}-day`,
    [...new Set([...days, own])].sort().map((key) => [key, dayName(key)] as const),
    own,
  );
  const time = input(`${id}-time`, {
    type: "time",
    value: start ? `${two(start.getHours())}:${two(start.getMinutes())}` : "",
  });
  return {
    fields: [field("Day", day), field("Starts", time)],
    ids: [day.id, time.id],
    read: () => (time.value ? new Date(`${day.value}T${time.value}`).toISOString() : ""),
  };
}

const LONG = ["later", "gathering", "on", "unset"];

/** Who a private meeting is open to, beside the people picked by name. */
function openToSelect(id: string, value: string): HTMLSelectElement {
  const group = ({ label, options }: NonNullable<RunView["game"]>["groups"][number]) => {
    const node = el(
      "optgroup",
      "",
      ...options.map(([key, name]) => {
        const option = el("option", "", name);
        option.value = key;
        return option;
      }),
    );
    node.label = label;
    return node;
  };
  const node = select(id, [["", "Only people I pick"]], "");
  node.append(...view!.game!.groups.map(group));
  node.value = value;
  node.dataset.was = value;
  return node;
}

function details(item: RunItem): HTMLElement {
  const id = item.id;
  const isModule = item.kind === "module";
  const own = view!.own?.items[id];
  const box = el("div", "more");
  if (item.state === "over") {
    if (own?.link) box.append(el("div", "acts", itemLink(own.link, own.link.isDue)));
    box.append(
      el(
        "div",
        "",
        ...(item.outcome && editing !== `w-${id}` ? [el("h3", "", "What the town heard")] : []),
        townLine(id, item.outcome ?? ""),
      ),
    );
    if (item.ended) {
      const reopen = () => void change({ do: "reopen", item: id });
      box.append(el("div", "acts", press("Reopen it", `re-${id}`, reopen)));
    }
    return box;
  }
  if (item.state === "cancelled") {
    box.append(press("Put it back", `rs-${id}`, () => void change({ do: "restore", item: id })));
    return box;
  }
  if (!item.startsAt && own?.note) box.append(el("p", "dim", own.note));
  if (isModule || item.kind === "meeting") box.append(...moduleControls(item));
  const last = el("div", "acts");
  if (own?.link) last.append(itemLink(own.link));
  if (item.state !== "on") {
    const when = whenFields(`s-${id}`, item.startsAt);
    const after = input(`a-${id}`, { type: "checkbox" });
    last.append(...when.fields);
    if (item.startsAt) {
      last.append(el("label", "tick", after, " and everything after it that day"));
    }
    last.append(
      press(item.startsAt ? "Move" : "Set the time", `mv-${id}`, () => {
        void change(
          {
            do: "move",
            item: id,
            startsAt: when.read(),
            ...(after.checked && item.startsAt
              ? { until: new Date(`${dayKey(item.startsAt)}T23:59:59`).toISOString() }
              : {}),
          },
          [...when.ids, after.id],
        );
      }),
    );
  }
  if (isModule && item.state === "on") {
    last.append(
      press("End it", `en-${id}`, () => void change({ do: "end", item: id }), {
        ask: "Yes, end it for everyone",
      }),
    );
  } else {
    last.append(
      press("Cancel it", `ca-${id}`, () => void change({ do: "cancel", item: id }), {
        ask: "Yes, cancel it",
      }),
    );
  }
  box.append(last);
  return box;
}

/** What the town heard about one thing: the line itself, and its box once somebody presses Change. */
function townLine(item: string, text: string, where = ""): HTMLElement {
  const id = `w${where}-${item}`;
  if (editing !== id) {
    return el(
      "div",
      "line",
      el("p", text ? "" : "dim", text || "The town heard nothing about this."),
      press(text ? "Change" : "Add a line", `${id}-edit`, () => {
        editing = id;
        redraw(render);
        document.getElementById(id)?.focus();
      }),
    );
  }
  const word = el("textarea");
  word.id = id;
  word.rows = 3;
  word.maxLength = 280;
  word.defaultValue = text;
  const save = () => void change({ do: "word", item, text: word.value }, [id]);
  onEnter(word, save);
  return el(
    "div",
    "edit",
    field("What the town hears", word),
    el(
      "div",
      "acts",
      press("Save", `${id}-save`, save),
      press("Cancel", `${id}-back`, () => {
        editing = "";
        sure = "";
        // What was typed goes with it.
        word.removeAttribute("id");
        redraw(render);
        document.getElementById(`${id}-edit`)?.focus();
      }),
      ...(text
        ? [
            press(
              "Take it down",
              `${id}-down`,
              () => void change({ do: "word", item, text: "" }, [id]),
              { ask: "Yes, take it down" },
            ),
          ]
        : []),
    ),
  );
}

/** A box to tick that saves itself. */
function check(id: string, isOn: boolean, body: Record<string, unknown>, text: string) {
  const box = input(id, { type: "checkbox", ...(isOn ? { checked: "" } : {}) });
  box.addEventListener("change", () => {
    const on = box.checked;
    // Until the server has answered it stands as it did, so a refusal leaves it right.
    box.checked = isOn;
    void change({ ...body, on });
  });
  return el("label", "check", box, el("span", "", text));
}

function wordPlaces(word: WordView): HTMLElement[] {
  const caller = word.callers.find(({ key }) => key === word.callerKey)?.name;
  const place = (name: "board" | "caller" | "schedule", text: string) =>
    check(`wp-${name}`, word[name], { do: "word-place", place: name }, text);
  return [
    el(
      "div",
      "",
      el("h3", "", "Where this game's lines go"),
      el(
        "div",
        "places",
        place("board", "News Board"),
        place("caller", caller ? `Called out by ${caller}` : "Called out in town"),
        place("schedule", "Game night schedule"),
      ),
    ),
    ...(word.caller ? [callerSays(word, caller)] : []),
  ];
}

/** Who calls the news and what else they say, put away until somebody wants to change it. */
function callerSays(word: WordView, name: string | undefined): HTMLElement {
  if (word.callers.length === 0) {
    return el("p", "dim", "No NPC on duty has any lines, so nobody calls it out.");
  }
  const who = select(
    "wc",
    [
      ...(name ? [] : [["", "Pick somebody"] as const]),
      ...word.callers.map((caller) => [caller.key, caller.name] as const),
    ],
    word.callerKey ?? "",
  );
  who.addEventListener("change", () => {
    void change({ do: "word-caller", key: who.value }, [who.id]);
  });
  if (!name) return el("div", "acts", field("Nobody calls it out yet", who));
  const intro = input("wi", { maxlength: "60", autocomplete: "off", value: word.intro });
  intro.addEventListener("change", () => {
    void change({ do: "word-intro", text: intro.value }, [intro.id]);
  });
  const added = input("wn", { maxlength: "280", autocomplete: "off" });
  const add = () => void change({ do: "word-add", text: added.value }, [added.id]);
  onEnter(added, add);
  return fold(
    "says",
    `What ${name} says`,
    el(
      "div",
      "more",
      el(
        "div",
        "acts",
        field("Who calls it out", who),
        field("Said before each piece of news (optional)", intro, "wide"),
      ),
      el(
        "div",
        "",
        el("h3", "", "Between the news"),
        ...word.usual.map(({ text, isOn }, index) =>
          check(`wu-${index}`, isOn, { do: "word-usual", text }, text),
        ),
        ...word.added.map((text, index) =>
          el(
            "div",
            "line own",
            el("p", "", text),
            press("Remove", `wx-${index}`, () => void change({ do: "word-drop", text }), {
              title: `Remove ${text}`,
            }),
          ),
        ),
      ),
      el(
        "div",
        "acts",
        field("Add a line, for this game only", added, "wide"),
        press("Add", "wn-add", add),
      ),
    ),
  );
}

function wordLines({ lines }: WordView): HTMLElement {
  if (lines.length === 0) {
    return el(
      "p",
      "dim",
      "Nothing yet. A runner can write a line when their module ends, or add one yourself under Finished.",
    );
  }
  return el(
    "div",
    "",
    ...lines.map(({ id, name, text, at }) =>
      el("div", "heard", el("div", "dim", `${name}, ${heardAt(at)}`), townLine(id, text, "l")),
    ),
  );
}

const heardAt = (at: string) =>
  new Date(at).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });

function moduleControls(item: RunItem): HTMLElement[] {
  const id = item.id;
  const people = el(
    "div",
    "who",
    ...item.players.map((player) =>
      press(
        `${player.name} \u00d7`,
        `out-${id}-${player.id}`,
        () => void change({ do: "out", item: id, player: player.id }),
        { ask: `Remove ${player.name}?`, title: `Remove ${player.name}` },
      ),
    ),
  );
  const isMeeting = item.kind === "meeting";
  if (item.players.length === 0) {
    people.append(el("span", "dim", isMeeting ? "Nobody picked by name" : "No players yet"));
  }

  const acts = el("div", "acts");
  if (item.capacity === null || item.players.length < item.capacity) {
    const name = input(`in-${id}`, { list: "people", autocomplete: "off", maxlength: "200" });
    const add = () => void change({ do: "in", item: id, name: name.value }, [name.id]);
    onEnter(name, add);
    acts.append(
      field(isMeeting ? "Add a person" : "Add a player", name),
      press("Add", `ad-${id}`, add),
    );
  }
  if (isMeeting) {
    const openTo = openToSelect(`o-${id}`, item.openTo ?? "");
    openTo.addEventListener("change", () => {
      void change({ do: "openTo", item: id, openTo: openTo.value }, [openTo.id]);
    });
    acts.append(field("Open to", openTo));
  }
  const runner = input(`r-${id}`, {
    list: "people",
    autocomplete: "off",
    maxlength: "200",
    value: item.runner ?? "",
  });
  runner.addEventListener("change", () => {
    void change({ do: "runner", item: id, name: runner.value }, [runner.id]);
  });
  if (!isMeeting) acts.append(field("Runner", runner));
  if (item.state === "later") {
    const taken = new Set(
      view!
        .game!.items.filter((other) => other !== item && ["gathering", "on"].includes(other.state))
        .map(({ door }) => door),
    );
    const doors = Array.from({ length: view!.game!.doors }, (_, index) => index + 1)
      .filter((door) => door === item.door || !taken.has(door))
      .map((door) => [String(door), `Door ${door}`] as const);
    const door = select(
      `d-${id}`,
      item.door ? doors : [["", "None"], ...doors],
      item.door ? String(item.door) : "",
    );
    door.addEventListener("change", () => {
      void change({ do: "door", item: id, door: Number(door.value) }, [door.id]);
    });
    acts.append(field("Door", door));
  }
  return [people, acts];
}

function onEnter(node: HTMLElement, act: () => void): void {
  node.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    act();
  });
}

function row(item: RunItem): HTMLElement {
  const isOpen = openRow === item.id;
  const live = LONG.includes(item.state);
  const name = el(
    "button",
    "name",
    el("span", live ? "" : "dim", clockRange(item)),
    el("b", "", item.name),
    el("span", "dim", placeOf(item)),
    el(
      "span",
      item.state === "on" ? "ok" : "dim",
      rowLabel(item, view!.now, view!.own?.items[item.id]),
    ),
  );
  name.type = "button";
  name.id = `row-${item.id}`;
  name.setAttribute("aria-expanded", String(isOpen));
  name.addEventListener("click", () => {
    openRow = isOpen ? "" : item.id;
    sure = "";
    redraw(render);
  });
  return el("div", "srow", name, ...(isOpen ? [details(item)] : []));
}

const days = (items: RunItem[]) =>
  byDay(items).map((day) => el("section", "", el("h3", "", day.day), ...day.items.map(row)));

function fold(id: string, title: string, ...children: HTMLElement[]): HTMLElement {
  const node = el("details", "", el("summary", "", title), ...children);
  node.id = id;
  return node;
}

function addForm(): HTMLElement {
  const kind = select(
    "n-kind",
    [
      ["module", "Module"],
      ["scene", "Town scene"],
      ["social", "Social"],
      ["break", "Break"],
      ["meeting", "Private meeting"],
    ],
    "module",
  );
  const openTo = openToSelect("n-open", "");
  const openLabel = field("Open to", openTo);
  const name = input("n-name", { maxlength: "60", autocomplete: "off" });
  const where = input("n-where", { maxlength: "60", autocomplete: "off" });
  const whereText = document.createTextNode("Runner");
  const label = el("label", "", whereText, where);
  const setKind = () => {
    const isModule = kind.value === "module";
    openLabel.hidden = kind.value !== "meeting";
    label.hidden = !openLabel.hidden;
    whereText.data = isModule ? "Runner (optional)" : "Where";
    if (isModule) where.setAttribute("list", "people");
    else where.removeAttribute("list");
  };
  kind.addEventListener("change", setKind);
  setKind();
  // Run again once a redraw has put the picked kind back.
  queueMicrotask(setKind);
  const when = whenFields("n", null);
  const length = select(
    "n-length",
    [
      ["30", "30 min"],
      ["60", "1 hour"],
      ["90", "1 hour 30 min"],
      ["120", "2 hours"],
      ["180", "3 hours"],
      ["240", "4 hours"],
    ],
    "120",
  );
  return el(
    "div",
    "acts",
    field("Kind", kind),
    field("Name", name),
    label,
    openLabel,
    ...when.fields,
    field("Length", length),
    press("Add", "n-add", () => {
      void change(
        {
          do: "add",
          kind: kind.value,
          name: name.value,
          where: where.value,
          openTo: openTo.value,
          startsAt: when.read(),
          minutes: Number(length.value),
        },
        [name.id, where.id],
      );
    }),
  );
}

function setUp(upcoming: RunView["upcoming"]): HTMLElement {
  if (upcoming.length === 0) {
    return el("p", "dim", "No other online games are on the calendar.");
  }
  return el(
    "ul",
    "games",
    ...upcoming.map((game) =>
      el(
        "li",
        "",
        el("b", "", game.name),
        el("span", "dim", `${game.by}, ${dayName(dayKey(game.startsAt))}`),
        press("Set it up here", `host-${game.source}`, () => {
          void change({ do: "host", game: game.source });
        }),
      ),
    ),
  );
}

function link(words: string, href: string, cls = "other"): HTMLElement {
  const node = el("a", cls, words);
  node.href = href;
  return node;
}

const itemLink = ({ label, opens }: NonNullable<ItemPart["link"]>, isDue = false) =>
  link(label, opens, isDue ? "go" : "other");

/** It has the earlier games too, so it is there between games. */
const reportLink = () => link("Game report", "/chat/game/report");

/** The other screens staff run a game from. */
function otherScreens({ here = 0, own }: RunView): HTMLElement {
  const links = (isLast: boolean) =>
    (own?.links ?? [])
      .filter((one) => Boolean(one.isLast) === isLast)
      .map(({ label, opens }) => link(label, opens));
  return el(
    "div",
    "acts",
    link(`Who's here (${here})`, "/chat/game/here"),
    link("Message players", "/chat/game/messages"),
    ...links(false),
    reportLink(),
    ...links(true),
  );
}

function render(): void {
  if (!view) return;
  const { game, upcoming, people, word } = view;
  const parts: HTMLElement[] = [];
  if (note) parts.push(el("p", note.bad ? "note bad" : "note", note.text));
  if (!game) {
    parts.push(
      el("h2", "", "No game is set up"),
      el("p", "dim", "Pick an online game. Its modules and their times come along."),
      setUp(upcoming),
      el("div", "acts", link("Message players", "/chat/game/messages"), reportLink()),
    );
    if (word && word.lines.length > 0) {
      parts.push(
        el("h2", "", `Word in town from ${word.game}`),
        el("p", "dim", "It stays on the News Board until the next game is set up."),
        wordLines(word),
      );
    }
  } else {
    const names = el("datalist");
    names.id = "people";
    for (const name of people) {
      const option = el("option");
      option.value = name;
      names.append(option);
    }
    const say = input("say", {
      maxlength: "160",
      autocomplete: "off",
      placeholder: "Dinner is pushed back 15 minutes",
    });
    const tell = () => void change({ do: "tell", text: say.value }, [say.id]);
    onEnter(say, tell);
    const done = game.items.filter(({ state }) => state === "over");
    parts.push(
      el("h2", "", game.name),
      ...(game.troubles.length > 0
        ? [el("div", "troubles", ...game.troubles.map((line) => el("p", "", line)))]
        : []),
      el(
        "div",
        "acts",
        field("Tell everyone in the game", say, "wide"),
        press("Send", "tell", tell),
      ),
      ...(game.announcement
        ? [
            el(
              "div",
              "acts",
              el("span", "dim", `Players see: ${game.announcement}`),
              press("Take it down", "hush", () => void change({ do: "hush" })),
            ),
          ]
        : []),
      ...days(game.items.filter(({ state }) => state !== "over")),
      ...(done.length > 0 ? [fold("done", `Finished (${done.length})`, ...days(done))] : []),
      ...(word
        ? [
            fold(
              "word",
              word.lines.length > 0 ? `Word in town (${word.lines.length})` : "Word in town",
              el("div", "word", wordLines(word), ...wordPlaces(word)),
            ),
          ]
        : []),
      otherScreens(view),
      fold("add", "Add to the schedule", addForm()),
      fold("next", "Set up another game", setUp(upcoming)),
      names,
    );
  }
  byId("run").replaceChildren(...parts);
  document.body.dataset.state = "ok";
}

async function load(): Promise<void> {
  const read = await fetchScreen<RunView>("/chat/game/run.json");
  if (read.state === "ok") {
    // A redraw would shut a list somebody has open, so only news gets one.
    const isNews =
      JSON.stringify({ ...view, now: "" }) !== JSON.stringify({ ...read.body, now: "" });
    view = read.body;
    if (isNews) redraw(render);
  } else if (!view) {
    showScreenMessage(
      read.state === "signed_out"
        ? ["This is for staff", "Reload the game if you should be signed in as staff or a GM."]
        : ["We couldn't read the schedule", "Try again in a minute."],
      read.state === "signed_out" ? undefined : () => void load(),
    );
  }
}

if (typeof document !== "undefined" && document.getElementById("run")) {
  closeOnEscape();
  showScreenMessage(["Reading the schedule...", "One moment."]);
  void load();
  setInterval(() => void load(), POLL_MS);
}
