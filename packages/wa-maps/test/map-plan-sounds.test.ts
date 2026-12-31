import { describe, expect, it } from "vitest";
import { BOARDS } from "../src/plan/compile-room.ts";
import { compileMapPlan } from "../src/plan/compile.ts";
import { blankRoom, resizeRoom } from "../src/plan/edit-room.ts";
import { blankPlan } from "../src/plan/edit.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import {
  MAX_PLAN_SOUNDS,
  fitPlanSounds,
  parsePlanSounds,
  parseSoundRecordings,
  type PlanSound,
  type SoundRecording,
} from "../src/plan/sounds.ts";

const bed: PlanSound = {
  id: "room-bed",
  recordingId: "room-air",
  enabled: true,
  mode: "loop",
  trim: 0.75,
  placement: "room",
};
const point: PlanSound = {
  ...bed,
  id: "local-air",
  placement: "point",
  x: 3.5,
  y: 5.5,
  nearRadius: 1,
  farRadius: 12,
};
const area: PlanSound = {
  ...point,
  id: "yard-cue",
  placement: "area",
  w: 4,
  h: 2,
  mode: "occasional",
  interval: { min: 50, max: 130 },
};
const event: PlanSound = { ...bed, id: "notice", mode: "event", event: "room-notice" };
const recording: SoundRecording = {
  id: "room-air",
  label: "Room air",
  description: "A quiet room tone.",
  url: "/chat/audio/room-air.1234.ogg",
  channel: "ambience",
  volume: 0.06,
  modes: ["loop", "occasional", "event"],
  loopStart: 1,
  loopEnd: 20,
  credits: "CC0",
};

