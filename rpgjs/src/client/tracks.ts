/** Footprints on soft ground, or the lines of two wheels, and the dust of whoever runs. Everybody's own browser draws them. */
import { Container, Sprite, Texture } from "pixi.js";
import type { Point } from "../world/room";
import { type Colour, soilOf } from "../world/soil";
import { shiftedStride, stride, type Stride, type Way } from "../world/stride";

const PRINT_MS = 25_000;
/** For this long at the end a print fades. */
const FADES_MS = 12_000;
const PRINT_ALPHA = 0.4;
const DUST_MS = 500;
const DUST_ALPHA = 0.7;
const MOST_PRINTS = 500;
/** How far each wheel of a wheelchair is from its middle. */
const WHEELS: Record<Way, readonly [right: number, down: number]> = {
  across: [0, 3],
  along: [13, 0],
  falling: [10, -4],
  rising: [10, 4],
};
/** As long as it is from one step to the next, so that they join up. */
const LINE = 15;
const SLANT = 11;

/** A small picture out of rows of dots. */
function dots(rows: string[]): Texture {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width: rows[0]!.length, height: rows.length });
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  rows.forEach((row, y) =>
    [...row].forEach((dot, x) => dot === "#" && context.fillRect(x, y, 1, 1)),
  );
  const texture = Texture.from(canvas);
  texture.source.scaleMode = "nearest";
  return texture;
}
/** A thin line from corner to corner. */
const slanted = (isFalling: boolean) =>
  dots(
    Array.from({ length: SLANT }, (_, y) => {
      const at = isFalling ? y : SLANT - 1 - y;
      return "#".padStart(at + 1, ".").padEnd(SLANT, ".");
    }),
  );
let lines: Record<Way, Texture> | undefined;
const wheelLines = () =>
  (lines ??= {
    across: dots(["#".repeat(LINE)]),
    along: dots(Array.from({ length: LINE }, () => "#")),
    falling: slanted(true),
    rising: slanted(false),
  });
let art: Record<Way | "puff", Texture> | undefined;
const drawings = () =>
  (art ??= {
    across: dots(["####.##", "####.##"]),
    along: dots(["##", "##", "..", "##", "##", "##", "##"]),
    falling: dots(["##....", "##....", "..##..", "..###.", "...###", "....##"]),
    rising: dots(["....##", "...###", "..###.", "..##..", "##....", "##...."]),
    puff: dots([".##...", "####.#", ".#####", "######", "..##.."]),
  });

interface Floor {
  ground: Container;
  stand(one: Container): void;
  colourAt(at: Point): Colour | undefined;
}
interface Mark {
  sprite: Sprite;
  since: number;
}

const stillPlease = matchMedia("(prefers-reduced-motion: reduce)");

export function roomTracks(floor: Floor) {
  const layer = new Container();
  const strides = new Map<string, Stride>();
  const prints: Mark[] = [];
  const dust: Array<Mark & { drift: number; from: Point }> = [];

  function print(at: Point, drawing: Texture, now: number): void {
    if (!layer.parent) floor.ground.addChild(layer);
    const sprite = new Sprite(drawing);
    sprite.anchor.set(0.5);
    sprite.position.set(Math.round(at.x), Math.round(at.y));
    sprite.tint = 0x1c120a;
    layer.addChild(sprite);
    prints.push({ sprite, since: now });
    if (prints.length > MOST_PRINTS) prints.shift()!.sprite.destroy();
  }

  function puff(at: Point, [red, green, blue]: Colour, now: number): void {
    const lighter = (part: number) => Math.round(part + (255 - part) * 0.35);
    for (const drift of [-5, 4]) {
      const sprite = new Sprite(drawings().puff);
      sprite.anchor.set(0.5);
      sprite.tint = (lighter(red) << 16) | (lighter(green) << 8) | lighter(blue);
      sprite.zIndex = at.y - 1;
      floor.stand(sprite);
      dust.push({ sprite, since: now, drift, from: at });
    }
  }

  function age(now: number): void {
    while (prints[0] && now - prints[0].since > PRINT_MS) prints.shift()!.sprite.destroy();
    for (const { sprite, since } of prints)
      sprite.alpha = PRINT_ALPHA * Math.min(1, (PRINT_MS - now + since) / FADES_MS);
    while (dust[0] && now - dust[0].since > DUST_MS) dust.shift()!.sprite.destroy();
    for (const { sprite, since, drift, from } of dust) {
      const part = (now - since) / DUST_MS;
      sprite.position.set(from.x + drift * (0.5 + part), from.y - 2 - 6 * part);
      sprite.scale.set(0.8 + part);
      sprite.alpha = DUST_ALPHA * (1 - part);
    }
  }

  return {
    /** They were put right by this much where they stand (settle.ts). */
    shifted(id: string, by: Point): void {
      const one = strides.get(id);
      if (one) strides.set(id, shiftedStride(one, by));
    },
    /** Every frame: where the feet are of everybody who can be seen. */
    look(
      feet: ReadonlyMap<string, Point>,
      isWet: boolean,
      hasWheels: (id: string) => boolean,
    ): void {
      const now = performance.now();
      for (const id of strides.keys()) if (!feet.has(id)) strides.delete(id);
      for (const [id, at] of feet) {
        const [next, steps] = stride(strides.get(id), at, now);
        strides.set(id, next);
        for (const step of steps) {
          const colour = floor.colourAt(step);
          if (!colour || soilOf(colour) !== "earth") continue;
          if (hasWheels(id)) {
            const [right, down] = WHEELS[step.way];
            const { x, y } = step.middle;
            for (const side of [-1, 1])
              print({ x: x + right * side, y: y + down * side }, wheelLines()[step.way], now);
          } else print(step, drawings()[step.way], now);
          if (step.isRunning && !isWet && !stillPlease.matches) puff(step, colour, now);
        }
      }
      age(now);
    },
  };
}
