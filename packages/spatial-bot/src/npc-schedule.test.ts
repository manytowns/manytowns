import assert from "node:assert/strict";
import test from "node:test";
import { evaluateNpcLifecycle, evaluateNpcSchedule, WORLD_TIME_ZONE } from "./npc-schedule.js";

const daily = (startTime: string, endTime: string) => ({
  kind: "daily",
  startTime,
  endTime,
});

test("the world schedule uses the owner-selected IANA time zone", () => {
  assert.equal(WORLD_TIME_ZONE, "America/New_York");
});

test("absolute windows retain inclusive-start and exclusive-end behavior", () => {
  const window = {
    startsAt: "2026-08-15T01:00:00.000Z",
    endsAt: "2026-08-15T02:00:00.000Z",
  };

  assert.equal(evaluateNpcSchedule(window, new Date("2026-08-15T00:59:59.999Z")), "inactive");
  assert.equal(evaluateNpcSchedule(window, new Date("2026-08-15T01:00:00.000Z")), "active");
  assert.equal(evaluateNpcSchedule(window, new Date("2026-08-15T01:59:59.999Z")), "active");
  assert.equal(evaluateNpcSchedule(window, new Date("2026-08-15T02:00:00.000Z")), "inactive");
});

test("absolute windows retain the legacy zoned Date.parse acceptance contract", () => {
  assert.equal(
    evaluateNpcSchedule(
      { startsAt: "2026-08-15T24:00:00.000Z", endsAt: "2026-08-16T02:00:00.000Z" },
      new Date("2026-08-16T01:00:00.000Z"),
    ),
    "active",
  );
  assert.equal(
    evaluateNpcSchedule(
      { startsAt: "2026-08-15T01:00:00+15:00", endsAt: "2026-08-15T03:00:00+15:00" },
      new Date("2026-08-14T11:00:00.000Z"),
    ),
    "active",
  );
});

test("daily windows recur across local calendar days", () => {
  const window = daily("18:30", "21:15");

  for (const instant of [
    "2026-08-13T23:00:00.000Z",
    "2026-08-14T23:00:00.000Z",
    "2026-08-15T23:00:00.000Z",
  ]) {
    assert.equal(evaluateNpcSchedule(window, new Date(instant)), "active", instant);
  }
  assert.equal(evaluateNpcSchedule(window, new Date("2026-08-15T22:29:59.999Z")), "inactive");
  assert.equal(evaluateNpcSchedule(window, new Date("2026-08-16T01:15:00.000Z")), "inactive");
});

test("wrapping daily windows apply on both sides of local midnight", () => {
  const window = daily("22:00", "02:00");

  assert.equal(evaluateNpcSchedule(window, new Date("2026-08-16T03:30:00.000Z")), "active");
  assert.equal(evaluateNpcSchedule(window, new Date("2026-08-16T05:30:00.000Z")), "active");
  assert.equal(evaluateNpcSchedule(window, new Date("2026-08-16T06:00:00.000Z")), "inactive");
  assert.equal(evaluateNpcSchedule(window, new Date("2026-08-16T02:00:00.000Z")), "active");
});

test("daily boundaries resolve per day across the spring DST transition", () => {
  const window = daily("22:00", "23:00");

  assert.equal(evaluateNpcSchedule(window, new Date("2026-03-08T03:30:00.000Z")), "active");
  assert.equal(evaluateNpcSchedule(window, new Date("2026-03-09T02:30:00.000Z")), "active");
  assert.equal(evaluateNpcSchedule(window, new Date("2026-03-09T03:30:00.000Z")), "inactive");
});

test("daily boundaries resolve per day across the autumn DST transition", () => {
  const window = daily("22:00", "23:00");

  assert.equal(evaluateNpcSchedule(window, new Date("2026-11-01T02:30:00.000Z")), "active");
  assert.equal(evaluateNpcSchedule(window, new Date("2026-11-02T03:30:00.000Z")), "active");
  assert.equal(evaluateNpcSchedule(window, new Date("2026-11-02T02:30:00.000Z")), "inactive");
});

