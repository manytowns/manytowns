import { roomPadding } from "../interiors/pad-room.ts";
import { builtPlacePath } from "./built-paths.ts";
import type { Concern } from "./edit.ts";
import { OUTDOORS, type MapPlan, type PlanPoint, type PlanRect } from "./map-plan.ts";

/**
 * The game's characters on a map. They are not part of the plan: they live on the
 * NPC pages, by the tiles of the room as the game has it, and the map page only
 * shows them where they stand.
 */
export interface MapNpc {
  key: string;
  name: string;
  /** The room of the map they are in, by its key. Empty is outdoors. */
  place: string;
  onDuty: boolean;
  /** Where they go, in order, by the game's tiles. */
  spots: readonly PlanPoint[];
  /** Where they look out for somebody coming by, by the game's tiles. */
  watches: readonly PlanRect[];
  /** Their own page. */
  page: string;
  /** Where what they do is changed, if it can be. */
  change?: string;
}

export interface MapNpcs {
  npcs: readonly MapNpc[];
  /** The places of this map that are in the game, by key: their address there. */
  places: Readonly<Record<string, string>>;
  /** Where somebody new is made, for those who may. */
  add?: string;
}

/** Where each place of a map is in the game. */
export function placePaths(slug: string, plan: MapPlan): Record<string, string> {
  return {
    [OUTDOORS]: builtPlacePath(slug, OUTDOORS),
    ...Object.fromEntries(
      plan.rooms.map(({ key, address }) => [key, builtPlacePath(slug, address ?? key)]),
    ),
  };
}

/** How far the game's tiles of a place lie from the plan's: small rooms get a dark edge. */
export function gameOffset(plan: MapPlan, place: string): PlanPoint {
  const room = plan.rooms.find(({ key }) => key === place);
  const { left: x = 0, top: y = 0 } = (room && roomPadding(room.width, room.height)) ?? {};
  return { x, y };
}

/** This character by the plan's own tiles. */
export function onPlan(plan: MapPlan, npc: MapNpc): MapNpc {
  const by = gameOffset(plan, npc.place);
  const move = <T extends PlanPoint>(at: T): T => ({ ...at, x: at.x - by.x, y: at.y - by.y });
  return { ...npc, spots: npc.spots.map(move), watches: npc.watches.map(move) };
}

/**
 * Who would be left standing in a wall, or in a room that is gone, once this plan is in
 * the game. Worth knowing, not a reason to hold the map back: they can only be moved to
 * the new ground once it is there.
 */
export function npcConcerns(
  plan: MapPlan,
  npcs: readonly MapNpc[],
  shut: (place: string, at: PlanPoint) => boolean,
): Concern[] {
  return npcs.flatMap((npc): Concern[] => {
    const { place, name } = npc;
    const size = place === OUTDOORS ? plan : plan.rooms.find(({ key }) => key === place);
    if (!size) return [{ text: `${name} is in a room this map no longer has.` }];
    const at = onPlan(plan, npc).spots.find(
      (spot) =>
        spot.x < 0 ||
        spot.y < 0 ||
        spot.x >= size.width ||
        spot.y >= size.height ||
        shut(place, spot),
    );
    if (!at) return [];
    return [{ text: `${name} cannot get to one of their spots any more.`, at, room: place }];
  });
}
