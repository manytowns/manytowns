/** Small form parts the staff screens build their pages from. Needs a DOM when called. */
import { el, redraw } from "./rp-screen.ts";

type Option = readonly [value: string, text: string];
export type Group = readonly [title: string, options: ReadonlyArray<Option>];

export function button(text: string, press: () => void, cls = ""): HTMLButtonElement {
  const node = el("button", cls, text);
  node.type = "button";
  node.addEventListener("click", press);
  return node;
}

export const labelled = (text: string, field: HTMLElement) => el("label", "", text, field);

/** `redraw` (rp-screen.ts) tells from `defaultValue` whether somebody typed in it. */
export function input(id: string, value: string, more: Partial<HTMLInputElement> = {}) {
  const node = el("input");
  node.id = id;
  Object.assign(node, more);
  node.defaultValue = value;
  return node;
}

export const amount = (id: string, value: number | null, most = 999) =>
  input(id, value === null ? "" : String(value), {
    type: "number",
    min: "0",
    max: String(most),
    inputMode: "numeric",
  });

export function choice(id: string, options: ReadonlyArray<Option>, value = "") {
  return grouped(id, [["", options]], value);
}

/** A list with headings; a group without a title has none. */
export function grouped(id: string, all: readonly Group[], value = "") {
  const node = el("select");
  node.id = id;
  for (const [title, options] of all) {
    if (options.length === 0) continue;
    const made = options.map(([key, text]) => new Option(text, key));
    if (title) {
      const group = el("optgroup", "", ...made);
      group.label = title;
      node.append(group);
    } else node.append(...made);
  }
  if (value) node.value = value;
  node.dataset.was = node.value;
  return node;
}

const field = (id: string) => document.getElementById(id) as HTMLInputElement | null;
export const valueOf = (id: string): string => field(id)?.value.trim() ?? "";
export const isOn = (id: string): boolean => field(id)?.checked ?? false;
export function numberOf(id: string): number | null {
  const text = valueOf(id);
  return text === "" ? null : Number(text);
}

/** What somebody else put in a box and what the person here had, by the box's id. */
export type Clashes = Map<string, { theirs: string; mine: string; message: string }>;

export interface SavingHow {
  clashes: Clashes;
  /**
   * `was` is what the box held before, so that nobody is overwritten. `isSettled`: the
   * person has just picked their own over somebody else's. A refusal goes to `refused`,
   * which is true when it was a clash and the screen needs no other word about it.
   */
  send: (
    value: string,
    was: string,
    how: {
      isSettled: boolean;
      refused: (refusal: { theirs?: string; message?: string }) => boolean;
    },
  ) => void;
  render: () => void;
  isTyped?: boolean;
}

const IDLE_MS = 1_500;

/**
 * A box that saves as it is left, or once the person stops typing for a moment. When
 * somebody else changed it meanwhile, both are shown under it and the person picks one.
 */
export function savingBox(
  box: HTMLInputElement | HTMLTextAreaElement,
  { clashes, send, render, isTyped = true }: SavingHow,
): HTMLElement[] {
  let idle: number | undefined;
  const post = (was: string, isSettled = false) => {
    const value = box.value.trim();
    box.defaultValue = value;
    send(value, was, {
      isSettled,
      refused: ({ theirs, message = "" }) => {
        box.defaultValue = theirs ?? was;
        if (theirs === undefined) return false;
        clashes.set(box.id, { theirs, mine: value, message });
        return true;
      },
    });
  };
  const save = () => {
    window.clearTimeout(idle);
    if (clashes.has(box.id) || box.value.trim() === box.defaultValue.trim()) return;
    post(box.defaultValue);
  };
  box.addEventListener("focusout", save);
  if (isTyped) {
    box.addEventListener("input", () => {
      window.clearTimeout(idle);
      if (box.value.trim()) idle = window.setTimeout(save, IDLE_MS);
    });
  }
  const clash = clashes.get(box.id);
  if (!clash) return [box];
  box.value = clash.mine;
  const settle = (isMine: boolean) => () => {
    clashes.delete(box.id);
    box.defaultValue = clash.theirs;
    if (isMine) return post(clash.theirs, true);
    box.value = clash.theirs;
    redraw(render);
  };
  return [
    box,
    el(
      "div",
      "clash",
      el("p", "low", clash.message),
      el("p", "", clash.theirs || "They left it empty."),
      el("div", "pick", button("Use theirs", settle(false)), button("Use mine", settle(true))),
    ),
  ];
}
