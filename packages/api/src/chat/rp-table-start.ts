/**
 * In-game table browser module: starting a game at an empty table. The games are on one
 * side; what goes with the picked one is on the other.
 */
import { STAKES_TEXT_MAX, type Stakes } from "./rp-game-table.ts";
import { drawCard } from "./rp-playing-cards.ts";
import { el } from "./rp-screen.ts";
import {
  EACH_MAX,
  gameKind,
  GAMES,
  titleOf,
  type GameId,
  isPlayedFor,
  type GameKind,
  type Setup,
  type TableHouse,
} from "./rp-table-games.ts";
import { decksToPick, inDeck } from "./rp-table-look.ts";

/** Line drawings, each the inside of a 32 by 32 picture. */
const ICONS: Record<GameId, string> = {
  "draw-poker":
    '<rect x="5" y="8" width="13" height="18" rx="2" transform="rotate(-10 11 17)"/><rect class="over" x="14" y="7" width="13" height="18" rx="2" transform="rotate(9 20 16)"/><path class="full" d="M20.500 12c3 3 4 4 3.500 6-.500 1.500-2 1.500-3 .500-1.500 1-3 .500-3-1 0-2 1-3 2.500-5.500z"/>',
  holdem:
    '<rect x="2" y="4" width="8" height="12" rx="1.500"/><rect x="12" y="4" width="8" height="12" rx="1.500"/><rect x="22" y="4" width="8" height="12" rx="1.500"/><rect class="over" x="8" y="15" width="10" height="14" rx="2" transform="rotate(-9 13 22)"/><rect class="over" x="15" y="15" width="10" height="14" rx="2" transform="rotate(8 20 22)"/>',
  "twenty-one":
    '<rect x="4" y="5" width="24" height="22" rx="3"/><path d="M9 13c0-4 6-4 6 0 0 3-6 4-6 8h6M20 12l2.500-2v11"/>',
  farkle:
    '<rect x="4" y="12" width="15" height="15" rx="3"/><rect class="over" x="15" y="4" width="13" height="13" rx="3" transform="rotate(14 21 10)"/><g class="full"><circle cx="8.500" cy="16.500" r="1.600"/><circle cx="14.500" cy="22.500" r="1.600"/><circle cx="11.500" cy="19.500" r="1.600"/><circle cx="21.500" cy="10.500" r="1.800"/></g>',
  "hearts-game":
    '<rect x="6" y="4" width="20" height="24" rx="3"/><path class="full" d="M16 22c-5-4-6.500-6-6.500-8.500 0-3.500 4.500-4.500 6.500-1.500 2-3 6.500-2 6.500 1.500 0 2.500-1.500 4.500-6.500 8.500z"/>',
  "liars-dice":
    '<path d="M8 5h16l3 17H5z"/><path d="M4 22h24"/><rect class="over" x="12" y="19" width="10" height="10" rx="2"/><g class="full"><circle cx="15" cy="22" r="1.300"/><circle cx="19" cy="26" r="1.300"/></g>',
  tarot:
    '<rect x="8" y="3" width="16" height="26" rx="2"/><circle cx="16" cy="16" r="3.500"/><path d="M16 8.500v1.500M16 22v1.500M10.800 16h.700M20.500 16h.700M12.500 12.500l.500.500M19 19l.500.500M19.500 12.500l-.500.500M13 19l-.500.500"/>',
  "crown-and-anchor":
    '<path d="M4 14V5l4.500 4L12 4l3.500 5L20 5v9z"/><path d="M22 17v11M18.500 20h7M15 23c1 4 4 5.500 7 5.500s6-1.500 7-5.500"/><circle cx="22" cy="15" r="2"/>',
  darts:
    '<circle cx="14" cy="18" r="11"/><circle cx="14" cy="18" r="6"/><circle class="full" cx="14" cy="18" r="2"/><path d="M14 18L25 7M22 6l1 4 4 1 3-4-4-1-1-4z"/>',
  "arm-wrestling":
    '<path d="M3 28h26M6 27l9-14M26 27l-9-14"/><rect class="over" x="11" y="5" width="10" height="10" rx="3"/><path d="M14 9h7M14 12h7"/>',
  roulette:
    '<circle cx="16" cy="16" r="12.500"/><circle cx="16" cy="16" r="6.500"/><path d="M16 3.500v6M16 22.500v6M3.500 16h6M22.500 16h6"/><circle class="full" cx="21.500" cy="8.500" r="2"/>',
  slots:
    '<rect x="4" y="6" width="21" height="20" rx="3"/><path d="M11 11v10M18 11v10M4 11h21M4 21h21M25 17h3.500V8"/><circle class="full" cx="28.500" cy="7" r="2"/>',
  raffle:
    '<path d="M4 9h24v5a2.500 2.500 0 0 0 0 5v5H4v-5a2.500 2.500 0 0 0 0-5z"/><path d="M20 9v3M20 15v3M20 21v3M9 14h6M9 19h4"/>',
  chess:
    '<path d="M10 26h13M11 26c0-6 6-7 6-11-3 0-4 3-6.500 3-2 0-3-2-2-4 2-3 3-6 7-7.500L17 4l3 3c5 2 6 10 2 19"/>',
  checkers:
    '<ellipse cx="16" cy="20" rx="11" ry="5"/><path d="M5 20v4c0 3 5 5 11 5s11-2 11-5v-4M5 13v5M27 13v5"/><ellipse class="over" cx="16" cy="12" rx="11" ry="5"/>',
  "four-in-a-row":
    '<rect x="4" y="4" width="24" height="24" rx="3"/><g class="full"><circle cx="10" cy="22" r="2.600"/><circle cx="16" cy="16" r="2.600"/><circle cx="22" cy="10" r="2.600"/></g><circle cx="22" cy="22" r="1.500"/><circle cx="16" cy="22" r="1.500"/>',
  backgammon:
    '<rect x="3" y="4" width="26" height="24" rx="2"/><path d="M16 4v24"/><path class="full" d="M5 6h4l-2 9zM10 6h4l-2 9zM18 26h4l-2-9zM23 26h4l-2-9z"/><circle cx="7" cy="23" r="2.500"/><circle cx="25" cy="9" r="2.500"/>',
  dominoes:
    '<rect x="4" y="3" width="12" height="22" rx="2.500"/><path d="M4 14h12"/><rect class="over" x="13" y="17" width="17" height="11" rx="2.500"/><path d="M21.500 17v11"/><g class="full"><circle cx="10" cy="8.500" r="1.600"/><circle cx="7.500" cy="17" r="1.500"/><circle cx="17.300" cy="22.500" r="1.500"/><circle cx="24.500" cy="20" r="1.300"/><circle cx="27" cy="25" r="1.300"/></g>',
  mancala:
    '<rect x="2" y="8" width="28" height="16" rx="6"/><circle cx="12" cy="13" r="2.300"/><circle cx="20" cy="13" r="2.300"/><circle cx="12" cy="20" r="2.300"/><circle cx="20" cy="20" r="2.300"/><g class="full"><circle cx="6.500" cy="14.500" r="1.300"/><circle cx="6.500" cy="18" r="1.300"/><circle cx="25.500" cy="16" r="1.300"/></g>',
  werewolf:
    '<path d="M5 4l6 5h10l6-5 1 12-6 5-6 8-6-8-6-5z"/><g class="full"><circle cx="11.500" cy="15" r="1.700"/><circle cx="20.500" cy="15" r="1.700"/><path d="M13.500 22h5L16 25z"/></g>',
};

