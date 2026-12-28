import { Container, Graphics, Rectangle, Sprite, Texture } from "pixi.js";
import {
  boundsOf,
  darkCells,
  parseIndoorDoors,
  planFloor,
  regionAt,
  standingPlace,
} from "../shared/indoor-doors";
import { listenedAt, METAL_DOOR, type Muffler, WOODEN_DOOR } from "../shared/spatial-audio";
import type { SoundMap } from "../shared/sound-paths";
import { type Doorway, doorwaysOf, inPixels } from "../world/doors";
import {
  type Box,
  fromMiddle,
  gridOf,
  MIDDLE_ABOVE_FEET,
  middleOfBox,
  type Point,
  standsIn,
  TILE,
  type TiledMap,
  type Wam,
} from "../world/room";
import { canvasSprite, type Drawn } from "./draw";

const DARK = "#0b0a09";
/** Somebody who stands still at a shut door this long has an ear to it. */
const LISTEN_MS = 1500;
/** Leaves on the props-doors sheet, by their left edge: a pair, and one that stands alone. */
const LEAVES = {
  sheet: "props-doors",
  left: 68,
  right: 104,
  single: 171,
  top: 17,
  width: 32,
  height: 51,
};
const PLANK = { width: 10, edge: 0x1f1411, wood: 0x5b3527 };

export interface NamedPlace {
  name: string;
  /** Where a figure's middle is for somebody in the middle of it. */
  middle: Point;
  holds(at: Point): boolean;
}
interface Room {
  map: TiledMap;
  wam: Wam;
  grid: number[][];
  sound: SoundMap;
  drawn: Drawn;
  /** Somebody opened or shut this one just now. */
  moved(door: Doorway): void;
}

const joined = (a: Box, b: Box): Box => {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
};

/**
 * What a door inside a room changes for whoever looks at it: the shut ones are drawn, the rooms
 * behind them are dark with the people in them, and voices come through muffled. That they stop
 * people is the server's part (src/server/doors.ts). The arithmetic is the live game's.
 */
