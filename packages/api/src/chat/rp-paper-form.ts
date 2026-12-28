/** Writing a paper: the sheet to write on, and how the paper, the hand and the seal look. */
import { button, inHand, sheetOf, waxSeal } from "./rp-paper-look.ts";
import {
  HANDS,
  MARKS,
  OUTSIDE_MAX,
  PAPER_KINDS,
  SIGNED_MAX,
  WAXES,
  WORDS_MAX,
  type PaperLook,
  type PapersLook,
} from "./rp-paper-types.ts";
import { el } from "./rp-screen.ts";

export interface Draft {
  text: string;
  outside: string;
  signed: string;
  sheet: PaperLook["paper"];
  hand: PaperLook["hand"];
  isSealed: boolean;
  wax: number;
  mark: number;
}

export const emptyDraft = (over: Partial<Draft> = {}): Draft => ({
  text: "",
  outside: "",
  signed: "",
  sheet: "plain",
  hand: "kalam",
  isSealed: true,
  wax: 0,
  mark: 0,
  ...over,
});

export function field(label: string, input: HTMLElement): HTMLLabelElement {
  return el("label", "field", el("span", "", label), input);
}

export function textBox(value: string, most: number, placeholder: string): HTMLInputElement {
  const input = el("input");
  input.type = "text";
  input.value = value;
  input.maxLength = most;
  input.placeholder = placeholder;
  input.autocomplete = "off";
  return input;
}

/** One of a row of pictures, pressed to pick it. */
function swatches(
  label: string,
  cls: string,
  choices: { name: string; picture: () => HTMLElement }[],
  current: number,
  pick: (at: number) => void,
) {
  const group = el("div", `swatches ${cls}`, el("span", "", label));
  group.role = "group";
  group.ariaLabel = label;
  const nodes = choices.map(({ name, picture }, at) => {
    const node = button("", () => {
      nodes.forEach((one, other) => (one.ariaPressed = String(other === at)));
      pick(at);
    });
    node.ariaLabel = node.title = name;
    node.ariaPressed = String(at === current);
    node.append(picture());
    return node;
  });
  group.append(...nodes);
  return group;
}

const { names }: PapersLook = JSON.parse(
  document.getElementById("papers-look")?.textContent ?? '{"names":{}}',
);
const called = (key: string, ours: string) => names[key.toLowerCase()] ?? ours;

const pictured = (name: string) => () => {
  const node = el("i", "swatch");
  node.style.backgroundImage = `url("/chat/papers/s-${name}.png")`;
  return node;
};
const markOf = (mark: number) => () => {
  const node = el("i", "mark");
  node.style.setProperty("--mark", String(mark));
  return node;
};

/**
 * The form for `draft`, which it keeps up to date and hands to `changed` after each change.
 * A handout has no signature and no seal: what it is says enough.
 */
export function paperForm(draft: Draft, kind: "letter" | "handout", changed: () => void) {
  const change = (over: Partial<Draft>) => {
    Object.assign(draft, over);
    changed();
  };
  const text = el("textarea", "words");
  text.maxLength = WORDS_MAX;
  text.value = draft.text;
  const says = kind === "letter" ? "The letter" : "What it says";
  text.setAttribute("aria-label", says);
  text.placeholder = kind === "letter" ? "Write here." : says;
  text.addEventListener("input", () => change({ text: text.value }));

  const look = () => ({ paper: draft.sheet, hand: draft.hand });
  let sheet = sheetOf(look(), text);
  const restyle = () => {
    const next = sheetOf(look(), text);
    sheet.replaceWith(next);
    sheet = next;
    inHand(hand, draft.hand);
  };

  const sheets = Object.keys(PAPER_KINDS) as PaperLook["paper"][];
  const papers = swatches(
    "Paper",
    "papers",
    sheets.map((name) => ({ name: called(name, PAPER_KINDS[name]), picture: pictured(name) })),
    sheets.indexOf(draft.sheet),
    (at) => {
      change({ sheet: sheets[at]! });
      restyle();
    },
  );
  const hand = el("select");
  for (const [name, [label, font]] of Object.entries(HANDS)) {
    const option = el("option", "", called(name, label));
    option.value = name;
    option.style.fontFamily = `"${font}"`;
    hand.append(option);
  }
  hand.value = draft.hand;
  inHand(hand, draft.hand);
  hand.addEventListener("change", () => {
    change({ hand: hand.value as PaperLook["hand"] });
    restyle();
  });

  const outside = textBox(
    draft.outside,
    OUTSIDE_MAX,
    kind === "letter" ? "To the Ferrywoman" : "A page torn from a ledger",
  );
  outside.addEventListener("input", () => change({ outside: outside.value }));
  const outsideField = field(
    kind === "letter"
      ? "On the outside, for anybody to see"
      : "What it is, seen before anybody opens it",
    outside,
  );
  const styles = [papers, el("label", "field hand", el("span", "", "Writing"), hand)];
  if (kind === "handout") return { nodes: [outsideField, sheet, ...styles], text, outside };

  const signed = textBox(draft.signed, SIGNED_MAX, "Any name, or none");
  signed.addEventListener("input", () => change({ signed: signed.value }));

  const isSealed = el("input");
  isSealed.type = "checkbox";
  isSealed.checked = draft.isSealed;
  const waxes = () =>
    swatches(
      "Wax",
      "seals",
      WAXES.map((name, wax) => ({
        name: called(name, name),
        picture: () => waxSeal({ wax, mark: draft.mark }),
      })),
      draft.wax,
      (wax) => change({ wax }),
    );
  const marks = swatches(
    "Mark",
    "seals",
    MARKS.map((name, mark) => ({ name: called(name, name), picture: markOf(mark) })),
    draft.mark,
    (mark) => {
      change({ mark });
      seal.lastElementChild!.replaceWith(waxes());
    },
  );
  const seal = el("div", "seal", marks, waxes());
  seal.hidden = !draft.isSealed;
  isSealed.addEventListener("change", () => {
    change({ isSealed: isSealed.checked });
    seal.hidden = !isSealed.checked;
  });
  return {
    nodes: [
      sheet,
      field("Signed", signed),
      ...styles,
      outsideField,
      el("label", "check", isSealed, "Seal it, so it shows if somebody opens it"),
      seal,
    ],
    text,
    outside,
  };
}

/** What the server is sent of it. */
export const asSent = ({ isSealed, wax, mark, ...draft }: Draft) => ({
  ...draft,
  seal: isSealed ? { wax, mark } : null,
});