export interface Chosen {
  game: GameId;
  worth: Stakes["kind"];
  /** What was picked for each game, so that looking at another one loses nothing. */
  setups: Partial<Record<GameId, Setup>>;
  /** The deck for any game with cards; without one, the usual cards. */
  deck?: string | undefined;
  /** Nobody else is near, so a game starts with a computer player. */
  isAlone?: boolean;
  /** The house has local currency to play against. */
  hasHouse?: boolean;
}

export const setupOf = ({ setups, isAlone }: Chosen, id: GameId): Setup =>
  (setups[id] ??= {
    rules: {},
    computers:
      gameKind(id)!.usualComputers ?? (isAlone ? Math.min(1, gameKind(id)!.mostComputers) : 0),
    hard: false,
    each: 0,
  });

/** Some rules need a house to play against. */
const isOffered = (
  { rules }: GameKind,
  { worth, hasHouse }: Pick<Chosen, "worth" | "hasHouse">,
  key: string,
): boolean =>
  rules.some(
    (rule) =>
      rule.key === key &&
      (!rule.onlyForCurrency || worth === "currency") &&
      (!rule.needsHouse || worth === "fun" || (worth === "currency" && hasHouse === true)),
  );

/** What is sent to the server, or the line that says what is still missing. */
export function whatToSend(
  chosen: Chosen,
  words: string,
  each: string,
): { game: GameId; stakes: Stakes; setup: Setup } | string {
  const { game, worth } = chosen;
  const kind = gameKind(game)!;
  const setup = setupOf(chosen, game);
  const text = words.trim();
  if (worth === "own" && !text) {
    if (kind.words) return kind.words.missing;
    return kind.chips ? "Write what you're playing for." : "Write what the loser owes.";
  }
  const isPaying = worth === "currency" && !kind.chips;
  if (isPaying && !(/^\d+$/u.test(each) && Number(each) > 0 && Number(each) <= EACH_MAX)) {
    return kind.words?.eachMissing ?? "Say how much each loser pays, in whole currency.";
  }
  return {
    game,
    stakes: { kind: worth, text: worth === "own" ? text : null },
    setup: {
      ...setup,
      rules: Object.fromEntries(
        Object.entries(setup.rules).filter(([key]) => isOffered(kind, chosen, key)),
      ),
      computers: worth === "fun" ? setup.computers : 0,
      each: isPaying ? Number(each) : 0,
      ...(kind.usesCards && chosen.deck !== undefined ? { deck: chosen.deck } : {}),
    },
  };
}

