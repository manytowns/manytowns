import { afterEach, describe, expect, it, vi } from "vitest";
import {
  VoiceDemoAudio,
  type VoiceDemoConfig,
  type SpokenLine,
  type VoiceId,
} from "../src/routes/about-voice-audio.ts";

const CONFIG: VoiceDemoConfig = {
  duration: 11.7,
  voices: [
    { id: "hall", url: "/hall.mp3", at: { x: 160, y: 137 } },
    { id: "reader", url: "/reader.mp3", at: { x: 480, y: 188 } },
    { id: "friend", url: "/friend.mp3", at: { x: 528, y: 222 } },
  ],
  lines: [
    { speaker: "hall", who: "In the hall", start: 1, end: 3, text: "The bridge needs repairs." },
    { speaker: "reader", who: "Reader", start: 1.5, end: 4, text: "A letter arrived." },
    { speaker: "friend", who: "Friend", start: 5, end: 7, text: "Read it again." },
  ],
  doors: { open: "/open.mp3", close: "/close.mp3" },
  ambience: [
    { id: "fire", url: "/fire.mp3", volume: 0.08, loopEnd: 19.5 },
    { id: "wind", url: "/wind.mp3", volume: 0.08, loopEnd: 23 },
  ],
};
type Reply = { ok: boolean; arrayBuffer(): Promise<ArrayBuffer> };
const reply = (): Reply => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) });
const flush = async () => {
  for (let turn = 0; turn < 24; turn++) await Promise.resolve();
};
const parameter = () => ({ setTargetAtTime: vi.fn(), setValueAtTime: vi.fn() });
type MockNode = {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  gain: ReturnType<typeof parameter>;
  pan: ReturnType<typeof parameter>;
  frequency: ReturnType<typeof parameter>;
  type: string;
  loop: boolean;
  loopStart: number;
  loopEnd: number;
  buffer?: { duration: number };
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  fftSize: number;
  waveform: number;
  getFloatTimeDomainData(data: Float32Array): void;
  onended?: () => void;
};
const audio = (settings = CONFIG) => {
  const faults = { graph: false, duration: 24, hidden: false };
  const nodes: MockNode[] = [],
    sources: MockNode[] = [],
    analysers: MockNode[] = [];
  function node(): MockNode {
    const result: MockNode = {
      connect: vi.fn((next) => next),
      disconnect: vi.fn(),
      gain: parameter(),
      pan: parameter(),
      frequency: parameter(),
      type: "",
      loop: false,
      loopStart: 0,
      loopEnd: 0,
      start: vi.fn(),
      stop: vi.fn(),
      fftSize: 512,
      waveform: 0,
      getFloatTimeDomainData: (data) => data.fill(result.waveform),
    };
    nodes.push(result);
    return result;
  }
  const contexts: Context[] = [];
  class Context {
    currentTime = 0;
    destination = {};
    resume = vi.fn(async () => {});
    decodeAudioData = vi.fn(async () => ({ duration: faults.duration }));
    createBufferSource = () => {
      const result = node();
      sources.push(result);
      return result;
    };
    createBiquadFilter = node;
    createGain = node;
    createAnalyser = () => {
      const result = node();
      analysers.push(result);
      return result;
    };
    createStereoPanner = () => {
      if (faults.graph) throw new Error("No graph");
      return node();
    };
    constructor() {
      contexts.push(this);
    }
  }
  const download = vi.fn(async (_url: string, _options?: RequestInit) => reply());
  const hooks = {
    state: vi.fn(),
    status: vi.fn(),
    captions: vi.fn<(lines: SpokenLine[]) => void>(),
    speaking: vi.fn<(ids: VoiceId[]) => void>(),
  };
  const scene = { at: { x: 128, y: 288 }, closed: true, listening: false };
  const player = new VoiceDemoAudio(
    settings,
    {
      at: () => scene.at,
      closed: () => scene.closed,
      listening: () => scene.listening,
    },
    hooks,
    {
      AudioContext: Context as unknown as new () => AudioContext,
      fetch: download as unknown as typeof fetch,
      hidden: () => faults.hidden,
    },
  );
  return { player, download, hooks, scene, contexts, nodes, sources, analysers, faults };
};
afterEach(() => vi.useRealTimers());

