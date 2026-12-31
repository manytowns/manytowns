import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { voiceDemo } from "../src/routes/about-voice.ts";

const script = /<script>([\s\S]*)<\/script>/u.exec(voiceDemo)![1]!;

class Element extends EventTarget {
  textContent = "";
  hidden = true;
  value = "";
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
}

const browser = () => {
  const faults = { graph: false };
  const elements = new Map<string, Element>();
  const byId = (id: string) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id)!;
  };
  const audios: Audio[] = [];
  class Audio extends EventTarget {
    preload = "";
    src = "";
    currentTime = 0;
    readyState = 0;
    paused = true;
    load = vi.fn();
    play = vi.fn(async () => {
      this.paused = false;
    });
    pause = vi.fn(() => {
      this.paused = true;
    });
    constructor() {
      super();
      audios.push(this);
    }
  }
  const parameter = () => ({ setTargetAtTime: vi.fn() });
  type MockNode = {
    connect: ReturnType<typeof vi.fn>;
    gain: ReturnType<typeof parameter>;
    pan: ReturnType<typeof parameter>;
    frequency: ReturnType<typeof parameter>;
    type: string;
  };
  const nodes: MockNode[] = [];
  function node(): MockNode {
    const result = {
      connect: vi.fn(),
      gain: parameter(),
      pan: parameter(),
      frequency: parameter(),
      type: "",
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
    close = vi.fn(async () => {});
    createMediaElementSource = node;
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
  const document = Object.assign(new EventTarget(), { hidden: false, getElementById: byId });
  const window = Object.assign(new EventTarget(), { AudioContext });
  runInNewContext(script, { window, document, Audio, setTimeout, clearTimeout });
  const click = () => byId("voice-play").dispatchEvent(new Event("click"));
  const place = (value: string) => {
    byId("voice-places").value = value;
    byId("voice-places").dispatchEvent(new Event("change"));
  };
  const loaded = () => {
    for (const audio of audios) {
      audio.readyState = 3;
      audio.dispatchEvent(new Event("canplay"));
    }
  };
  const close = () => window.dispatchEvent(new Event("pagehide"));
  return { byId, audios, contexts, nodes, document, window, click, place, loaded, close, faults };
};

const flush = async () => {
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
};

afterEach(() => vi.useRealTimers());

describe("the recorded voice scene", () => {
  it("waits for a click, then changes the mix without restarting either conversation", async () => {
    vi.useFakeTimers();
    const page = browser();
    expect(page.byId("voice-player").hidden).toBe(false);
    expect(page.contexts).toHaveLength(0);
    expect(page.audios).toHaveLength(0);
    page.place("courtyard");
    expect(page.audios).toHaveLength(0);
    expect(page.byId("voice-demo").dataset.place).toBe("courtyard");
    page.click();
    expect(page.audios).toHaveLength(3);
    expect(page.audios.every((audio) => audio.load.mock.calls.length === 1)).toBe(true);
    expect(page.audios.every((audio) => audio.play.mock.calls.length === 0)).toBe(true);
    page.loaded();
    await flush();
    expect(page.audios.every((audio) => !audio.paused)).toBe(true);
    for (const audio of page.audios) audio.currentTime = 10;
    page.audios[0]!.dispatchEvent(new Event("timeupdate"));
    expect(page.byId("voice-caption").textContent).toContain("We have the timber.");
    expect(page.byId("voice-caption").textContent).toContain("I found it under the flour sacks.");
    const hallGain = page.nodes[2]!.gain.setTargetAtTime;
    const outsideGain = hallGain.mock.lastCall![0];
    page.place("hall");
    expect(hallGain.mock.lastCall![0]).toBeGreaterThan(outsideGain);
    expect(page.audios.every((audio) => audio.currentTime === 10)).toBe(true);
    expect(page.audios.every((audio) => audio.play.mock.calls.length === 1)).toBe(true);
    page.close();
  });

  it("cancels loading immediately and can start again after the cancelled load finishes", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.click();
    page.click();
    page.loaded();
    await flush();
    expect(page.audios.every((audio) => audio.play.mock.calls.length === 0)).toBe(true);
    expect(page.byId("voice-play").attributes["aria-pressed"]).toBe("false");
    expect(vi.getTimerCount()).toBe(0);
    page.click();
    await flush();
    expect(page.contexts).toHaveLength(1);
    expect(page.audios.every((audio) => !audio.paused)).toBe(true);
    page.close();
  });

  it("does not let an old play promise stop a newer playback", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.click();
    const pending = page.audios.map((audio) => {
      const wait = Promise.withResolvers<void>();
      audio.play.mockImplementationOnce(() => wait.promise);
      return wait;
    });
    page.loaded();
    await flush();
    page.click();
    page.click();
    await flush();
    const pauses = page.audios.map((audio) => audio.pause.mock.calls.length);
    pending.forEach((wait) => wait.resolve());
    await flush();
    expect(page.audios.map((audio) => audio.pause.mock.calls.length)).toEqual(pauses);
    expect(page.byId("voice-play").attributes["aria-pressed"]).toBe("true");
    page.close();
  });

  it("silences late playback after stop and offers a retry after a failed recording", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.click();
    page.click();
    page.audios[0]!.paused = false;
    page.audios[0]!.dispatchEvent(new Event("playing"));
    expect(page.audios[0]!.paused).toBe(true);
    page.click();
    page.audios[1]!.dispatchEvent(new Event("error"));
    await flush();
    expect(page.byId("voice-status").textContent).toContain("Try again");
    expect(page.audios.every((audio) => audio.paused)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    page.click();
    page.loaded();
    await flush();
    page.audios[0]!.dispatchEvent(new Event("ended"));
    expect(page.byId("voice-status").textContent).toContain("has ended");
    expect(page.audios.every((audio) => audio.paused && audio.currentTime === 0)).toBe(true);
    page.close();
  });

  it("discards a failed audio graph so a retry can set it up again", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.faults.graph = true;
    page.click();
    await flush();
    expect(page.contexts[0]!.close).toHaveBeenCalledOnce();
    expect(page.byId("voice-status").textContent).toContain("Try again");
    page.faults.graph = false;
    page.click();
    page.loaded();
    await flush();
    expect(page.contexts).toHaveLength(2);
    expect(page.byId("voice-play").attributes["aria-pressed"]).toBe("true");
    page.close();
  });

  it("stops all voices when the page is hidden", async () => {
    vi.useFakeTimers();
    const page = browser();
    page.click();
    page.loaded();
    await flush();
    page.document.hidden = true;
    page.document.dispatchEvent(new Event("visibilitychange"));
    expect(page.audios.every((audio) => audio.paused)).toBe(true);
    expect(page.byId("voice-play").attributes["aria-pressed"]).toBe("false");
    page.close();
  });
});
