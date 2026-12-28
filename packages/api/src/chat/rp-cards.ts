/**
 * In-game plot cards browser module. A player reads the card they are standing at;
 * staff get every card, with where it lies, and place, move, pick up and edit them.
 *
 * Runs in the page served at /chat/cards. The card to open is named after "#" by the
 * room script. The server decides what each reader is sent (plot-cards.ts).
 */
import { withA } from "./rp-grammar.ts";
import { withIcon } from "./rp-icons.ts";
import {
  byId,
  closeOnEscape,
  el,
  fetchScreen,
  postScreen,
  redraw,
  roomTokenHeader,
  showScreenMessage,
  wa,
} from "./rp-screen.ts";

/** A card as one player reads it. A part's text is null until they open it. */
export interface CardRead {
  id: string;
  front: string;
  /** Whether the game could say what this reader has; if not, `unsure` is why. */
  lores: "ok" | "unknown";
  unsure?: string;
  /** What opening one part takes: so many `of` something. */
  cost: number;
  of?: string;
  /** Why this reader sees it, when not everybody does. */
  some?: string;
  /** `lore` is the key of the game's that opens it. */
  parts: Array<{ lore: string; text: string | null; mine: boolean }>;
}

/** Something a card can look like: a mark on the ground, or one of the town's NPCs. */
export interface CardLook {
  id: string;
  name: string;
  isPerson?: boolean;
}

export interface StaffCard {
  id: string;
  name: string;
  front: string;
  more: Array<{ lore: string; text: string }>;
  room: { path: string; name: string } | null;
  x: number | null;
  y: number | null;
  look: string;
  seenLore: string | null;
  seenBy: Array<{ id: string; name: string }>;
  /** Who it is for, in words. Null: everybody. */
  for: string | null;
  readBy: Array<{ name: string; lores: string[] }>;
}

export type CardsView =
  | { staff: false; card: CardRead | null }
  | {
      staff: true;
      cards: StaffCard[];
      here: { path: string; name: string };
      /** What a part can be for, and what one of those is called. */
      lores: string[];
      keyName: string;
      looks: CardLook[];
      /** The characters in the game now. */
      people: Array<{ id: string; name: string; isNear?: boolean }>;
    };

export interface RoomPicture {
  cols: number;
  rows: number;
  tileWidth: number;
  layers: Array<{ data: number[] }>;
  tilesets: Array<{
    firstgid: number;
    columns: number;
    tileWidth: number;
    tileHeight: number;
    margin: number;
    spacing: number;
    imageIndex: number;
  }>;
}

// ── Pure helpers ────────────────────────────────────────────────────────────

/** Where a card lies, who it is for and how many have read it, in a line. */
export function whereLine(card: Pick<StaffCard, "room" | "readBy" | "for">): string {
  const place = card.room ? `In ${card.room.name}` : "Not placed";
  const where = card.for === null ? place : `${place}. Only ${card.for}`;
  return card.readBy.length > 0 ? `${where}. Read by ${card.readBy.length}` : where;
}

/** Everybody a card can be for: the ones it is for already, then who is here, nearest first. */
export function pickable(
  card: Pick<StaffCard, "seenBy"> | undefined,
  people: Extract<CardsView, { staff: true }>["people"],
): Array<{ id: string; name: string; where: string; isPicked: boolean }> {
  const picked = card?.seenBy ?? [];
  const here = [...people].sort(
    (a, b) => Number(!!b.isNear) - Number(!!a.isNear) || a.name.localeCompare(b.name),
  );
  const whereIs = (id: string) => {
    const one = here.find((person) => person.id === id);
    return !one ? "not in the game" : one.isNear ? "in this room" : "in another room";
  };
  return [...picked, ...here.filter(({ id }) => !picked.some((one) => one.id === id))].map(
    ({ id, name }) => ({ id, name, where: whereIs(id), isPicked: picked.some((p) => p.id === id) }),
  );
}

/** How many tiles of the room the placing picture shows around the person placing. */
export const WINDOW_TILES = { cols: 22, rows: 16 };

/**
 * The part of the room to show, in tiles, around a spot in map pixels: as much as the
 * window holds, kept inside the room.
 */
