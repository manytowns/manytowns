/**
 * In-game table browser module: tarot, drawn at the game table (rp-game-table.ts). The server
 * holds the cards; a card that lies face down is not known here.
 */
import type { TableButton, TableLine } from "./rp-game-table.ts";
import { el } from "./rp-screen.ts";
import { ruleOf, type Rules } from "./rp-table-games.ts";

export interface TarotUpView {
  name: string;
  number: string;
  picture: string | null;
  isReversed: boolean;
  /** A few words on what it can mean. Only the reader gets them. */
  hint?: string;
}

export interface TarotCardView {
  place: string;
  /** From the left and the top, in cards; null for one that was laid down later. */
  at: readonly [x: number, y: number] | null;
  isAcross: boolean;
  /** Null while it lies face down. */
  up: TarotUpView | null;
}

export interface TarotSeatView {
  id: string;
  name: string;
  face: string | null;
  computer: boolean;
  isReader: boolean;
  left: boolean;
}

export interface TarotView {
  kind: "tarot";
  phase: "between" | "laid";
  /** Readings so far. */
  games: number;
  step: number;
  seats: TarotSeatView[];
  me: { id: string; isReader: boolean } | null;
  hasFreeSeat: boolean;
  spread: string;
  spreadName: string;
  /** What the reader can pick from. */
  spreads: Array<{ id: string; name: string }>;
  cards: TarotCardView[];
  /** How many more cards the reader can lay down. */
  more: number;
  back: string | null;
  isPixelArt: boolean;
  log: TableLine[];
}

/** For staff: what comes up next. */
export interface StackView {
  /** Not while cards are on the table. */
  canSet: boolean;
  places: string[];
  cards: Array<{ id: string; name: string }>;
  hasReversed: boolean;
  set: ReadonlyArray<{ card: string; isReversed: boolean } | null>;
}

export interface TarotPage {
  press(button: TableButton): void;
  /** Something changed that only this reader sees. */
  again(): void;
}

export const tarotName = (name: string, isReversed: boolean): string =>
  isReversed ? `${name}, reversed` : name;

/** What the reader can do now, and the line above the buttons. `open`: the card that is large. */
export function tarotChoices(
  view: TarotView,
  open: number | null = null,
): { say: string; buttons: TableButton[] } {
  const { me, games: game, step, cards } = view;
  const reader = view.seats.find(({ isReader }) => isReader);
  const asker = view.seats.find(({ isReader }) => !isReader);
  if (!me) {
    if (!view.hasFreeSeat) return { say: "You're watching. Both seats are taken.", buttons: [] };
    const label = reader ? "Sit down for a reading" : "Sit down to read the cards";
    return {
      say: "You're watching.",
      buttons: [{ id: "sit", label, main: true, move: { do: "sit" } }],
    };
  }
  const shuffle: TableButton = { id: "shuffle", label: "Shuffle", move: { do: "shuffle" } };
  if (!me.isReader) {
    if (!reader) {
      return {
        say: "The reader has left.",
        buttons: [
          { id: "seats", label: "Read the cards", main: true, move: { do: "seats", step } },
        ],
      };
    }
    if (view.phase === "between") {
      return {
        say: `Tell ${reader.name} what you want to know. You can shuffle first.`,
        buttons: [shuffle],
      };
    }
    return { say: `${reader.name} turns the cards over.`, buttons: [] };
  }
  if (view.phase === "between") {
    return {
      say: asker
        ? `Ask what ${asker.name} wants to know, and pick how to lay the cards.`
        : "Pick how to lay the cards. Somebody can still sit down across from you.",
      buttons: [
        { id: "lay", label: "Lay the cards", main: true, move: { do: "lay", game } },
        shuffle,
        ...(asker ? [{ id: "seats", label: "Trade seats", move: { do: "seats", step } }] : []),
      ],
    };
  }
  const next = cards.findIndex(({ up }) => up === null);
  const more = (label: string, to: number | null, main = false): TableButton => ({
    id: "more",
    label,
    main,
    move: { do: "more", game, has: cards.length, to },
  });
  const isOpen = open !== null && Boolean(cards[open]?.up);
  return {
    say:
      cards.length === 0
        ? "Lay down one card at a time."
        : next < 0
          ? "Every card is turned over."
          : "Tap a card to turn it over.",
    buttons: [
      ...(next < 0
        ? []
        : [
            {
              id: "turn",
              label: `Turn over: ${cards[next]!.place}`,
              main: true,
              move: { do: "turn", game, spot: next },
            },
          ]),
      ...(view.more > 0
        ? view.cards.some(({ at }) => at)
          ? [more(isOpen ? "One more for this card" : "One more card", isOpen ? open : null)]
          : [more("Lay down a card", null, next < 0)]
        : []),
      { id: "gather", label: "Gather the cards", move: { do: "gather", game } },
    ],
  };
}

