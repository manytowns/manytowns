import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { voiceDemo } from "../src/routes/about-voice.ts";
const script = /<script>([\s\S]*)<\/script>/u.exec(voiceDemo)![1]!;
class Element extends EventTarget {
  textContent = "";
  hidden = true;
  src = "";
  value = "0";
  attributes: Record<string, string> = {};
  style = {
    values: {} as Record<string, string>,
    setProperty(name: string, value: string) {
      this.values[name] = value;
    },
  };
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
}
type Reply = { ok: boolean; arrayBuffer(): Promise<ArrayBuffer> };
const reply = (): Reply => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) });
const browser = () => {
  const faults = { graph: false, duration: 20 };
  const elements = new Map<string, Element>();
  const byId = (id: string) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id)!;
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
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    fftSize: number;
    waveform: number;
    getFloatTimeDomainData(data: Float32Array): void;
    onended?: () => void;
  };
  const nodes: MockNode[] = [],
    sources: MockNode[] = [];
  function node(): MockNode {
    const result: MockNode = {
      connect: vi.fn(),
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
    result.connect.mockImplementation((next) => next);
    nodes.push(result);
    return result;
  }
  const contexts: AudioContext[] = [];
  class AudioContext {
    currentTime = 0;
    destination = {};
    resume = vi.fn(async () => {});
    decodeAudioData = vi.fn(async () => ({ duration: faults.duration }));
    createBufferSource = () => {
      const source = node();
      sources.push(source);
      return source;
    };
    createBiquadFilter = node;
    createAnalyser = node;
    createGain = node;
    createStereoPanner = () => {
      if (faults.graph) throw new Error("No audio");
      return node();
    };
    constructor() {
      contexts.push(this);
    }
  }
  const download = vi.fn(
    async (_url: string, _options: { signal: AbortSignal; credentials: string }) => reply(),
  );
  const document = Object.assign(new EventTarget(), { hidden: false, getElementById: byId });
  const window = Object.assign(new EventTarget(), { AudioContext, fetch: download });
  runInNewContext(script, {
    window,
    document,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  const click = () => byId("voice-play").dispatchEvent(new Event("click"));
  const move = (value: number) => {
    byId("voice-distance").value = String(value);
    byId("voice-distance").dispatchEvent(new Event("input"));
  };
  const close = () => window.dispatchEvent(new Event("pagehide"));
  const door = () => byId("voice-door").dispatchEvent(new Event("click"));
  const hotspot = () => byId("voice-door-hotspot").dispatchEvent(new Event("click"));
  const listen = () => byId("voice-listen").dispatchEvent(new Event("click"));
  return {
    byId,
    contexts,
    nodes,
    sources,
    document,
    download,
    click,
    move,
    close,
    faults,
    door,
    hotspot,
    listen,
  };
};
const flush = async () => {
  for (let turn = 0; turn < 24; turn++) await Promise.resolve();
};
afterEach(() => vi.useRealTimers());
describe("the recorded voice scene", () => {
  it("uses the pictured door and toolbar for one silent action before sound is enabled", () => {
    vi.useFakeTimers();
    const page = browser();
    expect(page.byId("voice-door-hotspot").hidden).toBe(false);
    page.hotspot();
    expect(page.byId("voice-door").textContent).toBe("Close door");
    expect(page.byId("voice-door-hotspot").attributes["aria-label"]).toBe("Close door");
    page.door();
    expect(page.byId("voice-door-hotspot").attributes["aria-label"]).toBe("Open door");
    expect(page.contexts).toHaveLength(0);
    expect(page.download).not.toHaveBeenCalled();
    page.close();
  });
  it("plays cached door effects separately from the three looping voices", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.click();
    await flush();
    const voices = page.sources.slice();
    page.hotspot();
    await flush();
    const open = page.sources[3]!;
    expect(open.loop).toBe(false);
    expect(open.start).toHaveBeenCalledOnce();
    expect(page.download.mock.calls.at(-1)![0]).toContain("door-open.mp3");
    open.onended!();
    expect(open.disconnect).toHaveBeenCalledOnce();
    page.door();
    await flush();
    const shut = page.sources[4]!;
    expect(page.download.mock.calls.at(-1)![0]).toContain("door-close.mp3");
    page.hotspot();
    await flush();
    expect(shut.stop).toHaveBeenCalledOnce();
    expect(page.download).toHaveBeenCalledTimes(5);
    expect(
      voices.every(
        (source) => source.start.mock.calls.length === 1 && source.stop.mock.calls.length === 0,
      ),
    ).toBe(true);
    page.click();
    expect(page.sources[5]!.stop).toHaveBeenCalledOnce();
    page.hotspot();
    await flush();
    expect(page.sources).toHaveLength(6);
    expect(page.download).toHaveBeenCalledTimes(5);
    page.close();
  });
  it("ignores stale effect loads after rapid toggles or Stop", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.click();
    await flush();
    const opening = Promise.withResolvers<Reply>(),
      closing = Promise.withResolvers<Reply>();
    page.download
      .mockImplementationOnce(() => opening.promise)
      .mockImplementationOnce(() => closing.promise);
    page.hotspot();
    page.door();
    page.hotspot();
    expect(page.download).toHaveBeenCalledTimes(5);
    closing.resolve(reply());
    await flush();
    expect(page.sources).toHaveLength(3);
    opening.resolve(reply());
    await flush();
    expect(page.sources).toHaveLength(4);
    page.door();
    page.click();
    await flush();
    expect(page.sources).toHaveLength(4);
    expect(page.sources.every((source) => source.stop.mock.calls.length === 1)).toBe(true);
    page.close();
  });
  it("retries failed effects without interrupting the conversations", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.click();
    await flush();
    page.download.mockRejectedValueOnce(new Error("Unavailable"));
    page.hotspot();
    await flush();
    expect(page.byId("voice-status").textContent).toContain("conversations are still playing");
    expect(page.sources).toHaveLength(3);
    page.door();
    await flush();
    page.hotspot();
    await flush();
    expect(page.download).toHaveBeenCalledTimes(6);
    expect(page.byId("voice-status").textContent).not.toContain("could not play");
    expect(page.sources.slice(0, 3).every((source) => source.stop.mock.calls.length === 0)).toBe(
      true,
    );
    page.close();
  });
  it("does not play a door effect that arrives long after its action", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.click();
    await flush();
    const waiting = Promise.withResolvers<Reply>();
    page.download.mockImplementationOnce(() => waiting.promise);
    page.hotspot();
    page.contexts[0]!.currentTime = 3;
    waiting.resolve(reply());
    await flush();
    expect(page.sources).toHaveLength(3);
    page.close();
  });
  it("blocks crossing a closed door and listens from either side after standing still", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.move(100);
    expect(page.byId("voice-distance").value).toBe("43");
    expect(page.byId("voice-door-help").textContent).toContain("Open the door to cross");
    expect(page.download).not.toHaveBeenCalled();
    page.click();
    await flush();
    const hall = page.nodes[3]!.gain;
    const reader = page.nodes[8]!.gain;
    const readerFilter = page.nodes[7]!.frequency;
    const ownVoice = hall.setValueAtTime.mock.lastCall![0];
    const closed = reader.setValueAtTime.mock.lastCall![0];
    const muffled = readerFilter.setValueAtTime.mock.lastCall![0];
    await vi.advanceTimersByTimeAsync(1499);
    expect(page.byId("voice-listen").attributes["aria-pressed"]).toBe("false");
    await vi.advanceTimersByTimeAsync(1);
    expect(page.byId("voice-listen").attributes["aria-pressed"]).toBe("true");
    expect(page.byId("voice-listening").hidden).toBe(false);
    expect(page.byId("voice-listener-person").src).toMatch(/listener-east\.png$/u);
    expect(hall.setTargetAtTime.mock.lastCall![0]).toBe(ownVoice);
    expect(reader.setTargetAtTime.mock.lastCall![0]).toBeGreaterThan(closed);
    expect(readerFilter.setTargetAtTime.mock.lastCall![0]).toBeGreaterThan(muffled);
    const leaned = reader.setTargetAtTime.mock.lastCall![0];
    page.door();
    expect(page.byId("voice-listener-person").src).toMatch(/listener\.png$/u);
    expect(reader.setTargetAtTime.mock.lastCall![0]).toBeGreaterThan(leaned);
    expect(hall.setTargetAtTime.mock.lastCall![0]).toBe(ownVoice);
    page.move(100);
    page.door();
    page.move(0);
    expect(page.byId("voice-distance").value).toBe("54");
    const hallAcrossDoor = hall.setTargetAtTime.mock.lastCall![0];
    const courtyardOwnVoice = reader.setTargetAtTime.mock.lastCall![0];
    await vi.advanceTimersByTimeAsync(1500);
    expect(page.byId("voice-door-help").textContent).toContain("from the courtyard");
    expect(page.byId("voice-listener-person").src).toMatch(/listener-west\.png$/u);
    expect(hall.setTargetAtTime.mock.lastCall![0]).toBeGreaterThan(hallAcrossDoor);
    expect(reader.setTargetAtTime.mock.lastCall![0]).toBe(courtyardOwnVoice);
    expect(page.sources.every((source) => source.start.mock.calls.length === 1)).toBe(true);
    page.move(100);
    expect(page.byId("voice-listening").hidden).toBe(true);
    page.close();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("keeps the listener clear of a closing leaf and offers a shortcut on the current side", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.door();
    page.move(48);
    page.door();
    expect(page.byId("voice-distance").value).toBe("43");
    page.door();
    page.move(49);
    page.door();
    expect(page.byId("voice-distance").value).toBe("54");
    page.move(100);
    page.listen();
    expect(page.byId("voice-distance").value).toBe("54");
    await vi.advanceTimersByTimeAsync(1000);
    page.move(55);
    await vi.advanceTimersByTimeAsync(1000);
    expect(page.byId("voice-listening").hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(page.byId("voice-listening").hidden).toBe(false);
    expect(page.download).not.toHaveBeenCalled();
    page.close();
  });
  it("marks overlapping speakers from their dry voices and clears marks during pauses and stop", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.click();
    await flush();
    page.nodes[1]!.waveform = 0.02;
    page.nodes[11]!.waveform = 0.01;
    page.contexts[0]!.currentTime = 1;
    await vi.advanceTimersByTimeAsync(100);
    expect(page.byId("voice-speaking-hall").hidden).toBe(false);
    expect(page.byId("voice-speaking-friend").hidden).toBe(false);
    expect(page.byId("voice-speaking-reader").hidden).toBe(true);
    page.nodes[1]!.waveform = 0;
    page.nodes[11]!.waveform = 0;
    page.contexts[0]!.currentTime = 1.1;
    await vi.advanceTimersByTimeAsync(100);
    expect(page.byId("voice-speaking-hall").hidden).toBe(false);
    page.contexts[0]!.currentTime = 1.3;
    await vi.advanceTimersByTimeAsync(100);
    expect(page.byId("voice-speaking-hall").hidden).toBe(true);
    page.nodes[6]!.waveform = 0.03;
    await vi.advanceTimersByTimeAsync(100);
    expect(page.byId("voice-speaking-reader").hidden).toBe(false);
    page.click();
    expect(page.byId("voice-speaking-reader").hidden).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    page.close();
  });
  it("resumes waiting at the door after sound is stopped and played again", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.listen();
    page.click();
    await flush();
    await vi.advanceTimersByTimeAsync(500);
    page.click();
    expect(vi.getTimerCount()).toBe(0);
    page.click();
    await flush();
    await vi.advanceTimersByTimeAsync(1500);
    expect(page.byId("voice-listening").hidden).toBe(false);
    expect(page.download).toHaveBeenCalledTimes(3);
    page.close();
  });
  it("moves before sound, then updates a continuous mix without restarting the shared timeline", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.door();
    page.move(100);
    expect(page.contexts).toHaveLength(0);
    expect(page.download).not.toHaveBeenCalled();
    expect(page.byId("voice-demo").style.values["--listener-x"]).toBe("85%");
    expect(page.byId("voice-distance").attributes["aria-valuetext"]).toContain("In the courtyard");
    page.click();
    await flush();
    expect(page.download).toHaveBeenCalledTimes(3);
    expect(page.download.mock.calls.every(([, options]) => options.credentials === "omit")).toBe(
      true,
    );
    expect(page.sources).toHaveLength(3);
    expect(page.sources.every((source) => source.loop && source.loopEnd === 11.7)).toBe(true);
    expect(page.sources.map((source) => source.start.mock.calls)).toEqual([
      [[0.04]],
      [[0.04]],
      [[0.04]],
    ]);
    const hallGain = page.nodes[3]!.gain,
      outside = hallGain.setValueAtTime.mock.lastCall![0];
    expect(hallGain.setTargetAtTime).not.toHaveBeenCalled();
    page.move(0);
    expect(hallGain.setTargetAtTime.mock.lastCall![0]).toBeGreaterThan(outside);
    page.move(46);
    const middle = hallGain.setTargetAtTime.mock.lastCall![0];
    page.move(46.1);
    expect(Math.abs(hallGain.setTargetAtTime.mock.lastCall![0] - middle)).toBeLessThan(0.01);
    expect(page.sources.every((source) => source.start.mock.calls.length === 1)).toBe(true);
    expect(page.byId("voice-position").textContent).toBe("At the doorway");
    page.close();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("keeps loops and separate captions on one clock until stopped, then reuses the decoded audio", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.click();
    await flush();
    page.contexts[0]!.currentTime = 6.04;
    await vi.advanceTimersByTimeAsync(100);
    expect(page.byId("voice-caption-hall").textContent).toContain("We have the timber.");
    expect(page.byId("voice-caption-courtyard").textContent).toContain("under the flour sacks");
    page.contexts[0]!.currentTime = 13.74;
    await vi.advanceTimersByTimeAsync(100);
    expect(page.byId("voice-caption-hall").textContent).toContain("The bridge needs repairs");
    page.contexts[0]!.currentTime = 41.14;
    await vi.advanceTimersByTimeAsync(100);
    expect(page.byId("voice-caption-hall").textContent).toContain("We have the timber.");
    expect(
      page.sources.every(
        (source) => source.start.mock.calls.length === 1 && source.stop.mock.calls.length === 0,
      ),
    ).toBe(true);
    page.click();
    expect(
      page.sources.every(
        (source) =>
          source.stop.mock.calls.length === 1 && source.disconnect.mock.calls.length === 1,
      ),
    ).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    page.click();
    await flush();
    expect(page.download).toHaveBeenCalledTimes(3);
    expect(page.sources).toHaveLength(6);
    for (const source of page.sources.slice(3))
      expect(source.start.mock.lastCall![0]).toBeCloseTo(41.18);
    page.close();
  });
  it("aborts pending downloads and ignores late results before a successful retry", async () => {
    vi.useFakeTimers();
    const page = browser();
    const pending = Array.from({ length: 3 }, () => Promise.withResolvers<Reply>());
    pending.forEach((one) => page.download.mockImplementationOnce(() => one.promise));
    page.click();
    page.click();
    expect(page.download.mock.calls.every(([, options]) => options.signal.aborted)).toBe(true);
    pending.forEach((one) => one.resolve(reply()));
    await flush();
    expect(page.sources).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    page.click();
    await flush();
    expect(page.sources).toHaveLength(3);
    page.close();
  });
  it("does not let a cancelled resume interrupt a newer run", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.click();
    const old = Promise.withResolvers<void>();
    page.contexts[0]!.resume.mockImplementationOnce(() => old.promise);
    page.click();
    page.click();
    await flush();
    expect(page.sources).toHaveLength(0);
    page.click();
    page.click();
    await flush();
    expect(page.sources).toHaveLength(3);
    old.resolve();
    await flush();
    expect(page.sources).toHaveLength(3);
    expect(page.sources.every((source) => source.stop.mock.calls.length === 0)).toBe(true);
    page.close();
  });
  it("reports failed downloads and retries without retaining a partial graph", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.download.mockRejectedValueOnce(new Error("Unavailable"));
    page.click();
    await flush();
    expect(page.byId("voice-status").textContent).toContain("could not play");
    expect(page.sources).toHaveLength(0);
    page.faults.graph = true;
    page.click();
    await flush();
    expect(page.sources).toHaveLength(1);
    expect(page.sources[0]!.disconnect).toHaveBeenCalledOnce();
    expect(page.nodes.every((node) => node.disconnect.mock.calls.length === 1)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    page.faults.graph = false;
    page.click();
    await flush();
    expect(page.sources).toHaveLength(4);
    page.close();
  });
  it("rejects incomplete recordings instead of looping stems with different lengths", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.faults.duration = 10;
    page.click();
    await flush();
    expect(page.sources).toHaveLength(0);
    expect(page.byId("voice-status").textContent).toContain("could not play");
    page.faults.duration = 20;
    page.click();
    await flush();
    expect(page.sources).toHaveLength(3);
    page.close();
  });
  it("stops every source when the page is hidden or left", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.click();
    await flush();
    page.document.hidden = true;
    page.document.dispatchEvent(new Event("visibilitychange"));
    expect(page.sources.every((source) => source.stop.mock.calls.length === 1)).toBe(true);
    expect(page.byId("voice-play").attributes["aria-pressed"]).toBe("false");
    expect(vi.getTimerCount()).toBe(0);
    page.document.hidden = false;
    page.click();
    await flush();
    page.close();
    expect(page.sources.every((source) => source.stop.mock.calls.length === 1)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