export interface StartPage {
  chosen: Chosen;
  /** What local currency is called at the game that is on; null where there is none. */
  currency: string | null;
  /** Local currency in the bag, once known, or the line that says why not. */
  purse: number | string | undefined;
  note: string;
  /** What staff set for this table, and the games that leaves. */
  house: TableHouse;
  games: readonly GameId[];
  /** The game moves currency by itself. */
  paysItself: boolean;
  /** What goes above everything, such as a match the reader has to play. */
  first: Node[];
  /** Buttons to other pages of this table. */
  other: Node[];
  /** Something was picked: draw again, and look in the bag when that matters now. */
  changed(): void;
  start(): void;
  /** Buttons that go left of the one that starts. */
  more: Node[];
}

function drawIcon(id: GameId): Node {
  const holder = document.createElement("template");
  holder.innerHTML = `<svg viewBox="0 0 32 32" aria-hidden="true">${ICONS[id]}</svg>`;
  return holder.content.firstElementChild!;
}

/** Move the choice to something this table has. */
export function keepToHouse(
  chosen: Chosen,
  { stakes }: Pick<TableHouse, "stakes">,
  games: readonly GameId[],
  hasCurrency: boolean,
): void {
  if (!games.includes(chosen.game)) chosen.game = games[0]!;
  const kind = gameKind(chosen.game)!;
  const canPick = (one: Stakes["kind"]): boolean =>
    stakes.includes(one) &&
    isPlayedFor(kind, one) &&
    (one !== "currency" || (hasCurrency && (!kind.isAgainstHouse || chosen.hasHouse === true)));
  if (!canPick(chosen.worth)) {
    chosen.worth = (["fun", "currency", "own"] as const).find(canPick) ?? "fun";
  }
}

