/** A game's optional room sounds. URLs name public, allowlisted game audio files. */
export interface SoundscapePosition {
  x: number;
  y: number;
  nearRadius: number;
  farRadius: number;
}

/** A bed spread across a rectangle, using the same hearing model as a point source. */
export interface SoundscapeArea extends SoundscapePosition {
  w: number;
  h: number;
}

export interface SoundscapeTrack {
  id: string;
  url: string;
  channel: "music" | "ambience";
  volume: number;
  at?: SoundscapePosition;
  area?: SoundscapeArea;
}

export interface SoundscapeLoop extends SoundscapeTrack {
  loopStart?: number;
  loopEnd?: number;
}

export interface SoundscapeCue extends SoundscapeTrack {
  /** Seconds between calls. A new interval is chosen after each call, never caught up. */
  interval: { min: number; max: number };
}

export interface SoundscapeEvent extends SoundscapeTrack {
  /** Opaque identity of this occurrence, distinct from another use of the recording. */
  key: string;
  /** A short remaining delivery window, measured when the profile is read. */
  remainingMs: number;
}

export interface Soundscape {
  id: string;
  loops: SoundscapeLoop[];
  cues: SoundscapeCue[];
  /** Oldest to newest. Only the newest unseen event is considered; there is no backlog. */
  events?: SoundscapeEvent[];
  /** A game-supplied rain bed replaces native rain only; wind and thunder remain. */
  weatherRain?: "replace";
  /** Omitted: the existing room's fire sounds. These controls never change its light. */
  fire?: {
    /** Pixel radius of the light pool; small flames can stay silent. */
    minimumRadius?: number;
    /** Optional runtime source IDs: tile:column,row or prop:placed-id. Empty means none. */
    sources?: string[];
  };
}

const own = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const finite = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
const word = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 160 &&
  value === value.trim() &&
  !/[\u0000-\u001f\u007f]/u.test(value);

export const isSoundscapeUrl = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 240 &&
  /^\/chat\/audio\/[a-z0-9][a-z0-9._-]*\.(?:mp3|ogg|wav)$/u.test(value);

function track(value: unknown): SoundscapeTrack | null {
  const one = own(value);
  if (
    !one ||
    !word(one.id) ||
    !isSoundscapeUrl(one.url) ||
    (one.channel !== "music" && one.channel !== "ambience") ||
    !finite(one.volume, 0, 1)
  )
    return null;
  let at: SoundscapePosition | undefined;
  if (one.at !== undefined && one.area !== undefined) return null;
  if (one.at !== undefined) {
    const point = own(one.at);
    if (
      !point ||
      !finite(point.x, -1e7, 1e7) ||
      !finite(point.y, -1e7, 1e7) ||
      !finite(point.nearRadius, 0, 1e5) ||
      !finite(point.farRadius, 0, 1e5) ||
      point.farRadius <= point.nearRadius
    )
      return null;
    at = { x: point.x, y: point.y, nearRadius: point.nearRadius, farRadius: point.farRadius };
  }
  let area: SoundscapeArea | undefined;
  if (one.area !== undefined) {
    const box = own(one.area);
    if (
      !box ||
      !finite(box.x, -1e7, 1e7) ||
      !finite(box.y, -1e7, 1e7) ||
      !finite(box.w, Number.MIN_VALUE, 1e7) ||
      !finite(box.h, Number.MIN_VALUE, 1e7) ||
      !finite(box.nearRadius, 0, 1e5) ||
      !finite(box.farRadius, 0, 1e5) ||
      box.farRadius <= box.nearRadius
    )
      return null;
    area = {
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      nearRadius: box.nearRadius,
      farRadius: box.farRadius,
    };
  }
  return {
    id: one.id,
    url: one.url,
    channel: one.channel,
    volume: one.volume,
    ...(at ? { at } : {}),
    ...(area ? { area } : {}),
  };
}

/** Validate at both ends and reconstruct the public shape, without arbitrary URLs or extra fields. */
export function parseSoundscape(value: unknown): Soundscape | null {
  const one = own(value);
  if (
    !one ||
    !word(one.id) ||
    !Array.isArray(one.loops) ||
    one.loops.length > 6 ||
    !Array.isArray(one.cues) ||
    one.cues.length > 8
  )
    return null;
  const ids = new Set<string>();
  if (one.weatherRain !== undefined && one.weatherRain !== "replace") return null;
  const loops: SoundscapeLoop[] = [];
  for (const value of one.loops) {
    const base = track(value);
    const loop = own(value)!;
    if (
      !base ||
      ids.has(base.id) ||
      (loop.loopStart !== undefined && !finite(loop.loopStart, 0, 180)) ||
      (loop.loopEnd !== undefined &&
        (!finite(loop.loopEnd, 0, 180) || loop.loopEnd <= (loop.loopStart ?? 0)))
    )
      return null;
    ids.add(base.id);
    loops.push({
      ...base,
      ...(loop.loopStart !== undefined ? { loopStart: loop.loopStart as number } : {}),
      ...(loop.loopEnd !== undefined ? { loopEnd: loop.loopEnd as number } : {}),
    });
  }
  const cues: SoundscapeCue[] = [];
  for (const value of one.cues) {
    const base = track(value);
    const interval = own(own(value)?.interval);
    if (
      !base ||
      ids.has(base.id) ||
      !interval ||
      !finite(interval.min, 8, 600) ||
      !finite(interval.max, 8, 600) ||
      interval.max <= interval.min
    )
      return null;
    ids.add(base.id);
    cues.push({ ...base, interval: { min: interval.min, max: interval.max } });
  }
  const events: SoundscapeEvent[] = [];
  if (one.events !== undefined) {
    if (!Array.isArray(one.events) || one.events.length > 4) return null;
    const seen = new Set<string>();
    for (const value of one.events) {
      const base = track(value);
      const event = own(value);
      if (!base || !event || !word(event.key) || !finite(event.remainingMs, 0, 15_000)) return null;
      const identity = JSON.stringify([base.id, event.key]);
      if (seen.has(identity)) return null;
      seen.add(identity);
      events.push({ ...base, key: event.key, remainingMs: event.remainingMs });
    }
  }
  let fire: Soundscape["fire"];
  if (one.fire !== undefined) {
    const policy = own(one.fire);
    if (
      !policy ||
      (policy.minimumRadius !== undefined && !finite(policy.minimumRadius, 0, 1e5)) ||
      (policy.sources !== undefined &&
        (!Array.isArray(policy.sources) ||
          policy.sources.length > 64 ||
          !policy.sources.every(word)))
    )
      return null;
    fire = {
      ...(policy.minimumRadius !== undefined
        ? { minimumRadius: policy.minimumRadius as number }
        : {}),
      ...(policy.sources !== undefined
        ? { sources: [...new Set(policy.sources as string[])] }
        : {}),
    };
  }
  return {
    id: one.id,
    loops,
    cues,
    ...(one.events !== undefined ? { events } : {}),
    ...(one.weatherRain === "replace" ? { weatherRain: "replace" } : {}),
    ...(fire ? { fire } : {}),
  };
}
