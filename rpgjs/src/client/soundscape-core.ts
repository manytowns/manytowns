/** Playback lifecycle, independent of the browser's audio devices. */
import type {
  Soundscape,
  SoundscapeCue,
  SoundscapeEvent,
  SoundscapeLoop,
} from "../shared/soundscape.ts";

export type SoundscapeTrack = SoundscapeLoop | SoundscapeCue | SoundscapeEvent;
export interface SoundscapeRoom {
  id: string;
  pagesUrl: string;
  token: string;
}
export interface SoundscapeVoice {
  update(track: SoundscapeTrack, gain: number, seconds: number): void;
  stop(seconds: number): void;
  done(): boolean;
}
export interface SoundscapeOutput<Buffer> {
  load(url: string, signal: AbortSignal): Promise<Buffer | null>;
  start(buffer: Buffer, track: SoundscapeTrack, loops: boolean): SoundscapeVoice;
  ready(): boolean;
  /** A spatial event outside hearing is consumed, rather than waiting for the listener to move. */
  audible?(track: SoundscapeTrack): boolean;
}
export interface SoundscapeLevels {
  enabled: boolean;
  music: number;
  ambience: number;
  ducked: boolean;
}

const FADE_S = 0.35;
const EVENT_HISTORY = 128;
function validHistory(value: unknown): string[] {
  const kept = new Set<string>();
  if (Array.isArray(value)) {
    for (let i = value.length - 1; i >= 0 && kept.size < EVENT_HISTORY; i--) {
      const one: unknown = value[i];
      if (typeof one === "string" && one.length > 0 && one.length <= 4096) kept.add(one);
    }
  }
  return [...kept].reverse();
}

export interface SoundscapeEventStore {
  read(): readonly string[];
  write(keys: readonly string[]): void;
}

/** Browser storage may be unavailable, full or contain an older value. Playback still works. */
export function storedSoundscapeEvents(
  storage: () => { getItem(key: string): string | null; setItem(key: string, value: string): void },
): SoundscapeEventStore {
  const key = "manytownsSoundscapeEvents";
  return {
    read() {
      try {
        return validHistory(JSON.parse(storage().getItem(key) ?? "null"));
      } catch {
        return [];
      }
    },
    write(keys) {
      try {
        storage().setItem(key, JSON.stringify(validHistory(keys)));
      } catch {
        // The in-memory bound and deduplication remain when storage is denied.
      }
    },
  };
}

const signature = (track: SoundscapeLoop) =>
  JSON.stringify([track.url, track.channel, track.loopStart, track.loopEnd]);
const eventSignature = (track: SoundscapeEvent) =>
  JSON.stringify([track.url, track.channel, track.volume, track.at, track.area]);

/** A light's sound is chosen separately from whether its flame gives light. */
export function audibleFire(
  source: { id: string; radius: number },
  policy: Soundscape["fire"],
): boolean {
  return (
    !policy ||
    (source.radius >= (policy.minimumRadius ?? 0) &&
      (!policy.sources || policy.sources.includes(source.id)))
  );
}

