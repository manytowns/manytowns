import type { BuildingRecord } from "../packs/building-bands.ts";
import type { MergeOverlayOptions } from "../tools/merge-overlays.ts";
import type { GameRooms } from "./game-rooms.ts";
import type { PlacedPropSnapshot } from "./light/placed-props.ts";
import type { MapPlan } from "./plan/map-plan.ts";
import type { WorldSpecV1 } from "./spec/world-spec.ts";
import type { WamEntityCollection } from "./wam.ts";

/** One emitted room: its dist path + the assembled tmj/wam objects. */
export interface RoomOut {
  path: string;
  tmj: unknown;
  wam: unknown;
}

/**
 * What a game built on this engine brings to the map build: its own towns and
 * rooms, and what staff did to them by hand. The engine never imports a game;
 * the game starts the build and hands itself in.
 */
export interface GameMaps {
  /** Every room of the game's world, with its address, role and policy. */
  world: WorldSpecV1;
  /** The town as the game's code draws it, for a build with none from the Maps page. */
  town(options: {
    entityCollections: readonly WamEntityCollection[];
    buildings: readonly BuildingRecord[];
  }): RoomOut[];
  /** Its rooms that are there whatever town is built. */
  rooms(options: {
    entityCollections: readonly WamEntityCollection[];
    /** The engine's character page URL, for optional game-owned legacy facilities. */
    viewerUrl: string;
    /** Saved constructor placements keyed by path without "maps/" or ".wam". Never discarded. */
    roomBuildings: Readonly<Record<string, readonly BuildingRecord[]>>;
    /** The caller's former legacy-room opt-in. The game decides what it means. */
    legacy: boolean;
  }): RoomOut[];
  /** What it puts in every room: buttons, pages, zones and scripts. */
  inEveryRoom: GameRooms;
  /** Hand-placed props that cast shadows (light/placed-props.ts). */
  placedProps: PlacedPropSnapshot;
  /** What a release does with the things staff placed in one room, by its address. */
  overlayOptions(registryPath: string): MergeOverlayOptions;
}

/** A map of the game's own that staff can open on the Maps page. */
export interface OurMap {
  slug: string;
  label: string;
  /** `road` is where its way out leads until someone changes it. */
  plan(from: {
    road: string;
    townBuildings(): Promise<BuildingRecord[]>;
  }): MapPlan | Promise<MapPlan>;
}