export function indoorDoors({ map, wam, grid, sound, drawn, moved }: Room) {
  let given: unknown;
  let doors: Doorway[] = [];
  const ground = gridOf(map, { ...wam, entities: {} }, new Map());
  let plan = planFloor(grid, [], ground);
  let hearing = sound;
  let pictures: Container[] = [];
  /** The way through above each shut door, by its number. It leads into the room behind. */
  let throughs = new Map<number, Graphics>();
  let viewer = -1;
  let dark: Uint8Array | undefined;
  let seen = "";
  let stood = { x: 0, y: 0, since: 0 };

  // Over the roofs and the light too, so nothing gives the room away.
  const curtain = canvasSprite(map.width, map.height, TILE, Infinity, "nearest");

  const cellOf = ({ x, y }: Point) =>
    [Math.floor(x / TILE), Math.floor((y + MIDDLE_ABOVE_FEET) / TILE)] as const;

  async function draw({ opening }: Doorway, facing: boolean, index: number): Promise<void> {
    const { x, y, width, height } = inPixels(opening);
    const box = new Container();
    // In front of somebody who stands behind it, behind somebody in front of it.
    box.zIndex = y + height - 1;
    pictures.push(box);
    drawn.stand(box);
    if (facing && height > LEAVES.height) {
      const through = new Graphics().rect(x, y, width, height - LEAVES.height).fill(DARK);
      through.visible = isUnseen(index);
      throughs.set(index, through);
      box.addChild(through);
    }
    const sheet = facing ? await drawn.sheetCalled(LEAVES.sheet) : undefined;
    if (box.destroyed) return;
    if (!sheet) {
      // Seen edge on, or in a map without that sheet: planks.
      const top = y - (facing ? 0 : TILE / 2);
      const thick = facing ? width : PLANK.width;
      box.addChild(
        new Graphics()
          .rect(x + (width - thick) / 2, top, thick, y + height - top)
          .fill(PLANK.wood)
          .stroke({ width: 2, color: PLANK.edge }),
      );
      return;
    }
    for (let index = 0; index < opening.width; index++) {
      const isAlone = index === opening.width - 1 && opening.width % 2 === 1;
      const edge = isAlone ? LEAVES.single : index % 2 ? LEAVES.right : LEAVES.left;
      const leaf = new Sprite(
        new Texture({
          source: sheet.source,
          frame: new Rectangle(edge, LEAVES.top, LEAVES.width, LEAVES.height),
        }),
      );
      leaf.position.set(x + index * TILE, y + height - LEAVES.height);
      box.addChild(leaf);
    }
  }

  /** Whether the room above this door is dark for whoever is looking. */
  function isUnseen(index: number): boolean {
    const { x, y } = plan.doors[index]!.opening;
    return y > 0 && dark?.[(y - 1) * map.width + x] === 1;
  }

  function hearThrough(): SoundMap {
    const { width, height } = map;
    const walls = sound.walls.slice();
    const shut = new Int16Array(width * height).fill(-1);
    doors.forEach(({ opening, open }, index) => {
      for (let y = opening.y; y < opening.y + opening.height; y++) {
        const first = y * width + opening.x;
        walls.fill(0, first, first + opening.width);
        if (!open) shut.fill(index, first, first + opening.width);
      }
    });
    return { width, height, walls, doors: shut };
  }

  /** Where the script greets somebody: on either side of a door, and in the room behind it. */
  function places(): NamedPlace[] {
    return plan.doors.flatMap(({ sides, parts, opening }, index) => {
      const put = (place: string, box: Box): NamedPlace => ({
        name: `manytowns-door:${doors[index]!.id}:${place}`,
        middle: middleOfBox(box),
        holds: (at) => standsIn(fromMiddle(at), box),
      });
      const [behind, front] = sides.map(({ where }) => standingPlace(opening, where, TILE));
      if (!parts) return [put("outside", joined(behind!, front!))];
      return [
        put("room", inPixels(boundsOf(plan, sides[0].region))),
        put("inside", behind!),
        put("outside", front!),
      ];
    });
  }

  function drawDark(): void {
    const { context } = curtain;
    context.clearRect(0, 0, map.width, map.height);
    context.fillStyle = DARK;
    dark?.forEach((isDark, cell) => {
      if (isDark) context.fillRect(cell % map.width, Math.floor(cell / map.width), 1, 1);
    });
    curtain.changed();
  }

  return {
    /** The doors as the room script has them from our server. Gives the places it listens for. */
    set(value: unknown): NamedPlace[] {
      given = value;
      const before = new Map(doors.map(({ id, open }) => [id, open]));
      doors = doorwaysOf(parseIndoorDoors(value), { map, wam, grid });
      plan = planFloor(
        grid,
        doors.map(({ opening }) => opening),
        ground,
      );
      hearing = hearThrough();
      seen = "";
      for (const picture of pictures) picture.destroy({ children: true });
      pictures = [];
      throughs = new Map();
      doors.forEach((door, index) => {
        if (!door.open) void draw(door, plan.doors[index]!.facing, index);
      });
      drawn.stand(curtain.sprite);
      for (const door of doors) if (before.get(door.id) === !door.open) moved(door);
      return places();
    },
    /** Props were moved, perhaps into a doorway. */
    placeAgain(gridNow: number[][], soundNow: SoundMap): void {
      grid = gridNow;
      sound = soundNow;
      if (doors.length) this.set(given);
      else {
        plan = planFloor(grid, [], ground);
        hearing = sound;
      }
    },
    sound: () => hearing,
    /** What a shut door does to a voice, by its number on the sound map. */
    muffler(index: number): Muffler {
      const door = doors[index]!;
      const muffler = door.sound === "metal" ? METAL_DOOR : WOODEN_DOOR;
      const isListening =
        Date.now() - stood.since >= LISTEN_MS &&
        plan.doors[index]!.sides.some(({ where }) =>
          standsIn(fromMiddle(stood), standingPlace(door.opening, where, TILE)),
        );
      return isListening ? listenedAt(muffler) : muffler;
    },
    /** Whether somebody there is behind a shut door. */
    hides(at: Point): boolean {
      const [x, y] = cellOf(at);
      return dark?.[y * map.width + x] === 1;
    },
    /** Follow the player. Costs nothing while nothing changes. `seesAll`: whoever furnishes the room. */
    look(me: Point, seesAll: boolean): void {
      if (me.x !== stood.x || me.y !== stood.y) stood = { ...me, since: Date.now() };
      if (!doors.length && !dark) return;
      // In a doorway they still see what they saw a step ago.
      const region = regionAt(plan, ...cellOf(me));
      if (region !== -1) viewer = region;
      const now = JSON.stringify([seesAll, viewer, doors.map(({ open }) => open)]);
      if (now === seen) return;
      seen = now;
      const open = doors.map((door) => seesAll || door.open);
      dark = darkCells(plan, open, viewer);
      drawDark();
      for (const [index, through] of throughs) through.visible = isUnseen(index);
    },
  };
}
export type IndoorDoors = ReturnType<typeof indoorDoors>;