export function windowAround(
  spot: { x: number; y: number },
  room: Pick<RoomPicture, "cols" | "rows" | "tileWidth">,
): { col: number; row: number; cols: number; rows: number } {
  const cols = Math.min(WINDOW_TILES.cols, room.cols);
  const rows = Math.min(WINDOW_TILES.rows, room.rows);
  const fit = (centre: number, size: number, most: number) =>
    Math.max(0, Math.min(most - size, Math.round(centre / room.tileWidth - size / 2)));
  return { col: fit(spot.x, cols, room.cols), row: fit(spot.y, rows, room.rows), cols, rows };
}

// ── Screen ──────────────────────────────────────────────────────────────────

const FLIP = 0xe0000000;
let view: CardsView | undefined;
let openId = typeof location === "undefined" ? "" : location.hash.slice(1);
type Seen = "all" | "lore" | "people";
let mode: "" | "edit" | "place" = "";
/** The parts of the card being edited, while the form is open. */
let parts = 0;
/** Who the card being edited is for, once somebody changed it. */
let seen: Seen | undefined;
let sure = false;
let note: { text: string; bad: boolean } | undefined;
let picture: { room: RoomPicture; images: HTMLImageElement[] } | null | undefined;
let me: { x: number; y: number } | undefined;

const staffCard = () => (view?.staff ? view.cards.find(({ id }) => id === openId) : undefined);

function button(label: Node | string, id: string, act: () => void, cls = ""): HTMLButtonElement {
  const node = el("button", cls, label);
  node.type = "button";
  node.id = id;
  node.addEventListener("click", act);
  return node;
}

/** Tell the others' games to look, so a card shows or goes at once. */
const tellRoom = () =>
  void wa()
    ?.event?.broadcast?.("manytowns-game", null)
    ?.catch?.(() => {});

async function send(path: string, body: object, then: "" | "list" = ""): Promise<boolean> {
  const answer = await postScreen<CardsView & { message?: string; id?: string }>(
    `/chat/cards${path}`,
    body,
  );
  sure = false;
  if (answer.ok) {
    view = answer.body;
    note = answer.body.message ? { text: answer.body.message, bad: false } : undefined;
    if (answer.body.id) openId = answer.body.id;
    if (then === "list") openId = "";
    mode = "";
    tellRoom();
  } else {
    note = { text: answer.message, bad: true };
  }
  redraw(render);
  return answer.ok;
}

function paper(front: string, more: Array<Node | string>): HTMLElement {
  return el("div", "paper", el("p", "", front), ...more);
}

function renderReader(card: CardRead): HTMLElement[] {
  const more = card.parts.map(({ lore, text, mine }) => {
    const part = el("div", "part");
    if (text !== null) part.append(el("b", "", lore), el("p", "", text));
    else if (mine) {
      part.append(
        el("b", "", lore),
        button(
          card.cost > 0 ? `Read it for ${card.cost} ${card.of}` : "Read it",
          `read-${lore}`,
          () => void send("/read", { card: card.id, lore }),
          "go",
        ),
      );
    } else part.append(el("b", "", withIcon("lock", lore)));
    return part;
  });
  const shut = card.parts.some(({ text }) => text === null);
  return [
    ...(card.some ? [el("p", "dim", card.some)] : []),
    paper(card.front, more),
    ...(shut && card.unsure
      ? [el("p", "dim", `${card.unsure}, so the rest stays shut for now.`)]
      : []),
  ];
}

async function loadPicture(): Promise<void> {
  if (picture !== undefined) return;
  picture = null;
  const read = await fetchScreen<RoomPicture & { available: boolean }>("/chat/cards/room.json");
  if (read.state !== "ok" || !read.body.available) return;
  const room = read.body;
  const headers = await roomTokenHeader();
  try {
    const images = await Promise.all(
      room.tilesets.map(async ({ imageIndex }) => {
        const response = await fetch(`/chat/cards/tileset.png?i=${imageIndex}`, { headers });
        if (!response.ok) throw new Error("tileset");
        const image = new Image();
        image.src = URL.createObjectURL(await response.blob());
        await image.decode();
        return image;
      }),
    );
    picture = { room, images };
  } catch {
    // Without the art the picture is a plain ground with the dots on it.
    picture = { room, images: [] };
  }
  if (mode === "place") redraw(render);
}

