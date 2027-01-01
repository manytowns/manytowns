/**
 * A game's own server asks where people stand, and has them turned, seated, held or hidden
 * (packages/api/src/figures.ts). Only this server knows, and only it can make it so for everybody.
 */
import type { Express } from "express";
import express from "express";
import type { Crossing } from "../world/crossings.ts";
import type { Facing } from "../world/facing.ts";
import type { Point } from "../world/room.ts";
import type { Settings } from "./settings";
import { isSame } from "./staff-line.ts";
import type { Hiding } from "./unseen.ts";
import {
  readFigureActor,
  readPlacedCommand,
  type FigureActor,
  type PlacedCommand,
  type PlacedFigure,
  type PlacedFigures,
} from "./placed-figures.ts";

/** Somebody in a room, as the server has them now. */
export interface Figure {
  id?: string;
  placedBy?: string | null;
  /** Only of a placed figure: who it was placed as. */
  characterId?: string | null;
  uuid: string;
  name: string;
  isNpc: boolean;
  /** The middle of the figure. */
  at: Point;
  faces: Facing;
  isSitting: boolean;
  /** When the game's hold on them ends, in milliseconds since 1970. */
  heldUntil: number | null;
  /** Somebody in the room doesn't see them. */
  isUnseen: boolean;
}

/** What stays the same of a placed figure, also while somebody plays it. */
export const placedIdentity = (
  one: PlacedFigure | undefined,
): Required<Pick<Figure, "id" | "placedBy" | "characterId">> | undefined =>
  one && { id: one.id, placedBy: one.placedBy, characterId: one.characterId };

/** Its ends are squares of the map, with the height of the roof they are on. */
export interface CrossingThere extends Pick<Crossing, "id" | "kind" | "name" | "oneWay"> {
  from: Point & { height: number };
  to: Point & { height: number };
}

export type Deed =
  | { do: "turn"; to: Facing }
  | { do: "sit" | "stand" | "let go" | "show" }
  | { do: "hold"; forMs: number; says: string }
  | { do: "cross"; crossing: string }
  | ({ do: "hide" } & Hiding);
/** The room's address, as its visitors have it, and what is asked about it. */
export type Asked = { room: string } & (
  | { ask: "who" | "crossings" | "npc sources" }
  | { ask: "sight"; from: Point | string; to: Point | string }
  | { ask: "unseen"; by: string }
  | { ask: "do"; who: string; deed: Deed }
  | { ask: "placed"; actor: FigureActor; command: PlacedCommand }
);

const WAYS: readonly unknown[] = ["up", "down", "left", "right"] satisfies Facing[];
const LONGEST_HOLD_MS = 60_000;
const LONGEST_HIDING_MS = 60 * 60_000;
const LONGEST_WORDS = 120;
const LONGEST_ID = 300;

const isPoint = (at: any): at is Point => Number.isFinite(at?.x) && Number.isFinite(at?.y);
/** One end of a line of sight: a place, or the id of whoever stands there. */
const readEnd = (end: unknown): Point | string | null => {
  if (typeof end === "string") return end && end.length <= LONGEST_ID ? end : null;
  return isPoint(end) ? placeIn(end) : null;
};
const isTime = (ms: unknown, longest: number): ms is number =>
  typeof ms === "number" && ms > 0 && ms <= longest;
const isList = (all: unknown): all is string[] =>
  Array.isArray(all) && all.every((one) => typeof one === "string");

function readDeed(deed: any): Deed | null {
  switch (deed?.do) {
    case "turn":
      return WAYS.includes(deed.to) ? { do: "turn", to: deed.to } : null;
    case "sit":
    case "stand":
    case "let go":
    case "show":
      return { do: deed.do };
    case "cross":
      return typeof deed.crossing === "string" ? { do: "cross", crossing: deed.crossing } : null;
    case "hold": {
      const { forMs, says } = deed;
      const isWhole =
        isTime(forMs, LONGEST_HOLD_MS) && typeof says === "string" && says.length <= LONGEST_WORDS;
      return isWhole ? { do: "hold", forMs, says } : null;
    }
    case "hide": {
      const { forMs, from, seenBy } = deed;
      if (!isTime(forMs, LONGEST_HIDING_MS)) return null;
      if (isList(from) && seenBy === undefined) return { do: "hide", forMs, from };
      return isList(seenBy) && from === undefined ? { do: "hide", forMs, seenBy } : null;
    }
    default:
      return null;
  }
}

