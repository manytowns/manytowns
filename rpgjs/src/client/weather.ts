/**
 * Draws the weather over a room out of doors: pictures that repeat over the whole map and slide
 * across it, so it stays put when the player walks, and single points of light. What falls or
 * drifts lies under the light, and the night darkens it like everything else; what glows lies over
 * it. The kinds and what each does to the light are in shared/weather.ts.
 */
import { Container, Graphics, Sprite, Texture, TilingSprite } from "pixi.js";
import { moteAt, type Swarm } from "../shared/motes";
import { parseRoomLight, ROOM_LIGHT_PROPERTY } from "../shared/room-light";
import {
  flashAt,
  parseWeather,
  type Showing,
  Turning,
  type Weather,
  WEATHER_NOW_VARIABLE,
} from "../shared/weather";
import { type Box, property, TILE, type TiledMap } from "../world/room";
import type { Drawn } from "./draw";
import { weatherShown } from "./settings";

/** Over the roofs and under the light, and over its glow. Those are at 2 ** 60 and 2 ** 61. */
const FALLING_AT = 2 ** 58;
const GLOWING_AT = 2 ** 62;
const FLASH = 0.4;
/** Where the player stands when the roof over them is taken away; packages/wa-maps names these. */
const UNDER_ROOF = "under-roof-";

type Brush = CanvasRenderingContext2D;
type Paint = (brush: Brush, size: number, random: () => number) => void;

interface Sheet {
  readonly paint: Paint;
  readonly size?: number;
  /** Map pixels to one of the picture's. */
  readonly scale?: number;
  readonly isSoft?: boolean;
  /** Map pixels a second. */
  readonly drift?: readonly [x: number, y: number];
  /** Swings from side to side this far, in map pixels. */
  readonly sway?: number;
  readonly alpha?: number;
  /** Shows for this many seconds in a place, then in another. */
  readonly hops?: number;
  /** Also there, without moving, for people who asked their device for less movement. */
  readonly isHaze?: boolean;
}

