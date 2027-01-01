import assert from "node:assert/strict";
import { test } from "node:test";
import {
  audibleFire,
  soundscapeController,
  storedSoundscapeEvents,
  type SoundscapeEventStore,
  type SoundscapeTrack,
} from "../src/client/soundscape-core.ts";
import { readSoundLevel } from "../src/client/sound-level.ts";
import { activeThunder, weatherSoundLevels } from "../src/client/weather-sound-levels.ts";
import type { Soundscape, SoundscapeEvent, SoundscapeLoop } from "../src/shared/soundscape.ts";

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

function harness(initial: Soundscape | null = profile(), events?: SoundscapeEventStore) {
  let answer = initial;
  let now = 0;
  let ready = true;
  let random = 0.5;
  let audible = true;
  let refreshAfterMs: number | undefined;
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
      audible: () => audible,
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
    events,
    refreshAfterMs: () => refreshAfterMs,
  });
  return {
    controller,
    levels,
    voices,
    loads,
    readCalls,
    poll(ms: number) {
      refreshAfterMs = ms;
    },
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
    audible(next: boolean) {
      audible = next;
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
  assert.ok(h.readCalls.every(({ signal }) => signal.aborted));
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

const storyEvent = (key = "moment-one"): SoundscapeEvent => ({
  id: "notice",
  url: "/chat/audio/notice.mp3",
  channel: "ambience",
  volume: 0.08,
  key,
  remainingMs: 15_000,
});
const withEvent = (event = storyEvent()): Soundscape => ({
  id: "scene",
  loops: [],
  cues: [],
  events: [event],
});

test("a fresh story event plays once during a conversation with one quiet duck", async () => {
  const h = harness(withEvent());
  h.levels.ducked = true;
  h.levels.ambience = 0.4;
  await h.enter();
  assert.equal(h.voices.length, 1);
  assert.ok(Math.abs(h.voices[0]!.gains.at(-1)! - 0.08 * 0.4 * 0.35) < 1e-9);
  h.answer(withEvent({ ...storyEvent(), remainingMs: 8_000 }));
  await h.controller.refresh();
  assert.equal(h.loads.length, 1);
  assert.equal(h.voices[0]!.stops.length, 0);
  h.levels.ducked = false;
  h.controller.tick();
  assert.equal(h.voices[0]!.gains.at(-1), 0.08 * 0.4);
  h.voices[0]!.ended = true;
  h.advance(100);
  await h.controller.refresh();
  assert.equal(h.voices.length, 1);
});

test("music-channel events also duck once instead of multiplying the ordinary music duck", async () => {
  const h = harness(withEvent({ ...storyEvent(), channel: "music", volume: 0.2 }));
  h.levels.ducked = true;
  h.levels.music = 0.5;
  await h.enter();
  assert.ok(Math.abs(h.voices[0]!.gains.at(-1)! - 0.2 * 0.5 * 0.35) < 1e-9);
});

test("muted, locked, zero-level and out-of-hearing events are consumed before any load", async () => {
  for (const mode of ["muted", "locked", "level", "distant"] as const) {
    let writes = 0;
    const h = harness(withEvent(), { read: () => [], write: () => writes++ });
    if (mode === "muted") h.levels.enabled = false;
    if (mode === "locked") h.ready(false);
    if (mode === "level") h.levels.ambience = 0;
    if (mode === "distant") h.audible(false);
    await h.enter();
    assert.equal(writes, 1, mode);
    assert.equal(h.loads.length, 0, mode);
    h.levels.enabled = true;
    h.levels.ambience = 1;
    h.ready(true);
    h.audible(true);
    h.advance(100);
    await h.controller.refresh();
    assert.equal(h.voices.length, 0, mode);
    h.answer(withEvent(storyEvent("new-moment")));
    await h.controller.refresh();
    await settle();
    assert.equal(h.voices.length, 1, mode);
  }
});

test("story consumption survives room changes and reloads, and is scoped to a game's pages URL", async () => {
  const values = new Map<string, string>();
  const store = storedSoundscapeEvents(() => ({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  }));
  const first = harness(withEvent(), store);
  await first.enter();
  assert.equal(first.voices.length, 1);
  first.controller.leave();
  first.controller.enter({ ...room, id: "another-room" });
  await settle();
  assert.equal(first.voices.length, 1);
  const reloaded = harness(withEvent(), store);
  await reloaded.enter();
  assert.equal(reloaded.loads.length, 0);
  reloaded.controller.enter({ ...room, pagesUrl: "https://app.example.com/another-game" });
  await settle();
  assert.equal(reloaded.voices.length, 1);
  assert.equal(store.read().length, 2);
});

test("event storage tolerates corrupt or denied storage and keeps only 128 consumption tokens", async () => {
  const denied = storedSoundscapeEvents(() => {
    throw new Error("denied");
  });
  assert.deepEqual(denied.read(), []);
  assert.doesNotThrow(() => denied.write(["one"]));
  let value = "bad json";
  const store = storedSoundscapeEvents(() => ({
    getItem: () => value,
    setItem: (_key, next) => {
      value = next;
    },
  }));
  assert.deepEqual(store.read(), []);
  value = JSON.stringify([null, 7, "", "x".repeat(4097), "one", "one"]);
  assert.deepEqual(store.read(), ["one"]);
  const h = harness(withEvent(), store);
  h.ready(false);
  await h.enter();
  for (let i = 0; i < 140; i++) {
    h.answer(withEvent(storyEvent(`moment-${i}`)));
    await h.controller.refresh();
  }
  assert.equal(store.read().length, 128);
  assert.equal(h.loads.length, 0);
  assert.ok(!store.read().some((key) => key.includes("moment-one")));
});

test("slow profile delivery cannot extend a story event's short window", async () => {
  const h = harness(null);
  const delayed = Promise.withResolvers<Soundscape | null>();
  h.reader(async () => delayed.promise);
  await h.enter();
  h.advance(15_001);
  delayed.resolve(withEvent());
  await settle();
  assert.equal(h.loads.length, 0);
  h.reader(async () => withEvent());
  await h.controller.refresh();
  assert.equal(h.loads.length, 0, "a later refresh must not renew a consumed key");
});

test("expired, failed and late event loads never retry on refresh", async () => {
  for (const failure of ["expired", "failed", "left", "muted"] as const) {
    const h = harness(withEvent());
    const decoded = Promise.withResolvers<number | null>();
    h.loader(async () => decoded.promise);
    await h.enter();
    assert.equal(h.loads.length, 1);
    if (failure === "expired") h.advance(15_001);
    if (failure === "left") h.controller.leave();
    if (failure === "muted") {
      h.levels.enabled = false;
      h.controller.tick();
      h.levels.enabled = true;
    }
    if (failure === "failed") decoded.reject(new Error("missing"));
    else decoded.resolve(1);
    await settle();
    assert.equal(h.voices.length, 0, failure);
    await h.controller.refresh();
    h.controller.tick();
    await settle();
    assert.equal(h.loads.length, 1, failure);
  }
});

test("only the latest newly delivered event is considered and older entries are consumed", async () => {
  const writes: string[][] = [];
  const h = harness(
    { ...withEvent(), events: [storyEvent("old"), storyEvent("middle"), storyEvent("new")] },
    { read: () => [], write: (keys) => writes.push([...keys]) },
  );
  await h.enter();
  assert.equal(h.voices.length, 1);
  assert.equal((h.voices[0]!.track as SoundscapeEvent).key, "new");
  assert.equal(writes.at(-1)!.length, 3);
  h.answer(withEvent(storyEvent("old")));
  await h.controller.refresh();
  assert.equal(h.loads.length, 1);
  assert.equal(h.voices[0]!.stops.length, 1);
});

test("a story event fades an ordinary call and waits for its occupied slot", async () => {
  const h = harness({ id: "scene", loops: [], cues: [cue] });
  await h.enter();
  h.advance(20_001);
  await settle();
  assert.equal(h.voices.length, 1);
  h.answer({ ...withEvent(), cues: [cue] });
  await h.controller.refresh();
  assert.deepEqual(h.voices[0]!.stops, [0.35]);
  assert.equal(h.loads.length, 1);
  h.advance(1_000);
  assert.equal(h.loads.length, 1, "the fading source retains its slot");
  h.voices[0]!.ended = true;
  h.controller.tick();
  await settle();
  assert.equal(h.voices.length, 2);
  assert.equal(h.voices[1]!.track.id, "notice");
  h.voices[1]!.ended = true;
  h.advance(10_000);
  assert.equal(h.voices.length, 2);
  h.advance(20_001);
  await settle();
  assert.equal(h.voices.length, 3, "ordinary calls resume after a fresh interval");
});

test("preempted ordinary loads retain their slot, while only the newest fresh event waits", async () => {
  const h = harness({ id: "scene", loops: [], cues: [cue] });
  const old = Promise.withResolvers<number | null>();
  h.loader(async (url) => (url.endsWith("call.mp3") ? old.promise : 1));
  await h.enter();
  h.advance(20_001);
  h.answer(withEvent(storyEvent("first")));
  await h.controller.refresh();
  assert.equal(h.loads[0]!.signal.aborted, true);
  h.answer(withEvent(storyEvent("second")));
  await h.controller.refresh();
  h.advance(100);
  assert.equal(h.loads.length, 1);
  old.resolve(1);
  await settle();
  h.controller.tick();
  await settle();
  assert.equal(h.voices.length, 1);
  assert.equal((h.voices[0]!.track as SoundscapeEvent).key, "second");
  h.answer(withEvent(storyEvent("first")));
  await h.controller.refresh();
  assert.equal(h.loads.length, 2);
});

test("an event waiting behind a fading source expires instead of playing late", async () => {
  const h = harness({ id: "scene", loops: [], cues: [cue] });
  await h.enter();
  h.advance(20_001);
  await settle();
  h.answer(withEvent());
  await h.controller.refresh();
  h.advance(14_900);
  await h.controller.refresh();
  h.advance(101);
  h.voices[0]!.ended = true;
  h.controller.tick();
  await settle();
  assert.equal(h.loads.length, 1);
});

test("removing events stops active voices or aborts loads without restarting a bed", async () => {
  for (const delayed of [false, true]) {
    const h = harness({ ...withEvent(), loops: [air] });
    const loaded = Promise.withResolvers<number | null>();
    if (delayed) h.loader(async (url) => (url.endsWith("notice.mp3") ? loaded.promise : 1));
    await h.enter();
    h.answer({ id: "scene", loops: [air], cues: [] });
    await h.controller.refresh();
    loaded.resolve(1);
    await settle();
    const bed = h.voices.find(({ track }) => track.id === "air")!;
    assert.equal(bed.stops.length, 0);
    assert.equal(h.loads.filter(({ url }) => url.endsWith("air.mp3")).length, 1);
    if (delayed) assert.equal(h.voices.length, 1);
    else assert.deepEqual(h.voices.find(({ track }) => track.id === "notice")!.stops, [0.35]);
    assert.equal(h.loads.find(({ url }) => url.endsWith("notice.mp3"))!.signal.aborted, delayed);
  }
});

test("published source removal refreshes while the listener stays in the room", async () => {
  const h = harness({ id: "editor-room", loops: [air], cues: [] });
  h.poll(5000);
  await h.enter();
  h.answer({ id: "editor-room", loops: [], cues: [] });
  h.advance(4999);
  assert.equal(h.readCalls.length, 1);
  h.advance(1);
  await settle();
  assert.equal(h.readCalls.length, 2);
  assert.deepEqual(h.voices[0]!.stops, [0.35]);
  h.advance(600_000);
  await settle();
  assert.equal(h.readCalls.length, 3);
  h.controller.leave();
  h.advance(60_000);
  assert.equal(h.readCalls.length, 3);
});

test("refreshes never overlap or catch up, and legacy games do not poll", async () => {
  const legacy = harness();
  await legacy.enter();
  legacy.advance(600_000);
  assert.equal(legacy.readCalls.length, 1);
  const h = harness(null);
  h.poll(1);
  await h.enter();
  const answer = Promise.withResolvers<Soundscape | null>();
  h.reader(() => answer.promise);
  h.advance(5000);
  h.advance(60_000);
  h.advance(60_000);
  assert.equal(h.readCalls.length, 2);
  answer.resolve(null);
  await settle();
  assert.equal(h.readCalls.length, 2);
  h.advance(4999);
  assert.equal(h.readCalls.length, 2);
  h.advance(1);
  await settle();
  assert.equal(h.readCalls.length, 3);
});

test("changed event placement stops its old source without replaying the consumed occurrence", async () => {
  for (const delayed of [false, true]) {
    const original = { ...storyEvent(), at: { x: 64, y: 64, nearRadius: 32, farRadius: 320 } };
    const h = harness(withEvent(original));
    const decoded = Promise.withResolvers<number | null>();
    if (delayed) h.loader(() => decoded.promise);
    await h.enter();
    h.answer(withEvent({ ...original, at: { ...original.at, x: 640 } }));
    await h.controller.refresh();
    decoded.resolve(1);
    await settle();
    assert.equal(h.loads.length, 1);
    if (delayed) {
      assert.equal(h.loads[0]!.signal.aborted, true);
      assert.equal(h.voices.length, 0);
    } else assert.deepEqual(h.voices[0]!.stops, [0.35]);
    await h.controller.refresh();
    assert.equal(h.loads.length, 1);
  }
});
