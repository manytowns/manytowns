import { afterEach, describe, expect, it, vi } from "vitest";
import { startVoiceDemo } from "../src/routes/about-voice-client.ts";
import type { VoiceDemoConfig } from "../src/routes/about-voice-audio.ts";

const config: VoiceDemoConfig = {
  duration: 11.7,
  voices: [
    { id: "hall", url: "/hall.mp3", at: { x: 160, y: 137 } },
    { id: "reader", url: "/reader.mp3", at: { x: 480, y: 188 } },
    { id: "friend", url: "/friend.mp3", at: { x: 528, y: 222 } },
  ],
  lines: [],
  doors: { open: "/open.mp3", close: "/close.mp3" },
  ambience: [],
};
class Element extends EventTarget {
  hidden = true;
  checked = true;
  disabled = false;
  tabIndex = -1;
  title = "";
  src = "";
  textContent = "";
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  style = { setProperty: vi.fn(), backgroundPosition: "", left: "", top: "" };
  focus = vi.fn();
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  closest() {
    return null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 640, height: 384 };
  }
}
const event = (type: string, fields: Record<string, unknown> = {}) =>
  Object.assign(new Event(type, { cancelable: true }), fields);
const browser = (audioContext?: new () => AudioContext) => {
  const elements = new Map<string, Element>();
  const get = (id: string) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id)!;
  };
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    getElementById: (id: string) => (id === "voice-door" || id === "voice-listen" ? null : get(id)),
  });
  const window = Object.assign(new EventTarget(), {
    AudioContext: audioContext,
    fetch: vi.fn(() => new Promise<Response>(() => {})),
  });
  const pending = new Map<number, FrameRequestCallback>();
  let sequence = 0,
    now = 0;
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    pending.set(++sequence, callback);
    return sequence;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => pending.delete(id));
  const demo = startVoiceDemo(config)!;
  const frames = (limit = 500) => {
    for (let step = 0; step < limit && pending.size; step++) {
      now += 1000 / 60;
      const callbacks = [...pending.values()];
      pending.clear();
      callbacks.forEach((callback) => callback(now));
    }
  };
  const tap = (x: number, y: number) => {
    get("voice-stage").dispatchEvent(
      event("pointerdown", { pointerId: 1, clientX: x, clientY: y }),
    );
    get("voice-stage").dispatchEvent(event("pointerup", { pointerId: 1, clientX: x, clientY: y }));
  };
  const click = (id: string) => get(id).dispatchEvent(new Event("click"));
  return { get, demo, frames, tap, click, window, document, pending };
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("walking the public voice example", () => {
  it("walks to a closed door, waits still, and faces it when listening from either side", async () => {
    vi.useFakeTimers();
    const page = browser();
    expect(page.get("voice-stage").tabIndex).toBe(0);
    page.tap(480, 288);
    page.frames();
    expect(page.demo.position()).toEqual({ x: 304, y: 288 });
    expect(page.get("voice-stage").dataset.listening).toBe("false");
    await vi.advanceTimersByTimeAsync(1499);
    expect(page.get("voice-listening").hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(page.get("voice-listening").hidden).toBe(false);
    expect(page.get("voice-listener-person").dataset.facing).toBe("east");
    page.click("voice-door-hotspot");
    expect(page.get("voice-listening").hidden).toBe(true);
    page.tap(400, 288);
    page.frames();
    page.click("voice-door-hotspot");
    page.tap(352, 288);
    page.frames();
    expect(page.demo.position()).toEqual({ x: 352, y: 288 });
    await vi.advanceTimersByTimeAsync(1500);
    expect(page.get("voice-listener-person").dataset.facing).toBe("west");
    expect(page.get("voice-position").textContent).toContain("Listening from the courtyard");
    expect(page.window.fetch).not.toHaveBeenCalled();
    page.demo.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("walks to a tap beside the door, though the browser clicks the door for it", () => {
    vi.useFakeTimers();
    const page = browser();
    const press = (detail: number) =>
      page.get("voice-door-hotspot").dispatchEvent(event("click", { detail }));
    page.tap(304, 288);
    press(1);
    page.frames();
    expect(page.get("voice-stage").dataset.closed).toBe("true");
    expect(page.demo.position()).toEqual({ x: 304, y: 288 });
    press(0);
    expect(page.get("voice-stage").dataset.closed).toBe("false");
    page.demo.dispose();
  });

  it("refuses to close on the pawn and preserves its position", () => {
    vi.useFakeTimers();
    const page = browser();
    page.click("voice-door-hotspot");
    page.tap(328, 288);
    page.frames();
    const at = page.demo.position();
    expect(at).toEqual({ x: 328, y: 288 });
    page.click("voice-door-hotspot");
    expect(page.demo.position()).toEqual(at);
    expect(page.get("voice-stage").dataset.closed).toBe("false");
    expect(page.get("voice-door-help").textContent).toContain("Step clear");
    page.demo.dispose();
  });

  it("lets page keys and touch scrolling pass while keyboard input overrides a walk only in the scene", () => {
    vi.useFakeTimers();
    const page = browser();
    const pageKey = event("keydown", { key: "ArrowRight" });
    page.window.dispatchEvent(pageKey);
    expect(pageKey.defaultPrevented).toBe(false);
    expect(page.pending.size).toBe(0);
    const stage = page.get("voice-stage");
    const down = event("pointerdown", { pointerId: 1, clientX: 220, clientY: 288 });
    const up = event("pointerup", { pointerId: 1, clientX: 220, clientY: 320 });
    stage.dispatchEvent(down);
    stage.dispatchEvent(up);
    expect(down.defaultPrevented || up.defaultPrevented).toBe(false);
    expect(page.pending.size).toBe(0);
    page.tap(280, 288);
    page.frames(10);
    const before = page.demo.position();
    const key = event("keydown", { key: "a" });
    stage.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);
    page.frames(10);
    expect(page.demo.position().x).toBeLessThan(before.x);
    page.window.dispatchEvent(event("keyup", { key: "a" }));
    const stopped = page.demo.position();
    page.frames();
    expect(page.demo.position()).toEqual(stopped);
    expect(page.get("voice-destination").hidden).toBe(true);
    page.demo.dispose();
  });

  it("caps a delayed frame and cancels movement on blur, hiding and door changes", () => {
    vi.useFakeTimers();
    const page = browser();
    const stage = page.get("voice-stage");
    stage.dispatchEvent(event("keydown", { key: "ArrowRight" }));
    page.frames(1);
    const before = page.demo.position();
    const callbacks = [...page.pending.values()];
    page.pending.clear();
    callbacks.forEach((callback) => callback(60_000));
    expect(page.demo.position().x - before.x).toBeLessThanOrEqual(6.401);
    stage.dispatchEvent(new Event("blur"));
    expect(page.pending.size).toBe(0);
    page.tap(280, 288);
    page.frames(1);
    page.click("voice-door-hotspot");
    expect(page.pending.size).toBe(0);
    page.tap(400, 288);
    page.frames(1);
    page.document.hidden = true;
    page.document.dispatchEvent(new Event("visibilitychange"));
    expect(page.pending.size).toBe(0);
    expect(page.get("voice-stage").dataset.moving).toBe("false");
    page.demo.dispose();
  });

  it("switches decorative icons and the accessible label while loading can be stopped", () => {
    vi.useFakeTimers();
    class Context {
      resume = async () => {};
    }
    const page = browser(Context as unknown as new () => AudioContext);
    page.click("voice-play");
    expect(page.get("voice-play-label").textContent).toBe("Stop sound");
    expect(page.get("voice-play-icon").hidden).toBe(true);
    expect(page.get("voice-stop-icon").hidden).toBe(false);
    expect(page.get("voice-play").attributes["aria-pressed"]).toBe("true");
    page.click("voice-play");
    expect(page.get("voice-play-label").textContent).toBe("Play sound");
    expect(page.get("voice-play-icon").hidden).toBe(false);
    expect(page.get("voice-stop-icon").hidden).toBe(true);
    expect(page.get("voice-play").attributes["aria-pressed"]).toBe("false");
    page.demo.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
