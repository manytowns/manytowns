import { PROPS } from "../../packs/prop-prefabs.ts";
import { MODULE_DOORS_UNBOARDED } from "../module-doors.ts";
import { compileRoomPlan } from "../plan/compile-room.ts";
import { WORLD_TILE_PX } from "../tile-size.ts";
import type { TmjMap } from "../tmj.ts";
import { areaProps, type WamEntityCollection, type WamFile } from "../wam.ts";
import type { AntechamberModule } from "./antechamber.ts";
import { boardedRoom, type Placed } from "./furnish.ts";

export interface LobbyDoor {
  /** Counted from 1, from the west. */
  door: number;
  /** The area in front of it. */
  sensor: string;
  /** The middle of its top edge, in the map's pixels. */
  x: number;
  y: number;
  /** The layer of the boards across it, for a spare door. */
  boards?: string;
}

/** The lobby's wall is this wide at least, however few doors it has. */
const FEWEST_BAYS = 6;
/** One door and the lantern beside it. */
const BAY = 3;
const HEIGHT = 13;
const DOOR_BASE = 2;

/**
 * The module lobby: a door for every module that can be played at the same time.
 * Only the doors are in the map. What is behind each, and who may go in, comes from
 * the schedule while people stand here (client/lobby-script.ts).
 */
export function buildModuleLobby(
  modules: readonly AntechamberModule[],
  options: {
    entityCollections: readonly WamEntityCollection[];
    /** Where the south door leads. */
    townUrl: string;
  },
): { tmj: TmjMap; wam: WamFile; doors: LobbyDoor[] } {
  const bays = Math.max(FEWEST_BAYS, modules.length);
  const W = 2 + bays * BAY;
  const doorX = (index: number) => 2 + index * BAY;
  const waiting = W - 7;
  const plan = boardedRoom(
    {
      key: "module-lobby",
      name: "Module Lobby",
      description: "Find your door. Your module's name is over it.",
      width: W,
      height: HEIGHT,
    },
    {
      pieces: [
        ...modules.map((_, index): Placed => ["DOOR_RUSTIC_BROWN", doorX(index), DOOR_BASE]),
        ...Array.from(
          { length: bays - 1 },
          (_, index): Placed => ["IRON_WALL_LANTERN_LIT", (index + 1) * BAY, 1],
        ),
        // West, seats that face each other over a low table.
        ["SOFA_BROWN_S", 3, 7],
        ["SOFA_BROWN_N", 3, 10],
        ["ARMCHAIR_GREEN_E", 2, 9],
        ["ARMCHAIR_CREAM_W", 6, 9],
        ["END_TABLE_DARK_BROWN", 4, 9],
        ["FLOOR_LAMP_WOOD_LIT", 1, 7],
        ["POTTED_TREE_PLANT", 1, 11],
        // East, a long table to wait at.
        ["WOOD_BENCH_DOWN", waiting, 7],
        ["WOOD_BENCH_DOWN", waiting + 2, 7],
        ["WOOD_BENCH", waiting, 10],
        ["WOOD_BENCH", waiting + 2, 10],
        ["FLOOR_LAMP_WOOD_LIT", W - 2, 7],
        ["POTTED_TREE_PLANT", W - 2, 11],
      ],
      on: [
        ["TABLE_CANDLE_LIT_A", waiting + 1, 8],
        ["HOUSEHOLD_OBJECT_PLATE", waiting + 3, 8],
      ],
      tables: [{ x: waiting, y: 8, w: 4, h: 2 }],
      rug: { x: 2, y: 7, w: 5, h: 4 },
    },
  );

  const sensor = (index: number) => `module-door-${index + 1}`;
  const boards = (index: number) => `boards-${index + 1}`;
  const isSpare = (index: number) => index >= MODULE_DOORS_UNBOARDED;
  const { tmj, wam } = compileRoomPlan(plan, {
    slug: plan.key,
    exitUrl: options.townUrl,
    entityCollections: options.entityCollections,
    dress: (room) => {
      room.setMapProperty("script", "module-lobby.js");
      modules.forEach((_, index) => {
        room.addAreaObject(room.floorLayer(), sensor(index), {
          x: doorX(index) - 1,
          y: DOOR_BASE + 1,
          width: BAY,
          height: 2,
        });
        if (!isSpare(index)) return;
        // On a layer of their own, so the script can take them down.
        const planks = PROPS.WINDOW_BOARDED!;
        const layer = room.addTileLayer(boards(index));
        for (let row = 0; row < planks.h; row++) {
          layer.set(
            doorX(index),
            DOOR_BASE - planks.h + 1 + row,
            room.tileAt(planks.pack, planks.y + row, planks.x),
          );
        }
      });
    },
  });

  // Read from the finished map, which stands in a wider margin than the plan.
  const areas = tmj.layers.flatMap((layer) => (layer.type === "objectgroup" ? layer.objects : []));
  const doors = modules.map((_, index): LobbyDoor => {
    const area = areas.find(({ name }) => name === sensor(index))!;
    return {
      door: index + 1,
      sensor: sensor(index),
      x: area.x + (BAY * WORLD_TILE_PX) / 2,
      y: area.y - PROPS.DOOR_RUSTIC_BROWN!.h * WORLD_TILE_PX,
      ...(isSpare(index) ? { boards: boards(index) } : {}),
    };
  });
  return { tmj, wam, doors };
}
