/**
 * The dark over a room somebody made pitch dark. It is open where a lamp burns, round everybody
 * with a lantern and close round everybody else, for the whole group at once. Where they have been
 * stays dimly in sight, without whoever stands there now.
 */
import type { Container } from "pixi.js";
import { ease, litFrom, REACH, type Walls } from "../shared/dark";
import { type Pool, poolFalloff } from "../shared/room-light";
import { MIDDLE_ABOVE_FEET, type Point, TILE } from "../world/room";
import { canvasSprite } from "./draw";

/** Map pixels to one pixel of the dark. It is smoothed when stretched. */
const CELL = 4;
const SQUARE = TILE / CELL;
/** Over the roofs, the light and the weather, under the dark of a room behind a shut door. */
const DARK_AT = 2 ** 63;
/** For marks everybody has to see in the dark. */
export const OVER_DARK = 2 ** 64;
const DARK = "8,9,14";
/** Enough to hint at walls and furniture. What has to stay hidden is taken away (`hides`, `covers`). */
const UNSEEN = 0.82;
/** Of the dark that is taken away where they have been. */
const REMEMBERED = 0.45;
/** For the Guide, and while there is a fight: it stays dark, and everything can be seen. */
const THIN = 0.5;
/** Light fades to nothing this many squares past where somebody can still be made out. */
const FADE = 0.6;
const WARM = "255,176,84";
/** A square that somebody's next step opens or shuts does so this slowly, not at a blow. */
const EASE_MS = 260;
const FRAME_MS = 16;

/** Somebody's middle, and whether they carry a light. */
export interface Lit extends Point {
  id: string;
  hasLantern: boolean;
  /** With Stealth, on their way past something. */
  isHiding: boolean;
}
interface Seeing {
  isDark: boolean;
  /** The players, not the NPCs. */
  people: Lit[];
  lamps: readonly Pool[];
  /** Whoever guides, and whoever fights, isn't kept in the dark. */
  isThin: boolean;
}

/** Where the group has been, by room, for as long as that room is dark, and how clearly it shows. */
const beenIn = new Map<string, Map<number, number>>();

