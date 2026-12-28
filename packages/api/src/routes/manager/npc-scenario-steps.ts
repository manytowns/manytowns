import {
  STUDIO_SAY_RADII,
  type StudioSayRadius,
  type StudioStepInput,
} from "../../../../spatial-bot/src/scenario-studio.ts";

/**
 * The page's hidden field carries StudioStepInput[]; parse structurally and
 * hand anything shape-valid to the builder, which owns the real bounds. A
 * malformed field is hand-tampering, not a staff mistake worth a soft error.
 */
export function parseStepsJson(raw: string): StudioStepInput[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length > 1_000) return null;
  const steps: StudioStepInput[] = [];
  for (const value of parsed) {
    if (typeof value !== "object" || value === null) return null;
    const step = value as Record<string, unknown>;
    if (step.type === "walk" && typeof step.x === "number" && typeof step.y === "number") {
      steps.push({ type: "walk", x: step.x, y: step.y });
    } else if (
      step.type === "say" &&
      typeof step.message === "string" &&
      (step.radius === "near" || step.radius === "normal" || step.radius === "far")
    ) {
      steps.push({ type: "say", message: step.message, radius: step.radius });
    } else if (step.type === "wait" && typeof step.seconds === "number") {
      steps.push({ type: "wait", seconds: step.seconds });
    } else if (
      step.type === "wait-for-someone" &&
      (step.radius === "near" || step.radius === "normal" || step.radius === "far")
    ) {
      steps.push({ type: "wait-for-someone", radius: step.radius });
    } else if (
      step.type === "wait-for-passerby" &&
      typeof step.x === "number" &&
      typeof step.y === "number" &&
      typeof step.w === "number" &&
      typeof step.h === "number"
    ) {
      steps.push({ type: "wait-for-passerby", x: step.x, y: step.y, w: step.w, h: step.h });
    } else if (
      step.type === "look-after-lamps" &&
      typeof step.lighting === "string" &&
      typeof step.dousing === "string"
    ) {
      steps.push({ type: "look-after-lamps", lighting: step.lighting, dousing: step.dousing });
    } else {
      return null;
    }
  }
  return steps;
}

/** The zone shape the studio can round-trip; anything else fails closed. */
function isZone(value: unknown): value is { x: number; y: number; w: number; h: number } {
  if (typeof value !== "object" || value === null) return false;
  const zone = value as Record<string, unknown>;
  return (
    typeof zone.x === "number" &&
    typeof zone.y === "number" &&
    typeof zone.w === "number" &&
    typeof zone.h === "number"
  );
}

export type StudioStepsResult =
  | { ok: true; steps: StudioStepInput[] }
  /** The first step (from 1) the studio has no words for. */
  | { ok: false; position: number; type: unknown };

/**
 * The editor's working set from a stored document: the document is the parser's
 * shape, the editor speaks the studio's. Fails closed on anything the studio
 * cannot express, because a best guess would rewrite the step on the next save.
 */
export function studioStepsFromDocument(document: Record<string, unknown>): StudioStepsResult {
  const radiusByPx = new Map<unknown, StudioSayRadius>(
    Object.entries(STUDIO_SAY_RADII).map(([name, px]) => [px, name as StudioSayRadius]),
  );
  const steps: StudioStepInput[] = [];
  for (const value of Array.isArray(document.steps) ? document.steps : []) {
    const step = value as Record<string, unknown>;
    const radius = radiusByPx.get(step.radiusPx);
    if (step.type === "move") {
      steps.push({ type: "walk", x: step.x as number, y: step.y as number });
    } else if (step.type === "say" && radius) {
      steps.push({ type: "say", message: step.message as string, radius });
    } else if (step.type === "wait") {
      steps.push({ type: "wait", seconds: Math.round(Number(step.durationMs) / 1_000) });
    } else if (step.type === "wait-for-players" && radius) {
      steps.push({ type: "wait-for-someone", radius });
    } else if (step.type === "wait-for-zone-entry" && isZone(step.zone)) {
      // Spelled out rather than spread: jsonb reorders object keys, and the
      // editor's hidden field should read the same on every load.
      const { x, y, w, h } = step.zone;
      steps.push({ type: "wait-for-passerby", x, y, w, h });
    } else if (step.type === "tend-lamps") {
      steps.push({
        type: "look-after-lamps",
        lighting: (step.sayLighting as string | undefined) ?? "",
        dousing: (step.sayDousing as string | undefined) ?? "",
      });
    } else {
      return { ok: false, position: steps.length + 1, type: step.type };
    }
  }
  return { ok: true, steps };
}