/** The room around the person placing, with the cards already there and where they stand. */
function placing(card: StaffCard, here: { path: string }): HTMLElement[] {
  void loadPicture();
  const spot = me ?? { x: 0, y: 0 };
  const canvas = el("canvas", "pick");
  canvas.id = "pick";
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "The room around you. Click where the card goes.");
  const room = picture?.room;
  if (room) {
    const size = room.tileWidth;
    const win = windowAround(spot, room);
    canvas.width = win.cols * size;
    canvas.height = win.rows * size;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = "#806c55";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const sets = [...room.tilesets].sort((a, b) => a.firstgid - b.firstgid);
    for (const layer of picture!.images.length > 0 ? room.layers : []) {
      for (let row = win.row; row < win.row + win.rows; row += 1) {
        for (let col = win.col; col < win.col + win.cols; col += 1) {
          const gid = (layer.data[row * room.cols + col] ?? 0) & ~FLIP;
          const set = sets.findLast((one) => one.firstgid <= gid);
          const image = set && picture!.images[set.imageIndex];
          if (!gid || !set || !image) continue;
          const local = gid - set.firstgid;
          ctx.drawImage(
            image,
            set.margin + (local % set.columns) * (set.tileWidth + set.spacing),
            set.margin + Math.floor(local / set.columns) * (set.tileHeight + set.spacing),
            set.tileWidth,
            set.tileHeight,
            (col - win.col) * size,
            (row - win.row) * size,
            size,
            size,
          );
        }
      }
    }
    const dot = (x: number, y: number, fill: string) => {
      ctx.beginPath();
      ctx.arc(x - win.col * size, y - win.row * size, size / 4, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#1a1208";
      ctx.stroke();
    };
    if (view?.staff) {
      for (const other of view.cards) {
        if (other.id !== card.id && other.room?.path === here.path) {
          dot(other.x!, other.y!, "#d99a3d");
        }
      }
    }
    if (me) dot(me.x, me.y, "#ffffff");
    canvas.addEventListener("click", (event) => {
      const box = canvas.getBoundingClientRect();
      const x =
        Math.round(((event.clientX - box.left) / box.width) * canvas.width) + win.col * size;
      const y =
        Math.round(((event.clientY - box.top) / box.height) * canvas.height) + win.row * size;
      void send("/place", { card: card.id, x, y });
    });
  }
  return [
    el("p", "", room ? "Click where it goes." : "Reading the room..."),
    canvas,
    el(
      "p",
      "dim",
      "White is you. Amber is another card. To place it further off, walk there first.",
    ),
    el(
      "div",
      "acts",
      button(
        "Where I stand",
        "stand",
        () => void (me && send("/place", { card: card.id, x: me.x, y: me.y + 24 })),
      ),
    ),
  ];
}

type Option = [value: string, label: string];
function select(
  id: string,
  value: string,
  ...options: Array<Option | { group: string; options: Option[] }>
): HTMLSelectElement {
  const one = ([given, label]: Option) => {
    const option = el("option", "", label);
    option.value = given;
    return option;
  };
  const box = el(
    "select",
    "",
    ...options.map((entry) => {
      if (Array.isArray(entry)) return one(entry);
      const group = el("optgroup", "", ...entry.options.map(one));
      group.label = entry.group;
      return group;
    }),
  );
  box.id = id;
  box.value = value;
  box.dataset.was = box.value;
  return box;
}

const seenOf = (card: StaffCard | undefined): Seen =>
  card?.seenLore ? "lore" : card && card.for !== null ? "people" : "all";

