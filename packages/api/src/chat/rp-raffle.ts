/**
 * In-game table browser module: a raffle, drawn at the game table (rp-game-table.ts).
 * Whoever starts it runs it. The others take tickets, and the server draws the winners.
 */
import type { Stakes, TableButton, TableLine, TableMode } from "./rp-game-table.ts";
import { el } from "./rp-screen.ts";
import { num, ruleOf, type Rules } from "./rp-table-games.ts";

export interface RaffleSeatView {
  id: string;
  name: string;
  face: string | null;
  computer: boolean;
  tickets: number;
  left: boolean;
}

export interface RaffleView {
  kind: "raffle";
  phase: "open" | "drawn";
  /** Raffles at this table, with this one. */
  games: number;
  step: number;
  /** Whoever runs it. */
  host: { id: string; name: string };
  seats: RaffleSeatView[];
  /** Tickets out. */
  tickets: number;
  /** `numbers`: the reader's own tickets. `most`: how many more they can take now. */
  me: { id: string; isHost: boolean; numbers: number[]; most: number } | null;
  /** Enough people have a ticket. */
  canDraw: boolean;
  /** In the order they were drawn. `won`: local currency, or 0 when the prize is something else. */
  winners: Array<{ id: string; name: string; ticket: number; won: number }>;
  hasFreeSeat: boolean;
  log: TableLine[];
}

export interface RaffleReader {
  mode: TableMode;
  stakes: Stakes;
  rules: Rules;
}

const ticketsLine = (tickets: number): string =>
  `${num(tickets)} ${tickets === 1 ? "ticket" : "tickets"}`;
/** What the whole of it is worth, where tickets cost something. */
export const potOf = ({ tickets }: RaffleView, { each = 0 }: Stakes): number => tickets * each;

/** What the reader can do now, and the line above the buttons. */
export function raffleChoices(
  view: RaffleView,
  { mode, stakes }: RaffleReader,
): { say: string; buttons: TableButton[] } {
  const { me, games: game, phase, host } = view;
  const cost = (n: number): string =>
    stakes.each ? ` for ${num(n * stakes.each)} local currency` : "";
  if (!me) {
    if (phase === "drawn") return { say: "This raffle is over.", buttons: [] };
    if (!view.hasFreeSeat) return { say: "No more people can take part.", buttons: [] };
    return {
      say: "",
      buttons: [{ id: "sit", label: "Take part", main: true, move: { do: "sit" } }],
    };
  }
  if (mode === "leave") {
    return {
      say: view.canDraw
        ? "You run this raffle. If you leave, the draw happens right away."
        : "You run this raffle. If you leave now, it ends without a draw.",
      buttons: [
        { id: "stay", label: "Stay", main: true, mode: null },
        { id: "go", label: "Leave", move: { do: "leave" } },
      ],
    };
  }
  if (phase === "drawn") {
    if (!me.isHost) return { say: "", buttons: [] };
    return {
      say: "",
      buttons: [
        { id: "again", label: "Start another one", main: true, move: { do: "again", game } },
      ],
    };
  }
  const own = me.numbers.length;
  const some = [1, 5, 10].filter((n) => n <= me.most);
  const take = some.map((n, i) => ({
    id: `take-${n}`,
    label: i ? `${n}${cost(n)}` : `Take a ticket${cost(1)}`,
    spoken: `Take ${ticketsLine(n)}${cost(n)}`,
    main: i === 0 && !(me.isHost && view.canDraw),
    move: { do: "take", tickets: n, game, had: own },
  }));
  const back: TableButton[] = own
    ? [{ id: "back", label: "Give mine back", move: { do: "return", game } }]
    : [];
  if (me.isHost) {
    return {
      say: view.canDraw
        ? "Draw when everybody who wants a ticket has one."
        : "You run this raffle. You can draw once two people have a ticket.",
      buttons: [
        {
          id: "draw",
          label: "Draw now",
          main: view.canDraw,
          off: !view.canDraw,
          move: { do: "draw", game },
        },
        ...take,
        ...back,
      ],
    };
  }
  const wait = `${host.name} does the draw. You don't have to stay for it.`;
  return {
    say: own ? wait : me.most ? "" : "You can't take a ticket.",
    buttons: [...take, ...back],
  };
}

/** Prizes, in a line. */
export function prizeLine(view: RaffleView, { stakes, rules }: Omit<RaffleReader, "mode">): string {
  const winners = Number(ruleOf("raffle", { rules }, "winners"));
  if (stakes.kind === "fun") return winners > 1 ? `${winners} names are drawn` : "A name is drawn";
  if (stakes.kind === "own") return stakes.text ?? "";
  const pot = potOf(view, stakes);
  return `${num(rules.half ? pot - Math.floor(pot / 2) : pot)} local currency`;
}

