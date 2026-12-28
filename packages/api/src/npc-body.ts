/**
 * An NPC the browser-free service stands in a room carries its player's own
 * uuid behind this mark (packages/spatial-bot room-client.ts).
 * Only a server can set a uuid, so no player can wear it. The game client reads
 * it to drop what makes no sense on an NPC, and staff code has to see through it:
 * an NPC in its chair is in its chair however it got there.
 */
export const NPC_UUID_PREFIX = "npc:";

/** The player uuid behind whatever uuid a room reports. */
export function playerUuidInRoom(roomUserUuid: string): string {
  return roomUserUuid.startsWith(NPC_UUID_PREFIX)
    ? roomUserUuid.slice(NPC_UUID_PREFIX.length)
    : roomUserUuid;
}