export function drawStart(page: StartPage): HTMLElement {
  const { chosen, house } = page;
  const kind = gameKind(chosen.game)!;
  const setup = setupOf(chosen, kind.id);
  const isTwo = kind.mostComputers === 1;

  const radio = (name: string, id: string, on: boolean, act: () => void) => {
    const input = el("input");
    input.type = "radio";
    input.name = name;
    input.id = id;
    input.checked = on;
    input.addEventListener("change", () => {
      act();
      page.changed();
    });
    return input;
  };
  /** A question with a few answers next to each other. */
  const pick = <T>(
    key: string,
    label: Array<Node | string>,
    of: ReadonlyArray<readonly [value: T, label: string]>,
    on: T,
    act: (value: T) => void,
  ) => {
    const answers = el(
      "div",
      "opts",
      ...of.map(([value, text]) =>
        el(
          "label",
          "",
          radio(key, `${key}-${String(value)}`, on === value, () => act(value)),
          text,
        ),
      ),
    );
    const title = el("span", "", ...label);
    title.id = `${key}-label`;
    answers.setAttribute("role", "radiogroup");
    answers.setAttribute("aria-labelledby", title.id);
    return el("div", "opt", title, answers);
  };

  const here = GAMES.filter(({ id }) => page.games.includes(id));
  const games = here.flatMap(({ id, group, about }, i) => [
    ...(here[i - 1]?.group === group ? [] : [el("h3", "", group)]),
    el(
      "label",
      "",
      radio("what", `what-${id}`, chosen.game === id, () => (chosen.game = id)),
      drawIcon(id),
      el("span", "", titleOf(id), el("small", "", about)),
    ),
  ]);

  const worth = (which: Stakes["kind"], ...label: Array<Node | string>) =>
    el(
      "label",
      "",
      radio("worth", `worth-${which}`, chosen.worth === which, () => (chosen.worth = which)),
      el("span", "", ...label),
    );
  const bag =
    typeof page.purse === "number" ? `You have ${page.purse} in your bag.` : (page.purse ?? "");
  const settled = page.paysItself ? "paid after each round" : "settled after the game";
  const currency = kind.chips
    ? `A chip is 1, ${settled}. ${bag}`
    : `${settled[0]!.toUpperCase()}${settled.slice(1)}. ${bag}`;
  const most = Math.min(EACH_MAX, house.most ?? EACH_MAX);
  const each = el("input");
  Object.assign(each, { id: "each", type: "number", min: "1", max: String(most) });
  each.setAttribute("value", String(Math.min(2, most)));
  each.setAttribute(
    "aria-label",
    `Local currency ${kind.words ? "for a ticket" : "from each loser"}`,
  );
  const words = el("input");
  Object.assign(words, { id: "words", type: "text", maxLength: STAKES_TEXT_MAX });
  words.placeholder = kind.words
    ? kind.words.example
    : kind.chips
      ? "A night on watch for whoever loses most"
      : "A round of drinks";
  words.setAttribute(
    "aria-label",
    kind.words ? "The prize" : kind.chips ? "What you're playing for" : "What the loser owes",
  );
  // What was wrong is being put right.
  const mended = () => page.note && page.changed();
  for (const field of [each, words]) field.addEventListener("input", mended);
  const stakes = el(
    "fieldset",
    "",
    el(
      "legend",
      "",
      kind.words
        ? kind.words.ask
        : kind.chips
          ? "What is a chip worth?"
          : isTwo
            ? "What does the loser owe?"
            : "What does everybody else owe the winner?",
    ),
    ...(house.stakes.includes("fun") ? [worth("fun", "Nothing, just for fun")] : []),
    ...(house.stakes.includes("currency") &&
    kind.forCurrency &&
    page.currency &&
    (!kind.isAgainstHouse || chosen.hasHouse)
      ? [worth("currency", `Local currency (${page.currency})`, el("small", "", currency.trim()))]
      : []),
    ...(chosen.worth === "currency" && !kind.chips
      ? [
          el(
            "label",
            "each",
            each,
            house.most ? `${most} at most, ` : "",
            kind.words?.each ?? "from each loser",
          ),
        ]
      : []),
    ...(house.stakes.includes("own") && !kind.isAgainstHouse
      ? [worth("own", "Something you name")]
      : []),
    ...(chosen.worth === "own" ? [words] : []),
  );

  const how: Array<readonly [boolean, string]> = [
    [false, "Easy"],
    [true, "Hard"],
  ];
  const { fillsUpFrom } = kind;
  const counts = Array.from({ length: kind.mostComputers + 1 }, (_, n) => n)
    .filter((n) => n === 0 || !fillsUpFrom || n + 1 >= fillsUpFrom)
    .map((n) => {
      if (isTwo) return [n, ["No", "Yes"][n]!] as const;
      if (n === 0) return [n, fillsUpFrom ? "No" : "None"] as const;
      return [n, String(fillsUpFrom ? n + 1 : n)] as const;
    });
  const howMany = fillsUpFrom
    ? ["Fill the table up to", el("small", "", "Whoever sits down takes one of their seats.")]
    : [isTwo ? "Play the computer" : "How many"];
  const luck = kind.group === "Dice" ? [el("small", "", "Luck still decides a lot.")] : [];
  const computers = el(
    "fieldset",
    "",
    el("legend", "", "Computer players"),
    ...(chosen.worth === "fun"
      ? [
          pick("computers", howMany, counts, setup.computers, (n) => (setup.computers = n)),
          ...(setup.computers > 0 && !kind.isLuck && !fillsUpFrom
            ? [pick("hard", ["How good", ...luck], how, setup.hard, (hard) => (setup.hard = hard))]
            : []),
        ]
      : [el("p", "quiet", "They only play for fun.")]),
  );

  const picks = kind.rules.filter(({ key }) => isOffered(kind, chosen, key));
  const rules = picks.map(({ key, label, about, of, names, usual }) => {
    const value = setup.rules[key] ?? usual;
    if (names) {
      const options = [true, false].map((on) => [on, names[Number(on)]!] as const);
      return pick(`rule-${key}`, [label], options, value === true, (on) => {
        setup.rules[key] = on;
      });
    }
    if (of) {
      const options = of.map((n) => [n, n.toLocaleString("en-US")] as const);
      const words = [label, ...(about ? [el("small", "", about)] : [])];
      return pick(`rule-${key}`, words, options, value as number, (n) => (setup.rules[key] = n));
    }
    const box = el("input");
    box.type = "checkbox";
    box.id = `rule-${kind.id}-${key}`;
    box.defaultChecked = value === true;
    box.addEventListener("change", () => {
      setup.rules[key] = box.checked;
      page.changed();
    });
    return el("label", "", box, el("span", "", label, ...(about ? [el("small", "", about)] : [])));
  });

  const decks = (kind.usesCards ? decksToPick() : []).map(({ id, title }) => {
    const sample = inDeck(id, () => el("span", "sample", drawCard(null), drawCard("Ks", true)));
    sample.setAttribute("aria-hidden", "true");
    return el(
      "label",
      "",
      radio("deck", `deck-${id ?? "usual"}`, chosen.deck === id, () => (chosen.deck = id)),
      sample,
      el("span", "", title),
    );
  });

  const start = el("button", "main", kind.hasNoWinner ? "Sit down" : "Start the game");
  start.type = "button";
  start.id = "start";
  start.addEventListener("click", () => page.start());
  const list = el("fieldset", "", el("legend", "", "Game"), el("div", "", ...games));
  list.id = "games";
  return el(
    "section",
    "start",
    el("div", "top", el("h2", "", "Start a game"), el("div", "acts", ...page.other)),
    ...(house.words ? [el("p", "words", house.words)] : []),
    ...(house.most && kind.chips
      ? [el("p", "quiet", `Nobody bets more than ${house.most} at a time here.`)]
      : []),
    ...page.first,
    el(
      "div",
      "sides",
      list,
      el(
        "div",
        "",
        ...(decks.length > 0
          ? [el("fieldset", "", el("legend", "", "Cards"), el("div", "opts decks", ...decks))]
          : []),
        ...(kind.hasNoWinner ? [] : [stakes]),
        ...(kind.mostComputers > 0 ? [computers] : []),
        el("fieldset", "", el("legend", "", "House rules"), ...rules),
      ),
    ),
    el(
      "div",
      "end",
      el(
        "p",
        page.note ? "note" : "quiet",
        page.note || "Everybody sees this before they sit down. It stays until the table closes.",
      ),
      el("div", "acts", ...page.more, start),
    ),
  );
}
