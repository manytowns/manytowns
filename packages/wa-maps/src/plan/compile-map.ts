import type { TmjMap } from "../tmj.ts";
import type { WamEntityCollection, WamFile } from "../wam.ts";
import { compileMapPlan } from "./compile.ts";
import { compileRoomPlan } from "./compile-room.ts";
import { atAddresses } from "./doors.ts";
import { roomPath, type MapPlan, type RoomPlan } from "./map-plan.ts";

export interface CompiledPlace {
  /** What it was built from. */
  place: MapPlan | RoomPlan;
  /** Within the folder of the map's rooms, without an ending. */
  path: string;
  tmj: TmjMap;
  wam: WamFile;
}

/** Build a saved map: its outdoors first, then the rooms behind its doors. */
export function compileMap(
  saved: MapPlan,
  options: { slug: string; entityCollections: readonly WamEntityCollection[] },
): CompiledPlace[] {
  const plan = atAddresses(saved);
  return [
    { place: plan, path: options.slug, ...compileMapPlan(plan, options) },
    ...plan.rooms.map((room) => ({
      place: room,
      path: roomPath(options.slug, room.key),
      ...compileRoomPlan(room, options),
    })),
  ];
}