/** `z`: how high they are, as we said it ourselves of somebody on a roof. */
const placeIn = ({ x, y, z }: Point): Point => ({ x, y, ...(Number.isFinite(z) && { z }) });
export function readAsked(body: any): Asked | null {
  const { room, ask, from, to, by, who } = body ?? {};
  if (typeof room !== "string" || !URL.canParse(room)) return null;
  if (ask === "placed") {
    const actor = readFigureActor(body.actor);
    const command = readPlacedCommand(body.command);
    return actor && command ? { room, ask, actor, command } : null;
  }
  if (ask === "who" || ask === "crossings" || ask === "npc sources") return { room, ask };
  if (ask === "sight") {
    const [one, other] = [readEnd(from), readEnd(to)];
    return one !== null && other !== null ? { room, ask, from: one, to: other } : null;
  }
  if (ask === "unseen") return typeof by === "string" ? { room, ask, by } : null;
  const deed = ask === "do" && typeof who === "string" ? readDeed(body.deed) : null;
  return deed && { room, ask: "do", who, deed };
}

export interface Figures {
  who(room: string): Figure[];
  canSee(room: string, from: Point, to: Point): boolean;
  /** The uuids of everybody this one doesn't see there. */
  unseen(room: string, by: string): string[];
  /** What takes people from one square to another there. None while nobody has opened the room. */
  crossings(room: string): CrossingThere[];
  /** Whether it was done. */
  does(room: string, who: string, deed: Deed): boolean;
}

/** Where whoever has this id stands. Somebody with the room open twice stands in two places. */
function placesOf(all: readonly Figure[], end: Point | string): Point[] {
  if (typeof end !== "string") return [end];
  return all
    .filter(({ id, uuid }) => [id, uuid].includes(end) || uuid === `npc:${end}`)
    .map(({ at }) => at);
}

export function answerFigures(
  app: Express,
  { apiToken }: Pick<Settings, "apiToken">,
  /** A room by its address. */
  idOf: (address: string) => string,
  figures: Figures,
  placed?: PlacedFigures,
): void {
  const answer = async (asked: Asked) => {
    if (asked.ask === "npc sources") return placed?.sources() ?? { characterIds: [], npcIds: [] };
    const room = idOf(asked.room);
    switch (asked.ask) {
      case "placed":
        return (
          placed?.command(asked.room, asked.actor, asked.command) ?? {
            ok: false,
            why: "Figures are not available.",
            figures: [],
          }
        );
      case "who":
        return figures.who(room);
      case "crossings":
        return figures.crossings(room);
      case "sight": {
        const { from, to } = asked;
        const all = [from, to].some((end) => typeof end === "string") ? figures.who(room) : [];
        const others = placesOf(all, to);
        return placesOf(all, from).some((one) =>
          others.some((other) => figures.canSee(room, one, other)),
        );
      }
      case "unseen":
        return figures.unseen(room, asked.by);
      case "do":
        return figures.does(room, asked.who, asked.deed);
    }
  };
  app.post("/figures", express.json({ limit: "100kb" }), async (request, reply) => {
    if (!isSame(request.headers.authorization ?? "", apiToken)) return reply.sendStatus(401);
    const asked = readAsked(request.body);
    if (!asked) return reply.sendStatus(400);
    try {
      reply.json({ answer: await answer(asked) });
    } catch (error) {
      console.error("Figures could not answer", error);
      reply.sendStatus(503);
    }
  });
}
