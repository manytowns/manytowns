/** In-game table browser module: staff set the house rules of the table they stand at. */
import { amount, button, input, isOn, numberOf, valueOf } from "./rp-form.ts";
import { el } from "./rp-screen.ts";
import {
  EACH_MAX,
  FELTS,
  GAMES,
  HOUSE_NAME_MAX,
  HOUSE_WORDS_MAX,
  STAKES,
  titleOf,
  type Felt,
  type GameId,
  type TableHouse,
} from "./rp-table-games.ts";

const FELT_NAMES: Record<Felt, string> = {
  plain: "Usual",
  red: "Red",
  blue: "Blue",
  brown: "Brown",
  black: "Black",
};

export interface HousePage {
  /** The games this town has. */
  town: readonly GameId[];
  house: TableHouse;
  /** What local currency is called; null where there is none. */
  currency: string | null;
  /** The color picked, while this is open. */
  felt: Felt;
  note: string;
  pickFelt(felt: Felt): void;
  save(house: TableHouse): void;
  close(): void;
}

function box(id: string, label: string, on: boolean): HTMLElement {
  const node = el("input");
  node.type = "checkbox";
  node.id = id;
  node.defaultChecked = on;
  return el("label", "", node, el("span", "", label));
}

function field(label: string, about: string, node: HTMLInputElement): HTMLElement {
  const words = el("label", "", label);
  words.htmlFor = node.id;
  const more = el("small", "", about);
  more.id = `${node.id}-about`;
  node.setAttribute("aria-describedby", more.id);
  return el("div", "field", words, node, more);
}

/** What the boxes say now. */
function readBoxes({ house, town, currency, felt }: HousePage): TableHouse {
  const games = town.filter((id) => isOn(`house-${id}`));
  return {
    name: valueOf("house-name"),
    words: valueOf("house-words"),
    dealer: valueOf("house-dealer"),
    most: numberOf("house-most"),
    // Every game stays every game, also when the town gets another one.
    games: games.length === town.length ? null : games,
    stakes: STAKES.filter((one) =>
      one === "currency" && !currency ? house.stakes.includes(one) : isOn(`house-for-${one}`),
    ),
    // Picking a color doesn't draw this page again, so `felt` may be the one from before.
    felt: FELTS.find((one) => isOn(`felt-${one}`)) ?? felt,
  };
}

export function drawHouse(page: HousePage): HTMLElement {
  const { house, currency } = page;
  const here = GAMES.filter(({ id }) => page.town.includes(id));
  const games = here.flatMap(({ id, group }, i) => [
    ...(here[i - 1]?.group === group ? [] : [el("h3", "", group)]),
    box(`house-${id}`, titleOf(id), !house.games || house.games.includes(id)),
  ]);
  const plays = {
    fun: "Nothing, just for fun",
    currency: `Local currency (${currency})`,
    own: "Something they name",
  };
  const felts = FELTS.map((felt) => {
    const radio = el("input");
    Object.assign(radio, { type: "radio", name: "felt", id: `felt-${felt}` });
    radio.checked = page.felt === felt;
    radio.addEventListener("change", () => page.pickFelt(felt));
    const swatch = el("i");
    swatch.dataset.felt = felt;
    return el("label", "", radio, swatch, FELT_NAMES[felt]);
  });
  const opts = el("div", "opts", ...felts);
  opts.setAttribute("role", "radiogroup");
  opts.setAttribute("aria-label", "Color of the table");
  const save = el("button", "main", "Save");
  const form = el(
    "form",
    "start house",
    el("h2", "", "Rules of this table"),
    el(
      "div",
      "sides",
      el(
        "div",
        "",
        field(
          "Name of the table",
          "Such as The back table. Leave it empty for none.",
          input("house-name", house.name ?? "", {
            ...{ type: "text", maxLength: HOUSE_NAME_MAX },
          }),
        ),
        field(
          "A line for everybody who comes to it",
          "They read it before they start.",
          input("house-words", house.words ?? "", { type: "text", maxLength: HOUSE_WORDS_MAX }),
        ),
        field(
          "Who deals for the house",
          "A name such as Old Marta, for games where the computer deals or holds the bank.",
          input("house-dealer", house.dealer ?? "", {
            ...{ type: "text", maxLength: HOUSE_NAME_MAX },
          }),
        ),
        field(
          "Highest bet",
          "Also the most a loser pays after a game without chips. Leave it empty for no limit.",
          amount("house-most", house.most, EACH_MAX),
        ),
        el("fieldset", "", el("legend", "", "Color"), opts),
      ),
      el(
        "div",
        "",
        el(
          "fieldset",
          "",
          el("legend", "", "What can be played for"),
          ...STAKES.filter((one) => one !== "currency" || currency).map((one) =>
            box(`house-for-${one}`, plays[one], house.stakes.includes(one)),
          ),
        ),
        el("fieldset", "games", el("legend", "", "Games at this table"), ...games),
      ),
    ),
    el(
      "div",
      "end",
      el("p", page.note ? "note" : "quiet", page.note || "This counts from the next game on."),
      el("div", "acts", button("Never mind", page.close), save),
    ),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    page.save(readBoxes(page));
  });
  // The server says what is wrong, in the words of this screen.
  form.noValidate = true;
  return form;
}
