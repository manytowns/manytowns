/** Short scenes run by staff. Like holds and hiding, these last only in this server's memory. */
import { randomUUID } from "node:crypto";
import type { Point } from "../world/room.ts";
import type { Facing } from "../world/facing.ts";
import type { Part, Stage } from "./npc-line.ts";
import type { RoomMap } from "../../../packages/spatial-bot/src/room-map.ts";
import {
  cellOf,
  faceToward,
  feetAt,
  followRoute,
  lengthOf,
  routeFor,
  without,
} from "./figure-route.ts";

import { FIGURE_LIMITS } from "../shared/placed-figures.ts";
export { FIGURE_LIMITS } from "../shared/placed-figures.ts";
export interface FigureActor {
  id: string;
  uuid: string;
  isStaff: boolean;
}
export interface PlacedFigure {
  id: string;
  uuid: string;
  npcId: string | null;
  characterId: string | null;
  name: string;
  picture: string;
  at: Point;
  faces: Facing;
  placedBy: string;
  ownerId: string;
  movedBy: string;
  revision: number;
  steppedInBy: string | null;
  isWalking: boolean;
  why: string | null;
}
export interface PlacedCommand {
  do:
    | "list"
    | "reports"
    | "place"
    | "walk"
    | "stop"
    | "turn"
    | "face"
    | "say"
    | "remove"
    | "take"
    | "step in"
    | "step out";
  ids?: string[];
  revisions?: Record<string, number>;
  name?: string;
  picture?: string;
  npcId?: string;
  characterId?: string;
  /** Trusted identity of an autonomous source, never a browser choice. */
  sourceUuid?: string;
  at?: Point;
  count?: number;
  single?: boolean;
  to?: Facing;
  text?: string;
  leave?: boolean;
}
export interface PlacedAnswer {
  ok: boolean;
  why?: string;
  figures: PlacedFigure[];
  createdIds?: string[];
}
interface Standing extends PlacedFigure {
  room: string;
  ownerUuid: string;
  stage: Stage;
  part?: Part;
  journey: number;
  target?: Point;
  single?: boolean;
  sourceUuid?: string;
  awayAt?: number;
}
const point = (at: unknown): at is Point => {
  const p = at as Point | undefined;
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && (p.z === undefined || p.z === 0);
};
const MAX_NAME = 80;
const nameOf = (name: string, index: number, count: number): string => {
  const end = count > 1 ? ` ${index + 1}` : "";
  let start = "";
  for (const letter of name.trim()) {
    if (start.length + letter.length > MAX_NAME - end.length) break;
    start += letter;
  }
  return start + end;
};
const ways: unknown[] = ["up", "right", "down", "left"];
const actions: unknown[] = [
  "list",
  "reports",
  "place",
  "walk",
  "stop",
  "turn",
  "face",
  "say",
  "remove",
  "take",
  "step in",
  "step out",
];
export function readPlacedCommand(value: any): PlacedCommand | null {
  if (!value || !actions.includes(value.do)) return null;
  if (value.do === "list") return { do: "list" };
  if (value.do === "reports") {
    if (value.ids === undefined) return { do: "reports" };
    if (
      !Array.isArray(value.ids) ||
      !value.ids.length ||
      value.ids.length > FIGURE_LIMITS.room ||
      value.ids.some((id: unknown) => typeof id !== "string")
    )
      return null;
    return { do: "reports", ids: [...new Set<string>(value.ids)] };
  }
  if (value.do === "place") {
    if (value.single !== undefined && typeof value.single !== "boolean") return null;
    if (
      value.sourceUuid !== undefined &&
      (typeof value.sourceUuid !== "string" ||
        !value.sourceUuid.startsWith("npc:") ||
        value.sourceUuid.length <= 4 ||
        value.sourceUuid.length > 200 ||
        typeof value.characterId !== "string" ||
        !value.characterId)
    )
      return null;
    if (
      !point(value.at) ||
      typeof value.name !== "string" ||
      !value.name.trim() ||
      value.name.length > MAX_NAME ||
      typeof value.picture !== "string" ||
      !value.picture ||
      value.picture.length > 2000
    )
      return null;
    if (
      value.count !== undefined &&
      (!Number.isSafeInteger(value.count) || value.count < 1 || value.count > FIGURE_LIMITS.room)
    )
      return null;
    if ([value.npcId, value.characterId].some((id) => id !== undefined && typeof id !== "string"))
      return null;
  } else {
    if (
      !Array.isArray(value.ids) ||
      !value.ids.length ||
      value.ids.length > FIGURE_LIMITS.room ||
      value.ids.some((id: unknown) => typeof id !== "string")
    )
      return null;
    if (
      value.revisions !== undefined &&
      (typeof value.revisions !== "object" ||
        value.revisions === null ||
        Object.values(value.revisions).some((r) => !Number.isSafeInteger(r)))
    )
      return null;
    if (["walk", "face", "step out"].includes(value.do) && !point(value.at)) return null;
    if (value.do === "turn" && !ways.includes(value.to)) return null;
    if (
      value.do === "say" &&
      (typeof value.text !== "string" || !value.text.trim() || value.text.length > 200)
    )
      return null;
    if (value.do === "step out" && typeof value.leave !== "boolean") return null;
    if ((value.do === "step in" || value.do === "step out") && value.ids.length !== 1) return null;
  }
  return value;
}
export function readFigureActor(value: any): FigureActor | null {
  return value &&
    typeof value.id === "string" &&
    typeof value.uuid === "string" &&
    typeof value.isStaff === "boolean"
    ? { id: value.id, uuid: value.uuid, isStaff: value.isStaff }
    : null;
}
const snapshot = ({
  id,
  uuid,
  npcId,
  characterId,
  name,
  picture,
  at,
  faces,
  placedBy,
  ownerId,
  movedBy,
  revision,
  steppedInBy,
  isWalking,
  why,
}: Standing): PlacedFigure => ({
  id,
  uuid,
  npcId,
  characterId,
  name,
  picture,
  at: { ...at },
  faces,
  placedBy,
  ownerId,
  movedBy,
  revision,
  steppedInBy,
  isWalking,
  why,
});

