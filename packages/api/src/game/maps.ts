/** Join part 4. The maps a game brings, for the Maps page and whatever builds a map. */
import type { OurMap } from "@manytowns/wa-maps/src/game-maps.ts";
import { NO_GAME_ROOMS, type GameRooms } from "@manytowns/wa-maps/src/game-rooms.ts";
import type { BundleOptions } from "@manytowns/wa-maps/src/plan/bundle.ts";
import { builtMapPath } from "@manytowns/wa-maps/src/plan/built-paths.ts";
import type { MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";

/** A game-owned starting plan that staff can copy any number of times. */
export interface MapTemplate {
  /** A stable lowercase slug, unique among templates. "empty" belongs to the engine. */
  id: string;
  name: string;
  about: string;
  /** A fresh plan for this name. No road is supplied until the town is registered. */
  plan(from: { name: string; road?: string }): MapPlan | Promise<MapPlan>;
}

export interface TownMaps {
  /** Maps of its own that staff can open on the Maps page, each until it was opened once. */
  offered: readonly OurMap[];
  /** Its buttons, zones and scripts, and the name of its town. */
  inEveryRoom: GameRooms;
  /** Repeatable starting plans for the editor. Default: empty ground only. */
  templates?: readonly MapTemplate[];
  /** Props placed by hand, which cast shadows. Default: none. */
  placedProps?: BundleOptions["placedProps"];
  /** The rooms of a map saved before plans held their own. Default: it has none. */
  withRooms?(plan: Omit<MapPlan, "rooms"> & { rooms?: MapPlan["rooms"] }): MapPlan;
}

export interface MapRules {
  /** Default: no offered maps or templates, and nothing added to a room. */
  maps?: TownMaps;
  /**
   * What the list of props in its map storage was called before "World Props", when its last world
   * release was made with an engine of its own. Default: no other name is known.
   */
  formerPropCollection?: string;
}

/** Every answer a page of maps needs, with the defaults filled in. */
export type MapAnswers = Required<Omit<TownMaps, "placedProps">> &
  Pick<TownMaps, "placedProps"> & {
    /** "maps/*.wam" of the town everybody arrives in: where the roads of a new map lead. */
    town: string;
  };

/** `places` is the game's, by its one part needed here: rooms.ts would bring the browser's code along. */
export const mapAnswers = (maps?: TownMaps, places?: { town?: string }): MapAnswers => {
  const templates = maps?.templates ?? [];
  const ids = new Set<string>();
  for (const { id } of templates) {
    if (id === "empty" || !/^[a-z][a-z0-9-]*$/u.test(id) || ids.has(id)) {
      throw new Error(`Invalid or duplicate map template id: ${id}`);
    }
    ids.add(id);
  }
  return {
    town: places?.town ?? builtMapPath((maps?.inEveryRoom ?? NO_GAME_ROOMS).town),
    offered: maps?.offered ?? [],
    templates,
    inEveryRoom: maps?.inEveryRoom ?? NO_GAME_ROOMS,
    placedProps: maps?.placedProps,
    withRooms: maps?.withRooms ?? ((plan) => ({ ...plan, rooms: plan.rooms ?? [] })),
  };
};