export function soundscapeController<Buffer>(deps: {
  read(room: SoundscapeRoom, signal: AbortSignal): Promise<Soundscape | null>;
  output: SoundscapeOutput<Buffer>;
  levels(): SoundscapeLevels;
  now(): number;
  random(): number;
  events?: SoundscapeEventStore;
  /** Editor-backed profiles can request bounded refreshes while someone stays in a room. */
  refreshAfterMs?(): number | undefined;
}) {
  let room: SoundscapeRoom | undefined;
  let profile: Soundscape | null = null;
  let generation = 0;
  let abort: AbortController | undefined;
  let refreshing = false;
  let refreshAgain = false;
  let nextRefresh = Infinity;
  let wasReady = false;
  const loops = new Map<string, { signature: string; voice?: SoundscapeVoice }>();
  const cues = new Map<string, { spec: SoundscapeCue; next: number }>();
  type Event = { spec: SoundscapeEvent; deadline: number; identity: string };
  const loadingCues = new Set<{ abort: AbortController; event?: Event }>();
  const playingCues = new Set<{
    voice: SoundscapeVoice;
    track: SoundscapeCue | SoundscapeEvent;
    event?: Event;
    stopping: boolean;
  }>();
  let pending: Event | undefined;
  let remembered: string[] = [];
  try {
    remembered = validHistory(deps.events?.read());
  } catch {
    // A custom persistence adapter cannot prevent the room from starting.
  }
  const consumed = new Set(remembered);
  const identity = (event: SoundscapeEvent): string => {
    const url = new URL(room!.pagesUrl);
    return JSON.stringify([
      `${url.origin}${url.pathname.replace(/\/+$/u, "")}`,
      event.id,
      event.key,
    ]);
  };
  function consume(key: string): boolean {
    if (consumed.has(key)) return false;
    consumed.add(key);
    while (consumed.size > EVENT_HISTORY) consumed.delete(consumed.values().next().value!);
    try {
      deps.events?.write([...consumed]);
    } catch {
      // Consumption happens in memory even if a game supplies a failing store.
    }
    return true;
  }

  const interval = (cue: SoundscapeCue) =>
    1000 * (cue.interval.min + deps.random() * (cue.interval.max - cue.interval.min));
  const gain = (track: SoundscapeTrack, level: SoundscapeLevels) =>
    !level.enabled
      ? 0
      : track.volume *
        (track.channel === "music" ? level.music * (level.ducked ? 0.25 : 1) : level.ambience);
  const eventGain = (track: SoundscapeEvent, level: SoundscapeLevels) =>
    gain(track, { ...level, ducked: false }) * (level.ducked ? 0.35 : 1);
  const canEvent = (event: Event, level = deps.levels()) =>
    event.deadline > deps.now() &&
    level.enabled &&
    deps.output.ready() &&
    eventGain(event.spec, level) > 0 &&
    (deps.output.audible?.(event.spec) ?? true);

  function stop(current: { voice: SoundscapeVoice; stopping: boolean }): void {
    if (!current.stopping) current.voice.stop(FADE_S);
    current.stopping = true;
  }

  function clear(): void {
    for (const { voice } of loops.values()) voice?.stop(FADE_S);
    for (const current of playingCues) {
      stop(current);
    }
    for (const current of loadingCues) current.abort.abort();
    pending = undefined;
    loops.clear();
    cues.clear();
    wasReady = false;
  }

  function take(next: Soundscape | null, readStarted: number): void {
    profile = next;
    const wanted = new Map(next?.loops.map((track) => [track.id, track]));
    for (const [id, current] of loops) {
      const track = wanted.get(id);
      if (track && signature(track) === current.signature) continue;
      current.voice?.stop(FADE_S);
      loops.delete(id);
    }
    const wantedCues = new Map(next?.cues.map((track) => [track.id, track]));
    for (const [id, current] of cues) {
      const track = wantedCues.get(id);
      if (!track || JSON.stringify(track) !== JSON.stringify(current.spec)) cues.delete(id);
    }
    for (const track of next?.cues ?? []) {
      if (!cues.has(track.id)) {
        cues.set(track.id, { spec: track, next: deps.now() + interval(track) });
      }
    }
    // A completed scene may remove its occasional sounds while one is still playing.
    const wantedEvents = new Map(next?.events?.map((event) => [identity(event), event]));
    const keepsEvent = (event: Event): boolean => {
      const wanted = wantedEvents.get(event.identity);
      return !!wanted && eventSignature(wanted) === eventSignature(event.spec);
    };
    if (pending && !keepsEvent(pending)) pending = undefined;
    for (const current of loadingCues) {
      if (current.event && !keepsEvent(current.event)) current.abort.abort();
    }
    for (const current of playingCues) {
      if (current.event) {
        if (!keepsEvent(current.event)) stop(current);
      } else {
        const next = wantedCues.get(current.track.id);
        if (!next || JSON.stringify(next) !== JSON.stringify(current.track)) stop(current);
      }
    }
    let newest: Event | undefined;
    for (const spec of next?.events ?? []) {
      const key = identity(spec);
      // Consume before testing readiness or starting a request: muted and missed events stay missed.
      if (consume(key)) newest = { spec, identity: key, deadline: readStarted + spec.remainingMs };
    }
    if (newest) {
      pending = canEvent(newest) ? newest : undefined;
      for (const current of loadingCues) {
        if (pending || current.event) current.abort.abort();
      }
      for (const current of playingCues) {
        if (pending || current.event) stop(current);
      }
    }
    tick();
  }

  async function refresh(): Promise<void> {
    if (!room || !abort) return;
    if (refreshing) {
      refreshAgain = true;
      return;
    }
    const at = generation;
    const context = room;
    const signal = abort.signal;
    const readStarted = deps.now();
    refreshing = true;
    nextRefresh = Infinity;
    try {
      const next = await deps.read(context, signal);
      if (generation === at && !signal.aborted) take(next, readStarted);
    } catch {
      // A connection failure must not interrupt the room or reset a playing cue.
    } finally {
      if (generation === at) {
        refreshing = false;
        const delay = deps.refreshAfterMs?.();
        nextRefresh =
          typeof delay === "number" && Number.isFinite(delay)
            ? deps.now() + Math.max(5000, Math.min(60_000, delay))
            : Infinity;
        if (refreshAgain) {
          refreshAgain = false;
          void refresh();
        }
      }
    }
  }

  async function startLoop(track: SoundscapeLoop): Promise<void> {
    if (!room || !abort) return;
    const at = generation;
    const signal = abort.signal;
    const current = {
      signature: signature(track),
      voice: undefined as SoundscapeVoice | undefined,
    };
    loops.set(track.id, current);
    try {
      const buffer = await deps.output.load(new URL(track.url, room.pagesUrl).href, signal);
      if (!buffer || signal.aborted || at !== generation || loops.get(track.id) !== current) return;
      const latest = profile?.loops.find((one) => one.id === track.id);
      const level = deps.levels();
      if (!latest || !level.enabled || !deps.output.ready()) {
        loops.delete(track.id);
        return;
      }
      current.voice = deps.output.start(buffer, latest, true);
      current.voice.update(latest, gain(latest, level), FADE_S);
    } catch {
      // A missing file is silent, rather than an unhandled rejection or an endless retry.
    } finally {
      // Keep a failed load as a silent entry until the profile or room changes.
      if (at !== generation || signal.aborted) return;
    }
  }

  async function startCue(current: { spec: SoundscapeCue; next: number }): Promise<void> {
    if (!room || !abort) return;
    const at = generation;
    const parentSignal = abort.signal;
    const control = new AbortController();
    const cancel = () => control.abort();
    parentSignal.addEventListener("abort", cancel, { once: true });
    const signal = control.signal;
    const track = current.spec;
    const loading = { abort: control };
    loadingCues.add(loading);
    try {
      const buffer = await deps.output.load(new URL(track.url, room.pagesUrl).href, signal);
      const level = deps.levels();
      if (
        !buffer ||
        signal.aborted ||
        at !== generation ||
        cues.get(track.id) !== current ||
        !level.enabled ||
        level.ducked ||
        !deps.output.ready() ||
        gain(track, level) === 0
      )
        return;
      const voice = deps.output.start(buffer, track, false);
      voice.update(track, gain(track, level), FADE_S);
      playingCues.add({ voice, track, stopping: false });
    } catch {
      // Occasional sounds wait for their next interval if a recording is unavailable.
    } finally {
      parentSignal.removeEventListener("abort", cancel);
      loadingCues.delete(loading);
    }
  }

  async function startEvent(current: Event): Promise<void> {
    if (!room || !abort) return;
    pending = undefined;
    const at = generation;
    const parentSignal = abort.signal;
    const control = new AbortController();
    const cancel = () => control.abort();
    parentSignal.addEventListener("abort", cancel, { once: true });
    const signal = control.signal;
    const loading = { abort: control, event: current };
    loadingCues.add(loading);
    try {
      const buffer = await deps.output.load(new URL(current.spec.url, room.pagesUrl).href, signal);
      const level = deps.levels();
      if (!buffer || signal.aborted || at !== generation || !canEvent(current, level)) return;
      const voice = deps.output.start(buffer, current.spec, false);
      voice.update(current.spec, eventGain(current.spec, level), FADE_S);
      playingCues.add({ voice, track: current.spec, event: current, stopping: false });
    } catch {
      // A failed story event is consumed; refreshing or unlocking must not replay it.
    } finally {
      parentSignal.removeEventListener("abort", cancel);
      loadingCues.delete(loading);
    }
  }

  function tick(): void {
    // Fading sounds keep their slot until the audio output says they have ended.
    for (const current of playingCues) {
      if (current.voice.done()) playingCues.delete(current);
    }
    if (!room) return;
    // A delayed tick makes one read, never a backlog; an in-flight read owns its next deadline.
    if (!refreshing && deps.now() >= nextRefresh) void refresh();
    const level = deps.levels();
    const ready = level.enabled && deps.output.ready();
    for (const track of profile?.loops ?? []) {
      const current = loops.get(track.id);
      if (current?.voice) current.voice.update(track, gain(track, level), FADE_S);
      else if (!current && ready && gain(track, level) > 0) void startLoop(track);
    }
    for (const current of playingCues) {
      if (current.stopping) continue;
      if (
        !ready ||
        (level.ducked && !current.event) ||
        (current.event && eventGain(current.event.spec, level) === 0)
      )
        stop(current);
      else
        current.voice.update(
          current.track,
          current.event ? eventGain(current.event.spec, level) : gain(current.track, level),
          FADE_S,
        );
    }
    for (const current of loadingCues) {
      if (current.event && !canEvent(current.event, level)) current.abort.abort();
    }
    if (pending && !canEvent(pending, level)) pending = undefined;
    if (pending && !loadingCues.size && !playingCues.size) void startEvent(pending);
    const storyBusy = !!pending || [...loadingCues, ...playingCues].some((one) => one.event);
    const canCue = ready && !level.ducked && !storyBusy;
    const now = deps.now();
    for (const current of cues.values()) {
      // Unlocking, unmuting or returning from a conversation never releases a backlog.
      if (!canCue || !wasReady) current.next = now + interval(current.spec);
      if (!canCue || current.next > now) continue;
      current.next = now + interval(current.spec);
      if (!loadingCues.size && !playingCues.size && gain(current.spec, level) > 0) {
        void startCue(current);
      }
    }
    wasReady = canCue;
  }

  return {
    enter(next: SoundscapeRoom): void {
      abort?.abort();
      generation++;
      clear();
      profile = null;
      room = next;
      abort = new AbortController();
      refreshing = refreshAgain = false;
      nextRefresh = Infinity;
      void refresh();
    },
    refresh,
    tick,
    fire: () => profile?.fire,
    replacesWeatherRain: () => profile?.weatherRain === "replace",
    leave(): void {
      abort?.abort();
      generation++;
      clear();
      room = undefined;
      profile = null;
      refreshing = refreshAgain = false;
      nextRefresh = Infinity;
    },
  };
}