/** The same picture each time, so nothing about it depends on luck. */
function dice(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

/** Paints something at the edge again on the other side, so the picture repeats without a seam. */
function around(size: number, x: number, y: number, paint: (x: number, y: number) => void): void {
  for (const across of [-size, 0, size])
    for (const down of [-size, 0, size]) paint(x + across, y + down);
}

const streaks =
  (count: number, length: number, lean: number, colour: string): Paint =>
  (brush, size, random) => {
    for (let one = 0; one < count; one++) {
      const long = Math.round(length * (0.6 + random() * 0.4));
      brush.fillStyle = `rgba(${colour},${0.45 + random() * 0.55})`;
      around(size, Math.floor(random() * size), Math.floor(random() * size), (x, y) => {
        for (let step = 0; step < long; step++)
          brush.fillRect(x - Math.round(step * lean), y + step, 1, 1);
      });
    }
  };
const specks =
  (count: number, sizes: readonly number[], ...colours: string[]): Paint =>
  (brush, size, random) => {
    for (let one = 0; one < count; one++) {
      const wide = sizes[Math.floor(random() * sizes.length)]!;
      brush.fillStyle = colours[Math.floor(random() * colours.length)]!;
      around(size, Math.floor(random() * size), Math.floor(random() * size), (x, y) =>
        brush.fillRect(x, y, wide, wide),
      );
    }
  };
/** Little rings where drops land. */
const splashes =
  (count: number): Paint =>
  (brush, size, random) => {
    brush.fillStyle = "rgba(214,228,246,0.8)";
    for (let one = 0; one < count; one++) {
      const wide = random() < 0.5 ? 1 : 2;
      around(size, Math.floor(random() * size), Math.floor(random() * size), (x, y) => {
        brush.fillRect(x - wide, y - 1, wide * 2 + 1, 1);
        brush.fillRect(x - wide - 1, y, 1, 1);
        brush.fillRect(x + wide + 1, y, 1, 1);
      });
    }
  };
/** Banks of something soft, longer than they are high. */
const clouds =
  (colour: string, count: number): Paint =>
  (brush, size, random) => {
    for (let one = 0; one < count; one++) {
      const wide = size * (0.12 + random() * 0.2);
      const thick = 0.1 + random() * 0.22;
      around(size, random() * size, random() * size, (x, y) => {
        brush.save();
        brush.translate(x, y);
        brush.scale(1, 0.55);
        const puff = brush.createRadialGradient(0, 0, 0, 0, 0, wide);
        for (const [stop, part] of [
          [0, 1],
          [0.5, 0.6],
          [1, 0],
        ] as const)
          puff.addColorStop(stop, `rgba(${colour},${thick * part})`);
        brush.fillStyle = puff;
        brush.fillRect(-wide, -wide, wide * 2, wide * 2);
        brush.restore();
      });
    }
  };
/** Long pale lines that show which way it blows. */
const gusts =
  (count: number, colour: string): Paint =>
  (brush, size, random) => {
    for (let one = 0; one < count; one++) {
      const long = 40 + Math.floor(random() * 70);
      const bend = random() * 6;
      around(size, Math.floor(random() * size), Math.floor(random() * size), (x, y) => {
        for (let step = 0; step < long; step++) {
          const middle = Math.sin((step / long) * Math.PI);
          brush.fillStyle = `rgba(${colour},${middle * 0.55})`;
          brush.fillRect(x + step, y + Math.round(Math.sin((step / long) * 5) * bend), 1, 1);
        }
      });
    }
  };
const LEAF = [
  [0, 0],
  [1, 0],
  [2, 0],
  [1, 1],
  [2, 1],
  [3, 1],
  [2, 2],
] as const;
const leaves =
  (count: number): Paint =>
  (brush, size, random) => {
    const colours = ["#8a5a2b", "#a8743a", "#6f6a35", "#7c4526"];
    for (let one = 0; one < count; one++) {
      const [turnX, turnY] = [random() < 0.5 ? -1 : 1, random() < 0.5 ? -1 : 1];
      brush.fillStyle = colours[Math.floor(random() * colours.length)]!;
      around(size, Math.floor(random() * size), Math.floor(random() * size), (x, y) => {
        for (const [right, down] of LEAF) brush.fillRect(x + right * turnX, y + down * turnY, 1, 1);
      });
    }
  };
/** One point of light with a soft edge. */
const spark =
  (core: string, halo: string): Paint =>
  (brush, size) => {
    const middle = size / 2;
    const shine = brush.createRadialGradient(middle, middle, 0, middle, middle, middle);
    shine.addColorStop(0, `rgba(${halo},0.85)`);
    shine.addColorStop(1, `rgba(${halo},0)`);
    brush.fillStyle = shine;
    brush.fillRect(0, 0, size, size);
    brush.fillStyle = `rgb(${core})`;
    brush.fillRect(middle - 1, middle - 1, 2, 2);
  };

const RAIN = "206,222,244";
const haze = (colour: string, speed: number, alpha: number, banks = 26): Sheet[] => [
  {
    paint: clouds(colour, banks),
    scale: 4,
    isSoft: true,
    drift: [speed, 3],
    alpha,
    isHaze: true,
  },
  {
    paint: clouds(colour, Math.round(banks * 0.7)),
    scale: 6,
    isSoft: true,
    drift: [-speed * 0.6, 2],
    alpha,
    isHaze: true,
  },
];
const drops = (count: number, alpha: number): Sheet[] =>
  [0.42, 0.57].map((hops) => ({ paint: splashes(count), hops, alpha }));

const SHEETS: Partial<Record<Weather, readonly Sheet[]>> = {
  drizzle: [
    { paint: streaks(50, 6, 0.1, RAIN), drift: [-24, 300], alpha: 0.5 },
    { paint: streaks(35, 8, 0.1, RAIN), size: 320, drift: [-34, 380], alpha: 0.55 },
    ...drops(7, 0.35),
  ],
  rain: [
    { paint: streaks(95, 12, 0.2, RAIN), drift: [-110, 540], alpha: 0.5 },
    { paint: streaks(75, 17, 0.2, RAIN), size: 320, drift: [-150, 740], alpha: 0.6 },
    ...drops(18, 0.5),
  ],
  storm: [
    { paint: streaks(130, 15, 0.45, RAIN), drift: [-320, 710], alpha: 0.55 },
    { paint: streaks(105, 22, 0.45, RAIN), size: 320, drift: [-420, 930], alpha: 0.65 },
    ...drops(30, 0.55),
  ],
  snow: [
    { paint: specks(75, [1], "#e8eef8"), drift: [-6, 26], sway: 7, alpha: 0.85 },
    { paint: specks(48, [2], "#ffffff"), size: 320, drift: [-12, 42], sway: 12, alpha: 0.9 },
    { paint: specks(16, [3], "#ffffff"), size: 384, drift: [-18, 60], sway: 16, alpha: 0.9 },
  ],
  fog: haze("226,231,234", 9, 0.9, 44),
  wind: [
    { paint: gusts(12, "240,240,232"), size: 384, drift: [310, 14], alpha: 0.8 },
    { paint: leaves(13), size: 384, drift: [190, 34], sway: 10 },
    { paint: leaves(10), size: 448, drift: [250, 20], sway: 18 },
  ],
  ash: [
    { paint: specks(70, [1], "#b9b1aa", "#6e6762"), drift: [7, 18], sway: 9, alpha: 0.9 },
    {
      paint: specks(60, [2], "#cbc4bd", "#837b75"),
      size: 320,
      drift: [11, 30],
      sway: 15,
      alpha: 0.9,
    },
    ...haze("150,140,134", 5, 0.4),
  ],
  dust: [
    ...haze("206,164,104", 90, 0.75),
    { paint: gusts(12, "236,206,150"), size: 384, drift: [420, 22], alpha: 0.6 },
    { paint: specks(70, [1, 1, 2], "#e2bd83", "#b98d52"), drift: [360, 30], alpha: 0.7 },
  ],
  embers: haze("96,70,62", 6, 0.55),
  greenfog: haze("142,166,104", 7, 0.8),
};

interface Glowing extends Swarm {
  readonly looks: readonly Sheet[];
  /** Only seen in the dark. */
  readonly isForNight?: boolean;
}
const SWARMS: Partial<Record<Weather, Glowing>> = {
  embers: {
    looks: [
      { paint: spark("255,214,140", "255,110,30"), size: 14 },
      { paint: spark("255,180,90", "255,80,20"), size: 10 },
    ],
    density: 160,
    drift: [20, -38],
    sway: 10,
    lives: [2.5, 6],
    glow: [0.1, 0.4, 1],
  },
  greenfog: {
    looks: [{ paint: spark("214,255,150", "120,220,60"), size: 14 }],
    density: 70,
    drift: [4, -8],
    sway: 14,
    lives: [5, 9],
    glow: [0.4, 0.5, 1],
  },
  fireflies: {
    looks: [{ paint: spark("250,255,170", "190,230,60"), size: 18 }],
    density: 55,
    drift: [5, -4],
    sway: 18,
    lives: [3.5, 7],
    glow: [0.2, 0.35, 0.65],
    isForNight: true,
  },
};
/** A little past the edges of the screen, so that nothing comes and goes in sight. */
const EDGE = 40;

const pictures = new Map<Sheet, Texture>();
/** Painted the first time it is needed, and kept for the next room. */
function pictureOf(sheet: Sheet): Texture {
  const known = pictures.get(sheet);
  if (known) return known;
  const { paint, size = 256, isSoft } = sheet;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  paint(canvas.getContext("2d")!, size, dice(pictures.size + 7));
  const texture = Texture.from(canvas, true);
  texture.source.scaleMode = isSoft ? "linear" : "nearest";
  texture.source.addressMode = "repeat";
  pictures.set(sheet, texture);
  return texture;
}

const stillPlease = matchMedia("(prefers-reduced-motion: reduce)");
const holds = ({ x, y, width, height }: Box, at: { x: number; y: number }) =>
  at.x >= x && at.x < x + width && at.y >= y && at.y < y + height;

export function roomWeather(
  map: TiledMap,
  drawn: Drawn,
  remembered: (name: string) => unknown,
  named: readonly (Box & { name: string })[],
) {
  const light = parseRoomLight(property(map, ROOM_LIGHT_PROPERTY));
  const isOutdoors = Boolean(light && !light.dim);
  const turning = new Turning();
  const roofs = named.filter(({ name }) => name.startsWith(UNDER_ROOF));
  const [width, height] = [map.width * TILE, map.height * TILE];
  const falling = new Container({ zIndex: FALLING_AT });
  const glowing = new Container({ zIndex: GLOWING_AT });
  const flash = new Sprite({ texture: Texture.WHITE, width, height, blendMode: "add" });
  flash.tint = 0xb8_c8_ff;
  const sheets = new Map<Weather, { sprite: TilingSprite; sheet: Sheet }[]>();
  const swarms = new Map<Weather, Sprite[]>();
  let showing: Showing = [];
  let dark = 0;
  let roof: Box | undefined;

  function sheetsOf(kind: Weather) {
    const known = sheets.get(kind);
    if (known) return known;
    const made = (SHEETS[kind] ?? []).map((sheet) => {
      const sprite = new TilingSprite({ texture: pictureOf(sheet), width, height });
      sprite.tileScale.set(sheet.scale ?? 1);
      falling.addChild(sprite);
      return { sprite, sheet };
    });
    sheets.set(kind, made);
    return made;
  }

  /** There are only as many as fill the screen, and they come along with it. */
  function glow(seconds: number, isStill: boolean): void {
    const from = glowing.toLocal({ x: 0, y: 0 });
    const to = glowing.toLocal({ x: innerWidth, y: innerHeight });
    const [left, top] = [from.x - EDGE, from.y - EDGE];
    const block = [to.x + EDGE - left, to.y + EDGE - top] as const;
    /** The same spot of the map, as often as the block repeats, where it is in sight. */
    const inSight = (at: number, start: number, size: number) =>
      Math.round(start + ((((at - start) % size) + size) % size));
    for (const [kind, swarm] of Object.entries(SWARMS) as [Weather, Glowing][]) {
      const strength = showing.find(([one]) => one === kind)?.[1] ?? 0;
      const seen = isStill ? 0 : strength * (swarm.isForNight ? dark : 1);
      const all = swarms.get(kind) ?? [];
      swarms.set(kind, all);
      const count = seen && Math.round((swarm.density * block[0] * block[1]) / 1e6);
      while (all.length < count) {
        const texture = pictureOf(swarm.looks[all.length % swarm.looks.length]!);
        all.push(glowing.addChild(new Sprite({ texture, anchor: 0.5, blendMode: "add" })));
      }
      for (const [one, sprite] of all.entries()) {
        sprite.visible = one < count;
        if (!sprite.visible) continue;
        const { x, y, shine } = moteAt(swarm, one, seconds, block);
        sprite.position.set(inSight(x, left, block[0]), inSight(y, top, block[1]));
        sprite.alpha = shine * seen;
      }
    }
  }

  function move(): void {
    const seconds = performance.now() / 1000;
    const isStill = stillPlease.matches;
    for (const [kind, all] of sheets) {
      const strength = showing.find(([one]) => one === kind)?.[1] ?? 0;
      for (const { sprite, sheet } of all) {
        const { drift = [0, 0], sway = 0, alpha = 1, hops, isHaze } = sheet;
        sprite.alpha = isStill && !isHaze ? 0 : alpha * strength;
        sprite.visible = sprite.alpha > 0.004;
        if (!sprite.visible) continue;
        if (hops) {
          const hop = Math.floor(seconds / hops);
          sprite.tilePosition.set((hop * 97) % 256, (hop * 161) % 256);
          sprite.alpha *= 1 - ((seconds / hops) % 1);
          continue;
        }
        const time = isStill ? 0 : seconds;
        // A picture that has gone its own length is back where it began. Smaller numbers stay exact.
        const length = (sheet.size ?? 256) * (sheet.scale ?? 1);
        const x = (time * drift[0] + Math.sin(time * 0.9) * sway) % length;
        const y = (time * drift[1]) % length;
        // Whole pixels keep small things crisp; something soft would be seen to jerk.
        if (sheet.isSoft) sprite.tilePosition.set(x, y);
        else sprite.tilePosition.set(Math.round(x), Math.round(y));
      }
    }
    glow(seconds, isStill);
    const storm = showing.find(([one]) => one === "storm")?.[1] ?? 0;
    flash.alpha = isStill ? 0 : FLASH * storm * flashAt(Date.now());
    flash.visible = flash.alpha > 0;
  }

  /** It is dry where the roof was taken away to show the player inside. */
  function keepDry(under: Box | undefined): void {
    if (under === roof) return;
    roof = under;
    for (const box of [falling, glowing]) {
      const before = box.mask;
      box.mask = null;
      if (before instanceof Graphics) before.destroy();
      if (!under) continue;
      const hole = new Graphics()
        .rect(under.x, under.y, under.width, under.height)
        .fill(0xff_ff_ff);
      box.addChild(hole);
      box.setMask({ mask: hole, inverse: true });
    }
  }

  falling.onRender = move;
  return {
    isOutdoors,
    /** What the sky does now, also for the light. */
    showing: () => showing,
    isTurning: turning.isTurning,
    isUnderRoof: () => Boolean(roof),
    /** Several times a second, with how dark it is, from 0 to 1. */
    look(me: { x: number; y: number } | undefined, darkness: number): void {
      showing = turning.look(parseWeather(remembered(WEATHER_NOW_VARIABLE)), Date.now());
      if (!isOutdoors) return;
      dark = darkness;
      if (!falling.parent) {
        glowing.addChild(flash);
        for (const box of [falling, glowing]) drawn.stand(box);
      }
      for (const [kind] of showing) sheetsOf(kind);
      falling.visible = glowing.visible = weatherShown.get();
      keepDry(me && roofs.find((one) => holds(one, me)));
    },
  };
}
export type RoomWeather = ReturnType<typeof roomWeather>;
