/** Rooms only one visitor can be in. Each is drawn from the map of a room everybody else shares. */
import { schema, sql } from "@manytowns/db";

const COPIES = "maps/visits/";
const COPY = /^maps\/visits\/([0-9a-f-]{36})\/(.+)$/u;

/** Where all the copies of one visitor are. */
export const copiesOf = (playerId: string): string => `${COPIES}${playerId}/`;
export const copyFor = (playerId: string, roomPath: string): string =>
  copiesOf(playerId) + roomPath;

/** Whose copy this is, and of which room; null for any other room. */
export function readCopy(roomPath: string): { playerId: string; roomPath: string } | null {
  const [, playerId, of] = COPY.exec(roomPath) ?? [];
  return playerId && of ? { playerId, roomPath: of } : null;
}

/** The room everybody else knows it as. */
export const sharedRoom = (roomPath: string): string => readCopy(roomPath)?.roomPath ?? roomPath;

/** Leaves out the doors in visitors' copies, for lists of a town's own. */
export const isOwnDoor = sql`not starts_with(${schema.doors.roomPath}, ${COPIES})`;
