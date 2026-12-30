import assert from "node:assert/strict";
import { test } from "node:test";
import {
  audibleFire,
  soundscapeController,
  type SoundscapeTrack,
} from "../src/client/soundscape-core.ts";
import { readSoundLevel } from "../src/client/sound-level.ts";
import { activeThunder, weatherSoundLevels } from "../src/client/weather-sound-levels.ts";
import type { Soundscape, SoundscapeLoop } from "../src/shared/soundscape.ts";

const music: SoundscapeLoop = {
  id: "music",
  url: "/chat/audio/quiet.mp3",
  channel: "music",
  volume: 0.2,
};
const air: SoundscapeLoop = {
  id: "air",
  url: "/chat/audio/air.mp3",
  channel: "ambience",
  volume: 0.1,
};
const cue = {
  id: "call",
  url: "/chat/audio/call.mp3",
  channel: "ambience" as const,
  volume: 0.08,
  interval: { min: 10, max: 30 },
};
const room = { id: "room", pagesUrl: "https://app.example.com", token: "room-token" };
const profile = (): Soundscape => ({ id: "quiet", loops: [music, air], cues: [cue] });
const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

function harness(initial: Soundscape | null = profile()) {
  let answer = initial;
  let now = 0;
  let ready = true;
  let random = 0.5;
  const levels = { enabled: true, music: 1, ambience: 1, ducked: false };
  const readCalls: { id: string; signal: AbortSignal }[] = [];
  const loads: { url: string; signal: AbortSignal }[] = [];
  const voices: { track: SoundscapeTrack; gains: number[]; stops: number[]; ended: boolean }[] = [];
  let read = async (_id: string): Promise<Soundscape | null> => answer;
  let load = async (_url: string): Promise<number | null> => 1;
  const controller = soundscapeController({
    read(context, signal) {
      readCalls.push({ id: context.id, signal });
      return read(context.id);
    },
    output: {
      load(url, signal) {
        loads.push({ url, signal });
        return load(url);
      },
      ready: () => ready,
      start(_buffer: number, track: SoundscapeTrack) {
        const voice = { track, gains: [] as number[], stops: [] as number[], ended: false };
        voices.push(voice);
        return {
          update(next: SoundscapeTrack, gain: number) {
            voice.track = next;
            voice.gains.push(gain);
          },
          stop(seconds: number) {
            voice.stops.push(seconds);
          },
          done: () => voice.ended,
        };
      },
    },
    levels: () => levels,
    now: () => now,
    random: () => random,
  });
  return {
    controller,
    levels,
    voices,
    loads,
    readCalls,
    answer(next: Soundscape | null) {
      answer = next;
    },
    reader(next: typeof read) {
      read = next;
    },
    loader(next: typeof load) {
      load = next;
    },
    ready(next: boolean) {
      ready = next;
    },
    random(next: number) {
      random = next;
    },
    advance(ms: number) {
      now += ms;
      controller.tick();
    },
    async enter() {
      controller.enter(room);
      await settle();
    },
  };
}

test("a game without a profile keeps the existing room sounds and makes no new sources", async () => {
  const h = harness(null);
  await h.enter();
  assert.equal(h.controller.fire(), undefined);
  assert.equal(h.loads.length, 0);
  assert.equal(h.voices.length, 0);
});

test("small flames can be silent while a substantial switched-on fire remains audible", () => {
  const candle = { id: "tile:2,3", radius: 96 };
  const hearth = { id: "prop:hearth", radius: 102.4 };
  const brazier = { id: "prop:brazier", radius: 108.8 };
  const boiler = { id: "prop:boiler", radius: 115.2 };
  const before = { ...candle };
  assert.equal(audibleFire(candle, undefined), true);
  assert.equal(audibleFire(candle, { minimumRadius: 100 }), false);
  for (const fire of [hearth, brazier, boiler])
    assert.equal(audibleFire(fire, { minimumRadius: 100 }), true);
  assert.equal(audibleFire(hearth, { sources: [] }), false);
  assert.equal(audibleFire(hearth, { sources: [hearth.id] }), true);
  assert.equal(audibleFire(candle, { sources: [hearth.id] }), false);
  assert.deepEqual(candle, before);
});

test("only an explicit current profile replaces weather rain, and leaving restores it", async () => {
  const h = harness();
  await h.enter();
  assert.equal(h.controller.replacesWeatherRain(), false);
  h.answer({ ...profile(), weatherRain: "replace" });
  await h.controller.refresh();
  assert.equal(h.controller.replacesWeatherRain(), true);
  h.answer(profile());
  await h.controller.refresh();
  assert.equal(h.controller.replacesWeatherRain(), false);
  h.answer({ ...profile(), weatherRain: "replace" });
  await h.controller.refresh();
  h.controller.leave();
  assert.equal(h.controller.replacesWeatherRain(), false);
});