/** Who sees the card, and the key or the people when it is not for everybody. */
function whoSees(
  card: StaffCard | undefined,
  { lores, keyName, people }: Extract<CardsView, { staff: true }>,
): HTMLElement[] {
  const now = seen ?? seenOf(card);
  const who = select(
    "c-seen",
    now,
    ["all", "Everybody"],
    ...(lores.length > 0 ? [["lore", `Characters with ${withA(keyName)}`] as Option] : []),
    ["people", "Characters I pick"],
  );
  who.addEventListener("change", () => {
    seen = who.value as Seen;
    redraw(render);
  });
  const picker = el("label", "", "Who sees it", who);
  if (now === "lore") {
    const lore = select(
      "c-seen-lore",
      card?.seenLore ?? "",
      ["", `Pick ${withA(keyName)}`],
      ...lores.map((name): Option => [name, name]),
    );
    lore.setAttribute("aria-label", `The ${keyName} that notices it`);
    return [picker, lore];
  }
  if (now !== "people") return [picker];
  const rows = pickable(card, people).map(({ id, name, where, isPicked }) => {
    const tick = el("input");
    tick.type = "checkbox";
    tick.id = `c-who-${id}`;
    tick.name = "c-who";
    tick.value = id;
    tick.defaultChecked = isPicked;
    return el("label", "tick", tick, el("span", "", name, el("span", "dim", `, ${where}`)));
  });
  return [
    picker,
    rows.length > 0
      ? el("div", "box", ...rows)
      : el("p", "dim", "No players are in the game now. Pick them once they are."),
  ];
}

function editing(
  card: StaffCard | undefined,
  staff: Extract<CardsView, { staff: true }>,
): HTMLElement[] {
  const { lores, keyName, looks } = staff;
  const field = (label: string, control: HTMLElement) => el("label", "", label, control);
  const name = el("input");
  name.id = "c-name";
  name.maxLength = 80;
  name.defaultValue = card?.name ?? "";
  const front = el("textarea");
  front.id = "c-front";
  front.rows = 6;
  front.maxLength = 1000;
  front.defaultValue = card?.front ?? "";
  const more = Array.from({ length: parts }, (_, index) => {
    const was = card?.more[index];
    const lore = select(
      `c-lore-${index}`,
      was?.lore ?? "",
      ["", `Pick ${withA(keyName)}`],
      ...lores.map((one): Option => [one, one]),
    );
    lore.setAttribute("aria-label", keyName);
    const text = el("textarea");
    text.id = `c-text-${index}`;
    text.rows = 3;
    text.maxLength = 1000;
    text.placeholder = `What that ${keyName} adds`;
    text.setAttribute("aria-label", text.placeholder);
    text.defaultValue = was?.text ?? "";
    return el("div", "box", lore, text);
  });
  const named = (isPerson: boolean) =>
    looks.filter((one) => !!one.isPerson === isPerson).map(({ id, name }): Option => [id, name]);
  const people = named(true);
  const look = select(
    "c-look",
    card?.look ?? "paper",
    ...named(false),
    ...(people.length > 0 ? [{ group: "An NPC, standing there", options: people }] : []),
  );
  const read = () => ({
    ...(card ? { card: card.id } : {}),
    name: name.value,
    front: front.value,
    look: look.value,
    seen: byId<HTMLSelectElement>("c-seen").value,
    seenLore: document.querySelector<HTMLSelectElement>("#c-seen-lore")?.value,
    seenBy: [...document.querySelectorAll<HTMLInputElement>("[name=c-who]:checked")].map(
      ({ value }) => value,
    ),
    more: more.map((_, index) => ({
      lore: byId<HTMLSelectElement>(`c-lore-${index}`).value,
      text: byId<HTMLTextAreaElement>(`c-text-${index}`).value,
    })),
  });
  return [
    field("Name, for staff", name),
    field("What it looks like", look),
    ...whoSees(card, staff),
    field("What they read", front),
    ...more,
    ...(lores.length > 0
      ? [
          el(
            "div",
            "acts",
            button(`Add a part for ${withA(keyName)}`, "c-more", () => {
              parts += 1;
              redraw(render);
            }),
          ),
        ]
      : []),
    el(
      "div",
      "acts",
      button("Save", "c-save", () => void send("/save", read()), "go"),
      ...(card
        ? [
            button(
              sure ? "Yes, throw it away" : "Throw it away",
              "c-remove",
              () => {
                if (sure) void send("/remove", { card: card.id }, "list");
                else {
                  sure = true;
                  redraw(render);
                }
              },
              sure ? "sure" : "",
            ),
          ]
        : []),
    ),
  ];
}

