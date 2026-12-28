/**
 * A stage: an area named "stage" that whoever stands on it speaks from, heard all over
 * an area named "stage-crowd". Both are drawn in the map file or in the map editor.
 *
 * The rules only; client/stage.ts turns voices up with them and world/stage.ts makes a floor
 * of the platform. Names and rules must agree with packages/wa-maps/src/stage.ts and
 * packages/api/src/chat/rp-stage.ts (packages/wa-maps/test/stage.test.ts).
 */

export const STAGE_AREA = "stage";
export const STAGE_CROWD_AREA = "stage-crowd";
/** Shared variable only staff may write: who may speak. */
export const STAGE_RULES_VARIABLE = "stageRules";
/** Shared variable the room script keeps: who is standing up there, by player uuid. */
export const STAGE_LIVE_VARIABLE = "stageLive";
/** A limit nobody lifted goes by itself. */
export const STAGE_LIMIT_MS = 3 * 60 * 60_000;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether staff let this player be heard from the stage. */
export function maySpeak(rules: unknown, uuid: string, now: number): boolean {
  if (!isRecord(rules) || typeof rules.at !== "number" || !Array.isArray(rules.called)) return true;
  if (now - rules.at >= STAGE_LIMIT_MS) return true;
  return rules.called.some((called) => isRecord(called) && called.uuid === uuid);
}

export function isSpeaking(live: unknown, rules: unknown, uuid: string, now: number): boolean {
  return isRecord(live) && Object.hasOwn(live, uuid) && maySpeak(rules, uuid, now);
}

/** How far a listener is from the crowd: nothing inside it. */
export function distanceToCrowd(listener: Point, crowd: Rect): number {
  return Math.hypot(
    Math.max(crowd.x - listener.x, 0, listener.x - crowd.x - crowd.width),
    Math.max(crowd.y - listener.y, 0, listener.y - crowd.y - crowd.height),
  );
}

/** The areas are drawn by hand, so allow them half a tile. */
const SLACK_PX = 16;

/**
 * A prop that lies under the whole stage is its floor: people walk over it and are drawn
 * on top. Anything smaller up there, such as a lectern, stays a thing in the way.
 */
export function isStageFloor(prop: Rect, stage: Rect | undefined): boolean {
  return (
    stage !== undefined &&
    prop.x <= stage.x + SLACK_PX &&
    prop.y <= stage.y + SLACK_PX &&
    prop.x + prop.width >= stage.x + stage.width - SLACK_PX &&
    prop.y + prop.height >= stage.y + stage.height - SLACK_PX
  );
}