export function placedFigures(
  open: (room: string) => Promise<Stage>,
  options: {
    now?: () => number;
    pause?: (ms: number) => Promise<void>;
    id?: () => string;
    sourcesChanged?: () => void;
  } = {},
) {
  const inside = new Map<string, Standing>();
  const sourceOwners = new Map<string, Set<Standing>>();
  // A report form may still be open when staff take the figure out.
  const reportable = new Map<
    string,
    { figure: PlacedFigure; room: string; stage: Stage; until: number }
  >();
  const REPORTS_KEPT = 128;
  const REPORTABLE_MS = 15 * 60_000;
  const now = options.now ?? Date.now;
  let queue: Promise<unknown> = Promise.resolve();
  const isServer = (actor: FigureActor) =>
    actor.id === "server" && actor.uuid === "server" && actor.isStaff;
  const maySee = (stage: Stage, uuid: string, actor?: FigureActor) =>
    !actor || isServer(actor) || !stage.isHiddenFrom?.(actor, uuid);
  const shown = (one: Standing, room: string, actor?: FigureActor) =>
    (one.room === room || (!!actor && one.steppedInBy === actor.id)) &&
    maySee(one.stage, one.uuid, actor);
  const list = (room: string, actor?: FigureActor) =>
    [...inside.values()].filter((one) => shown(one, room, actor)).map(snapshot);
  function pruneReports(): void {
    for (const [id, one] of reportable) if (one.until <= now()) reportable.delete(id);
    while (reportable.size > REPORTS_KEPT) reportable.delete(reportable.keys().next().value!);
  }
  function reports(room: string, actor: FigureActor, ids?: readonly string[]): PlacedFigure[] {
    pruneReports();
    const selected = ids && new Set(ids);
    const all = [
      ...[...inside.values()].map((one) => ({
        room: one.room,
        stage: one.stage,
        figure: snapshot(one),
      })),
      ...reportable.values(),
    ];
    return all
      .filter(
        (one) =>
          one.room === room &&
          (!selected || selected.has(one.figure.id)) &&
          maySee(one.stage, one.figure.uuid, actor),
      )
      .map(({ figure }) => ({ ...figure, at: { ...figure.at } }));
  }
  const stop = (one: Standing) => {
    one.journey++;
    one.isWalking = false;
    delete one.target;
  };
  function remove(one: Standing): void {
    if (inside.get(one.id) !== one) return;
    if (one.steppedInBy) one.stage.playingVisibility?.(one.uuid, one.ownerUuid, false);
    stop(one);
    reportable.set(one.id, {
      figure: snapshot(one),
      room: one.room,
      stage: one.stage,
      until: now() + REPORTABLE_MS,
    });
    pruneReports();
    inside.delete(one.id);
    try {
      one.part?.leave();
    } finally {
      if (one.sourceUuid) {
        const owners = sourceOwners.get(one.sourceUuid);
        if (owners?.delete(one)) {
          if (!owners.size) sourceOwners.delete(one.sourceUuid);
          options.sourcesChanged?.();
        }
      }
    }
  }
  async function enter(one: Standing): Promise<void> {
    one.part = await one.stage.enter(
      {
        uuid: one.uuid,
        name: one.name,
        picture: one.picture,
        tags: [],
        at: one.at,
        facing: one.faces.toUpperCase() as "UP",
      },
      () => remove(one),
    );
  }
  /** Where the others in its room stand now. The tiles they are on their way to are only kept for the end. */
  const othersOf = (one: Standing) => (map: RoomMap) =>
    new Set(
      [...inside.values()]
        .filter((other) => other !== one && other.room === one.room && !other.steppedInBy)
        .map(({ at }) => cellOf(map, at)),
    );
  function destinations(
    stage: Stage,
    wanted: Point,
    people: readonly Pick<Standing, "id" | "at">[],
    room: string,
    keepChosenPoint = false,
    /** Kept free for others of the same order. */
    taken: readonly Point[] = [],
    /** They walk there in this order: nobody gets a tile behind one where somebody stops before them. */
    inOrder = false,
  ): Point[] | null {
    const map = stage.routeMap?.();
    if (!map) return null;
    const occupied = new Set(
      [...inside.values()]
        .filter((one) => one.room === room && !people.some(({ id }) => one.id === id))
        .map((one) => cellOf(map, one.target ?? one.at)),
    );
    for (const at of taken) occupied.add(cellOf(map, at));
    const selected = new Set<number>();
    const waiting = new Set(people.map(({ at }) => cellOf(map, at)));
    const positions: Point[] = [];
    const limit = 3;
    for (const one of people) {
      waiting.delete(cellOf(map, one.at));
      let found: Point | undefined;
      for (let radius = 0; radius <= limit && !found; radius++) {
        for (let dy = -radius; dy <= radius && !found; dy++)
          for (let dx = -radius; dx <= radius && !found; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
            const at = { x: wanted.x + dx * map.tileWidth, y: wanted.y + dy * map.tileHeight };
            const column = Math.floor(at.x / map.tileWidth);
            const row = Math.floor((at.y + 16) / map.tileHeight);
            const cell = row * map.width + column;
            if (
              column < 0 ||
              row < 0 ||
              column >= map.width ||
              row >= map.height ||
              occupied.has(cell) ||
              selected.has(cell) ||
              // Keep the places of those not sent on yet: two figures must not exchange tiles.
              (inOrder && waiting.has(cell))
            )
              continue;
            // The chosen spot itself must be reachable. A group may spread only into nearby cells.
            const route = routeFor(stage, one.at, at);
            if (!route) continue;
            if (inOrder && selected.size) {
              const left = without(map, selected, one.at);
              if (!routeFor({ ...stage, routeMap: () => left }, one.at, at)) continue;
            }
            found = keepChosenPoint && radius === 0 ? at : (route.at(-1) ?? at);
            selected.add(cell);
          }
      }
      if (!found) return null;
      positions.push(found);
    }
    return positions;
  }
  /** Before these change hands: stands a body where each one is being played, or none. Says why not. */
  async function standAll(figures: readonly Standing[]): Promise<string | null> {
    const played = figures.filter((one) => one.steppedInBy);
    const spots: Point[] = [];
    for (const one of played) {
      const at = one.stage.playerAt?.(one.ownerUuid) ?? one.at;
      const slots = destinations(one.stage, at, [one], one.room, false, spots);
      if (!slots) return "There is no clear space to leave the figure.";
      spots.push(slots[0]!);
    }
    const before = played.map(({ at }) => at);
    const isHere = (one: Standing) => inside.get(one.id) === one;
    function undo(): void {
      played.forEach((one, i) => {
        // Whoever was taken out meanwhile has left already.
        if (!isHere(one)) return;
        one.part?.leave();
        delete one.part;
        one.at = before[i]!;
      });
    }
    try {
      for (const [i, one] of played.entries()) {
        one.at = spots[i]!;
        await enter(one);
        // Taken out while it came in: nobody else tells this body to go.
        if (!isHere(one)) one.part?.leave();
      }
    } catch (error) {
      undo();
      throw error;
    }
    if (figures.every(isHere)) return null;
    undo();
    return "A figure is no longer here. Check your selection.";
  }
  async function execute(
    room: string,
    actor: FigureActor,
    command: PlacedCommand,
  ): Promise<PlacedAnswer> {
    const result = (ok: boolean, why?: string): PlacedAnswer => ({
      ok,
      ...(why && { why }),
      figures: list(room, actor),
    });
    const stage = await open(room);
    if (!isServer(actor) && !stage.hasPlayer?.(actor.uuid))
      return result(false, "You are no longer in this room.");
    if (command.do === "list") return result(true);
    if (command.do === "reports") return { ok: true, figures: reports(room, actor, command.ids) };
    if (!actor.isStaff || (!isServer(actor) && !stage.isStaff?.(actor.uuid)))
      return result(false, "Only staff can place and move figures.");
    const ownCount = (ownerId: string) =>
      [...inside.values()].filter((one) => one.ownerId === ownerId).length;
    if (command.do === "place") {
      const count = command.count ?? 1;
      if (
        command.npcId &&
        [...inside.values()].some(
          (one) => one.npcId === command.npcId && (command.single || one.single),
        )
      )
        return result(false, "That NPC is already placed in a room.");
      if (
        command.sourceUuid &&
        [...(sourceOwners.get(command.sourceUuid) ?? [])].some(
          (one) => command.single || one.single,
        )
      )
        return result(false, "That NPC is already placed in a room.");
      if (command.single && count !== 1) return result(false, "Place just one of this NPC.");
      if (!isServer(actor) && ownCount(actor.id) + count > FIGURE_LIMITS.owner)
        return result(false, "You can have eight figures at once.");
      if (list(room).length + count > FIGURE_LIMITS.room)
        return result(false, "This room can have sixteen figures.");
      const map = stage.routeMap?.();
      const at = command.at!;
      if (!map || !routeFor(stage, at, at))
        return result(false, "There is no clear space at that spot.");
      const slots = destinations(
        stage,
        at,
        Array.from({ length: count }, () => ({ id: "", at })),
        room,
      );
      if (!slots) return result(false, "There is not enough clear space for this group.");
      const added: Standing[] = [];
      try {
        for (let i = 0; i < count; i++) {
          const id = `placed:${options.id?.() ?? randomUUID()}`;
          const one: Standing = {
            id,
            uuid: id,
            room,
            single: command.single,
            sourceUuid: command.sourceUuid,
            npcId: command.npcId ?? null,
            characterId: command.characterId ?? null,
            name: nameOf(command.name!, i, count),
            picture: command.picture!,
            at: slots[i]!,
            faces: "down",
            placedBy: actor.id,
            ownerId: actor.id,
            ownerUuid: actor.uuid,
            movedBy: actor.id,
            revision: 1,
            steppedInBy: null,
            isWalking: false,
            why: null,
            journey: 0,
            stage,
          };
          inside.set(id, one);
          added.push(one);
          if (one.sourceUuid) {
            const owners = sourceOwners.get(one.sourceUuid) ?? new Set<Standing>();
            sourceOwners.set(one.sourceUuid, owners.add(one));
            stage.copySourceVisibility?.(one.sourceUuid, one.uuid);
            options.sourcesChanged?.();
          }
          await enter(one);
        }
      } catch (error) {
        added.forEach(remove);
        throw error;
      }
      return { ...result(true), createdIds: added.map(({ id }) => id) };
    }
    const chosen = [...new Set(command.ids)].map((id) => inside.get(id));
    if (chosen.some((one) => !one || !shown(one, room, actor)))
      return result(false, "A figure is no longer here. Check your selection.");
    const figures = chosen as Standing[];
    if (
      command.do === "step in" &&
      [...inside.values()].some((one) => one.steppedInBy === actor.id && !figures.includes(one))
    )
      return result(false, "Step out of your other figure first.");
    if (!isServer(actor) && figures.some((one) => command.revisions?.[one.id] !== one.revision))
      return result(false, "A figure changed. Check your selection.");
    if (
      !["take", "remove", "step in", "step out"].includes(command.do) &&
      figures.some((one) => one.ownerId !== actor.id) &&
      !isServer(actor)
    )
      return result(false, "Take over these figures first.");
    if (
      command.do !== "step out" &&
      command.do !== "remove" &&
      command.do !== "take" &&
      figures.some((one) => one.steppedInBy)
    )
      return result(false, "Somebody is playing that figure.");
    if (command.do === "take" || command.do === "step in") {
      const taking = figures.filter((one) => one.ownerId !== actor.id).length;
      if (!isServer(actor) && ownCount(actor.id) + taking > FIGURE_LIMITS.owner)
        return result(false, "You can have eight figures at once.");
    }
    if (command.do === "face") {
      const map = stage.routeMap?.();
      const at = command.at;
      const feet = at && feetAt(at);
      if (
        !map ||
        !point(at) ||
        !feet ||
        feet.x < 0 ||
        feet.y < 0 ||
        feet.x >= map.width * map.tileWidth ||
        feet.y >= map.height * map.tileHeight
      )
        return result(false, "Pick a spot in this room.");
    }
    if (command.do === "walk") {
      // Do not silently choose a nearby reachable tile when the requested spot is blocked.
      const ways = new Map(figures.map((one) => [one, routeFor(stage, one.at, command.at!)]));
      if ([...ways.values()].some((way) => !way))
        return result(false, "There is no clear way to that spot.");
      // Whoever is nearest goes first and furthest, so that the others can close up behind.
      figures.sort(
        (one, other) => lengthOf(one.at, ways.get(one)!) - lengthOf(other.at, ways.get(other)!),
      );
      const slots = destinations(stage, command.at!, figures, room, false, [], true);
      if (!slots) return result(false, "There is not enough clear space for this group.");
      figures.forEach((one, i) => {
        stop(one);
        one.revision++;
        one.movedBy = actor.id;
        one.why = null;
        one.isWalking = true;
        one.target = slots[i]!;
      });
      figures.forEach((one) => {
        const journey = one.journey;
        void followRoute(
          one.stage,
          one.part!,
          one.at,
          one.target!,
          () => inside.has(one.id) && one.journey === journey,
          (at, facing) => {
            one.at = at;
            one.faces = facing.toLowerCase() as Facing;
          },
          options.pause,
          othersOf(one),
        )
          .then((why) => {
            if (one.journey !== journey) return;
            one.isWalking = false;
            delete one.target;
            one.why = why;
            // A completed order keeps its control revision for the next action.
          })
          .catch(() => {
            if (one.journey === journey) {
              one.isWalking = false;
              delete one.target;
              one.why = "The figure could not walk there.";
            }
          });
      });
      return result(true);
    }
    if (command.do === "take") {
      // All of them change hands, or none does.
      const why = await standAll(figures);
      if (why) return result(false, why);
    }
    for (const one of figures) {
      switch (command.do) {
        case "stop":
          stop(one);
          one.part?.move(one.at, one.faces.toUpperCase() as "UP");
          break;
        case "turn":
          stop(one);
          one.faces = command.to!;
          one.part?.move(one.at, one.faces.toUpperCase() as "UP");
          break;
        case "face":
          stop(one);
          if (one.at.x !== command.at!.x || one.at.y !== command.at!.y)
            one.faces = faceToward(one.at, command.at!).toLowerCase() as Facing;
          one.part?.move(one.at, one.faces.toUpperCase() as "UP");
          break;
        case "say":
          one.part?.say(command.text!.trim());
          break;
        case "remove":
          remove(one);
          break;
        case "take": {
          stop(one);
          if (one.steppedInBy) {
            one.stage.playingVisibility?.(one.uuid, one.ownerUuid, false);
            one.steppedInBy = null;
          }
          one.ownerId = actor.id;
          one.ownerUuid = actor.uuid;
          delete one.awayAt;
          break;
        }
        case "step in":
          stop(one);
          one.ownerId = actor.id;
          one.ownerUuid = actor.uuid;
          one.steppedInBy = actor.id;
          one.stage.playingVisibility?.(one.uuid, one.ownerUuid, true);
          one.part?.leave();
          delete one.part;
          break;
        case "step out": {
          if (one.steppedInBy !== actor.id)
            return result(false, "You are not playing that figure.");
          if (!command.leave) {
            remove(one);
            break;
          }
          if (room !== one.room && list(room).length >= FIGURE_LIMITS.room)
            return result(false, "This room can have sixteen figures.");
          const slots = destinations(
            stage,
            command.at!,
            [{ id: one.id, at: command.at! }],
            room,
            true,
          );
          if (!slots) return result(false, "There is no clear space to leave the figure.");
          one.stage.copyVisibility?.(one.uuid, stage);
          one.stage.playingVisibility?.(one.uuid, one.ownerUuid, false);
          one.at = slots[0]!;
          one.room = room;
          one.stage = stage;
          one.steppedInBy = null;
          await enter(one);
          break;
        }
      }
      one.revision++;
      one.movedBy = actor.id;
      one.why = null;
    }
    return result(true);
  }
  return {
    list,
    sources: () => ({
      characterIds: [
        ...new Set(
          [...inside.values()].flatMap(({ sourceUuid, characterId }) =>
            sourceUuid && characterId ? [characterId] : [],
          ),
        ),
      ],
      npcIds: [...new Set([...inside.values()].flatMap(({ npcId }) => (npcId ? [npcId] : [])))],
    }),
    isSource: (uuid: string) => sourceOwners.has(uuid),
    sourceUuids: () => [...sourceOwners.keys()],
    metadata: (uuid: string) => {
      const one = inside.get(uuid);
      return one && snapshot(one);
    },
    /** The figure this person plays now, in whichever room they are. */
    playedBy(uuid: string): PlacedFigure | undefined {
      const own = (one: string) => one.replace(/^npc:/u, "");
      const one = [...inside.values()].find(
        ({ steppedInBy, ownerUuid }) => steppedInBy && own(ownerUuid) === own(uuid),
      );
      return one && snapshot(one);
    },
    command(room: string, actor: FigureActor, command: PlacedCommand): Promise<PlacedAnswer> {
      const next = queue.then(() => execute(room, actor, command));
      queue = next.catch(() => {});
      return next;
    },
    sweep(): void {
      pruneReports();
      for (const one of inside.values()) {
        if (one.ownerId === "server" || one.stage.isOnline?.(one.ownerUuid)) {
          delete one.awayAt;
          continue;
        }
        one.awayAt ??= now();
        if (now() - one.awayAt >= FIGURE_LIMITS.awayMs) remove(one);
      }
    },
    close(): void {
      for (const one of inside.values()) remove(one);
      reportable.clear();
    },
  };
}
export type PlacedFigures = ReturnType<typeof placedFigures>;
