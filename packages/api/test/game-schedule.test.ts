import {
  MODULE_DOOR_COUNT as MAP_DOOR_COUNT,
  MODULE_DOORS,
  MODULE_DOORS_UNBOARDED as MAP_DOORS_UNBOARDED,
} from "@manytowns/wa-maps/src/module-doors.ts";
import { describe, expect, it } from "vitest";
import {
  assignDoors,
  behindDoor,
  movesWith,
  stateOf,
  troubles,
  type ScheduleItem,
} from "../src/game-schedule.ts";
import {
  MODULE_DOOR_COUNT,
  MODULE_DOORS_UNBOARDED,
  moduleDoorPath,
} from "../src/world-registry.ts";

const NOW = new Date("2027-01-23T02:00:00Z");
/** Minutes from NOW. */
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

function item(id: string, start: number | null, over: Partial<ScheduleItem> = {}): ScheduleItem {
  return {
    id,
    kind: "module",
    name: id.toUpperCase(),
    startsAt: start === null ? null : at(start),
    endsAt: start === null ? null : at(start + 120),
    endedAt: null,
    cancelledAt: null,
    door: null,
    doorPinned: false,
    runner: { id: `runner-${id}`, name: `Runner ${id}` },
    players: [],
    ...over,
  };
}
const doors = (items: ScheduleItem[], count = 8) =>
  Object.fromEntries(assignDoors(items, NOW, count));

describe("what an item is doing now", () => {
  it("opens a module's room a quarter hour early and forgives an hour of running late", () => {
    const states = [16, 15, 0, -120, -179, -180].map((start) => stateOf(item("a", start), NOW));
    expect(states).toEqual(["later", "gathering", "on", "on", "on", "over"]);
  });

  it("ends everything else on time and never gathers for it", () => {
    const scene = { kind: "scene" as const };
    expect([10, 0, -120].map((start) => stateOf(item("a", start, scene), NOW))).toEqual([
      "later",
      "on",
      "over",
    ]);
  });

  it("takes ended, cancelled and untimed as they are", () => {
    expect(stateOf(item("a", 0, { endedAt: NOW, cancelledAt: NOW }), NOW)).toBe("over");
    expect(stateOf(item("a", 0, { cancelledAt: NOW }), NOW)).toBe("cancelled");
    expect(stateOf(item("a", null), NOW)).toBe("unset");
  });
});

describe("doors", () => {
  it("are the ones the map release has", () => {
    expect([MODULE_DOOR_COUNT, MODULE_DOORS_UNBOARDED]).toEqual([
      MAP_DOOR_COUNT,
      MAP_DOORS_UNBOARDED,
    ]);
    expect(MODULE_DOORS.map(({ slug }) => slug)).toEqual(
      MODULE_DOORS.map((_, index) => moduleDoorPath(index + 1)),
    );
  });

  it("gives overlapping modules their own doors and reuses one that is free by then", () => {
    expect(doors([item("a", 30), item("b", 60), item("c", 180)])).toEqual({ a: 1, b: 2, c: 1 });
  });

  it("keeps back-to-back modules apart, so nobody gathers in a room still in use", () => {
    expect(doors([item("a", 30), item("b", 150)])).toEqual({ a: 1, b: 2 });
  });

  it("never moves a module being played, and moves the next one along when it runs late", () => {
    const late = item("a", -130, { door: 1 });
    const next = item("b", 20, { door: 1 });
    expect(doors([next, late])).toEqual({ a: 1, b: 2 });
  });

  it("holds the door staff picked against an earlier module", () => {
    const picked = item("b", 60, { door: 1, doorPinned: true });
    expect(doors([item("a", 30, { door: 1 }), picked])).toEqual({ a: 2, b: 1 });
  });

  it("says when every door is busy, and spends none on what is not a module or is over", () => {
    const items = [
      item("a", 30),
      item("b", 30),
      item("c", 30),
      item("d", 30, { kind: "social" }),
      item("e", 30, { cancelledAt: NOW }),
      item("f", null),
    ];
    expect(doors(items, 2)).toEqual({ a: 1, b: 2, c: null });
  });

  it("leads to the module on now, then the next one", () => {
    const now = item("a", -60, { door: 3 });
    const next = item("b", 90, { door: 3 });
    expect(behindDoor([next, now], 3, NOW)?.id).toBe("a");
    expect(behindDoor([next, { ...now, endedAt: NOW }], 3, NOW)?.id).toBe("b");
    expect(behindDoor([next, now], 4, NOW)).toBeUndefined();
  });
});

describe("what staff should look at", () => {
  it("names people booked twice at once, and what is missing", () => {
    const ivy = { playerId: "ivy", name: "Ivy" };
    const a = item("a", 30, { door: 1, players: [ivy], runner: { id: "gm", name: "Marrow" } });
    const b = item("b", 60, { door: 2, players: [ivy], runner: { id: "gm", name: "Marrow" } });
    expect(troubles([a, b, item("c", null), item("d", 300, { runner: null })], NOW)).toEqual([
      "C needs a start time.",
      "Marrow is running A and B at the same time.",
      "Ivy is in A and B at the same time.",
      "D has no door. All 8 are busy then, so move it or another module.",
      "D has no runner.",
    ]);
  });

  it("is quiet about one module after another and about what is over", () => {
    const ivy = [{ playerId: "ivy", name: "Ivy" }];
    const items = [
      item("a", 30, { door: 1, players: ivy }),
      item("b", 150, { door: 2, players: ivy }),
      item("c", -400, { players: ivy }),
    ];
    expect(troubles(items, NOW)).toEqual([]);
  });
});

describe("moving", () => {
  it("brings along only what comes after it, before the day ends, and has not started", () => {
    const items = [
      item("before", 30),
      item("moved", 60),
      item("after", 200),
      item("tomorrow", 900),
      item("cancelled", 220, { cancelledAt: NOW }),
      item("on", -10),
    ];
    const ids = (until: Date | null) => movesWith(items, items[1]!, until, NOW).map(({ id }) => id);
    expect(ids(null)).toEqual(["moved"]);
    expect(ids(at(600))).toEqual(["moved", "after"]);
  });
});
