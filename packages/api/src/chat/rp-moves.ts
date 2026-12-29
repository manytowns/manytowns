/**
 * What figures do besides walk: the sheets the avatar service draws for it (services/avatar,
 * MOVES and HELD in packages/avatar-media/tools/lpc2woka.py), and how a move is played from
 * them. The game's own figures use it as well (rpgjs/src/client/moves.ts).
 */

/** Pixels. The row of a sheet says which way they face: down, left, right, up. */
export const FRAME = 64;
/** `top`: its first row. Whoever falls does it facing us, so that has only one. */
export const MOVES = {
  slash: { top: 0, frames: 6 },
  thrust: { top: 4, frames: 8 },
  shoot: { top: 8, frames: 13 },
  cast: { top: 12, frames: 7 },
  fall: { top: 16, frames: 6 },
  sit: { top: 17, frames: 3 },
  gesture: { top: 21, frames: 3 },
  run: { top: 25, frames: 8 },
} as const;
export type MoveName = keyof typeof MOVES;

/** A figure we drew whole only walks. One the avatar service puts together can do the rest. */
const PERSON = /^(.*\/)char-([0-9a-f-]{36})\.png(\?.*)?$/u;
export const movesOf = (look: string | null): string | null => {
  const [, folder, id, version = ""] = PERSON.exec(look ?? "") ?? [];
  return id ? `${folder}char-${id}-moves.png${version}` : null;
};

/** Where on the sheet a frame of a move is. */
export const frameAt = (move: MoveName, facing: number, frame: number) => ({
  x: frame * FRAME,
  y: (MOVES[move].top + (move === "fall" ? 0 : facing)) * FRAME,
});
/** Only their face, to lay over whatever they do: a column for each. */
export const FACES = {
  blush: 0,
  closed: 1,
  happy: 2,
  sad: 3,
  angry: 4,
  shock: 5,
  shame: 6,
  eyeroll: 7,
} as const;
export type FaceName = keyof typeof FACES;
const FACES_TOP = 29;
/** From behind there is none to see. Some heads sit a pixel lower while they stand still. */
export const faceAt = (face: FaceName, facing: number, isStanding: boolean) =>
  facing > 2
    ? null
    : {
        x: FACES[face] * FRAME,
        y: (FACES_TOP + facing + (isStanding && facing > 0 ? 2 : 0)) * FRAME,
      };
type Shift = readonly [right: number, down: number];
/** How far the head is from where it is when they stand: facing down, left and right. */
const HEADS: Partial<Record<MoveName, Record<number, readonly Shift[]>>> = {
  sit: {
    0: [
      [0, 2],
      [0, 8],
      [0, 9],
    ],
    2: [
      [0, -2],
      [-3, 0],
      [3, 0],
    ],
  },
  gesture: {
    2: [
      [0, -2],
      [6, -2],
      [-6, -2],
    ],
  },
};
/** In a wheelchair they sit as on a chair, also while their arms do something. */
export function headAt(
  move: MoveName | null,
  frame: number,
  facing: number,
  hasWheels: boolean,
  legs = 0,
): Shift {
  const [right, over] = (move && HEADS[move]?.[frame]?.[facing]) ?? [0, 0];
  // Whoever sits is no higher for their long legs.
  const down = over + (move === "sit" || hasWheels ? legs : 0);
  if (!hasWheels || (move === "sit" && frame === 2)) return [right, down];
  const [aside, up] = HEADS.sit![2]![facing] ?? [0, 0];
  return move === "sit" ? [aside, up + legs] : [right + aside, down + up];
}

/** Our server says so in the address of their picture (packages/api/src/woka.ts). */
export const hasWheels = (look: string | null): boolean => /[?&]wheels=1(?:&|$)/u.test(look ?? "");

/** How many pixels longer, or shorter, than anybody's their legs and trunk are, from the same place. */
export function buildOf(look: string | null): { legs: number; trunk: number } {
  const [, legs = 0, trunk = 0] = /[?&]build=(-?\d+)\.(-?\d+)(?:&|$)/u.exec(look ?? "") ?? [];
  return { legs: Number(legs), trunk: Number(trunk) };
}

/**
 * How large they are shown, where 1 is as they are drawn. Whoever draws a figure or what it holds
 * draws both in this size, from the feet. The head has its size in the drawing already.
 */
export function sizeOf(look: string | null): { width: number; height: number } {
  const [, width = 100, height = 100] = /[?&]size=(\d+)\.(\d+)(?:&|$)/u.exec(look ?? "") ?? [];
  return { width: Number(width) / 100, height: Number(height) / 100 };
}

/** From the foot of the picture of somebody on a chair to what they sit on. */
export const SEAT_OVER_FOOT = 18;
/** From there to the top of the head, standing or on a chair, and from the chin to it. */
const HEAD_OVER_FOOT = 51;
const HEAD_HIGH = 20;
/** How much higher or lower the top of their head is than anybody's, in pixels of the map. */
export function headOver(look: string | null, isSeated = false): number {
  const { legs, trunk } = buildOf(look);
  const [, head = 100] = /[?&]head=(\d+)(?:&|$)/u.exec(look ?? "") ?? [];
  const drawn =
    trunk + (isSeated || hasWheels(look) ? 0 : legs) + HEAD_HIGH * (Number(head) / 100 - 1);
  // On a chair they grow and shrink from the seat.
  const usual = HEAD_OVER_FOOT - (isSeated ? SEAT_OVER_FOOT : 0);
  return (usual + drawn) * sizeOf(look).height - usual;
}