/** How large the table for these cards is, in cards. */
export function tarotSize(cards: readonly TarotCardView[]): { across: number; down: number } {
  const places = cards.flatMap(({ at }) => (at ? [at] : []));
  return {
    across: Math.max(1, ...places.map(([x]) => x + 1)),
    down: Math.max(1, ...places.map(([, y]) => y + 1)),
  };
}

/** The card that is large on this screen, in which reading. */
let open: number | null = null;
let openIn = "";
/** What lay face up when it was drawn last, so that only what is new moves. */
let drawn: boolean[] | null = null;
const HINTS_OFF = "manytowns-tarot-hints-off";
let hasHints: boolean | undefined;

function readsHints(): boolean {
  try {
    hasHints ??= localStorage.getItem(HINTS_OFF) === null;
  } catch {
    hasHints ??= true;
  }
  return hasHints;
}

function switchHints(): void {
  hasHints = !readsHints();
  try {
    if (hasHints) localStorage.removeItem(HINTS_OFF);
    else localStorage.setItem(HINTS_OFF, "1");
  } catch {
    // Then it lasts until the screen is closed.
  }
}

function drawFace(up: TarotUpView | null, view: TarotView): HTMLElement {
  const url = up ? up.picture : view.back;
  const kind = `${up ? "up" : "down"}${up?.isReversed ? " reversed" : ""}`;
  const face = el("span", `tarot-card ${kind}${view.isPixelArt ? " pixels" : ""}`);
  if (url) {
    face.style.backgroundImage = `url("${encodeURI(url)}")`;
    face.classList.add("painted");
  } else if (up) {
    face.append(el("b", "", up.number), el("i", "", up.name));
  }
  return face;
}

function drawPlace(view: TarotView, spot: number, isNew: boolean, page: TarotPage): HTMLElement {
  const { place, up, isAcross, at } = view.cards[spot]!;
  const canTurn = !up && view.me?.isReader === true;
  const canPress = canTurn || up !== null;
  const node = el(
    canPress ? "button" : "div",
    `place${isAcross ? " across" : ""}${isNew ? " new" : ""}${open === spot ? " open" : ""}`,
    drawFace(up, view),
    ...(isAcross ? [] : [el("small", "", place)]),
  );
  if (at) {
    node.style.setProperty("--x", String(at[0]));
    node.style.setProperty("--y", String(at[1]));
  }
  const what = up ? tarotName(up.name, up.isReversed) : "face down";
  node.setAttribute("aria-label", `${place}: ${what}${canTurn ? ". Turn it over" : ""}`);
  if (!(node instanceof HTMLButtonElement)) {
    node.setAttribute("role", "img");
    return node;
  }
  node.type = "button";
  node.id = `place-${spot}`;
  node.addEventListener("click", () => {
    if (canTurn) {
      const move = { do: "turn", game: view.games, spot };
      return page.press({ id: "turn", label: "", move });
    }
    open = open === spot ? null : spot;
    page.again();
  });
  return node;
}

