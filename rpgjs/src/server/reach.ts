/**
 * Our own server asks whether somebody can put their hand on a spot, before a paper is put down
 * or picked up there (packages/api/src/paper-reach.ts). Only the game knows where people stand.
 */
import type { Express } from "express";
import express from "express";
import { type Reached, reached } from "../world/reach.ts";
import type { Point, TiledMap } from "../world/room.ts";
import type { SoundMap } from "../shared/sound-paths.ts";
import type { Settings } from "./settings";
import { isSame } from "./staff-line.ts";

export interface Hand {
  /** The room's address, as its visitors have it. */
  room: string;
  /** What they may be known by here. */
  who: string[];
  at: Point;
}
interface Inside {
  walls: SoundMap;
  map?: TiledMap;
  /** Places are a figure's middle. */
  people: { uuid: string; at: Point }[];
}

export function readHand(body: any): Hand | null {
  const { room, who, at } = body ?? {};
  const isWhole =
    typeof room === "string" &&
    URL.canParse(room) &&
    Array.isArray(who) &&
    who.every((one) => typeof one === "string") &&
    Number.isFinite(at?.x) &&
    Number.isFinite(at?.y);
  return isWhole ? { room, who, at: { x: at.x, y: at.y } } : null;
}

/** With the game open twice, either of them will do. Whoever isn't there reaches nothing. */
export function reachOf({ who, at }: Hand, inside: Inside | undefined): Reached {
  const all = (inside?.people ?? [])
    .filter(({ uuid }) => who.includes(uuid))
    .map((one) => reached(inside!.walls, one.at, at, inside!.map));
  return (["ok", "wall"] as const).find((one) => all.includes(one)) ?? "far";
}

export function answerReach(
  app: Express,
  { apiToken }: Pick<Settings, "apiToken">,
  look: (room: string) => Inside | undefined,
): void {
  app.post("/reach", express.json({ limit: "2kb" }), (request, reply) => {
    if (!isSame(request.headers.authorization ?? "", apiToken)) return reply.sendStatus(401);
    const hand = readHand(request.body);
    if (!hand) return reply.sendStatus(400);
    reply.json({ reach: reachOf(hand, look(hand.room)) });
  });
}