/** Lying there. */
export const FALLEN = MOVES.fall.frames - 1;

/** What they hold, on a sheet of its own: four rows in front of them, four behind. */
export const HELD = {
  dagger: 64,
  club: 192,
  axe: 192,
  longsword: 192,
  rapier: 192,
  saber: 192,
  glowsword: 192,
  mace: 192,
  flail: 192,
  halberd: 192,
  scythe: 192,
  bow: 64,
} as const;
export type HeldName = keyof typeof HELD;
export const heldSheet = (look: string, held: HeldName): string =>
  look.replace(/[^/]*$/u, `held-${held}.png`);

export interface Attack {
  move: MoveName;
  /** Frames in the order they are seen. */
  frames: readonly number[];
  held?: HeldName;
  /** The club's art counts the other way from the arm that swings it. */
  isTurnedRound?: true;
  /** At which of them it lands or leaves. */
  hits: number;
  /** What flies. */
  flies?: "arrow" | "bullet" | "mind";
}

const SWING = { move: "slash", frames: [0, 1, 2, 3, 4, 5], hits: 3 } as const;
const STAB = { ...SWING, held: "dagger" } as const;
/** By what they attack with. A bite is no move of the arms. */
export const ATTACKS = {
  brawl: SWING,
  small: STAB,
  pair: STAB,
  melee: { ...SWING, frames: [5, 4, 3, 2, 1, 0], hits: 2, held: "club", isTurnedRound: true },
  two: { ...SWING, held: "axe" },
  bow: {
    ...{ move: "shoot", held: "bow", flies: "arrow" },
    ...{ frames: [0, 2, 4, 6, 8, 8, 9, 10, 11], hits: 6 },
  },
  // Nobody has drawn a gun for these figures, so only the arm and the flash are seen.
  gun: { move: "thrust", frames: [0, 2, 4, 5, 5, 5, 4, 2], flies: "bullet", hits: 3 },
  mind: { move: "cast", frames: [0, 1, 2, 3, 4, 5, 5, 6], flies: "mind", hits: 5 },
  teeth: null,
} as const satisfies Record<string, Attack | null>;
export type How = keyof typeof ATTACKS;
/** An attack with one weapon in particular, for a game that names them. */
export const swingOf = (held: Exclude<HeldName, "bow" | "club">): Attack => ({ ...SWING, held });

export const FRAME_MS = 70;

/** Which way somebody faces to look at a spot: 0 down, 1 left, 2 right, 3 up. */
export function towards(
  from: readonly [number, number],
  to: readonly [number, number],
): 0 | 1 | 2 | 3 {
  const [x, y] = [to[0] - from[0], to[1] - from[1]];
  if (Math.abs(x) >= Math.abs(y) && x !== 0) return x < 0 ? 1 : 2;
  return y < 0 ? 3 : 0;
}

/** The service draws a sheet when it is first asked for, and may be busy with somebody else's. */
const AGAIN_MS = [2000, 6000, 20_000];
const sheets = new Map<string, HTMLImageElement | "coming" | "none">();
/** A sheet that can be drawn from. The first time it is only sent for: `came` says when it is here. */
export function sheetHere(url: string, came: () => void = () => {}): HTMLImageElement | null {
  if (!sheets.has(url)) {
    sheets.set(url, "coming");
    const load = (tries: number) => {
      const image = new Image();
      image.addEventListener("load", () => {
        sheets.set(url, image);
        came();
      });
      image.addEventListener("error", () => {
        const ms = AGAIN_MS[tries];
        if (ms === undefined) sheets.set(url, "none");
        else setTimeout(load, ms, tries + 1);
      });
      image.src = url;
    };
    load(0);
  }
  const found = sheets.get(url);
  return typeof found === "object" ? found : null;
}

type Gesture = readonly [move: MoveName, frames: readonly number[], times: number, ms: number];
/**
 * One for each of the emotes, in their order: thumbs up, heart, laughing, clapping, in love, folded
 * hands, crying, angry, surprised, embarrassed, rolling eyes, asleep. Some only show in the face.
 */
export const GESTURES: readonly (Gesture | null)[] = [
  // Hands on their hips, the nearest there is to a thumb.
  ["gesture", [0], 1, 1500],
  ["cast", [2], 1, 1500],
  ["gesture", [0, 1], 5, 130],
  ["cast", [2, 3], 6, 110],
  ["gesture", [1, 2], 3, 260],
  ["cast", [2], 1, 2200],
  null,
  ["gesture", [0], 1, 2200],
  ["gesture", [2], 1, 900],
  null,
  null,
  null,
];
/** The face that goes with each of them. */
export const EMOTE_FACES: readonly FaceName[] = [
  ...(["happy", "blush", "happy", "happy", "blush", "closed"] as const),
  ...(["sad", "angry", "shock", "shame", "eyeroll", "closed"] as const),
];
