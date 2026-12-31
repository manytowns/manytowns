/** Picking the spot where something goes: a ring round them as far as they reach, and its picture. */
import { MIDDLE_ABOVE_FEET, type Point } from "../world/room";
import { REACH_PX, type Reached } from "../world/reach";
import { pictureOf } from "./marks";
import { onMap, onScreen } from "./screen";
import type { ChoiceScope } from "./spot-choices.ts";

/** One press of an arrow key. */
const STEP_PX = 8;
const STEPS: Record<string, Point> = {
  ArrowLeft: { x: -STEP_PX, y: 0 },
  ArrowRight: { x: STEP_PX, y: 0 },
  ArrowUp: { x: 0, y: -STEP_PX },
  ArrowDown: { x: 0, y: STEP_PX },
};
const $ = (id: string) => document.getElementById(id)!;

export function placing(game: {
  me(): Point | undefined;
  reached(at: Point, within: ChoiceScope): Reached;
  holdStill(on: boolean): void;
}) {
  const [box, ring, ghost, says] = ["placing", "reach", "to-place", "placing-says"].map($) as [
    HTMLElement,
    HTMLElement,
    HTMLImageElement,
    HTMLElement,
  ];
  box.tabIndex = -1;
  box.setAttribute("aria-label", "Pick a spot");
  let at: Point | undefined;
  let answer: ((at: Point | null) => void) | undefined;
  let within: ChoiceScope = "reach";
  let focusBefore: HTMLElement | null = null;

  function stop(spot: Point | null): void {
    const told = answer;
    answer = undefined;
    box.hidden = true;
    if (!told) return;
    game.holdStill(false);
    if (focusBefore?.isConnected) focusBefore.focus();
    focusBefore = null;
    told(spot);
  }
  function explain(): void {
    const how = at && game.reached(at, within);
    ghost.classList.toggle("wrong", how !== "ok");
    says.textContent =
      within === "room"
        ? how === "ok"
          ? "Pick a spot in the room. Arrow keys move it. Enter chooses. Escape cancels."
          : "That is outside the room. Pick another spot."
        : how === "wall"
          ? "It can't go there. Press another spot inside the ring."
          : how === "far"
            ? "That is out of reach. Press a spot inside the ring."
            : "Press a spot inside the ring: a table, a doorstep, the ground.";
  }
  function hold(spot: Point | undefined): void {
    if (!spot) return;
    at = spot;
    explain();
  }
  function put(): void {
    if (at && game.reached(at, within) === "ok") stop({ x: Math.round(at.x), y: Math.round(at.y) });
    else explain();
  }

  function lay(): void {
    requestAnimationFrame(lay);
    const me = answer && game.me();
    if (!me || !at) return;
    const over = (node: HTMLElement, middle: Point, width: number) => {
      const spot = onScreen(middle);
      if (!spot) return;
      node.style.width = `${width * spot.scale}px`;
      node.style.transform = `translate(${spot.x}px, ${spot.y}px) translate(-50%, -50%)`;
    };
    over(ring, { x: me.x, y: me.y + MIDDLE_ABOVE_FEET }, 2 * REACH_PX);
    over(ghost, at, ghost.naturalWidth);
  }
  lay();

  $("keep-it").addEventListener("click", () => stop(null));
  $("rpg").addEventListener("pointermove", ({ pointerType, clientX, clientY }) => {
    if (answer && pointerType === "mouse") hold(onMap(clientX, clientY));
  });
  addEventListener(
    "keydown",
    (event) => {
      if (!answer || document.querySelector("dialog[open]")) return;
      if ((event.target as Element).closest?.("input, textarea, [contenteditable]")) return;
      const isButton = !!(event.target as Element).closest?.("button");
      const step = STEPS[event.key];
      if (event.key === "Escape") stop(null);
      else if (step) hold(at && { x: at.x + step.x, y: at.y + step.y });
      else if (event.key === "Enter" && !isButton) put();
      else return;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );

  return {
    /** Where they want it, or null when they keep it. */
    choose(look: string, scope: ChoiceScope = "reach"): Promise<Point | null> {
      stop(null);
      const me = game.me();
      if (!me) return Promise.resolve(null);
      game.holdStill(true);
      within = scope;
      ring.hidden = within === "room";
      $("keep-it").textContent = within === "room" ? "Cancel" : "Keep it";
      ghost.src = pictureOf(look);
      box.hidden = false;
      focusBefore = document.activeElement as HTMLElement | null;
      box.focus();
      const { promise, resolve } = Promise.withResolvers<Point | null>();
      answer = resolve;
      // In front of their feet, to begin with.
      hold({ x: me.x, y: me.y + MIDDLE_ABOVE_FEET + 20 });
      return promise;
    },
    /** A press on the map. False when it is not for this. */
    press(x: number, y: number): boolean {
      if (!answer) return false;
      hold(onMap(x, y));
      put();
      return true;
    },
    leave: () => stop(null),
  };
}
