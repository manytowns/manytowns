import { posix } from "node:path";
import { ROOM_LIGHT_PROPERTY, type RoomLight } from "../light/room-light.ts";
import type { TmjMap } from "../tmj.ts";
import type { WamFile } from "../wam.ts";
import { homeBehind, lampBy, shownName } from "./doors.ts";
import { pieceBox } from "./edit.ts";
import { builtMapDirectory, builtPlacePath } from "./built-paths.ts";
import {
  OUTDOORS,
  placeOf,
  type DoorSound,
  type MapPlan,
  type PlanArea,
  type PlanLock,
  type PlanRect,
  type RoomPlan,
} from "./map-plan.ts";

/** A locked door as the server keeps it. Cells are those of the finished map. */
export interface BuiltDoor extends Pick<PlanLock, "key" | "name" | "opensFor"> {
  roomPath: string;
  areaName: string;
  /** Null for a door in a doorway of its own map. */
  targetPath: string | null;
  targetEntry: string | null;
  locksInside: boolean;
  shutsAfterSeconds: number | null;
  sound: DoorSound;
  /** The front door of a room that somebody can claim as their own. */
  isHome: boolean;
  hidden: {
    lights: { area: string; light: string }[];
    panels: string[];
    leaveLit: string[];
    panelText: string;
    touches: number;
    opening: PlanRect;
  } | null;
}

/** One place of a map with the files it was built to. */
interface BuiltPlace {
  place: MapPlan | RoomPlan;
  tmj: TmjMap;
  wam: WamFile;
}

/** The locked doors of a finished map: the outdoors first, then its rooms. */
export function builtDoors(slug: string, places: readonly BuiltPlace[]): BuiltDoor[] {
  const plan = places.map(({ place }) => place).find((place) => "rooms" in place);
  const address = (key: string) => builtPlacePath(slug, key);
  const target = (url: string) => {
    const key = placeOf(url);
    return key === undefined ? posix.join(builtMapDirectory(slug), url) : address(key);
  };
  return places.flatMap((built) => {
    const { place } = built;
    return place.areas.flatMap((area): BuiltDoor[] => {
      const { lock, exit } = area;
      if (!lock) return [];
      return [
        {
          key: lock.key,
          name: lock.name,
          opensFor: lock.opensFor,
          roomPath: address("key" in place ? place.key : OUTDOORS),
          areaName: shownName(place.areas, area),
          targetPath: exit ? target(exit.url) : null,
          targetEntry: exit?.to ?? null,
          locksInside: !exit && Boolean(lock.locksInside),
          shutsAfterSeconds: ((!exit || lock.hidden) && lock.shutsAfter) || null,
          sound: lock.sound ?? "wood",
          isHome: plan !== undefined && homeBehind(plan, area) !== undefined,
          hidden: lock.hidden ? hiddenPart(built, area) : null,
        },
      ];
    });
  });
}

function hiddenPart({ place, tmj, wam }: BuiltPlace, door: PlanArea): BuiltDoor["hidden"] {
  // A small room is padded out to the size of a screen, so its cells have moved.
  const drawn = wam.areas.find(({ name }) => name === door.name)!;
  const [dx, dy] = [drawn.x / tmj.tilewidth - door.x, drawn.y / tmj.tileheight - door.y];
  const property = tmj.properties?.find(({ name }) => name === ROOM_LIGHT_PROPERTY);
  const flames = property ? (JSON.parse(String(property.value)) as RoomLight).lights : [];
  const { panelText, touches, opening } = door.lock!.hidden!;
  const marked = place.areas.filter(({ touch }) => touch === "lit" || touch === "out");
  return {
    lights: marked.map((area) => {
      const box = pieceBox(lampBy(place, area)!);
      const flame = flames.find(
        ([, , , column, row]) =>
          column - dx >= box.x &&
          column - dx < box.x + box.w &&
          row - dy >= box.y &&
          row - dy < box.y + box.h,
      );
      if (!flame) throw new Error(`the light by "${area.name}" is not in the built map`);
      return { area: area.name, light: `${flame[3]},${flame[4]}` };
    }),
    // Players' browsers are sent this list, so its order must not tell which is the door.
    panels: [door, ...place.areas.filter(({ touch }) => touch === "panel")]
      .map(({ name }) => name)
      .sort(),
    leaveLit: marked.filter(({ touch }) => touch === "lit").map(({ name }) => name),
    panelText,
    touches,
    opening: { ...opening!, x: opening!.x + dx, y: opening!.y + dy },
  };
}
