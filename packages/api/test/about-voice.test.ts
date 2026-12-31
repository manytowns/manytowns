import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { voiceDemo } from "../src/routes/about-voice.ts";
const script = /<script>([\s\S]*)<\/script>/u.exec(voiceDemo)![1]!;
class Element extends EventTarget {
  textContent = "";
  hidden = true;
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
  };
  const nodes: MockNode[] = [],
    sources: MockNode[] = [];
  function node(): MockNode {
    const result = {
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
  return { byId, contexts, nodes, sources, document, download, click, move, close, faults };
};
const flush = async () => {
  for (let turn = 0; turn < 24; turn++) await Promise.resolve();
};
afterEach(() => vi.useRealTimers());
describe("the recorded voice scene", () => {
  it("moves before sound, then updates a continuous mix without restarting the shared timeline", async () => {
    vi.useFakeTimers();
    const page = browser();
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
    expect(page.sources.every((source) => source.loop && source.loopEnd === 18.4)).toBe(true);
    expect(page.sources.map((source) => source.start.mock.calls)).toEqual([
      [[0.04]],
      [[0.04]],
      [[0.04]],
    ]);
    const hallGain = page.nodes[2]!.gain,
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
    page.contexts[0]!.currentTime = 10.04;
    await vi.advanceTimersByTimeAsync(100);
    expect(page.byId("voice-caption-hall").textContent).toContain("We have the timber.");
    expect(page.byId("voice-caption-courtyard").textContent).toContain("under the flour sacks");
    page.contexts[0]!.currentTime = 20.44;
    await vi.advanceTimersByTimeAsync(100);
    expect(page.byId("voice-caption-hall").textContent).toContain("The bridge needs repairs");
    page.contexts[0]!.currentTime = 65.24;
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
      expect(source.start.mock.lastCall![0]).toBeCloseTo(65.28);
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
    page.faults.duration = 17;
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
