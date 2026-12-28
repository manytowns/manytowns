export interface SpatialPoint {
  x: number;
  y: number;
}

export interface SpatialMix {
  gain: number;
  pan: number;
}

export interface SpatialMixConfig {
  baseVolume: number;
  /** Full volume up to here, in pixels. */
  nearRadius: number;
  /** Nothing from here on. */
  farRadius: number;
  cameraRotation?: number;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** How far through its range a sound is: 0 up close, 1 where it ends. Even steps of loudness. */
function reach(distance: number, nearRadius: number, farRadius: number): number {
  const near = Math.max(1, nearRadius);
  const far = Math.max(near + 1, farRadius);
  return clamp(Math.log(Math.max(near, distance) / near) / Math.log(far / near), 0, 1);
}

export function computeFalloff(distance: number, nearRadius: number, farRadius: number): number {
  return 1 - reach(distance, nearRadius, farRadius);
}

/** Never all in one ear: in a real room the other ear hears it too. */
const MAX_PAN = 0.75;
/** Somebody closer than this moves to one side only slowly. */
const PAN_SOFTNESS = 96;

export function computePan(
  listener: SpatialPoint,
  source: SpatialPoint,
  cameraRotation = 0,
): number {
  const dx = source.x - listener.x;
  const dy = source.y - listener.y;
  const rotation = Number.isFinite(cameraRotation) ? cameraRotation : 0;
  const screenX = dx * Math.cos(rotation) + dy * Math.sin(rotation);
  return (MAX_PAN * screenX) / Math.hypot(dx, dy, PAN_SOFTNESS);
}

/** Above anything a voice has, so nothing is taken away. */
export const CLEAR_CUTOFF_HZ = 20_000;
/** What is left of a voice at the end of its range. */
const FAR_CUTOFF_HZ = 3_000;
/** A voice from round a corner. */
const CORNER_CUTOFF_HZ = 4_000;

export interface MuffledMix extends SpatialMix {
  /** Where the low-pass filter starts to take sound away. */
  cutoff: number;
}

export interface Muffler {
  readonly gain: number;
  readonly cutoff: number;
}

/**
 * What a shut wooden door does to a voice. It takes 12 dB off everything and more the
 * higher the sound: about 15 dB at 500 Hz, 24 dB at 1 kHz and 36 dB at 2 kHz, close to
 * a real door. A voice stays a murmur next to the door and is gone a few steps away.
 */
export const WOODEN_DOOR: Muffler = { gain: 0.25, cutoff: 500 };
export const METAL_DOOR: Muffler = { gain: 0.18, cutoff: 350 };
/** A wall keeps back what two doors do. */
const WALL: readonly Muffler[] = [WOODEN_DOOR, WOODEN_DOOR];

/** The same door for somebody with an ear to it: half as much is held back. */
export const listenedAt = ({ gain, cutoff }: Muffler): Muffler => ({
  gain: Math.sqrt(gain),
  cutoff: cutoff * 2.5,
});

/** The same sound with these in between. */
export function muffle(mix: MuffledMix, between: readonly Muffler[]): MuffledMix {
  if (between.length === 0) return mix;
  const dullest = Math.min(...between.map(({ cutoff }) => cutoff));
  return {
    pan: mix.pan,
    gain: between.reduce((gain, one) => gain * one.gain, mix.gain),
    cutoff: Math.min(mix.cutoff, dullest / Math.SQRT2 ** (between.length - 1)),
  };
}

export const SILENCE: MuffledMix = { gain: 0, pan: 0, cutoff: CLEAR_CUTOFF_HZ };

/** Straight through the air, over this distance and from the direction of `from`. */
function throughAir(
  listener: SpatialPoint,
  from: SpatialPoint,
  distance: number,
  { baseVolume, nearRadius, farRadius, cameraRotation }: SpatialMixConfig,
): MuffledMix {
  const far = reach(distance, nearRadius, farRadius);
  return {
    gain: clamp(baseVolume * (1 - far), 0, 1),
    pan: computePan(listener, from, cameraRotation),
    cutoff: CLEAR_CUTOFF_HZ * (FAR_CUTOFF_HZ / CLEAR_CUTOFF_HZ) ** far,
  };
}

/** The way a sound takes past walls and through doors (sound-paths.ts), in pixels. */
export interface SoundWay {
  /** Nothing in between. */
  readonly direct: boolean;
  readonly distance: number;
  /** The last corner or doorway on its way: where the listener hears it come from. */
  readonly from: SpatialPoint;
  readonly doors: readonly Muffler[];
}

/** What the listener hears of a sound. Without a way it has only the wall to go through. */
export function hear(
  listener: SpatialPoint,
  source: SpatialPoint,
  way: SoundWay | undefined,
  config: SpatialMixConfig,
): MuffledMix {
  const straight = Math.hypot(source.x - listener.x, source.y - listener.y);
  const clear = throughAir(listener, source, straight, config);
  if (way?.direct) return clear;
  const throughWall = muffle(clear, WALL);
  if (!way) return throughWall;
  const round = throughAir(listener, way.from, way.distance, config);
  const roundCorner = { ...round, cutoff: Math.min(round.cutoff, CORNER_CUTOFF_HZ) };
  const byWay = muffle(roundCorner, way.doors);
  return byWay.gain >= throughWall.gain ? byWay : throughWall;
}

/** How loud somebody speaks, which they pick themselves and everybody else is told. */
export const VOICE_VARIABLE = "manytownsVoice";
export type VoiceLevel = "whisper" | "normal" | "shout";
const VOICE_RANGE: Record<VoiceLevel, number> = { whisper: 0.25, normal: 1, shout: 2 };

export const readVoiceLevel = (value: unknown): VoiceLevel =>
  value === "whisper" || value === "shout" ? value : "normal";

/** The distances a voice carries: a whisper to whoever stands beside, a shout twice as far. */
export function voiceRange(
  level: VoiceLevel,
  normal: { readonly nearRadius: number; readonly farRadius: number },
): { nearRadius: number; farRadius: number } {
  const range = VOICE_RANGE[level];
  return { nearRadius: normal.nearRadius * range, farRadius: normal.farRadius * range };
}

/** How far away somebody who shouts can still be heard. */
export const hearingRange = (farRadius: number): number => farRadius * VOICE_RANGE.shout;

export interface SpatialArea extends SpatialPoint {
  width: number;
  height: number;
}

/** The area a room script asked for, or undefined for anything that is not one. */
export function readSpatialArea(value: unknown): SpatialArea | undefined {
  if (typeof value !== "string" || value === "") return undefined;
  try {
    const { x, y, width, height } = JSON.parse(value) as SpatialArea;
    return [x, y, width, height].every(Number.isFinite) ? { x, y, width, height } : undefined;
  } catch {
    return undefined;
  }
}

/** Whether two people stand in the same area, whatever the distance between them. */
export function shareArea(area: SpatialArea, ...people: readonly SpatialPoint[]): boolean {
  return people.every(
    ({ x, y }) => x >= area.x && y >= area.y && x < area.x + area.width && y < area.y + area.height,
  );
}
