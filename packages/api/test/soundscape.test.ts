import { describe, expect, it } from "vitest";
import { parseSoundscape, type Soundscape } from "../../../rpgjs/src/shared/soundscape.ts";
import type { SoundscapeEvent } from "../src/game/soundscape.ts";

const profile: Soundscape = {
  id: "workroom",
  loops: [{ id: "air", url: "/chat/audio/air.1234.mp3", channel: "ambience", volume: 0.06 }],
  cues: [
    {
      id: "clock",
      url: "/chat/audio/clock.mp3",
      channel: "ambience",
      volume: 0.1,
      interval: { min: 50, max: 130 },
    },
  ],
  fire: { minimumRadius: 110, sources: ["tile:1,2", "prop:one"] },
};
const event: SoundscapeEvent = {
  id: "notice",
  url: "/chat/audio/notice.mp3",
  channel: "ambience",
  volume: 0.1,
  key: "scene-change-one",
  remainingMs: 15_000,
  at: { x: 64, y: 96, nearRadius: 32, farRadius: 640 },
};

describe("soundscape answers", () => {
  it("round-trips ordinary profiles and leaves existing fire behavior optional", () => {
    expect(parseSoundscape(profile)).toEqual(profile);
    expect(parseSoundscape({ id: "quiet", loops: [], cues: [] })).toEqual({
      id: "quiet",
      loops: [],
      cues: [],
    });
    expect(parseSoundscape({ id: "quiet", loops: [], cues: [], fire: { sources: [] } })).toEqual({
      id: "quiet",
      loops: [],
      cues: [],
      fire: { sources: [] },
    });
  });

  it("keeps bounded localization, loop points and a muted channel", () => {
    const loops = [
      {
        ...profile.loops[0]!,
        channel: "music",
        volume: 0,
        at: { x: -32, y: 100, nearRadius: 32, farRadius: 320 },
        loopStart: 0.5,
        loopEnd: 30,
      },
    ];
    expect(parseSoundscape({ ...profile, loops })?.loops).toEqual(loops);
  });

  it.each([
    "https://example.com/clip.mp3",
    "//example.com/clip.mp3",
    "/chat/audio/../clip.mp3",
    "/chat/audio/%2e%2e.mp3",
    "/chat/audio/clip.mp3?token=x",
    "/chat/audio/clip.mp3#x",
    "/chat/audio/nested/clip.mp3",
    "/chat/audio/clip.json",
    "data:audio/wav,x",
    "javascript:alert(1)",
  ])("refuses a recording outside the public audio filename contract: %s", (url) => {
    expect(parseSoundscape({ ...profile, loops: [{ ...profile.loops[0], url }] })).toBeNull();
  });

  it("rejects duplicate IDs, invalid geometry, intervals and oversized responses", () => {
    for (const value of [
      { ...profile, loops: [profile.loops[0], profile.loops[0]] },
      { ...profile, cues: [{ ...profile.cues[0], id: "air" }] },
      { ...profile, loops: [{ ...profile.loops[0], volume: NaN }] },
      { ...profile, loops: [{ ...profile.loops[0], volume: 1.1 }] },
      {
        ...profile,
        loops: [{ ...profile.loops[0], at: { x: 0, y: 0, nearRadius: 32, farRadius: 32 } }],
      },
      { ...profile, loops: [{ ...profile.loops[0], loopStart: 20, loopEnd: 10 }] },
      { ...profile, cues: [{ ...profile.cues[0], interval: { min: 1, max: 100 } }] },
      { ...profile, cues: [{ ...profile.cues[0], interval: { min: 100, max: 100 } }] },
      { ...profile, fire: { minimumRadius: -1 } },
      { ...profile, fire: { sources: ["bad\nsource"] } },
      {
        ...profile,
        loops: Array.from({ length: 7 }, (_, at) => ({ ...profile.loops[0], id: String(at) })),
      },
      {
        ...profile,
        cues: Array.from({ length: 9 }, (_, at) => ({ ...profile.cues[0], id: String(at) })),
      },
      null,
      [],
      { ...profile, id: "" },
      { ...profile, loops: null },
    ])
      expect(parseSoundscape(value)).toBeNull();
  });

  it("reconstructs the wire shape without unexpected game fields", () => {
    const read = parseSoundscape({
      ...profile,
      secret: "hidden",
      loops: [{ ...profile.loops[0], secret: "hidden" }],
    });
    expect(read).toEqual(profile);
    expect(JSON.stringify(read)).not.toContain("hidden");
  });

  it("only accepts an explicit native-rain replacement policy", () => {
    expect(parseSoundscape({ ...profile, weatherRain: "replace" })?.weatherRain).toBe("replace");
    for (const weatherRain of [true, false, "mute-all", null, 1])
      expect(parseSoundscape({ ...profile, weatherRain })).toBeNull();
    expect(parseSoundscape(profile)).not.toHaveProperty("weatherRain");
  });

  it("keeps fresh one-shot events optional and reconstructs only their bounded public shape", () => {
    expect(parseSoundscape({ ...profile, events: [] })?.events).toEqual([]);
    expect(parseSoundscape({ ...profile, events: [event] })?.events).toEqual([event]);
    expect(parseSoundscape({ ...profile, events: [{ ...event, remainingMs: 0 }] })?.events).toEqual(
      [{ ...event, remainingMs: 0 }],
    );
    expect(
      parseSoundscape({
        ...profile,
        events: [{ ...event, hidden: "not public", loopStart: 3, interval: { min: 10, max: 20 } }],
      })?.events,
    ).toEqual([event]);
    expect(parseSoundscape(profile)).not.toHaveProperty("events");
  });

  it("allows a recording in distinct occurrences but refuses duplicate event identities", () => {
    const events = Array.from({ length: 4 }, (_, i) => ({ ...event, key: `moment-${i}` }));
    expect(parseSoundscape({ ...profile, events })?.events).toEqual(events);
    expect(parseSoundscape({ ...profile, events: [event, event] })).toBeNull();
  });

  it("rejects malformed event arrays, clocks, keys and unsafe recordings", () => {
    for (const events of [
      null,
      {},
      [null],
      [{ ...event, key: "" }],
      [{ ...event, key: "not\na key" }],
      [{ ...event, key: "x".repeat(161) }],
      [{ ...event, remainingMs: -1 }],
      [{ ...event, remainingMs: 15_001 }],
      [{ ...event, remainingMs: Infinity }],
      [{ ...event, remainingMs: "1000" }],
      [{ ...event, url: "https://example.com/notice.mp3" }],
      [{ ...event, volume: 2 }],
      [{ ...event, at: { x: 1, y: 2, nearRadius: 10, farRadius: 3 } }],
      Array.from({ length: 5 }, (_, i) => ({ ...event, key: String(i) })),
    ])
      expect(parseSoundscape({ ...profile, events })).toBeNull();
  });
});