test("replacing rain keeps wind and the storm strength that drives thunder", () => {
  const weather = [
    ["storm", 0.5],
    ["rain", 0.5],
    ["wind", 0.3],
  ] as const;
  const ordinary = weatherSoundLevels(weather);
  const replaced = weatherSoundLevels(weather, true);
  assert.ok(ordinary.rain > 0);
  assert.equal(replaced.rain, 0);
  assert.equal(replaced.wind, ordinary.wind);
  assert.equal(replaced.storm, ordinary.storm);
  assert.equal(replaced.storm, 0.5);
  assert.deepEqual(weatherSoundLevels([], true), { rain: 0, wind: 0, storm: 0 });
});

test("active thunder follows mute and volume changes until its roll ends", () => {
  const rolls = activeThunder();
  const first: number[] = [];
  const second: number[] = [];
  const ended = rolls.add(0.55, (gain) => first.push(gain));
  rolls.look(true, 0.5);
  rolls.look(true, 0.5);
  assert.deepEqual(first, [0.55, 0.275, 0.275]);
  rolls.add(0.2, (gain) => second.push(gain));
  assert.deepEqual(second, [0.1]);
  rolls.look(true, 0);
  assert.equal(first.at(-1), 0);
  assert.equal(second.at(-1), 0);
  rolls.look(false, 0.8);
  assert.equal(first.at(-1), 0);
  assert.equal(second.at(-1), 0);
  rolls.look(true, 1);
  assert.equal(first.at(-1), 0.55);
  assert.equal(second.at(-1), 0.2);
  ended();
  const updates = first.length;
  rolls.look(true, 0.25);
  assert.equal(first.length, updates);
  assert.equal(second.at(-1), 0.05);
});

test("refreshing an unchanged bed keeps its phase and updates levels and location", async () => {
  const h = harness();
  await h.enter();
  assert.equal(h.voices.length, 2);
  assert.equal(h.loads[0]!.url, "https://app.example.com/chat/audio/quiet.mp3");
  h.answer({
    ...profile(),
    loops: [
      {
        ...music,
        volume: 0.12,
        at: {
          x: 40,
          y: 50,
          nearRadius: 32,
          farRadius: 400,
        },
      },
      air,
    ],
  });
  await h.controller.refresh();
  assert.equal(h.loads.length, 2);
  assert.equal(h.voices.length, 2);
  assert.equal(h.voices[0]!.gains.at(-1), 0.12);
  assert.equal(h.voices[0]!.track.at!.x, 40);
  assert.equal(h.voices[0]!.stops.length, 0);
});

test("changed recordings fade away, and leaving stops both beds and one-shots", async () => {
  const h = harness();
  await h.enter();
  h.answer({ ...profile(), loops: [{ ...music, url: "/chat/audio/other.mp3" }, air] });
  await h.controller.refresh();
  await settle();
  assert.deepEqual(h.voices[0]!.stops, [0.35]);
  assert.equal(h.voices.length, 3);
  h.advance(20_001);
  await settle();
  assert.equal(h.voices.length, 4);
  h.controller.leave();
  assert.ok(h.voices.every((voice) => voice.stops.length === 1));
  assert.ok(h.loads.every(({ signal }) => signal.aborted));
  h.advance(100_000);
  await settle();
  assert.equal(h.voices.length, 4);
});

test("late profiles from a room left behind cannot start its sound", async () => {
  const h = harness();
  const old = Promise.withResolvers<Soundscape | null>();
  h.reader(async (id) => (id === "room" ? old.promise : null));
  h.controller.enter(room);
  h.controller.enter({ ...room, id: "other" });
  old.resolve(profile());
  await settle();
  assert.equal(h.voices.length, 0);
  assert.equal(h.readCalls[0]!.signal.aborted, true);
});

test("late audio decodes and cue loads cannot start after a room change", async () => {
  const h = harness();
  const old = Promise.withResolvers<number | null>();
  h.loader(async () => old.promise);
  await h.enter();
  h.advance(20_001);
  h.controller.leave();
  old.resolve(1);
  await settle();
  assert.equal(h.voices.length, 0);
});

test("autoplay waits for an unlock, and muting during a load can recover on unmute", async () => {
  const h = harness();
  h.ready(false);
  await h.enter();
  assert.equal(h.loads.length, 0);
  const loaded = Promise.withResolvers<number | null>();
  h.loader(async () => loaded.promise);
  h.ready(true);
  h.controller.tick();
  h.levels.enabled = false;
  loaded.resolve(1);
  await settle();
  assert.equal(h.voices.length, 0);
  h.levels.enabled = true;
  h.controller.tick();
  await settle();
  assert.equal(h.voices.length, 2);
});

