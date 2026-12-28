/**
 * The graduated speech-radius ladder (owner decision Q6, 2026-07-11): in-character speech
 * travels a real distance from the speaker, not the game's binary conversation-bubble.
 * Multipliers are on a per-map BASE say radius (px) so a single map-scale knob
 * tunes the whole ladder; `hears()` is the per-listener gate the co-website panel
 * runs against every inbound message (mirroring npc-driver-script's distance check).
 */

import type { Reach } from "./rp-grammar.ts";

/**
 * Reach → multiplier on the base say radius. whisper is intimate, yell carries
 * ~4× (mid of the researched 3–5× band), scene reaches the whole instance, self
 * reaches no other listener (the author sees their own think locally).
 */
export const REACH_MULTIPLIER: Record<Reach, number> = {
  self: 0,
  whisper: 0.5,
  say: 1,
  yell: 4,
  scene: Infinity,
};

/**
 * A sane default base say radius in px. Tiles are 32px; ~8 tiles of
 * carrying voice is a reasonable "across a small room". Per-map overrides pass
 * their own base into hears()/reachRadiusPx().
 */
export const DEFAULT_BASE_SAY_RADIUS_PX = 256;

export function reachRadiusPx(reach: Reach, baseSayRadiusPx: number): number {
  return REACH_MULTIPLIER[reach] * baseSayRadiusPx;
}

/**
 * Does a listener at `distancePx` from the speaker receive a message of this
 * reach? `scene` always hears; `self` never hears (author-only, echoed locally);
 * otherwise it is a straight distance test. `distancePx` is expected to be a
 * non-negative Euclidean distance (see distance()).
 */
export function hears(distancePx: number, reach: Reach, baseSayRadiusPx: number): boolean {
  if (reach === "scene") return true;
  if (reach === "self") return false;
  if (!Number.isFinite(distancePx) || distancePx < 0) return false;
  return distancePx <= reachRadiusPx(reach, baseSayRadiusPx);
}

export function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