let drawnGame: string | undefined;

export function drawRaffle(
  view: RaffleView,
  reader: RaffleReader,
  note: string,
  page: { press(button: TableButton): void; mode(next: TableMode): void },
): HTMLElement {
  const { me, winners } = view;
  const isDrawn = view.phase === "drawn";
  const state = `${view.games} ${view.phase}`;
  const isFresh = isDrawn && drawnGame !== undefined && drawnGame !== state;
  drawnGame = state;

  const isMine = winners.some(({ id }) => id === me?.id);
  // One of three winners reads what is theirs, not what all three share.
  const myPrize = winners.reduce((all, { id, won }) => all + (id === me?.id ? won : 0), 0);
  const top = isDrawn
    ? [
        el(
          "strong",
          "",
          winners.length === 0 ? "Nothing was drawn" : isMine ? "You won!" : "Drawn",
        ),
        el(
          "span",
          "",
          winners.length === 0
            ? "Nobody pays anything"
            : myPrize
              ? `${num(myPrize)} local currency`
              : prizeLine(view, reader),
        ),
      ]
    : [
        el("strong", "", prizeLine(view, reader)),
        el("span", "", `${ticketsLine(view.tickets)} out. ${view.host.name} runs it.`),
      ];
  const prize = el("div", "", ...top);
  prize.id = "result";

  const stub = (ticket: number, name?: string, won = 0) =>
    el(
      "div",
      "ticket",
      el("b", "", `No. ${ticket}`),
      ...(name ? [el("span", "", name)] : []),
      ...(won ? [el("small", "", `${num(won)} local currency`)] : []),
    );
  const drawn = el(
    "div",
    isFresh ? "new-tickets" : "",
    ...winners.map(({ ticket, name, id, won }) =>
      stub(ticket, id === me?.id ? `${name} (you)` : name, won),
    ),
  );
  drawn.id = "winners";
  const holders = view.seats.filter(({ tickets }) => tickets > 0);
  const list = el(
    "ul",
    "",
    ...holders.map(({ id, name, tickets }) =>
      el(
        "li",
        id === me?.id ? "own-row" : "",
        el("b", "", id === me?.id ? `${name} (you)` : name),
        el("span", "", ticketsLine(tickets)),
      ),
    ),
  );
  list.id = "holders";
  const numbers = me?.numbers ?? [];
  const mine = el("div", "", ...numbers.map((ticket) => stub(ticket)));
  mine.id = "tickets";
  mine.setAttribute("role", "group");
  mine.setAttribute("aria-label", "Your tickets");

  const { say, buttons } = raffleChoices(view, reader);
  const line = el("p", note ? "note" : "", note || say);
  line.setAttribute("aria-live", "polite");
  const foot = el(
    "div",
    "",
    ...(numbers.length ? [mine] : []),
    line,
    el(
      "div",
      "acts",
      ...buttons.map((one) => {
        const node = el("button", one.main ? "main" : "", one.label);
        node.type = "button";
        node.id = one.id;
        node.disabled = one.off === true;
        if (one.spoken) node.setAttribute("aria-label", one.spoken);
        node.addEventListener("click", () =>
          one.move ? page.press(one) : page.mode(one.mode ?? null),
        );
        return node;
      }),
    ),
  );
  foot.id = "me";
  const board = el(
    "div",
    "deal",
    prize,
    ...(winners.length ? [drawn] : []),
    ...(holders.length ? [list] : [el("p", "", "Nobody has a ticket yet.")]),
  );
  const felt = el("div", "raffle", board, foot);
  felt.id = "felt";
  return felt;
}

export function raffleHow(rules: Rules, { kind, each = 0 }: Stakes): string[] {
  const most = Number(ruleOf("raffle", { rules }, "most"));
  const winners = Number(ruleOf("raffle", { rules }, "winners"));
  const isHalf = kind === "currency" && ruleOf("raffle", { rules }, "half") === true;
  const share = isHalf ? "the other half" : "all of what the tickets cost";
  return [
    `Take ${most === 1 ? "one ticket" : `up to ${most} tickets`}. Every ticket is as likely to be drawn as every other.`,
    ...(kind === "currency"
      ? [
          `A ticket is ${num(each)} local currency. ${isHalf ? "Whoever runs it gets half, and " : ""}${winners > 1 ? `the winners share ${share}` : `the winner gets ${share}`}.`,
        ]
      : []),
    ...(winners > 1
      ? [`${winners} winners are drawn, and nobody wins twice while others still can.`]
      : []),
    "You can give your tickets back until the draw.",
    "You can walk away. Your tickets stay in.",
    "Whoever runs it decides when to draw. If they are gone for a day, or leave the table, the draw happens by itself.",
    "The game draws the tickets, and staff can look back at every draw.",
  ];
}