describe("the walkable example's audio", () => {
  it("keeps both hall volunteers spatial, synchronized, captioned and independently highlighted", async () => {
    vi.useFakeTimers();
    const page = audio({
      ...CONFIG,
      duration: 15,
      voices: [
        ...CONFIG.voices,
        { id: "volunteer-left", url: "/left.mp3", at: { x: 96, y: 207 } },
        { id: "volunteer-right", url: "/right.mp3", at: { x: 224, y: 207 } },
      ],
      lines: [
        ...CONFIG.lines,
        {
          speaker: "volunteer-left",
          who: "Left volunteer",
          start: 10.5,
          end: 12,
          text: "I can help tomorrow.",
        },
        {
          speaker: "volunteer-right",
          who: "Right volunteer",
          start: 12.3,
          end: 14,
          text: "I'll bring my tools.",
        },
      ],
    });
    page.scene.at = { x: 160, y: 288 };
    await page.player.start();
    await flush();
    expect(page.sources).toHaveLength(7);
    for (const source of page.sources.slice(0, 5)) {
      expect(source.loopEnd).toBe(15);
      expect(source.start).toHaveBeenCalledExactlyOnceWith(0.04);
    }
    expect(page.nodes[18]!.pan.setValueAtTime.mock.lastCall![0]).toBeLessThan(0);
    expect(page.nodes[23]!.pan.setValueAtTime.mock.lastCall![0]).toBeGreaterThan(0);
    page.analysers[3]!.waveform = 0.02;
    page.analysers[4]!.waveform = 0.015;
    page.contexts[0]!.currentTime = 11.04;
    await vi.advanceTimersByTimeAsync(100);
    expect(page.hooks.speaking.mock.lastCall![0]).toEqual(["volunteer-left", "volunteer-right"]);
    expect(page.hooks.captions.mock.lastCall![0].map((line) => line.speaker)).toEqual([
      "volunteer-left",
    ]);
    page.player.stop();
    expect(page.sources.every((source) => source.stop.mock.calls.length === 1)).toBe(true);
  });
  it("starts three voices on one clock, gives backgrounds their own loops, and caches replay", async () => {
    vi.useFakeTimers();
    const page = audio();
    page.player.mix();
    await page.player.door("open");
    expect(page.download).not.toHaveBeenCalled();
    expect(page.contexts).toHaveLength(0);
    await page.player.start();
    await flush();
    expect(page.sources).toHaveLength(5);
    expect(
      page.sources
        .slice(0, 3)
        .map((source) => [source.loop, source.loopEnd, source.start.mock.calls]),
    ).toEqual([
      [true, 11.7, [[0.04]]],
      [true, 11.7, [[0.04]]],
      [true, 11.7, [[0.04]]],
    ]);
    expect(page.sources.slice(3).map((source) => source.loopEnd)).toEqual([19.5, 23]);
    expect(page.analysers).toHaveLength(3);
    expect(page.download.mock.calls.every(([, options]) => options?.credentials === "omit")).toBe(
      true,
    );
    page.player.stop();
    expect(page.sources.every((source) => source.stop.mock.calls.length === 1)).toBe(true);
    expect(page.nodes.every((node) => node.disconnect.mock.calls.length === 1)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await page.player.start();
    await flush();
    expect(page.download).toHaveBeenCalledTimes(5);
    expect(page.sources).toHaveLength(10);
    page.player.stop();
  });

  it("updates distance, direction, door muffling and listening without restarting voices", async () => {
    vi.useFakeTimers();
    const page = audio();
    page.player.ambience(false);
    page.scene.at = { x: 304, y: 288 };
    await page.player.start();
    const hall = page.nodes[2]!.gain,
      reader = page.nodes[7]!.gain,
      readerFilter = page.nodes[6]!.frequency;
    const own = hall.setValueAtTime.mock.lastCall![0],
      closed = reader.setValueAtTime.mock.lastCall![0];
    const muffled = readerFilter.setValueAtTime.mock.lastCall![0];
    page.scene.listening = true;
    page.player.mix();
    expect(hall.setTargetAtTime.mock.lastCall![0]).toBe(own);
    expect(reader.setTargetAtTime.mock.lastCall![0]).toBeGreaterThan(closed);
    expect(readerFilter.setTargetAtTime.mock.lastCall![0]).toBeGreaterThan(muffled);
    page.scene.closed = false;
    page.scene.listening = false;
    page.player.mix();
    page.scene.at = { x: 352, y: 288 };
    page.player.mix();
    expect(page.nodes[3]!.pan.setTargetAtTime.mock.lastCall![0]).toBeLessThan(0);
    expect(page.nodes[8]!.pan.setTargetAtTime.mock.lastCall![0]).toBeGreaterThan(0);
    expect(
      page.sources.every(
        (source) => source.start.mock.calls.length === 1 && !source.stop.mock.calls.length,
      ),
    ).toBe(true);
    page.player.stop();
  });

  it("keeps caption overlap and source speaking marks on the looping speech clock", async () => {
    vi.useFakeTimers();
    const page = audio();
    await page.player.start();
    await flush();
    page.analysers[0]!.waveform = 0.02;
    page.analysers[2]!.waveform = 0.01;
    page.contexts[0]!.currentTime = 2.04;
    await vi.advanceTimersByTimeAsync(100);
    expect(page.hooks.captions.mock.lastCall![0].map((line) => line.who)).toEqual([
      "In the hall",
      "Reader",
    ]);
    expect(page.hooks.speaking.mock.lastCall![0]).toEqual(["hall", "friend"]);
    page.analysers[0]!.waveform = 0;
    page.analysers[2]!.waveform = 0;
    page.contexts[0]!.currentTime = 2.14;
    await vi.advanceTimersByTimeAsync(100);
    expect(page.hooks.speaking.mock.lastCall![0]).toEqual(["hall", "friend"]);
    page.contexts[0]!.currentTime = 13.74;
    await vi.advanceTimersByTimeAsync(100);
    expect(page.hooks.captions.mock.lastCall![0]).toHaveLength(2);
    expect(page.hooks.speaking.mock.lastCall![0]).toEqual([]);
    page.player.stop();
    expect(page.hooks.captions.mock.lastCall![0]).toEqual([]);
    expect(page.hooks.speaking.mock.lastCall![0]).toEqual([]);
  });

  it("can leave ambience unloaded, enable it later, and smoothly mute it independently", async () => {
    vi.useFakeTimers();
    const page = audio();
    page.player.ambience(false);
    await page.player.start();
    expect(page.download).toHaveBeenCalledTimes(3);
    expect(page.sources).toHaveLength(3);
    page.player.ambience(true);
    await flush();
    expect(page.download).toHaveBeenCalledTimes(5);
    expect(page.sources).toHaveLength(5);
    page.scene.at = { x: 400, y: 288 };
    page.player.mix();
    const windGain = page.nodes[21]!.gain;
    expect(windGain.setTargetAtTime.mock.lastCall![0]).toBe(0.08);
    page.player.ambience(false);
    expect(windGain.setTargetAtTime.mock.lastCall![0]).toBe(0);
    page.player.ambience(true);
    await flush();
    expect(page.download).toHaveBeenCalledTimes(5);
    expect(page.sources.slice(0, 3).every((source) => !source.stop.mock.calls.length)).toBe(true);
    page.player.stop();
  });

  it("starts speech before optional downloads finish and ignores late ambience after Stop", async () => {
    vi.useFakeTimers();
    const page = audio();
    const fire = Promise.withResolvers<Reply>(),
      wind = Promise.withResolvers<Reply>();
    page.download.mockImplementation(async (url) =>
      url === "/fire.mp3" ? fire.promise : url === "/wind.mp3" ? wind.promise : reply(),
    );
    await page.player.start();
    expect(page.player.state).toBe("playing");
    expect(page.sources).toHaveLength(3);
    page.player.stop();
    fire.resolve(reply());
    wind.resolve(reply());
    await flush();
    expect(page.sources).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
    await page.player.start();
    await flush();
    expect(page.sources).toHaveLength(8);
    page.player.stop();
  });

  it("leaves speech playing when an optional background fails", async () => {
    vi.useFakeTimers();
    const page = audio();
    page.download.mockImplementation(async (url) => {
      if (url === "/wind.mp3") throw new Error("Unavailable");
      return reply();
    });
    await page.player.start();
    await flush();
    expect(page.player.state).toBe("playing");
    expect(page.sources).toHaveLength(4);
    expect(page.hooks.status.mock.lastCall![0]).toContain("conversations are still playing");
    page.download.mockImplementation(async () => reply());
    page.player.ambience(true);
    await flush();
    expect(page.sources).toHaveLength(5);
    expect(page.hooks.status.mock.lastCall![0]).toContain("Sound is looping");
    page.player.stop();
  });

  it("plays cached one-shot door effects independently and ignores stale actions", async () => {
    vi.useFakeTimers();
    const page = audio();
    await page.player.start();
    await flush();
    await page.player.door("open");
    const opening = page.sources[5]!;
    expect(opening.loop).toBe(false);
    expect(opening.start).toHaveBeenCalledOnce();
    opening.onended!();
    expect(opening.disconnect).toHaveBeenCalledOnce();
    await page.player.door("close");
    const shut = page.sources[6]!;
    await page.player.door("open");
    expect(shut.stop).toHaveBeenCalledOnce();
    expect(page.download).toHaveBeenCalledTimes(7);
    expect(page.sources.slice(0, 5).every((source) => !source.stop.mock.calls.length)).toBe(true);
    page.player.stop();
    await page.player.door("close");
    expect(page.sources).toHaveLength(8);
  });

  it("drops door sounds that arrive after a newer action, Stop, or a long wait", async () => {
    vi.useFakeTimers();
    const page = audio();
    page.player.ambience(false);
    await page.player.start();
    const opening = Promise.withResolvers<Reply>(),
      closing = Promise.withResolvers<Reply>();
    page.download
      .mockImplementationOnce(() => opening.promise)
      .mockImplementationOnce(() => closing.promise);
    const a = page.player.door("open"),
      b = page.player.door("close");
    opening.resolve(reply());
    await a;
    expect(page.sources).toHaveLength(3);
    page.contexts[0]!.currentTime = 3;
    closing.resolve(reply());
    await b;
    expect(page.sources).toHaveLength(3);
    const c = page.player.door("open");
    page.player.stop();
    await c;
    expect(page.sources).toHaveLength(3);
  });

  it("retries failed door effects without stopping speech or backgrounds", async () => {
    vi.useFakeTimers();
    const page = audio();
    await page.player.start();
    await flush();
    page.download.mockRejectedValueOnce(new Error("Unavailable"));
    await page.player.door("open");
    expect(page.hooks.status.mock.lastCall![0]).toContain("door sound could not play");
    expect(page.sources).toHaveLength(5);
    await page.player.door("open");
    expect(page.sources).toHaveLength(6);
    expect(page.hooks.status.mock.lastCall![0]).toContain("Sound is looping");
    expect(page.sources.slice(0, 5).every((source) => !source.stop.mock.calls.length)).toBe(true);
    page.player.stop();
  });

  it("aborts speech downloads, ignores late results and allows a fresh attempt", async () => {
    vi.useFakeTimers();
    const page = audio();
    page.player.ambience(false);
    const pending = Array.from({ length: 3 }, () => Promise.withResolvers<Reply>());
    pending.forEach((one) => page.download.mockImplementationOnce(() => one.promise));
    const attempt = page.player.start();
    page.player.stop();
    expect(page.download.mock.calls.every(([, options]) => options?.signal?.aborted)).toBe(true);
    pending.forEach((one) => one.resolve(reply()));
    await attempt;
    await flush();
    expect(page.sources).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    await page.player.start();
    expect(page.sources).toHaveLength(3);
    page.player.stop();
  });

  it("times out unavailable speech and cleans partially built graphs before retrying", async () => {
    vi.useFakeTimers();
    const page = audio();
    page.player.ambience(false);
    page.download.mockImplementationOnce(() => new Promise(() => {}));
    const waiting = page.player.start();
    await vi.advanceTimersByTimeAsync(15_000);
    await waiting;
    expect(page.hooks.status.mock.lastCall![0]).toContain("could not play");
    expect(page.sources).toHaveLength(0);
    page.faults.graph = true;
    await page.player.start();
    expect(page.sources).toHaveLength(1);
    expect(page.nodes.every((node) => node.disconnect.mock.calls.length === 1)).toBe(true);
    page.faults.graph = false;
    await page.player.start();
    expect(page.sources).toHaveLength(4);
    page.player.stop();
  });

  it("plays recordings that a sound card rounds to a hair under their length", async () => {
    vi.useFakeTimers();
    const page = audio();
    page.player.ambience(false);
    page.faults.duration = CONFIG.duration - 0.00003;
    await page.player.start();
    expect(page.sources).toHaveLength(3);
    page.player.stop();
  });

  it("rejects incomplete speech stems and suppresses effects when hidden", async () => {
    vi.useFakeTimers();
    const page = audio();
    page.player.ambience(false);
    page.faults.duration = 10;
    await page.player.start();
    expect(page.sources).toHaveLength(0);
    page.faults.duration = 24;
    await page.player.start();
    expect(page.sources).toHaveLength(3);
    page.faults.hidden = true;
    await page.player.door("open");
    expect(page.sources).toHaveLength(3);
    page.player.stop();
  });
});
