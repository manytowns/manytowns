/** The way to a place somebody picked on the Travel tab: the arrow, and the line that says so. */
import { Container, Graphics } from "pixi.js";
import { goalIn, isThere, type Lead, mapPathOf, nextCorner, readLead } from "../world/lead";
import { heightOf, zOf } from "../world/roofs";
import { type Box, type Exit, type Point, TILE } from "../world/room";
import { goalSquare, NEAR_PX, wayArrow } from "./watched";

const LOOK_MS = 250;
const ARRIVED_MS = 4000;

interface Ground {
  ground: Container;
  /** The address of the map this room is drawn from. */
  wamUrl: string;
  exits: readonly Exit[];
  grid: number[][];
  /** Among the people, for whoever is on a roof: the ground is under it. */
  stand(one: Container): void;
  /** Where to go first: the ladder on the way up or down to it, or it itself. */
  first(goal: Box & { level?: number }, at: Point): Box;
}

export function leading(game: {
  /** Their figure's middle; none between two rooms. */
  me(): Point | undefined;
  here(): Ground;
  /** A scene leads them somewhere now, and that comes first. */
  isLed(): boolean;
  changed(id: string | null): void;
}) {
  const $ = (id: string) => document.getElementById(id)!;
  const line = $("lead");
  let lead: Lead | null = null;
  let corner: Point | undefined;
  let isLast = false;
  let shown: Container | undefined;
  let drawnAt = "";
  let ending: ReturnType<typeof setTimeout> | undefined;

  function wipe(): void {
    if (shown && !shown.destroyed) shown.destroy({ children: true });
    shown = undefined;
    drawnAt = "";
    corner = undefined;
  }
  function say(text: string, isGoing: boolean): void {
    clearTimeout(ending);
    line.hidden = false;
    line.classList.toggle("going", isGoing);
    $("lead-text").textContent = text;
    $("lead-stop").hidden = !isGoing;
    if (!isGoing) ending = setTimeout(() => (line.hidden = true), ARRIVED_MS);
  }
  function end(): void {
    lead = null;
    wipe();
    game.changed(null);
  }
  function stop(): void {
    line.hidden = true;
    if (lead) end();
  }
  $("lead-stop").onclick = stop;

  function look(): void {
    const at = game.me();
    if (!lead || !at) return wipe();
    const { ground, wamUrl, exits, grid, stand, first } = game.here();
    const room = mapPathOf(wamUrl);
    if (isThere(lead, room, at)) {
      say(`You're at ${lead.called}.`, false);
      return end();
    }
    // The arrow on the map is the scene's then, and must not be taken for this one.
    const text = `To ${lead.called}${game.isLed() ? ", after this" : ""}`;
    if ($("lead-text").textContent !== text) say(text, true);
    const goal = goalIn(lead, room, exits, at);
    // Somewhere that isn't on the way: the line stays, for when they are back.
    if (!goal || game.isLed()) return wipe();
    const next = nextCorner(grid, at, first(goal, at));
    ({ corner, isLast } = next);
    const key = `${room} ${next.cell.join()} ${heightOf(at)}`;
    if (key === drawnAt && shown?.parent && !shown.destroyed) return;
    wipe();
    ({ corner, isLast } = next);
    drawnAt = key;
    shown = new Container();
    shown.addChild(
      goalSquare(new Graphics(), next.cell),
      wayArrow(
        game.me,
        () => corner,
        (px) => !isLast || px > NEAR_PX,
      ),
    );
    if (!heightOf(at)) return void ground.addChild(shown);
    shown.zIndex = next.cell[1] * TILE + zOf(heightOf(at));
    stand(shown);
  }
  setInterval(look, LOOK_MS);

  return {
    /** For a page: the way there from now on, or no longer. */
    to(asked: unknown): void {
      const next = readLead(asked);
      if (!next) return stop();
      lead = next;
      wipe();
      say(`To ${next.called}`, true);
      game.changed(next.id);
      look();
    },
    now: () => lead?.id ?? null,
    /** Out of the room, and what was drawn on its ground is gone with it. */
    leave: wipe,
  };
}
