/**
 * RPG-JS lets everybody in through one lobby, and tells each of them who else is in it. Nobody stays
 * there or sees anybody, and a page may carry those people into its own room. So here the lobby
 * tells people about themselves only, and lets go of them once they are in their room.
 */
import { getRpgRoomMetadata, RpgMap, type RpgPlayer } from "@rpgjs/server";

interface Packet {
  type: string;
  value?: { players?: Record<string, unknown> } | string;
}

/** What the lobby has to say to all, as one of them may hear it. */
export function onlyOwn({ id }: { id: string }, packet: Packet): Packet | null {
  const { type, value } = packet;
  if (type !== "sync" || !value || typeof value !== "object") return packet;
  const { players, ...rest } = value;
  if (players && id in players) return { type, value: { ...rest, players: { [id]: players[id] } } };
  return Object.keys(rest).length ? { type, value: rest } : null;
}

/** Before RPG-JS opens a room: `rooms` are the kinds it can open. */
export function keepLobbyQuiet(rooms: any[]): void {
  const lobby = rooms.find((one) => getRpgRoomMetadata(one)?.kind === "lobby");
  if (!lobby) throw new Error("RPG-JS has no lobby any more");
  lobby.prototype.interceptorPacket = (player: RpgPlayer | undefined, packet: Packet) =>
    player ? onlyOwn(player as { id: string }, packet) : null;
}

/** RPG-JS would keep their place for five minutes. Whoever comes back gets a new ticket. */
export function leaveLobby(player: { id: string }, room: any): void {
  if (!(room instanceof RpgMap)) setTimeout(() => delete room.players()[player.id]);
}
