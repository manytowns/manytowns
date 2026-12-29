/** In-game table browser module: the tournaments at the tables, for players and for staff. */
import { button, choice, input, valueOf } from "./rp-form.ts";
import { el } from "./rp-screen.ts";
import {
  gameKind,
  GAMES,
  seatsAt,
  titleOf,
  TOURNAMENT_NAME_MAX,
  TOURNAMENT_PRIZE_MAX,
  TOURNAMENT_ROUNDS,
  type GameId,
  type GameKind,
} from "./rp-table-games.ts";

export interface TournamentMatchView {
  id: string;
  /** `has`: chips or games won at the table it is played at; null before that. */
  people: Array<{ id: string; name: string; has: number | null }>;
  winner: string | null;
  isOn: boolean;
  /** The room it is played in now. */
  where: string | null;
}

export interface TournamentView {
  id: string;
  name: string;
  game: string;
  title: string;
  /** The house rules in one line. */
  rules: string;
  prize: string | null;
  state: "open" | "running" | "over" | "stopped";
  seats: number;
  wins: number;
  hasChips: boolean;
  people: Array<{ id: string; name: string }>;
  /** Who of them the reader is. */
  me: string | null;
  rounds: TournamentMatchView[][];
  winner: string | null;
  /** When it ended, or else when staff set it up. */
  at: string;
}

/** A match the reader has to play. */
export interface TournamentMine {
  id: string;
  tournament: string;
  game: string;
  others: string;
  /** Somebody has started it at a table already. */
  isOn: boolean;
}

/** What decides a match, in words. */
export function winsLine({ hasChips, wins }: Pick<TournamentView, "hasChips" | "wins">): string {
  if (hasChips) {
    return `The last one with chips goes through, or whoever has the most after ${TOURNAMENT_ROUNDS} rounds.`;
  }
  return wins === 1 ? "One game decides." : `The first to win ${wins} games goes through.`;
}

/** What the last rounds are called. */
export function roundName(round: number, rounds: ReadonlyArray<readonly unknown[]>): string {
  return rounds[round]!.length === 1 ? "Final" : `Round ${round + 1}`;
}

export interface TournamentPage {
  tournaments: readonly TournamentView[];
  mine: readonly TournamentMine[];
  isStaff: boolean;
  /** The games staff can pick from. */
  games: readonly GameId[];
  note: string;
  /** Staff are setting one up. */
  isMaking: boolean;
  make(on: boolean): void;
  act(body: Record<string, unknown>): void;
  /** Draw again, after another game was picked for a new one. */
  changed(): void;
  /** What goes back to the table; missing when there is no table behind this. */
  back?: () => void;
}

/** A button that asks once more before it does something that can't be undone. */
function sure(label: string, really: string, act: () => void): HTMLButtonElement {
  const node = button(label, () => {
    if (node.dataset.sure) return act();
    node.dataset.sure = "yes";
    node.textContent = really;
  });
  node.addEventListener("blur", () => {
    delete node.dataset.sure;
    node.textContent = label;
  });
  return node;
}

function drawMatch(
  match: TournamentMatchView,
  one: TournamentView,
  page: TournamentPage,
): HTMLElement {
  const { people, winner, isOn, where } = match;
  const isAlone = people.length === 1;
  const isMine = !winner && people.some(({ id }) => id === one.me);
  const rows = people.map(({ id, name, has }) => {
    const said = winner === id ? (isAlone ? "goes through" : "won") : null;
    const counts = has === null ? "" : `${has} ${one.hasChips ? "chips" : "won"}`;
    const row = el(
      "li",
      winner === id ? "won" : winner ? "lost" : "",
      el("span", "", id === one.me ? `${name} (you)` : name),
      el("small", "", said ?? (winner ? "" : counts)),
    );
    if (page.isStaff && !winner) {
      const out = sure("Take out", "Yes, take out", () =>
        page.act({ do: "out", id: one.id, who: id }),
      );
      out.id = `out-${match.id}-${id}`;
      out.setAttribute("aria-label", `Take out ${name}`);
      row.append(out);
    }
    return row;
  });
  const now = isOn
    ? where
      ? `Being played: ${where}`
      : "Being played now"
    : isMine
      ? "You play this one"
      : "Not started yet";
  return el(
    "div",
    `match${isMine ? " mine" : ""}`,
    el("ul", "", ...rows),
    ...(winner ? [] : [el("small", isOn ? "on" : "", now)]),
  );
}