test("a spring-gap start or end makes that local occurrence inactive", () => {
  assert.equal(
    evaluateNpcSchedule(daily("02:15", "03:30"), new Date("2026-03-08T07:15:00.000Z")),
    "inactive",
  );
  assert.equal(
    evaluateNpcSchedule(daily("01:30", "02:15"), new Date("2026-03-08T06:45:00.000Z")),
    "inactive",
  );
});

test("a fall-fold window uses the earliest start and latest end continuously", () => {
  const window = daily("01:15", "01:45");

  assert.equal(evaluateNpcSchedule(window, new Date("2026-11-01T05:15:00.000Z")), "active");
  assert.equal(evaluateNpcSchedule(window, new Date("2026-11-01T05:50:00.000Z")), "active");
  assert.equal(evaluateNpcSchedule(window, new Date("2026-11-01T06:20:00.000Z")), "active");
  assert.equal(evaluateNpcSchedule(window, new Date("2026-11-01T06:45:00.000Z")), "inactive");
});

test("malformed schedules fail closed and future discriminators are unsupported", () => {
  const now = new Date("2026-08-15T23:00:00.000Z");
  for (const malformed of [
    null,
    [],
    {},
    { startsAt: "not-a-date", endsAt: "2026-08-15T02:00:00.000Z" },
    { startsAt: "2026-08-15T01:00:60.000Z", endsAt: "2026-08-15T02:00:00.000Z" },
    { startsAt: "2026-08-15T02:00:00.000Z", endsAt: "2026-08-15T01:00:00.000Z" },
    { kind: "daily", startTime: "6:30", endTime: "21:15" },
    { kind: "daily", startTime: "24:00", endTime: "21:15" },
    { kind: "daily", startTime: "18:30", endTime: "18:30" },
    { kind: 1, startTime: "18:30", endTime: "21:15" },
  ]) {
    assert.equal(evaluateNpcSchedule(malformed, now), "invalid", JSON.stringify(malformed));
  }
  assert.equal(
    evaluateNpcSchedule({ kind: "weekly", startTime: "18:30", endTime: "21:15" }, now),
    "unsupported",
  );
  assert.equal(evaluateNpcSchedule(daily("18:30", "21:15"), new Date(Number.NaN)), "invalid");
});

test("lifecycle evaluation gives summoned runtimes absolute-window boundaries", () => {
  const now = new Date("2026-08-15T23:00:00.000Z");
  const summonedWindow = {
    startsAt: "2026-08-15T23:00:00.000Z",
    endsAt: "2026-08-16T00:00:00.000Z",
  };
  assert.equal(evaluateNpcLifecycle("always", null, now), "active");
  assert.equal(evaluateNpcLifecycle("always", undefined, now), "active");
  assert.equal(evaluateNpcLifecycle("always", daily("18:30", "21:15"), now), "invalid");
  assert.equal(evaluateNpcLifecycle("scheduled", daily("18:30", "21:15"), now), "active");
  assert.equal(evaluateNpcLifecycle("scheduled", null, now), "invalid");
  assert.equal(evaluateNpcLifecycle("summoned", summonedWindow, now), "active");
  assert.equal(
    evaluateNpcLifecycle("summoned", summonedWindow, new Date("2026-08-15T22:59:59.999Z")),
    "inactive",
  );
  assert.equal(
    evaluateNpcLifecycle("summoned", summonedWindow, new Date("2026-08-16T00:00:00.000Z")),
    "inactive",
  );
  assert.equal(evaluateNpcLifecycle("summoned", daily("18:30", "21:15"), now), "invalid");
  assert.equal(
    evaluateNpcLifecycle("summoned", { ...summonedWindow, kind: "daily" }, now),
    "invalid",
  );
  assert.equal(evaluateNpcLifecycle("summoned", null, now), "invalid");
  assert.equal(evaluateNpcLifecycle("future", null, now), "unsupported");
});
