/** Reviewed game recordings and the assignments staff save in a map plan. */
export type SoundMode = "loop" | "occasional" | "event";

export interface SoundRecording {
  id: string;
  label: string;
  description: string;
  /** A reviewed public route, never a URL supplied by an author. */
  url: string;
  channel: "music" | "ambience";
  /** Intended gain, before the map's trim and the player's personal levels. */
  volume: number;
  modes: readonly SoundMode[];
  loopStart?: number;
  loopEnd?: number;
  credits: string;
}

/** Public editor metadata; the game keeps the event's rules on the server. */
export interface SoundBinding {
  id: string;
  label: string;
  description?: string;
}

export interface PlanSound {
  id: string;
  recordingId: string;
  enabled: boolean;
  mode: SoundMode;
  /** Multiplier of the recording's default gain. */
  trim: number;
  placement: "room" | "point" | "area";
  /** Position, size and hearing distances are in tiles. */
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  nearRadius?: number;
  farRadius?: number;
  /** Seconds; each call chooses a fresh interval without catching up. */
  interval?: { min: number; max: number };
  /** Stable ID of a game-declared server event. */
  event?: string;
}

export const MAX_PLAN_SOUNDS = 18;

/** Keep local sources within a resized place, clipping areas at its right and bottom edges. */
export function fitPlanSounds(
  sounds: readonly PlanSound[],
  width: number,
  height: number,
): PlanSound[] {
  return sounds.map((sound) => {
    if (sound.placement === "room") return sound;
    // A valid fractional position stays put; only one outside the new bounds moves inward.
    const x = Math.max(0, sound.x! < width ? sound.x! : width - 1);
    const y = Math.max(0, sound.y! < height ? sound.y! : height - 1);
    if (sound.placement === "point") {
      return x === sound.x && y === sound.y ? sound : { ...sound, x, y };
    }
    const w = Math.min(sound.w!, width - x);
    const h = Math.min(sound.h!, height - y);
    return x === sound.x && y === sound.y && w === sound.w && h === sound.h
      ? sound
      : { ...sound, x, y, w, h };
  });
}

const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const number = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
const identifier = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,59}$/u.test(value);
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= max &&
  value === value.trim() &&
  !/[\u0000-\u001f\u007f]/u.test(value);
const mode = (value: unknown): value is SoundMode =>
  value === "loop" || value === "occasional" || value === "event";

/** Fail closed on an invalid game catalogue, and expose only its public fields. */
export function parseSoundRecordings(value: unknown): SoundRecording[] {
  if (!Array.isArray(value) || value.length > 256) return [];
  const ids = new Set<string>();
  const recordings: SoundRecording[] = [];
  for (const item of value) {
    const one = object(item);
    if (
      !one ||
      !identifier(one.id) ||
      ids.has(one.id) ||
      !text(one.label, 120) ||
      !text(one.description, 1000) ||
      !text(one.credits, 2000) ||
      typeof one.url !== "string" ||
      one.url.length > 240 ||
      !/^\/chat\/audio\/[a-z0-9][a-z0-9._-]*\.(?:mp3|ogg|wav)$/u.test(one.url) ||
      (one.channel !== "music" && one.channel !== "ambience") ||
      !number(one.volume, 0, 1) ||
      !Array.isArray(one.modes) ||
      one.modes.length === 0 ||
      one.modes.length > 3 ||
      !one.modes.every(mode) ||
      new Set(one.modes).size !== one.modes.length ||
      (one.loopStart !== undefined && !number(one.loopStart, 0, 180)) ||
      (one.loopEnd !== undefined &&
        (!number(one.loopEnd, 0, 180) || one.loopEnd <= (one.loopStart ?? 0)))
    )
      return [];
    ids.add(one.id);
    recordings.push({
      id: one.id,
      label: one.label,
      description: one.description,
      url: one.url,
      channel: one.channel,
      volume: one.volume,
      modes: [...one.modes],
      ...(one.loopStart === undefined ? {} : { loopStart: one.loopStart as number }),
      ...(one.loopEnd === undefined ? {} : { loopEnd: one.loopEnd as number }),
      credits: one.credits,
    });
  }
  return recordings;
}

/** Read browser-authored assignments without trusting URLs, gains or event occurrences. */
export function parsePlanSounds(
  value: unknown,
  width: number,
  height: number,
): PlanSound[] | null {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > MAX_PLAN_SOUNDS ||
    !number(width, 1, 1e6) ||
    !number(height, 1, 1e6)
  )
    return null;
  const ids = new Set<string>();
  const sounds: PlanSound[] = [];
  for (const item of value) {
    const one = object(item);
    if (
      !one ||
      !identifier(one.id) ||
      ids.has(one.id) ||
      !identifier(one.recordingId) ||
      typeof one.enabled !== "boolean" ||
      !mode(one.mode) ||
      !number(one.trim, 0, 2) ||
      (one.placement !== "room" && one.placement !== "point" && one.placement !== "area")
    )
      return null;
    const sound: PlanSound = {
      id: one.id,
      recordingId: one.recordingId,
      enabled: one.enabled,
      mode: one.mode,
      trim: one.trim,
      placement: one.placement,
    };
    if (one.placement !== "room") {
      if (
        !number(one.x, 0, width) ||
        one.x >= width ||
        !number(one.y, 0, height) ||
        one.y >= height ||
        !number(one.nearRadius, 0, 128) ||
        !number(one.farRadius, 0, 128) ||
        one.farRadius <= one.nearRadius
      )
        return null;
      Object.assign(sound, {
        x: one.x,
        y: one.y,
        nearRadius: one.nearRadius,
        farRadius: one.farRadius,
      });
      if (one.placement === "area") {
        if (
          !number(one.w, Number.MIN_VALUE, width - one.x) ||
          !number(one.h, Number.MIN_VALUE, height - one.y)
        )
          return null;
        Object.assign(sound, { w: one.w, h: one.h });
      }
    }
    if (one.mode === "occasional") {
      const interval = object(one.interval);
      if (
        !interval ||
        !number(interval.min, 8, 600) ||
        !number(interval.max, 8, 600) ||
        interval.max <= interval.min
      )
        return null;
      sound.interval = { min: interval.min, max: interval.max };
    }
    if (one.mode === "event") {
      if (!identifier(one.event)) return null;
      sound.event = one.event;
    }
    ids.add(sound.id);
    sounds.push(sound);
  }
  return sounds;
}