test("music and ambience have separate levels; conversations duck music and suppress calls", async () => {
  const h = harness();
  await h.enter();
  h.levels.music = 0.5;
  h.levels.ambience = 0.4;
  h.levels.ducked = true;
  h.advance(60_000);
  await settle();
  assert.equal(h.voices[0]!.gains.at(-1), 0.025);
  assert.ok(Math.abs(h.voices[1]!.gains.at(-1)! - 0.04) < 1e-9);
  assert.equal(h.voices.length, 2);
  h.levels.ducked = false;
  h.advance(60_000);
  await settle();
  assert.equal(h.voices.length, 2);
  h.advance(20_001);
  await settle();
  assert.equal(h.voices.length, 3);
  h.levels.enabled = false;
  h.controller.tick();
  assert.equal(h.voices[0]!.gains.at(-1), 0);
  assert.deepEqual(h.voices[2]!.stops, [0.35]);
});

test("occasional sounds wait, vary their spacing, and never catch up in bursts", async () => {
  const h = harness({ id: "air", loops: [], cues: [cue] });
  h.random(0.25);
  await h.enter();
  assert.equal(h.voices.length, 0);
  h.advance(14_999);
  assert.equal(h.voices.length, 0);
  h.random(0.75);
  h.advance(2);
  await settle();
  assert.equal(h.voices.length, 1);
  h.voices[0]!.ended = true;
  h.advance(24_999);
  assert.equal(h.voices.length, 1);
  h.advance(2);
  await settle();
  assert.equal(h.voices.length, 2);
  h.voices[1]!.ended = true;
  h.advance(300_000);
  await settle();
  assert.equal(h.voices.length, 3);
});

test("one slow or playing call blocks every other call without queuing a catch-up", async () => {
  const other = {
    ...cue,
    id: "other",
    url: "/chat/audio/other.mp3",
    interval: { min: 15, max: 35 },
  };
  const h = harness({ id: "air", loops: [], cues: [cue, other] });
  const decoded = Promise.withResolvers<number | null>();
  h.random(0);
  h.loader(async (url) => (url.endsWith("call.mp3") ? decoded.promise : 1));
  await h.enter();
  h.advance(10_000);
  assert.equal(h.loads.length, 1);
  assert.equal(h.voices.length, 0);
  h.advance(5_000);
  h.advance(5_000);
  assert.equal(h.loads.length, 1, "neither due call may start while the first is decoding");
  decoded.resolve(1);
  await settle();
  assert.equal(h.voices.length, 1);
  h.advance(10_000);
  h.advance(14_000);
  await settle();
  assert.equal(h.loads.length, 1, "calls due during playback get fresh intervals");
  h.voices[0]!.ended = true;
  h.advance(999);
  await settle();
  assert.equal(h.voices.length, 1);
  h.advance(1);
  await settle();
  assert.equal(h.voices.length, 2);
  assert.equal(h.voices[1]!.track.id, "other");
});

test("an ending removes music and calls without restarting the remaining quiet bed", async () => {
  const h = harness();
  await h.enter();
  h.advance(20_001);
  await settle();
  h.answer({ id: "ended", loops: [{ ...air, volume: 0.035 }], cues: [] });
  await h.controller.refresh();
  assert.equal(h.voices[0]!.stops.length, 1);
  assert.equal(h.voices[1]!.stops.length, 0);
  assert.equal(h.voices[1]!.gains.at(-1), 0.035);
  assert.equal(h.voices[2]!.stops.length, 1);
  h.advance(300_000);
  await settle();
  assert.equal(h.voices.length, 3);
});

test("returning to a delayed tab never releases several overdue calls together", async () => {
  const h = harness({ id: "air", loops: [], cues: [cue, { ...cue, id: "other" }] });
  await h.enter();
  h.advance(300_000);
  await settle();
  assert.equal(h.voices.length, 1);
  h.advance(200);
  await settle();
  assert.equal(h.voices.length, 1);
});

test("unavailable recordings and refresh failures are harmless", async () => {
  const h = harness();
  h.loader(async () => {
    throw new Error("missing");
  });
  await h.enter();
  h.advance(100_000);
  await settle();
  assert.equal(h.voices.length, 0);
  assert.equal(h.loads.filter(({ url }) => url.endsWith("quiet.mp3")).length, 1);
  h.reader(async () => {
    throw new Error("offline");
  });
  await h.controller.refresh();
  assert.equal(h.controller.fire(), undefined);
});

test("simultaneous refreshes share one request and one follow-up", async () => {
  const h = harness(null);
  const result = Promise.withResolvers<Soundscape | null>();
  h.reader(async () => result.promise);
  h.controller.enter(room);
  for (let i = 0; i < 10; i++) void h.controller.refresh();
  assert.equal(h.readCalls.length, 1);
  result.resolve(null);
  await settle();
  assert.equal(h.readCalls.length, 2);
});

test("volume defaults preserve existing sounds and invalid saved levels cannot break startup", () => {
  for (const value of [null, "", "garbage", "NaN", "Infinity"])
    assert.equal(readSoundLevel(value), 1);
  assert.equal(readSoundLevel("0"), 0);
  assert.equal(readSoundLevel("0.35"), 0.35);
  assert.equal(readSoundLevel("-1"), 0);
  assert.equal(readSoundLevel("12"), 1);
});