/** One card as large as it goes, with its name and what it can mean. */
function drawLarge(view: TarotView, spot: number, isNew: boolean, page: TarotPage): HTMLElement {
  const { place, up } = view.cards[spot]!;
  const face = drawFace(up, view);
  if (isNew) face.classList.add("new");
  const back = el("button", "", "See all cards");
  back.type = "button";
  back.id = "all-cards";
  back.addEventListener("click", () => {
    open = null;
    page.again();
  });
  const words: Node[] = [];
  if (up!.hint) {
    const hints = el("button", "", readsHints() ? "Hide hints" : "Show hint");
    hints.type = "button";
    hints.id = "hints";
    hints.addEventListener("click", () => {
      switchHints();
      page.again();
    });
    if (readsHints()) {
      words.push(el("p", "hint", up!.hint), el("small", "", "Only you see this."));
    }
    words.push(el("div", "acts", back, hints));
  } else words.push(el("div", "acts", back));
  const large = el(
    "section",
    "",
    face,
    el(
      "div",
      "",
      el("small", "", place),
      el("strong", "", tarotName(up!.name, up!.isReversed)),
      ...words,
    ),
  );
  large.id = "large";
  large.setAttribute("aria-live", "polite");
  return large;
}

function drawSeat(seat: TarotSeatView, view: TarotView): HTMLElement {
  const face = el("div", "face");
  if (seat.face) face.style.backgroundImage = `url("${encodeURI(seat.face)}")`;
  const you = seat.id === view.me?.id ? " (you)" : "";
  return el(
    "div",
    "seat",
    face,
    el("b", "", `${seat.name}${you}`),
    el("small", "", seat.isReader ? "Reads the cards" : "Wants to know"),
  );
}

function drawSpreads(view: TarotView, page: TarotPage): HTMLElement {
  const list = el(
    "div",
    "",
    ...view.spreads.map(({ id, name }) => {
      const pick = el("button", "", name);
      pick.type = "button";
      pick.id = `spread-${id}`;
      pick.setAttribute("aria-pressed", String(id === view.spread));
      pick.addEventListener("click", () =>
        page.press({ id: pick.id, label: name, move: { do: "spread", spread: id } }),
      );
      return pick;
    }),
  );
  list.id = "spreads";
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", "How to lay the cards");
  return list;
}

/** What is on the table: the deck before a reading, and then the cards. */
function drawCloth(view: TarotView, isNew: (spot: number) => boolean, page: TarotPage) {
  if (view.phase === "between") {
    const deck = el("div", "", ...[0, 1, 2].map(() => drawFace(null, view)));
    deck.id = "deck";
    deck.setAttribute("aria-hidden", "true");
    const pick = view.me?.isReader ? [drawSpreads(view, page)] : [el("p", "", view.spreadName)];
    return [deck, ...pick];
  }
  const { across, down } = tarotSize(view.cards);
  const all = view.cards.map((card, spot) => ({ card, spot }));
  const draw = (of: typeof all) => of.map(({ spot }) => drawPlace(view, spot, isNew(spot), page));
  const spread = el("div", "", ...draw(all.filter(({ card }) => card.at)));
  spread.id = "spread";
  spread.style.setProperty("--across", String(across));
  spread.style.setProperty("--down", String(down));
  const later = el("div", "", ...draw(all.filter(({ card }) => !card.at)));
  later.id = "later";
  return [spread, later].filter(({ childElementCount }) => childElementCount > 0);
}

