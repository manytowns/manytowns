/**
 * The studio's half of the scenario contract: build a parser-ready scenario
 * document from the structured fields staff author in the manager.
 *
 * Deliberately SELF-CONTAINED (no imports), like npc-schedule.ts and
 * scenario-keys.ts: the api imports this file directly, and every import here
 * would drag the bot-execution closure into the api image. Drift against the
 * real parser is pinned by a conformance test in this package, where both
 * sides are importable: every document this builder emits must parse.
 *
 * The step vocabulary is a deliberate subset of what the runtime can execute.
 * Follow, party capture, and checkpoints have sharp semantics and no staff
 * demand yet; a scenario the studio cannot author is a scenario the studio
 * cannot mislead anyone about.
 */

export const STUDIO_MAX_STEPS = 100;
// 80, not the parser's 100 for name: the builder reuses the name as the
// actor, and actor's bound is the tighter one. The conformance test caught
// exactly this drift on its first run.
export const STUDIO_MAX_NAME_LENGTH = 80;
export const STUDIO_MAX_MESSAGE_LENGTH = 500;
export const STUDIO_MAX_WAIT_SECONDS = 3_600;
export const STUDIO_MAX_TILE = 500;
export const STUDIO_WAIT_FOR_SOMEONE_TIMEOUT_SECONDS = 300;
/**
 * How long a passer-by wait holds before the scenario walks on. Longer than
 * `wait-for-someone` on purpose: this step exists to make a line rare, and a
 * short ceiling would hand the timer back the cadence it was meant to take.
 */
export const STUDIO_PASSERBY_TIMEOUT_SECONDS = 900;
/** A zone spanning a whole room would greet on any movement at all. */
export const STUDIO_MAX_ZONE_SPAN = 64;

/** Speech reach presets, in pixels; the world ships 32px tiles. */
export const STUDIO_SAY_RADII = Object.freeze({
  near: 96,
  normal: 160,
  far: 320,
} as const);
export type StudioSayRadius = keyof typeof STUDIO_SAY_RADII;

export type StudioStepInput =
  | { type: "walk"; x: number; y: number }
  | { type: "say"; message: string; radius: StudioSayRadius }
  | { type: "wait"; seconds: number }
  | { type: "wait-for-someone"; radius: StudioSayRadius }
  | { type: "wait-for-passerby"; x: number; y: number; w: number; h: number }
  | { type: "look-after-lamps"; lighting: string; dousing: string };

export interface StudioScenarioInput {
  name: string;
  loop: boolean;
  steps: readonly StudioStepInput[];
}

export type StudioScenarioBuild =
  { ok: true; document: Record<string, unknown> } | { ok: false; error: string };

function isInt(value: number): boolean {
  return Number.isInteger(value);
}

/**
 * Build the exact document shape parseNpcScenario accepts. Field names and
 * bounds here mirror the parser deliberately; the conformance test holds the
 * mirror up.
 */
