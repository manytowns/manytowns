/**
 * Our own server deleted visitors who had the town to themselves, and asks us to forget their copies of
 * its rooms (packages/api/src/visitors/visitors.ts).
 */
import type { Express } from "express";
import express from "express";
import { roomId } from "../world/room.ts";
import type { Settings } from "./settings";
import { isSame } from "./staff-line.ts";

/** The copies of a room are all in here, so no other room can be forgotten by mistake. */
const COPIES = "maps/visits/";
export const isCopy = (id: string): boolean => id.startsWith(roomId(COPIES));

/** The folders they were in, as room ids begin; null when it isn't a list of those. */
export function readFolders(body: any): string[] | null {
  const under = body?.under;
  const isFolder = (one: unknown) =>
    typeof one === "string" &&
    one.startsWith(COPIES) &&
    /^[^/]+\/$/u.test(one.slice(COPIES.length));
  return Array.isArray(under) && under.every(isFolder) ? under.map(roomId) : null;
}

export function forgetWhenAsked(
  app: Express,
  { apiToken }: Pick<Settings, "apiToken">,
  forget: (isGone: (id: string) => boolean) => void,
): void {
  app.post("/forget-rooms", express.json({ limit: "1mb" }), (request, reply) => {
    if (!isSame(request.headers.authorization ?? "", apiToken)) return reply.sendStatus(401);
    const folders = readFolders(request.body);
    if (!folders) return reply.sendStatus(400);
    forget((id) => folders.some((folder) => id.startsWith(folder)));
    reply.sendStatus(204);
  });
}
