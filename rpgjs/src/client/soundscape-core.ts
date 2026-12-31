/** Playback lifecycle, independent of the browser's audio devices. */
import type { Soundscape, SoundscapeCue, SoundscapeLoop } from "../shared/soundscape.ts";

export type SoundscapeTrack = SoundscapeLoop | SoundscapeCue;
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
}
export interface SoundscapeLevels {
  enabled: boolean;
  music: number;
  ambience: number;
  ducked: boolean;
}

const FADE_S = 0.35;
const signature = (track: SoundscapeLoop) =>
  JSON.stringify([track.url, track.channel, track.loopStart, track.loopEnd]);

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
}) {
  let room: SoundscapeRoom | undefined;
  let profile: Soundscape | null = null;
  let generation = 0;
  let abort: AbortController | undefined;
  let refreshing = false;
  let refreshAgain = false;
  let wasReady = false;
  const loops = new Map<string, { signature: string; voice?: SoundscapeVoice }>();
  const cues = new Map<string, { spec: SoundscapeCue; next: number }>();
  const loadingCues = new Set<{ spec: SoundscapeCue; next: number }>();
  const playingCues = new Set<{
    voice: SoundscapeVoice;
    track: SoundscapeCue;
    stopping: boolean;
  }>();

  const interval = (cue: SoundscapeCue) =>
    1000 * (cue.interval.min + deps.random() * (cue.interval.max - cue.interval.min));
  const gain = (track: SoundscapeTrack, level: SoundscapeLevels) =>
    !level.enabled
      ? 0
      : track.volume *
        (track.channel === "music" ? level.music * (level.ducked ? 0.25 : 1) : level.ambience);

  function clear(): void {
    for (const { voice } of loops.values()) voice?.stop(FADE_S);
    for (const current of playingCues) {
      if (!current.stopping) current.voice.stop(FADE_S);
      current.stopping = true;
    }
    loops.clear();
    cues.clear();
    wasReady = false;
  }

  function take(next: Soundscape | null): void {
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
    for (const current of playingCues) {
      const next = wantedCues.get(current.track.id);
      if (next && JSON.stringify(next) === JSON.stringify(current.track)) continue;
      if (!current.stopping) current.voice.stop(FADE_S);
      current.stopping = true;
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
    refreshing = true;
    try {
      const next = await deps.read(context, signal);
      if (generation === at && !signal.aborted) take(next);
    } catch {
      // A connection failure must not interrupt the room or reset a playing cue.
    } finally {
      if (generation === at) {
        refreshing = false;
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
    const signal = abort.signal;
    const track = current.spec;
    loadingCues.add(current);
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
      loadingCues.delete(current);
    }
  }

  function tick(): void {
    // Fading sounds keep their slot until the audio output says they have ended.
    for (const current of playingCues) {
      if (current.voice.done()) playingCues.delete(current);
    }
    if (!room) return;
    const level = deps.levels();
    const ready = level.enabled && deps.output.ready();
    for (const track of profile?.loops ?? []) {
      const current = loops.get(track.id);
      if (current?.voice) current.voice.update(track, gain(track, level), FADE_S);
      else if (!current && ready && gain(track, level) > 0) void startLoop(track);
    }
    for (const current of playingCues) {
      if (current.stopping) continue;
      if (!ready || level.ducked) {
        current.voice.stop(FADE_S);
        current.stopping = true;
      } else current.voice.update(current.track, gain(current.track, level), FADE_S);
    }
    const canCue = ready && !level.ducked;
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
    },
  };
}