export function drawTarot(
  view: TarotView,
  table: string,
  note: string,
  page: TarotPage,
): HTMLElement {
  const reading = `${table} ${view.games} ${view.phase}`;
  const before = openIn === reading ? drawn : null;
  if (openIn !== reading) open = null;
  const isUp = view.cards.map(({ up }) => up !== null);
  // Whoever comes in later sees the table as it is; a card that turns over is what all look at.
  const isFirst = drawn === null || !openIn.startsWith(`${table} `);
  const turned = isFirst ? -1 : isUp.map((now, spot) => now && !before?.[spot]).lastIndexOf(true);
  if (turned >= 0) open = turned;
  if (open !== null && !isUp[open]) open = null;
  openIn = reading;
  drawn = isUp;

  const seats = el("div", "", ...view.seats.map((seat) => drawSeat(seat, view)));
  seats.id = "others";
  const isNew = (spot: number): boolean =>
    before ? spot === turned || spot >= before.length : !isFirst;
  const cloth = el("div", "", ...drawCloth(view, isNew, page));
  cloth.id = "cards";
  const middle = el(
    "div",
    open === null ? "" : "has-large",
    cloth,
    ...(open === null ? [] : [drawLarge(view, open, open === turned, page)]),
  );
  middle.id = "reading";

  const { say, buttons } = tarotChoices(view, open);
  const line = el("p", note ? "note" : "", note || say);
  line.setAttribute("aria-live", "polite");
  const acts = buttons.map((one) => {
    const node = el("button", one.main ? "main" : "", one.label);
    node.type = "button";
    node.id = one.id;
    node.addEventListener("click", () => page.press(one));
    return node;
  });
  const foot = el("div", "", line, ...(acts.length > 0 ? [el("div", "acts", ...acts)] : []));
  foot.id = "me";
  const felt = el("div", "tarot", seats, middle, foot);
  felt.id = "felt";
  if (turned >= 0) {
    requestAnimationFrame(() =>
      document.getElementById("large")?.scrollIntoView({ block: "nearest" }),
    );
  }
  return felt;
}

/** For staff, beside the table: which cards come up in the next reading. */
export function drawStack(stack: StackView, page: TarotPage): HTMLElement {
  const fold = el("details", "", el("summary", "", "Set the next cards (staff)"));
  fold.id = "stack";
  if (!stack.canSet) {
    fold.append(el("p", "", "You can set them once these cards are gathered."));
    return fold;
  }
  const rows = stack.places.map((place, spot) => {
    const set = stack.set[spot] ?? null;
    const pick = el("select", "", new Option("Any card", ""));
    pick.append(...stack.cards.map(({ id, name }) => new Option(name, id)));
    pick.id = `stack-${spot}`;
    pick.value = set?.card ?? "";
    pick.dataset.was = pick.value;
    const over = el("input");
    over.type = "checkbox";
    over.id = `stack-over-${spot}`;
    over.defaultChecked = set?.isReversed === true;
    over.setAttribute("aria-label", `${place}: upside down`);
    return {
      pick,
      over,
      row: el(
        "div",
        "row",
        el("label", "", el("span", "", place), pick),
        ...(stack.hasReversed ? [el("label", "", over, "Upside down")] : []),
      ),
    };
  });
  const send = (cards: unknown[]) =>
    page.press({ id: "stack", label: "", path: "stack", move: { cards } });
  const save = el("button", "main", "Set them");
  save.type = "button";
  save.id = "stack-save";
  save.addEventListener("click", () =>
    send(
      rows.map(({ pick, over }) =>
        pick.value ? { card: pick.value, isReversed: over.checked } : null,
      ),
    ),
  );
  const clear = el("button", "", "Leave it to chance");
  clear.type = "button";
  clear.id = "stack-clear";
  clear.addEventListener("click", () => send([]));
  const isSet = stack.set.some(Boolean);
  fold.append(
    el(
      "p",
      "",
      isSet
        ? "These come up in the next reading. Only staff know."
        : "For a scene. Only staff see that you did it.",
    ),
    ...rows.map(({ row }) => row),
    el("div", "acts", save, ...(isSet ? [clear] : [])),
  );
  return fold;
}

/** How it goes, with the house rules of this table. */
export function tarotHow(rules: Rules): string[] {
  const isOver = ruleOf("tarot", { rules }, "reversed") === true;
  return [
    "One of you reads the cards, the other wants to know something. Say it out loud or in the chat: the game doesn't ask and keeps no note of it.",
    "The reader picks how to lay the cards, lays them face down and turns them over one by one. Everybody at the table sees them.",
    "What a card means is up to the reader. A few words help them, and nobody else sees those.",
    ...(isOver
      ? ["Half of the cards come upside down. They then mean less of the same, or the opposite."]
      : []),
    "The reader can lay down more cards, to say more about one that is there.",
    "The game shuffles. For a scene, staff can set which cards come up, and you aren't told when they do. Staff can look back at every reading.",
  ];
}
