import { VoiceDemoAudio, type VoiceDemoConfig, type VoiceId } from "./about-voice-audio.ts";
import {
  doorOccupied,
  findPath,
  hearSource,
  moveTowards,
  nearDoor,
  roomSide,
  WORLD,
  type Point,
} from "./about-voice-world.ts";

type Facing = "north" | "west" | "front" | "east";
const ROW: Record<Facing, number> = { north: 0, west: 1, front: 2, east: 3 };
const KEYS: Record<string, Point> = {
  arrowup: { x: 0, y: -1 },
  w: { x: 0, y: -1 },
  arrowdown: { x: 0, y: 1 },
  s: { x: 0, y: 1 },
  arrowleft: { x: -1, y: 0 },
  a: { x: -1, y: 0 },
  arrowright: { x: 1, y: 0 },
  d: { x: 1, y: 0 },
};
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const inCourtyard = (id: VoiceId) => id === "reader" || id === "friend";

/** The scene owns input only while focused; ordinary touch scrolling stays with the page. */
export function startVoiceDemo(config: VoiceDemoConfig) {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const stage = get("voice-stage"),
    scene = get("voice-demo"),
    player = get("voice-player");
  if (!stage || !scene || !player) return;
  const play = get<HTMLButtonElement>("voice-play"),
    playLabel = get("voice-play-label"),
    playIcon = get("voice-play-icon"),
    stopIcon = get("voice-stop-icon");
  const hotspot = get<HTMLButtonElement>("voice-door-hotspot");
  const doorPicture = get<HTMLImageElement>("voice-door-picture"),
    person = get("voice-listener-person");
  const hint = get("voice-door-help"),
    status = get("voice-status"),
    position = get("voice-position");
  const marker = get("voice-destination"),
    ambience = get<HTMLInputElement>("voice-ambience");
  const words = (element: HTMLElement, value: string) => {
    if (element.textContent !== value) element.textContent = value;
  };
  let at: Point = { ...WORLD.spawn },
    closed = true,
    listening = false,
    route: Point[] = [];
  let facing: Facing = "front",
    frame = 0,
    raf = 0,
    previousTime = 0,
    walking = false;
  let listeningTimer: ReturnType<typeof setTimeout> | undefined;
  let wanted: Point | undefined,
    refusal = "",
    disposed = false;
  const keys = new Set<string>();
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const setSpeaking = (activeIds: VoiceId[]) => {
    for (const { id } of config.voices) {
      const element = get("voice-speaking-" + id);
      if (element) element.hidden = !activeIds.includes(id);
    }
  };
  const audio = new VoiceDemoAudio(
    config,
    { at: () => at, closed: () => closed, listening: () => listening },
    {
      state(value) {
        const active = value !== "idle";
        words(playLabel, active ? "Stop sound" : "Play sound");
        playIcon.hidden = active;
        stopIcon.hidden = !active;
        play.setAttribute("aria-pressed", String(active));
      },
      status(words) {
        status.textContent = words;
      },
      captions(lines) {
        words(
          get("voice-caption-hall"),
          lines
            .filter((line) => !inCourtyard(line.speaker))
            .map((line) => (line.speaker === "hall" ? line.text : line.who + ": " + line.text))
            .join(" ") || "A pause in the meeting.",
        );
        words(
          get("voice-caption-courtyard"),
          lines
            .filter((line) => inCourtyard(line.speaker))
            .map((line) => line.who + ": " + line.text)
            .join(" ") || "The friends pause.",
        );
      },
      speaking: setSpeaking,
    },
    {
      AudioContext:
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext,
      fetch: window.fetch?.bind(window) ?? (() => Promise.reject(new Error("Sound unavailable"))),
      hidden: () => document.hidden,
    },
  );
  const level = (gain: number) => (gain > 0.35 ? "Near" : gain > 0.12 ? "Further away" : "Faint");
  const render = () => {
    scene.style.setProperty("--listener-x", `${(at.x / WORLD.width) * 100}%`);
    scene.style.setProperty("--listener-y", `${(at.y / WORLD.height) * 100}%`);
    const looking: Facing = listening ? (roomSide(at) === "hall" ? "east" : "west") : facing;
    person.style.backgroundPosition = `${(frame / 8) * 100}% ${(ROW[looking] / 3) * 100}%`;
    person.dataset.facing = looking;
    person.dataset.frame = String(frame);
    stage.dataset.x = at.x.toFixed(2);
    stage.dataset.y = at.y.toFixed(2);
    stage.dataset.moving = String(walking);
    stage.dataset.closed = String(closed);
    stage.dataset.listening = String(listening);
    const side = roomSide(at),
      beside = closed && nearDoor(at);
    const place = beside
      ? `${listening ? "Listening from" : "By"} the ${side} side of the door`
      : side === "hall"
        ? "In the hall"
        : "In the courtyard";
    words(position, place);
    const picture = `/theme/voice-demo/door-${closed ? "closed" : "open"}.png`;
    if (!doorPicture.src.endsWith(picture)) doorPicture.src = picture;
    const doorAction = closed ? "Open door" : "Close door";
    hotspot.setAttribute("aria-label", doorAction);
    hotspot.title = doorAction;
    get("voice-listening").hidden = !listening;
    const help =
      refusal ||
      (closed
        ? listening
          ? `Listening through the closed door from the ${side}.`
          : "Open the pictured door to cross. Pause beside it to listen through it."
        : "The door is open. Close it to compare how voices carry.");
    if (hint.textContent !== help) hint.textContent = help;
    words(
      get("voice-level-hall"),
      level(
        Math.max(
          ...config.voices
            .filter((voice) => !inCourtyard(voice.id))
            .map((voice) => hearSource(at, voice.at, closed, listening).gain),
        ),
      ),
    );
    words(
      get("voice-level-courtyard"),
      level(
        Math.max(
          ...config.voices
            .filter((voice) => inCourtyard(voice.id))
            .map((voice) => hearSource(at, voice.at, closed, listening).gain),
        ),
      ),
    );
    marker.hidden = !wanted;
    if (wanted) {
      marker.style.left = `${(wanted.x / WORLD.width) * 100}%`;
      marker.style.top = `${(wanted.y / WORLD.height) * 100}%`;
    }
    audio.mix();
  };
  const stopWaiting = () => {
    clearTimeout(listeningTimer);
    listeningTimer = undefined;
    listening = false;
  };
  const waitToListen = () => {
    clearTimeout(listeningTimer);
    listeningTimer = undefined;
    if (closed && nearDoor(at) && !route.length && !keys.size)
      listeningTimer = setTimeout(() => {
        listeningTimer = undefined;
        if (!closed || !nearDoor(at) || route.length || keys.size || disposed) return;
        listening = true;
        frame = 0;
        render();
      }, 1500);
  };
  const cancelMovement = () => {
    keys.clear();
    route = [];
    wanted = undefined;
    walking = false;
    frame = 0;
    cancelAnimationFrame(raf);
    raf = 0;
    previousTime = 0;
    render();
  };
  const step = (now: number) => {
    raf = 0;
    if (disposed || document.hidden) return;
    const elapsed = previousTime ? Math.min(0.05, (now - previousTime) / 1000) : 1 / 60;
    previousTime = now;
    let target: Point | undefined;
    if (keys.size) {
      let x = 0,
        y = 0;
      for (const key of keys) {
        x += KEYS[key]!.x;
        y += KEYS[key]!.y;
      }
      const length = Math.hypot(x, y);
      if (length)
        target = { x: at.x + (x / length) * elapsed * 128, y: at.y + (y / length) * elapsed * 128 };
    } else {
      while (route.length && distance(at, route[0]!) < 0.5) route.shift();
      target = route[0];
    }
    const next = target ? moveTowards(at, target, elapsed * 128, closed) : at;
    const dx = next.x - at.x,
      dy = next.y - at.y;
    walking = Math.hypot(dx, dy) > 0.01;
    if (walking) {
      stopWaiting();
      refusal = "";
      facing =
        Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? "west" : "east") : dy < 0 ? "north" : "front";
      at = next;
      frame = reducedMotion.matches ? 0 : (Math.floor(now / 115) % 8) + 1;
      render();
    } else {
      frame = 0;
      if (target && !keys.size) {
        route = [];
        wanted = undefined;
      }
      render();
    }
    if (!keys.size) while (route.length && distance(at, route[0]!) < 0.5) route.shift();
    if (keys.size || route.length) raf = requestAnimationFrame(step);
    else {
      previousTime = 0;
      walking = false;
      wanted = undefined;
      frame = 0;
      render();
      waitToListen();
    }
  };
  const ensureFrame = () => {
    if (!raf) {
      previousTime = 0;
      raf = requestAnimationFrame(step);
    }
  };
  const walkTo = (target: Point) => {
    stopWaiting();
    keys.clear();
    refusal = "";
    route = findPath(at, target, closed);
    wanted = route.at(-1);
    if (closed && roomSide(at) !== roomSide(target))
      refusal = "The door is closed. Open it to cross.";
    render();
    if (route.length) ensureFrame();
    else waitToListen();
  };
  let pointer: { id: number; x: number; y: number } | undefined;
  // A phone's browser hands a tap near a button to that button. Where the finger was decides.
  let pressedDoor = false;
  const onButton = (event: PointerEvent) => {
    const button = (event.target as Element).closest("button");
    if (button !== hotspot) return !!button;
    const at = hotspot.getBoundingClientRect();
    return (
      event.clientX >= at.left &&
      event.clientX <= at.right &&
      event.clientY >= at.top &&
      event.clientY <= at.bottom
    );
  };
  stage.addEventListener("pointerdown", (event) => {
    pressedDoor = onButton(event);
    if (pressedDoor) return;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  stage.addEventListener("pointercancel", () => {
    pointer = undefined;
  });
  stage.addEventListener("pointerup", (event) => {
    const before = pointer;
    pointer = undefined;
    if (
      !before ||
      before.id !== event.pointerId ||
      Math.hypot(event.clientX - before.x, event.clientY - before.y) > 9 ||
      onButton(event)
    )
      return;
    const bounds = stage.getBoundingClientRect();
    stage.focus({ preventScroll: true });
    walkTo({
      x: ((event.clientX - bounds.left) / bounds.width) * WORLD.width,
      y: ((event.clientY - bounds.top) / bounds.height) * WORLD.height,
    });
  });
  stage.addEventListener("keydown", (event) => {
    if (event.target !== stage || event.altKey || event.ctrlKey || event.metaKey) return;
    const key = event.key.toLowerCase();
    if (key === "escape") {
      stopWaiting();
      cancelMovement();
      waitToListen();
      event.preventDefault();
      return;
    }
    if (!KEYS[key]) return;
    event.preventDefault();
    stopWaiting();
    route = [];
    wanted = undefined;
    refusal = "";
    keys.add(key);
    ensureFrame();
  });
  window.addEventListener("keyup", (event) => {
    if (!keys.delete(event.key.toLowerCase())) return;
    if (!keys.size && !route.length) {
      cancelMovement();
      waitToListen();
    }
  });
  stage.addEventListener("blur", () => {
    cancelMovement();
    waitToListen();
  });
  const toggleDoor = () => {
    cancelMovement();
    stopWaiting();
    if (!closed && doorOccupied(at)) {
      refusal = "Step clear of the doorway to close the door.";
      render();
      return;
    }
    closed = !closed;
    refusal = "";
    render();
    waitToListen();
    void audio.door(closed ? "close" : "open");
  };
  hotspot.addEventListener("mousedown", (event) => {
    // Taking the focus off the scene would stop the walk.
    if (!pressedDoor) event.preventDefault();
  });
  hotspot.addEventListener("click", (event) => {
    // A key or a screen reader clicks without a pointer: detail is 0.
    if (!event.detail || pressedDoor) toggleDoor();
  });
  play.addEventListener("click", () => {
    void audio.start();
  });
  ambience.addEventListener("change", () => audio.ambience(ambience.checked));
  const hide = () => {
    cancelMovement();
    stopWaiting();
    audio.stop();
    render();
  };
  window.addEventListener("blur", () => {
    cancelMovement();
    stopWaiting();
    render();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) hide();
  });
  window.addEventListener("pagehide", () => {
    hide();
  });
  stage.tabIndex = 0;
  hotspot.hidden = false;
  player.hidden = false;
  if (!audio.available) {
    play.disabled = true;
    ambience.disabled = true;
    status.textContent = "Sound is unavailable here. You can still explore the scene.";
  }
  render();
  return {
    dispose() {
      disposed = true;
      hide();
    },
    position: () => ({ ...at }),
  };
}