export function buildStudioScenarioDocument(input: StudioScenarioInput): StudioScenarioBuild {
  const name = input.name.trim();
  if (name.length === 0) return { ok: false, error: "The scenario needs a name." };
  if (name.length > STUDIO_MAX_NAME_LENGTH) {
    return { ok: false, error: `The name must be at most ${STUDIO_MAX_NAME_LENGTH} characters.` };
  }
  if (input.steps.length === 0) {
    return { ok: false, error: "A scenario needs at least one step." };
  }
  if (input.steps.length > STUDIO_MAX_STEPS) {
    return { ok: false, error: `A scenario can hold at most ${STUDIO_MAX_STEPS} steps.` };
  }

  const steps: Record<string, unknown>[] = [];
  for (const [index, step] of input.steps.entries()) {
    const label = `Step ${index + 1}`;
    switch (step.type) {
      case "walk": {
        if (!isInt(step.x) || !isInt(step.y) || step.x < 0 || step.y < 0) {
          return { ok: false, error: `${label}: tile coordinates must be non-negative integers.` };
        }
        if (step.x > STUDIO_MAX_TILE || step.y > STUDIO_MAX_TILE) {
          return {
            ok: false,
            error: `${label}: tiles beyond ${STUDIO_MAX_TILE} are out of any room.`,
          };
        }
        steps.push({
          type: "move",
          x: step.x,
          y: step.y,
          unit: "tile",
          timeoutMs: 30_000,
          maxAttempts: 3,
        });
        break;
      }
      case "say": {
        const message = step.message.trim();
        if (message.length === 0) return { ok: false, error: `${label}: the line is empty.` };
        if (message.length > STUDIO_MAX_MESSAGE_LENGTH) {
          return {
            ok: false,
            error: `${label}: lines must be at most ${STUDIO_MAX_MESSAGE_LENGTH} characters.`,
          };
        }
        if (!(step.radius in STUDIO_SAY_RADII)) {
          return { ok: false, error: `${label}: unknown speech reach.` };
        }
        steps.push({ type: "say", message, radiusPx: STUDIO_SAY_RADII[step.radius] });
        break;
      }
      case "wait": {
        if (!isInt(step.seconds) || step.seconds < 1 || step.seconds > STUDIO_MAX_WAIT_SECONDS) {
          return {
            ok: false,
            error: `${label}: waits run from 1 second to ${STUDIO_MAX_WAIT_SECONDS / 60} minutes.`,
          };
        }
        steps.push({ type: "wait", durationMs: step.seconds * 1_000 });
        break;
      }
      case "wait-for-someone": {
        if (!(step.radius in STUDIO_SAY_RADII)) {
          return { ok: false, error: `${label}: unknown radius.` };
        }
        steps.push({
          type: "wait-for-players",
          minimum: 1,
          radiusPx: STUDIO_SAY_RADII[step.radius],
          timeoutMs: STUDIO_WAIT_FOR_SOMEONE_TIMEOUT_SECONDS * 1_000,
          // The step is a pacing device, not a gate: when nobody comes, the
          // scenario moves on rather than dying at its post.
          onTimeout: "continue",
        });
        break;
      }
      case "wait-for-passerby": {
        if (!isInt(step.x) || !isInt(step.y) || step.x < 0 || step.y < 0) {
          return { ok: false, error: `${label}: zone corner must be non-negative integers.` };
        }
        if (step.x > STUDIO_MAX_TILE || step.y > STUDIO_MAX_TILE) {
          return {
            ok: false,
            error: `${label}: tiles beyond ${STUDIO_MAX_TILE} are out of any room.`,
          };
        }
        if (!isInt(step.w) || !isInt(step.h) || step.w < 1 || step.h < 1) {
          return { ok: false, error: `${label}: the zone must be at least one tile.` };
        }
        if (step.w > STUDIO_MAX_ZONE_SPAN || step.h > STUDIO_MAX_ZONE_SPAN) {
          return {
            ok: false,
            error: `${label}: a zone can span at most ${STUDIO_MAX_ZONE_SPAN} tiles per side.`,
          };
        }
        steps.push({
          type: "wait-for-zone-entry",
          zone: { x: step.x, y: step.y, w: step.w, h: step.h },
          timeoutMs: STUDIO_PASSERBY_TIMEOUT_SECONDS * 1_000,
          // Same reasoning as wait-for-someone: when nobody comes by, the
          // scenario walks its beat again rather than dying at its post.
          onTimeout: "continue",
        });
        break;
      }
      case "look-after-lamps": {
        if (index !== input.steps.length - 1) {
          return {
            ok: false,
            error: `${label}: looking after the lamps never ends, so it must be the last step.`,
          };
        }
        const lines = { sayLighting: step.lighting.trim(), sayDousing: step.dousing.trim() };
        for (const line of Object.values(lines)) {
          if (line.length > STUDIO_MAX_MESSAGE_LENGTH) {
            return {
              ok: false,
              error: `${label}: lines must be at most ${STUDIO_MAX_MESSAGE_LENGTH} characters.`,
            };
          }
        }
        steps.push({
          type: "tend-lamps",
          ...Object.fromEntries(Object.entries(lines).filter(([, line]) => line.length > 0)),
        });
        break;
      }
      default: {
        const never: never = step;
        return { ok: false, error: `Unknown step type ${JSON.stringify(never)}.` };
      }
    }
  }

  return {
    ok: true,
    document: {
      version: 1,
      name,
      actor: name,
      loop: input.loop,
      steps,
    },
  };
}
