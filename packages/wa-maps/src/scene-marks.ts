/**
 * What action mode draws on the ground: squares to walk to, a ring round everybody's feet
 * and the squares of tasks. They are tiles of the map, on empty layers just under the
 * figures, because a page laid over the map covers the people standing there. The room
 * script puts them down (client/scene-script.ts).
 */
import { PNG } from "pngjs";
import { WORLD_TILE_PX } from "./tile-size.ts";
import type { TmjMap, TmjTileLayer } from "./tmj.ts";

type Color = readonly [red: number, green: number, blue: number, alpha: number];
/** The color of one pixel of a tile, or nothing. */
type Paint = (x: number, y: number) => Color | undefined;

const TILE = WORLD_TILE_PX;
/** As the art packs have it, so that a fractional zoom never bleeds a neighbour in. */
const BORDER = 1;
const CELL = TILE + 2 * BORDER;

// Bright, with a dark edge: the night is laid over the ground too, and one of the two still
// shows then, on pale sand as on dark grass.
const GOLD = [255, 200, 95] as const;
const GREEN = [160, 230, 130] as const;
const RED = [255, 125, 95] as const;
const DARK = [24, 16, 8] as const;

/** Lowest first: a layer holds one tile a square, and two of these can share one. */
export const SCENE_LAYERS = {
  squares: "scene-squares",
  tasks: "scene-tasks",
  rings: "scene-rings",
} as const;
export const SCENE_MARKS_TILESET = "scene-marks";

const edge = (x: number, y: number) => Math.min(x, y, TILE - 1 - x, TILE - 1 - y);
const isCorner = (x: number, y: number, inset: number) =>
  Math.min(x, TILE - 1 - x) === inset && Math.min(y, TILE - 1 - y) === inset;

const square =
  (line: number, shade: number, fill: number): Paint =>
  (x, y) => {
    const inset = edge(x, y);
    if (inset === 0) return isCorner(x, y, 0) ? undefined : [...DARK, shade];
    return [...GOLD, inset === 1 ? line : fill];
  };

/** Dashed, so that it reads as a place and not as a square to walk to. */
const task =
  (color: readonly [number, number, number]): Paint =>
  (x, y) => {
    if (edge(x, y) > 1) return undefined;
    const along = edge(x, 15) <= 1 ? y : x;
    return along % 8 < 5 ? [...color, 255] : undefined;
  };

const ring =
  (color: readonly [number, number, number], width: number, alpha = 255): Paint =>
  (x, y) => {
    const across = x + 0.5 - TILE / 2;
    const down = y + 0.5 - 15;
    const within = (rx: number) => (across / rx) ** 2 + (down / (rx - 7)) ** 2 <= 1;
    if (!within(15) || within(14 - width)) return undefined;
    return within(14) ? [...color, alpha] : [...DARK, (alpha * 3) / 5];
  };

/** Every tile by the name the script asks for it with, in the order of the picture. */
export const SCENE_MARKS = {
  "scene-near": square(255, 130, 60),
  "scene-far": square(140, 60, 26),
  "scene-task": task(GOLD),
  "scene-task-done": task(GREEN),
  "scene-turn": ring(GOLD, 3),
  "scene-players": ring(GREEN, 2),
  "scene-threats": ring(RED, 2),
  "scene-players-out": ring(GREEN, 2, 100),
  "scene-threats-out": ring(RED, 2, 100),
} as const satisfies Record<string, Paint>;

/** The tiles side by side, each with its edge repeated around it as in the art packs. */
export function sceneMarksPng(): Buffer {
  const paints: Paint[] = Object.values(SCENE_MARKS);
  const png = new PNG({ width: paints.length * CELL, height: CELL });
  const inTile = (at: number) => Math.min(TILE - 1, Math.max(0, at - BORDER));
  paints.forEach((paint, index) => {
    for (let y = 0; y < CELL; y++) {
      for (let x = 0; x < CELL; x++) {
        const color = paint(inTile(x), inTile(y));
        if (color) png.data.set(color, (y * png.width + index * CELL + x) * 4);
      }
    }
  });
  return PNG.sync.write(png);
}

/** Give a finished room the layers and tiles; its picture belongs beside the room at `image`. */
export function addSceneMarks(
  map: Pick<TmjMap, "layers" | "tilesets" | "width" | "height" | "nextlayerid">,
  image: string,
): void {
  const names = Object.keys(SCENE_MARKS);
  const figures = map.layers.findIndex(({ name }) => name === "floorLayer");
  if (figures < 0) throw new Error("A room needs its floorLayer before it gets scene marks.");
  map.layers.splice(
    figures,
    0,
    ...Object.values(SCENE_LAYERS).map((name): TmjTileLayer => ({
      id: map.nextlayerid++,
      type: "tilelayer",
      name,
      x: 0,
      y: 0,
      width: map.width,
      height: map.height,
      visible: true,
      opacity: 1,
      data: Array.from({ length: map.width * map.height }, () => 0),
    })),
  );
  map.tilesets.push({
    firstgid: Math.max(1, ...map.tilesets.map((set) => set.firstgid + set.tilecount)),
    name: SCENE_MARKS_TILESET,
    image,
    imagewidth: names.length * CELL,
    imageheight: CELL,
    tilewidth: TILE,
    tileheight: TILE,
    columns: names.length,
    tilecount: names.length,
    margin: BORDER,
    spacing: 2 * BORDER,
    tiles: names.map((name, id) => ({
      id,
      properties: [{ name: "name", type: "string", value: name }],
    })),
  });
}