function renderStaff(staff: Extract<CardsView, { staff: true }>): {
  title: string;
  back: boolean;
  body: HTMLElement[];
} {
  const card = staffCard();
  if (mode === "edit") {
    return {
      title: card ? "Edit the card" : "New card",
      back: true,
      body: editing(card, staff),
    };
  }
  if (!card) {
    const rows = staff.cards.map((one) => {
      const row = button(
        el("b", "", one.name),
        `card-${one.id}`,
        () => {
          openId = one.id;
          note = undefined;
          redraw(render);
        },
        "row",
      );
      row.append(el("span", one.room ? "ok" : "dim", withIcon("pin", whereLine(one))));
      return row;
    });
    return {
      title: "Plot cards",
      back: false,
      body: [
        el(
          "div",
          "acts",
          button(
            "New card",
            "new",
            () => {
              openId = "";
              mode = "edit";
              parts = 0;
              seen = undefined;
              note = undefined;
              redraw(render);
            },
            "go",
          ),
        ),
        ...(rows.length > 0
          ? [el("div", "", ...rows)]
          : [el("p", "dim", "No cards yet. Write one, then place it where players will find it.")]),
      ],
    };
  }
  if (mode === "place") return { title: card.name, back: true, body: placing(card, staff.here) };
  const isHere = card.room?.path === staff.here.path;
  const acts = el(
    "div",
    "acts",
    button(
      withIcon("pin", !card.room ? "Place" : isHere ? "Move" : "Move here"),
      "place",
      () => {
        mode = "place";
        note = undefined;
        redraw(render);
      },
      card.room ? "" : "go",
    ),
  );
  if (card.room) {
    acts.append(
      button(withIcon("up", "Pick up"), "up", () => void send("/pickup", { card: card.id })),
    );
  }
  acts.append(
    button(withIcon("pen", "Edit"), "edit", () => {
      mode = "edit";
      parts = card.more.length;
      seen = undefined;
      sure = false;
      note = undefined;
      redraw(render);
    }),
  );
  return {
    title: card.name,
    back: true,
    body: [
      el(
        "p",
        card.room ? "ok" : "dim",
        withIcon("pin", card.room ? `In ${card.room.name}` : "Not placed"),
      ),
      ...(card.for === null ? [] : [el("p", "", withIcon("lock", `Only ${card.for}`))]),
      acts,
      paper(
        card.front,
        card.more.map(({ lore, text }) => el("div", "part", el("b", "", lore), el("p", "", text))),
      ),
      ...(card.readBy.length > 0
        ? [
            el(
              "div",
              "",
              el("h3", "", "Read by"),
              ...card.readBy.map(({ name, lores }) =>
                el(
                  "p",
                  "",
                  name,
                  ...(lores.length > 0 ? [el("span", "dim", `, with ${lores.join(" and ")}`)] : []),
                ),
              ),
            ),
          ]
        : []),
    ],
  };
}

function render(): void {
  if (!view) return;
  let screen: { title: string; back: boolean; body: HTMLElement[] };
  if (view.staff) screen = renderStaff(view);
  else if (view.card)
    screen = { title: "A closer look", back: false, body: renderReader(view.card) };
  else {
    showScreenMessage(["Nothing here", "Whatever was here has been picked up."]);
    return;
  }
  byId("title").textContent = screen.title;
  byId("back").hidden = !screen.back;
  byId("cards").replaceChildren(
    ...(note ? [el("p", note.bad ? "note bad" : "note", note.text)] : []),
    ...screen.body,
  );
  document.body.dataset.state = "ok";
}

async function load(): Promise<void> {
  const read = await fetchScreen<CardsView>(`/chat/cards.json?card=${encodeURIComponent(openId)}`);
  if (read.state !== "ok") {
    showScreenMessage(
      read.state === "signed_out"
        ? ["You're signed out", "Reload the game to sign in again."]
        : ["We couldn't read the card", "Try again in a minute."],
      read.state === "signed_out" ? undefined : () => void load(),
    );
    return;
  }
  view = read.body;
  try {
    me = await wa()?.player?.getPosition?.();
  } catch {
    // Without a place to stand, only the picture places a card.
  }
  redraw(render);
}

if (typeof document !== "undefined" && document.getElementById("cards")) {
  closeOnEscape();
  byId("back").addEventListener("click", () => {
    if (mode && staffCard()) mode = "";
    else {
      mode = "";
      openId = "";
    }
    sure = false;
    note = undefined;
    redraw(render);
  });
  showScreenMessage(["One moment...", "Reading the card."]);
  void load();
}