describe("saved sound assignments", () => {
  it("keeps beds, points, areas and declared events without resolved audio or event occurrences", () => {
    const sources = [bed, point, area, event];
    expect(parsePlanSounds(sources, 20, 20)).toEqual(sources);
    expect(
      parsePlanSounds([{ ...bed, url: "/chat/audio/other.mp3", volume: 1, key: "fresh" }], 20, 20),
    ).toEqual([bed]);
    expect(parsePlanSounds(undefined, 20, 20)).toEqual([]);
  });

  it.each([
    { id: "../air" },
    { recordingId: "air?url=other" },
    { id: "a".repeat(61) },
    { enabled: "yes" },
    { trim: Number.NaN },
    { trim: -0.1 },
    { trim: 2.01 },
    { mode: "scheduled" },
    { placement: "outside" },
  ])("rejects invalid source controls %j", (change) => {
    expect(parsePlanSounds([{ ...bed, ...change }], 20, 20)).toBeNull();
  });

  it.each([
    { x: -1 },
    { x: 20 },
    { y: Number.POSITIVE_INFINITY },
    { nearRadius: -1 },
    { farRadius: 129 },
    { nearRadius: 12 },
    { farRadius: 1 },
    { nearRadius: undefined },
  ])("rejects an invalid point or hearing range %j", (change) => {
    expect(parsePlanSounds([{ ...point, ...change }], 20, 20)).toBeNull();
  });

  it.each([{ w: 0 }, { h: -1 }, { w: 17 }, { h: Number.NaN }, { w: undefined }])(
    "rejects an invalid area %j",
    (change) => {
      expect(parsePlanSounds([{ ...area, ...change }], 20, 20)).toBeNull();
    },
  );

  it("bounds intervals and sources and requires an event binding", () => {
    for (const interval of [
      undefined,
      { min: 7, max: 50 },
      { min: 8, max: 601 },
      { min: 50, max: 50 },
    ]) {
      expect(parsePlanSounds([{ ...area, interval }], 20, 20)).toBeNull();
    }
    expect(parsePlanSounds([{ ...event, event: undefined }], 20, 20)).toBeNull();
    expect(parsePlanSounds([bed, bed], 20, 20)).toBeNull();
    expect(
      parsePlanSounds(
        Array.from({ length: MAX_PLAN_SOUNDS + 1 }, (_, i) => ({ ...bed, id: `source-${i}` })),
        20,
        20,
      ),
    ).toBeNull();
  });

  it("round trips map and indoor assignments while old maps keep their exact shape", () => {
    const empty = blankPlan("Town", 20, 20);
    expect(readMapPlan(empty)).toEqual({ plan: empty });
    const room = blankRoom({
      key: "workroom",
      name: "Workroom",
      width: 14,
      height: 12,
      walls: "wall.lpc.cabin",
      floor: BOARDS,
      doorWidth: 2,
    });
    const plan = { ...empty, sounds: [bed, point, area], rooms: [{ ...room, sounds: [event] }] };
    expect(readMapPlan(JSON.parse(JSON.stringify(plan)))).toEqual({ plan });
    expect(readMapPlan({ ...plan, sounds: [{ ...point, x: 20 }] })).toHaveProperty("error");
    expect(
      readMapPlan({ ...plan, rooms: [{ ...room, sounds: [{ ...point, x: 14 }] }] }),
    ).toHaveProperty("error");
  });

  it("keeps recording and event IDs out of the public map", () => {
    const { tmj, wam } = compileMapPlan(
      { ...blankPlan("Town", 20, 20), sounds: [event] },
      { slug: "town", entityCollections: [] },
    );
    for (const output of [tmj, wam]) {
      expect(JSON.stringify(output)).not.toContain("room-notice");
      expect(JSON.stringify(output)).not.toContain("recordingId");
    }
  });

  it("moves sources inside a shrunken place and clips sound areas without changing playback", () => {
    const sources = [
      bed,
      { ...point, x: 19, y: 18 },
      { ...area, x: 12, y: 10, w: 8, h: 9 },
      { ...area, id: "edge-area", x: 19, y: 19, w: 1, h: 1 },
    ];
    const fitted = fitPlanSounds(sources, 14, 12);
    expect(fitted).toEqual([
      bed,
      { ...point, x: 13, y: 11 },
      { ...area, x: 12, y: 10, w: 2, h: 2 },
      { ...area, id: "edge-area", x: 13, y: 11, w: 1, h: 1 },
    ]);
    expect(fitted[0]).toBe(bed);
    expect(parsePlanSounds(fitted, 14, 12)).toEqual(fitted);
    expect(fitPlanSounds(sources, 30, 30)).toEqual(sources);
  });

  it("preserves valid fractional positions and area dimensions during a resize", () => {
    const sources = [
      { ...point, x: 13.75, y: 11.75 },
      { ...area, x: 13.75, y: 11.75, w: 0.25, h: 0.25 },
    ];
    expect(fitPlanSounds(sources, 14, 12)).toEqual(sources);
    expect(parsePlanSounds(sources, 14, 12)).toEqual(sources);
  });

  it("keeps room sounds saveable after shrinking, with no new property on old rooms", () => {
    const room = blankRoom({
      key: "workroom",
      name: "Workroom",
      width: 20,
      height: 20,
      walls: "wall.lpc.cabin",
      floor: BOARDS,
      doorWidth: 2,
    });
    const sounds = [bed, { ...point, x: 19, y: 19 }, { ...area, x: 10, y: 10, w: 10, h: 10 }];
    const resized = resizeRoom({ ...room, sounds }, 14, 12)!;
    expect(resized).not.toBeNull();
    expect(resized.sounds).toEqual(fitPlanSounds(sounds, 14, 12));
    expect(readMapPlan({ ...blankPlan("Town", 20, 20), rooms: [resized] })).toEqual({
      plan: { ...blankPlan("Town", 20, 20), rooms: [resized] },
    });
    expect(resizeRoom(room, 14, 12)).not.toHaveProperty("sounds");
  });
});

describe("reviewed recording catalogue", () => {
  it("preserves the intended quiet gain and loop bounds and strips private fields", () => {
    expect(parseSoundRecordings([{ ...recording, privateFile: "/private/air.wav" }])).toEqual([
      recording,
    ]);
  });

  it.each([
    "https://example.com/air.mp3",
    "/chat/audio/../air.mp3",
    "/chat/audio/%61ir.mp3",
    "/chat/audio/air.mp3?token=one",
    "/chat/audio/air.mp3#part",
    "/chat/audio/nested/air.mp3",
    "/chat/audio/air.txt",
  ])("rejects recordings outside the reviewed audio contract: %s", (url) => {
    expect(parseSoundRecordings([{ ...recording, url }])).toEqual([]);
  });

  it.each([
    { id: "../../air" },
    { label: "" },
    { credits: "" },
    { volume: 1.01 },
    { volume: Number.NaN },
    { channel: "voice" },
    { modes: [] },
    { modes: ["loop", "loop"] },
    { modes: ["scheduled"] },
    { loopStart: -1 },
    { loopStart: 21 },
    { loopEnd: 181 },
  ])("rejects invalid catalogue metadata %j", (change) => {
    expect(parseSoundRecordings([{ ...recording, ...change }])).toEqual([]);
  });

  it("fails the whole catalogue closed on a duplicate or malformed recording", () => {
    expect(parseSoundRecordings(undefined)).toEqual([]);
    expect(parseSoundRecordings([recording, recording])).toEqual([]);
    expect(parseSoundRecordings([recording, null])).toEqual([]);
  });
});
