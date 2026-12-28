import type { ApiConfig } from "./config.ts";

/**
 * Platform-owned room registry for the active game world.
 *
 * Map-storage owns WAM/TMJ files, but it cannot know which maps are public,
 * staff-only, hub entrances, or useful exit targets. Keep that policy here until
 * the hub/game model graduates into DB tables.
 */

export const ROOM_TAGS = ["admin", "editor"] as const;

export interface ShortMapDescription {
  name: string;
  roomUrl: string;
  wamUrl: string;
  description?: string;
}

export interface SameWorldRequest {
  roomUrl?: string;
  tags?: string | string[];
  bypassTagFilter?: string | boolean;
}

/**
 * The module lobby and the rooms behind its doors. The doors are part of the map
 * release and the schedule decides what is behind each, so a new module needs no
 * build. The last doors are boarded up until a game is busy enough to need them.
 */
export const MODULE_LOBBY_PATH = "maps/lobby/module-lobby.wam";
export const MODULE_DOOR_COUNT = 8;
export const MODULE_DOORS_UNBOARDED = 6;

export const moduleDoorPath = (door: number) => `maps/modules/door-${door}.wam`;

/** The door that leads to a room, or null when it is no module room. */
export function moduleDoorOf(path: string): number | null {
  const door = Number(/^maps\/modules\/door-(\d)\.wam$/u.exec(path)?.[1]);
  return door >= 1 && door <= MODULE_DOOR_COUNT ? door : null;
}

export function mapStorageRoomUrl(path: string): string {
  return `/~/${path}`;
}

export function mapStorageWamUrl(path: string, config: Pick<ApiConfig, "publicMapStorageUrl">) {
  return `${config.publicMapStorageUrl.replace(/\/+$/, "")}/${path}`;
}

export function roomPathFromUrl(roomUrl: string | undefined, config: Pick<ApiConfig, "playUrl">) {
  if (!roomUrl) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(roomUrl, config.playUrl);
  } catch {
    return undefined;
  }
  const match = /^\/~\/(.+\.wam)$/.exec(parsed.pathname);
  return match?.[1] as `maps/${string}.wam` | undefined;
}
