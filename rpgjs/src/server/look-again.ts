/**
 * Our own server changed a room's props, or anything else in its files, and asks us to read them now.
 * Without this it is seen when we next look by ourselves (entries/node.ts).
 */
import type { Express } from "express";
import express from "express";
import type { Settings } from "./settings";
import { isSame } from "./staff-line.ts";

/** The room's address, as its visitors have it. */
export function readRoomAddress(body: any): string | null {
  const room = body?.room;
  return typeof room === "string" && URL.canParse(room) ? room : null;
}

/** It answers before the room is read. A room nobody has been in is read when somebody comes. */
export function lookWhenAsked(
  app: Express,
  { apiToken }: Pick<Settings, "apiToken">,
  look: (room: string) => void,
): void {
  app.post("/look-again", express.json({ limit: "2kb" }), (request, reply) => {
    if (!isSame(request.headers.authorization ?? "", apiToken)) return reply.sendStatus(401);
    const room = readRoomAddress(request.body);
    if (!room) return reply.sendStatus(400);
    look(room);
    reply.sendStatus(202);
  });
}
