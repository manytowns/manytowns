import { EMOTES } from "../world/emotes";

const $ = (id: string) => document.getElementById(id)!;
const NAMES = [
  ...["Thumbs up", "Heart", "Laughing", "Clapping", "In love", "Folded hands"],
  ...["Crying", "Angry", "Surprised", "Embarrassed", "Rolling eyes", "Asleep"],
];

/** Two rows of six under the bar. It closes once one is sent. */
export function emoteRow(
  send: (which: number) => void,
  /** `told` is called whenever they sit down or get up, also by walking off. */
  sitting: {
    change: () => void;
    told: (tell: (isSitting: boolean) => void) => void;
    /** Whoever is in a wheelchair sits already, unless there is a seat to move to. */
    isOffered: () => boolean;
  },
): void {
  const [button, row] = [$("emote-open"), $("emotes")];
  const sit = document.createElement("button");
  const show = (isShown: boolean) => {
    row.hidden = !isShown;
    if (isShown) sit.hidden = !sitting.isOffered();
    button.setAttribute("aria-expanded", String(isShown));
  };
  /** A mouse or finger gives the keys back to the game, or Space would press the button again. */
  const moveTo = (next: HTMLElement, { detail }: MouseEvent) =>
    detail === 0 ? next.focus() : (document.activeElement as HTMLElement).blur();
  for (const [which, emote] of EMOTES.entries()) {
    const one = document.createElement("button");
    one.textContent = emote;
    one.title = NAMES[which]!;
    one.setAttribute("aria-label", one.title);
    one.onclick = (event) => {
      send(which);
      show(false);
      moveTo(button, event);
    };
    row.append(one);
  }
  sit.className = "sit";
  sitting.told((isSitting) => {
    sit.textContent = isSitting ? "Stand up" : "Sit down";
  });
  sit.onclick = (event) => {
    sitting.change();
    show(false);
    moveTo(button, event);
  };
  row.append(sit);
  button.onclick = (event) => {
    show(!!row.hidden);
    if (!row.hidden) moveTo(row.querySelector("button")!, event);
  };
  addEventListener("keydown", ({ key }) => key === "Escape" && show(false));
  addEventListener(
    "pointerdown",
    ({ target }) => {
      if (!row.contains(target as Node) && !button.contains(target as Node)) show(false);
    },
    true,
  );
}
