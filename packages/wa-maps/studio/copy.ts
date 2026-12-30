import { freeCrossingId, movePicked, type Picked } from "../src/plan/edit.ts";
import { moveInRoom, type RoomPicked } from "../src/plan/edit-room.ts";
import type { MapPlan, PlanPoint, PlanRect, RoomPlan } from "../src/plan/map-plan.ts";

/** What was picked to be copied, with the place it stood in as that was then. */
export type Copied =
  | { plan: MapPlan; what: Picked; from: PlanRect }
  | { room: RoomPlan; what: RoomPicked; from: PlanRect };

/** Why this can't be copied, or null when it can. */
export function whyNotCopied({ kind }: Picked | RoomPicked): string | null {
  switch (kind) {
    case "gate":
    case "sideGate":
      return "A gate is part of its wall. Copy the wall, or hang another with Walls and fences.";
    case "area":
      return "Ways, doors and zones can't be copied. Draw another one instead.";
    case "spawn":
      return "Arrival tiles can't be copied. Use Arrival to add one.";
    case "door":
      return "A room has one door of its own. Use Ways and doors to cut another.";
    default:
      return null;
  }
}

/** What moving something made new: the thing itself, and all that goes where it goes. */
const madeNew = <T>(before: readonly T[] = [], after: readonly T[] = []): T[] =>
  after.filter((one) => !before.includes(one));

/**
 * The plan with a copy of it, this far from where it stood. What hangs on it or stands on it is
 * copied too. The ways in through a building's doors aren't: two doors would lead to one room.
 */
export function pasteOutdoors(
  plan: MapPlan,
  copied: { plan: MapPlan; what: Picked },
  dx: number,
  dy: number,
): MapPlan {
  const was = copied.plan;
  const its = movePicked(was, copied.what, dx, dy);
  const more = <T>(now: readonly T[], before: readonly T[] | undefined, after?: readonly T[]) => [
    ...now,
    ...madeNew(before, after),
  ];
  const next: MapPlan = {
    ...plan,
    buildings: more(plan.buildings, was.buildings, its.buildings),
    pieces: more(plan.pieces, was.pieces, its.pieces),
    decks: more(plan.decks, was.decks, its.decks),
    rocks: more(plan.rocks, was.rocks, its.rocks),
    wall: {
      ...plan.wall,
      runs: more(plan.wall.runs, was.wall.runs, its.wall.runs),
      sides: more(plan.wall.sides, was.wall.sides, its.wall.sides),
      gates: more(plan.wall.gates, was.wall.gates, its.wall.gates),
    },
  };
  // A list that a plan can do without stays away until something is in it.
  const sideGates = more(plan.wall.sideGates ?? [], was.wall.sideGates, its.wall.sideGates);
  const closed = more(plan.closed ?? [], was.closed, its.closed);
  const pictures = more(plan.pictures ?? [], was.pictures, its.pictures);
  const fences = more(plan.fences ?? [], was.fences, its.fences);
  const markings = more(plan.markings ?? [], was.markings, its.markings);
  const crossings = [...(plan.crossings ?? [])];
  for (const one of madeNew(was.crossings, its.crossings))
    crossings.push({ ...one, id: freeCrossingId(crossings, one.kind) });
  return {
    ...next,
    ...(crossings.length ? { crossings } : {}),
    ...(sideGates.length ? { wall: { ...next.wall, sideGates } } : {}),
    ...(closed.length ? { closed } : {}),
    ...(pictures.length ? { pictures } : {}),
    ...(fences.length ? { fences } : {}),
    ...(markings.length ? { markings } : {}),
  };
}

/** The room with a copy of it, as {@link pasteOutdoors} does. */
export function pasteInRoom(
  room: RoomPlan,
  copied: { room: RoomPlan; what: RoomPicked },
  dx: number,
  dy: number,
): RoomPlan {
  const was = copied.room;
  const its = moveInRoom(was, copied.what, dx, dy);
  return {
    ...room,
    rugs: [...room.rugs, ...madeNew(was.rugs, its.rugs)],
    tables: [...room.tables, ...madeNew(was.tables, its.tables)],
    pieces: [...room.pieces, ...madeNew(was.pieces, its.pieces)],
  };
}

/**
 * Where a copy goes, best first: there, then beside it, further and further, on the right, the
 * left, below and above. Only where all of it is on the map.
 */
export function* placesFor(
  box: PlanRect,
  middle: PlanPoint | null,
  place: { width: number; height: number },
): Generator<PlanPoint> {
  const within = (value: number, length: number, end: number) =>
    Math.max(0, Math.min(value, end - length));
  const x = middle ? within(middle.x - Math.floor((box.w - 1) / 2), box.w, place.width) : box.x;
  const y = middle ? within(middle.y - Math.floor(box.h / 2), box.h, place.height) : box.y;
  if (middle) yield { x, y };
  const isOn = (at: PlanPoint) =>
    at.x >= 0 && at.y >= 0 && at.x + box.w <= place.width && at.y + box.h <= place.height;
  for (const [right, down] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    for (let n = 1; ; n++) {
      const at = { x: x + right * n * box.w, y: y + down * n * box.h };
      if (!isOn(at)) break;
      yield at;
    }
  }
}

/** Whether most of a copy put here would lie on one just like it, where nobody sees that there are two. */
export const hidesAnother = (at: PlanRect, others: readonly PlanRect[]): boolean =>
  others.some((other) => {
    const w = Math.min(at.x + at.w, other.x + other.w) - Math.max(at.x, other.x);
    const h = Math.min(at.y + at.h, other.y + other.h) - Math.max(at.y, other.y);
    return w > 0 && h > 0 && 2 * w * h >= at.w * at.h;
  });
