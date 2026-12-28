/**
 * How our own server sees who is in which room and removes somebody. It asks from
 * packages/api/src/player-management/game-admin.ts.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Express } from "express";
import type { WebSocket } from "ws";
import type { Presence, Seen } from "./presence";
import type { Settings } from "./settings";
import { forgetTickets } from "./visits.ts";

export const STAFF_LINE = "/ws/admin/rooms";

export const isSame = (one: string, other: string) =>
  one.length === other.length && timingSafeEqual(Buffer.from(one), Buffer.from(other));

/** The rooms this note may ask about; none when we didn't sign it or it is too old. */
export function roomsAllowed(jwt: unknown, secret: string, now = Date.now()): string[] {
  const [head, body, signature, ...more] = String(jwt).split(".");
  if (!head || !body || !signature || more.length) return [];
  const ours = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  // Compared as bytes: a signature may hold any sign at all.
  if (!isSame(Buffer.from(signature).toString("hex"), Buffer.from(ours).toString("hex"))) return [];
  try {
    const { exp, authorizedRoomIds } = JSON.parse(Buffer.from(body, "base64url").toString());
    return exp * 1000 > now && Array.isArray(authorizedRoomIds) ? authorizedRoomIds : [];
  } catch {
    return [];
  }
}

export function staffLine({ apiToken, socketsToken }: Settings, presence: Presence) {
  return {
    addTo(app: Express): void {
      app.get("/rooms", (request, reply) => {
        if (!isSame(request.headers.authorization ?? "", apiToken)) return reply.sendStatus(401);
        reply.json(presence.counts());
      });
    },
    take(socket: WebSocket, _request: IncomingMessage): void {
      const stops: (() => void)[] = [];
      const tell = (type: string, data: unknown) => socket.send(JSON.stringify({ type, data }));
      const watch = (room: string) => {
        const came = ({ uuid, name }: Seen) =>
          tell("MemberJoin", { uuid, name, roomId: room, ipAddress: "" });
        stops.push(presence.watch(room, came, ({ uuid }) => tell("MemberLeave", { uuid })));
      };
      socket.on("message", (raw) => {
        let note: any;
        try {
          note = JSON.parse(String(raw));
        } catch {
          return socket.close();
        }
        const rooms = roomsAllowed(note?.jwt, socketsToken);
        if (!rooms.length) return socket.close(1008, "Not signed by our server");
        if (note.event === "listen") rooms.forEach(watch);
        const { type, userUuid, message } = note.message ?? {};
        if (note.event !== "user-message" || type !== "banned") return;
        // Also when they are on their way in, and in no room yet.
        forgetTickets(String(userUuid));
        for (const room of rooms) presence.remove(room, String(userUuid), String(message));
      });
      socket.on("close", () => stops.forEach((stop) => stop()));
      socket.on("error", () => socket.close());
    },
  };
}
