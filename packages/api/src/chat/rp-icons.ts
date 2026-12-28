/**
 * Small line icons for the in-game screens, so a button can say what it does in less
 * room. Each is the inside of a 24 by 24 drawing.
 */
import { el } from "./rp-screen.ts";

const SHAPES = {
  pin: "M12 21s-6-6-6-11a6 6 0 0112 0c0 5-6 11-6 11zM10 10a2 2 0 104 0 2 2 0 10-4 0",
  up: "M12 19V6M6 12l6-6 6 6",
  pen: "M4 20l4-1L19 8l-3-3L5 16zM14 7l3 3",
  lock: "M5 11h14v9H5zM8 11V8a4 4 0 018 0v3",
  question: "M9 9a3 3 0 115 2c-1 1-2 1.5-2 3M12 18v.5",
  skull:
    "M6 14a7 7 0 1112 0v3h-3v3H9v-3H6zM8.5 11.5a1 1 0 102 0 1 1 0 10-2 0M13.5 11.5a1 1 0 102 0 1 1 0 10-2 0",
  drop: "M12 3s7 8 7 12a7 7 0 01-14 0c0-4 7-12 7-12z",
  pause: "M9 6v12M15 6v12",
  stop: "M8 3h8l5 5v8l-5 5H8l-5-5V8zM9 9l6 6M15 9l-6 6",
  play: "M8 5v14l11-7z",
  flag: "M6 21V4h11l-2 4 2 4H6",
  glass: "M10 4a6 6 0 100 12 6 6 0 000-12M14.5 14.5L20 20",
  dots: "M4 12a1 1 0 102 0 1 1 0 10-2 0M11 12a1 1 0 102 0 1 1 0 10-2 0M18 12a1 1 0 102 0 1 1 0 10-2 0",
  walk: "M5 12h13M13 6l6 6-6 6",
  check: "M5 12l5 5 9-10",
  cross: "M6 6l12 12M18 6L6 18",
  undo: "M9 7L4 12l5 5M4 12h11a5 5 0 010 10h-3",
  plus: "M12 5v14M5 12h14",
  bin: "M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13",
  file: "M12 16V4M7 9l5-5 5 5M4 16v4h16v-4",
  sheet: "M6 3h12v18H6zM9 8h6M9 12h6M9 16h4",
  copy: "M9 8h11v13H9zM5 16H4V3h11v2",
  key: "M4 15a4 4 0 108 0 4 4 0 10-8 0M11 12l8-8M15 8l3 3M18 5l2 2",
} as const;

export type IconName = keyof typeof SHAPES;

export function lineIcon(name: IconName): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", SHAPES[name]);
  svg.append(path);
  return svg;
}

/** An icon and its words, to go inside a button or a line. */
export const withIcon = (name: IconName, ...words: Array<Node | string>): HTMLSpanElement =>
  el("span", "ic", lineIcon(name), ...words);

/** A square button that is only an icon; `label` says what it does. */
export function iconButton(name: IconName, label: string, press: () => void): HTMLButtonElement {
  const button = el("button", "sq", lineIcon(name));
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.addEventListener("click", press);
  return button;
}

export const LINE_ICON_CSS = `  .ic{display:inline-flex;gap:8px;align-items:center}
  .sq svg,.ic svg{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
`;