function drawOne(one: TournamentView, page: TournamentPage): HTMLElement {
  const { state, people, rounds, me } = one;
  const count =
    people.length === 0
      ? "Nobody has"
      : people.length === 1
        ? "1 person has"
        : `${people.length} people have`;
  const about = [
    one.title,
    `${one.seats === 2 ? "two" : `up to ${one.seats}`} at a table`,
    ...(one.prize ? [`prize: ${one.prize}`] : []),
  ].join(", ");
  const acts: HTMLElement[] = [];
  const add = (node: HTMLButtonElement, what: string): void => {
    node.id = `${what}-${one.id}`;
    acts.push(node);
  };
  const act = (what: string) => () => page.act({ do: what, id: one.id });
  if (page.isStaff && (state === "open" || state === "running")) {
    add(sure("Call it off", "Yes, call it off", act("stop")), "stop");
  }
  if (state === "open") {
    if (me) add(button("Take my name off", act("leave")), "leave");
    if (page.isStaff && people.length > 1) {
      add(sure("Start it", `Start with ${people.length}`, act("start")), "begin");
    }
    if (!me) add(button("Sign up", act("join"), "main"), "join");
  } else if (state === "running" && page.mine.some(({ tournament }) => tournament === one.name)) {
    add(sure("Give up my place", "Yes, give it up", act("leave")), "leave");
  }
  const says =
    state === "open"
      ? `${count} signed up${me ? ", you too" : people.length === 0 ? " yet" : ""}. Staff start it.`
      : state === "running"
        ? winsLine(one)
        : "";
  const names = el(
    "p",
    "names",
    people.map(({ id, name }) => (id === me ? `${name} (you)` : name)).join(", "),
  );
  const bracket = el(
    "div",
    "rounds",
    ...rounds.map((matches, i) =>
      el(
        "section",
        "",
        el("h4", "", roundName(i, rounds)),
        el("div", "", ...matches.map((match) => drawMatch(match, one, page))),
      ),
    ),
  );
  bracket.id = `rounds-${one.id}`;
  return el(
    "article",
    "cup",
    el("h3", "", one.name),
    el("p", "quiet", `${about}.${one.rules ? ` ${one.rules}.` : ""}`),
    ...(one.winner ? [el("p", "winner", `${one.winner} won.`)] : []),
    ...(says ? [el("p", "", says)] : []),
    ...(state === "open" && people.length > 0 ? [names] : []),
    ...(rounds.length > 0 ? [bracket] : []),
    ...(acts.length > 0 ? [el("div", "acts", ...acts)] : []),
  );
}

const gamesFor = ({ games }: TournamentPage): GameKind[] =>
  GAMES.filter(
    ({ id, noTournament, isAgainstHouse }) =>
      games.includes(id) && !noTournament && !isAgainstHouse,
  );

/** Staff set up a new one. What they typed stays in the boxes while others change the page. */
function drawMaking(page: TournamentPage): HTMLElement {
  const games = gamesFor(page);
  const field = (label: string, node: HTMLElement) => {
    const words = el("label", "", label);
    words.htmlFor = node.id;
    return el("div", "field", words, node);
  };
  const picked = valueOf("cup-game") || games[0]!.id;
  const kind = gameKind(picked)!;
  const game = choice(
    "cup-game",
    games.map(({ id }) => [id, titleOf(id)] as const),
    picked,
  );
  game.addEventListener("change", () => page.changed());
  const most = seatsAt(kind.id);
  const seats = choice(
    "cup-seats",
    Array.from({ length: most - 1 }, (_, i) => [String(i + 2), String(i + 2)] as const),
    String(most),
  );
  const wins = choice("cup-wins", [
    ["1", "One game"],
    ["2", "First to win 2"],
    ["3", "First to win 3"],
  ]);
  const form = el(
    "form",
    "cup making",
    el("h3", "", "Set up a tournament"),
    field("Name", input("cup-name", "", { type: "text", maxLength: TOURNAMENT_NAME_MAX })),
    field("Game", game),
    ...(most > 2 ? [field("Most people at one table", seats)] : []),
    ...(kind.chips ? [] : [field("What decides a match", wins)]),
    field(
      "Prize, if there is one",
      input("cup-prize", "", { type: "text", maxLength: TOURNAMENT_PRIZE_MAX }),
    ),
    el(
      "p",
      "quiet",
      `Everybody in town can sign up. Matches are for fun, and you hand out the prize yourself.${
        kind.chips
          ? ` ${winsLine({ hasChips: true, wins: 1 })}`
          : most === 2
            ? " One of the two at each table goes through."
            : " One of each table goes through."
      }`,
    ),
    el(
      "div",
      "acts",
      button("Never mind", () => page.make(false)),
      el("button", "main", "Set it up"),
    ),
  );
  form.id = "making";
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    page.act({
      do: "create",
      name: valueOf("cup-name"),
      prize: valueOf("cup-prize"),
      game: valueOf("cup-game"),
      seats: Number(valueOf("cup-seats") || 2),
      wins: Number(valueOf("cup-wins") || 1),
    });
  });
  return form;
}

export function drawTournaments(page: TournamentPage): HTMLElement {
  const { tournaments, isStaff, isMaking, back } = page;
  const set = button("Set up a tournament", () => page.make(true));
  set.id = "set-up";
  const acts = [
    ...(back ? [button("Back to the table", back)] : []),
    ...(isStaff && !isMaking && gamesFor(page).length > 0 ? [set] : []),
  ];
  const waiting = page.mine.map(({ tournament, others, isOn }) =>
    el(
      "p",
      "due",
      `You play ${others} in ${tournament}. `,
      isOn ? "They're at a table already." : "Meet at any game table and start it there.",
    ),
  );
  const note = el("p", "note", page.note);
  note.setAttribute("role", "status");
  return el(
    "section",
    "cups",
    el("div", "top", el("h2", "", "Tournaments"), el("div", "acts", ...acts)),
    note,
    ...waiting,
    ...(isMaking ? [drawMaking(page)] : []),
    ...(tournaments.length === 0 && !isMaking
      ? [el("p", "quiet", "There's no tournament on right now.")]
      : tournaments.map((one) => drawOne(one, page))),
  );
}