export function roomDark(room: string, drawn: { stand(one: Container): void }, walls: () => Walls) {
  const { width, height } = walls();
  const dark = canvasSprite(width * SQUARE, height * SQUARE, CELL, DARK_AT);
  const been = canvasSprite(width, height, 1, 0);
  /** What the lamps take away of the dark. They stand still, so it is drawn once. */
  const lampsOpen = document.createElement("canvas").getContext("2d")!;
  Object.assign(lampsOpen.canvas, { width: width * SQUARE, height: height * SQUARE });
  let openLamps = "";
  /** One light at a time: its squares, and then its glow on them. */
  const squares = document.createElement("canvas").getContext("2d")!;
  const glow = document.createElement("canvas").getContext("2d")!;
  /** By light: the squares it shows, and how much. */
  const showing = new Map<string, Map<number, number>>();
  let isEasing = false;
  let drawnAt = 0;
  dark.sprite.visible = false;
  const reached = new Map<string, number[]>();
  let reachedIn: Walls | undefined;
  let lit = new Set<number>();
  let last = "";
  let isOn = false;
  let isThin = false;

  function squaresFrom(at: Point, reach: number): number[] {
    const now = walls();
    // Doors opened, or walls were moved.
    if (now !== reachedIn) reached.clear();
    reachedIn = now;
    const [x, y] = [Math.floor(at.x / TILE), Math.floor(at.y / TILE)];
    const key = `${x},${y},${reach}`;
    const known = reached.get(key) ?? litFrom(now, x, y, reach);
    reached.set(key, known);
    return known;
  }

  /** Puts one light, on the squares it reaches, on `onto`. */
  function shine(
    onto: CanvasRenderingContext2D,
    { x, y }: Point,
    reach: number,
    shown: ReadonlyMap<number, number>,
    colour: string,
    strength: number,
  ): void {
    const far = Math.ceil(reach) + 1;
    const [left, top] = [Math.floor(x / TILE) - far, Math.floor(y / TILE) - far];
    const across = far * 2 + 1;
    const size = across * SQUARE;
    squares.canvas.width = squares.canvas.height = across;
    glow.canvas.width = glow.canvas.height = size;
    for (const [at, much] of shown) {
      squares.globalAlpha = much;
      squares.fillRect((at % width) - left, Math.floor(at / width) - top, 1, 1);
    }
    // Stretched, the edges of the squares are soft.
    glow.drawImage(squares.canvas, 0, 0, size, size);
    glow.globalCompositeOperation = "source-in";
    const [middleX, middleY] = [x / CELL - left * SQUARE, y / CELL - top * SQUARE];
    const gradient = glow.createRadialGradient(
      middleX,
      middleY,
      0,
      middleX,
      middleY,
      reach * SQUARE,
    );
    for (let step = 0; step <= 8; step++) {
      gradient.addColorStop(step / 8, `rgba(${colour},${strength * poolFalloff(step / 8)})`);
    }
    glow.fillStyle = gradient;
    glow.fillRect(0, 0, size, size);
    onto.drawImage(glow.canvas, left * SQUARE, top * SQUARE);
  }

  const whole = (squaresLit: readonly number[]) => new Map(squaresLit.map((at) => [at, 1]));

  function openAtLamps(lamps: readonly Pool[]): void {
    const now = lamps.join(";");
    if (now === openLamps && walls() === reachedIn) return;
    openLamps = now;
    lampsOpen.clearRect(0, 0, width * SQUARE, height * SQUARE);
    for (const [x, y, radius] of lamps) {
      const reach = radius / TILE + FADE;
      shine(lampsOpen, { x, y }, reach, whole(squaresFrom({ x, y }, reach + 1)), "0,0,0", 1);
    }
  }

  function draw({ people, lamps }: Seeing, passed: number): void {
    openAtLamps(lamps);
    const lights = people.map(({ id, x, y, hasLantern, isHiding }) => ({
      id,
      // Between their hands and the ground they stand on.
      at: { x, y: y + MIDDLE_ABOVE_FEET / 2 },
      reach: hasLantern ? REACH.lantern : isHiding ? REACH.hiding : REACH.person,
      isWarm: hasLantern,
    }));
    lit = new Set([
      ...lamps.flatMap(([x, y, radius]) => squaresFrom({ x, y }, radius / TILE)),
      ...lights.flatMap(({ at, reach }) => squaresFrom(at, reach)),
    ]);
    const step = passed / EASE_MS;
    isEasing = false;
    for (const id of showing.keys()) {
      if (!lights.some((one) => one.id === id)) showing.delete(id);
    }
    for (const { id, at, reach } of lights) {
      const shown = showing.get(id) ?? new Map<number, number>();
      // Whoever has just come is seen at once.
      const by = showing.has(id) ? step : 1;
      if (ease(shown, new Set(squaresFrom(at, reach + FADE + 1)), by)) isEasing = true;
      showing.set(id, shown);
    }
    const known = beenIn.get(room) ?? new Map<number, number>();
    if (ease(known, new Set([...known.keys(), ...lit]), known.size ? step : 1)) isEasing = true;
    beenIn.set(room, known);
    been.context.clearRect(0, 0, width, height);
    for (const [at, much] of known) {
      been.context.fillStyle = `rgba(0,0,0,${much})`;
      been.context.fillRect(at % width, Math.floor(at / width), 1, 1);
    }

    const { context } = dark;
    context.globalCompositeOperation = "source-over";
    context.clearRect(0, 0, width * SQUARE, height * SQUARE);
    context.fillStyle = `rgba(${DARK},${isThin ? THIN : UNSEEN})`;
    context.fillRect(0, 0, width * SQUARE, height * SQUARE);
    context.globalCompositeOperation = "destination-out";
    context.globalAlpha = REMEMBERED;
    context.drawImage(been.context.canvas, 0, 0, width * SQUARE, height * SQUARE);
    context.globalAlpha = 1;
    context.drawImage(lampsOpen.canvas, 0, 0);
    for (const { id, at, reach } of lights) {
      shine(context, at, reach + FADE, showing.get(id)!, "0,0,0", 1);
    }
    context.globalCompositeOperation = "source-over";
    for (const { id, at, reach, isWarm } of lights) {
      if (isWarm) shine(context, at, reach + FADE, showing.get(id)!, WARM, 0.16);
    }
    dark.changed();
  }

  const squareAt = (x: number, y: number) => Math.floor(y / TILE) * width + Math.floor(x / TILE);

  return {
    isOn: () => isOn,
    /** Whether somebody there can't be made out. */
    hides: ({ x, y }: Point): boolean =>
      isOn && !isThin && !lit.has(squareAt(x, y + MIDDLE_ABOVE_FEET)),
    /** Whether something that lies on this spot can't be known of: nobody has had light there yet. */
    covers: ({ x, y }: Point): boolean => isOn && !isThin && !beenIn.get(room)?.has(squareAt(x, y)),
    /** Every frame. Costs next to nothing while nobody moves. */
    look(now: Seeing): void {
      dark.sprite.visible = isOn = now.isDark;
      if (!now.isDark) {
        beenIn.delete(room);
        showing.clear();
        last = "";
        return;
      }
      if (!dark.sprite.parent) drawn.stand(dark.sprite);
      isThin = now.isThin;
      const places = now.people.map(
        ({ x, y, hasLantern, isHiding }) =>
          [Math.round(x / 2), Math.round(y / 2), hasLantern, isHiding] as const,
      );
      const key = JSON.stringify([isThin, places, now.lamps]);
      const isSame = key === last && walls() === reachedIn;
      if (isSame && !isEasing) return;
      const at = performance.now();
      // Whoever stood still for a while didn't use that time to change the light.
      draw(now, isEasing ? at - drawnAt : FRAME_MS);
      last = key;
      drawnAt = at;
    },
  };
}
export type RoomDark = ReturnType<typeof roomDark>;
