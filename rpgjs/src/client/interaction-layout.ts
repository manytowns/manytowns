/** The two touch layouts, and the space they leave for the map and the stick. */
export type TouchLayout = "bottom" | "thumb";
export type InteractionPreference = TouchLayout | "world";

export const touchLayoutOf = (value: unknown): TouchLayout | undefined =>
  value === "bottom" || value === "thumb" ? value : undefined;

export const interactionPreferenceOf = (value: unknown): InteractionPreference =>
  touchLayoutOf(value) ?? "world";

export const resolvedInteractionLayout = (world: unknown, preference: unknown): TouchLayout =>
  touchLayoutOf(preference) ?? touchLayoutOf(world) ?? "bottom";

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface InteractionMeasurements {
  stage: { x: number; y: number; width: number; height: number };
  safe: Insets;
  touch: boolean;
  layout: TouchLayout;
}

export interface MobileControls {
  margin: [number, number, number, number];
  /** Client coordinates, also used to keep a stick tap from walking to the ground. */
  center: { x: number; y: number };
  radius: number;
  touch: boolean;
}

const positive = (value: number) => (Number.isFinite(value) ? Math.max(0, value) : 0);

/** A short, wide stage has space beside the stick instead of above it. */
export const bottomBesideStick = (
  stage: { width: number; height: number },
  touch: boolean,
  layout: TouchLayout,
) => touch && layout === "bottom" && stage.width >= 500 && stage.height <= 500;

/** The stick keeps its usual size. A bottom row has space even before an action appears. */
export function controlGeometry({
  stage,
  safe,
  touch,
  layout,
}: InteractionMeasurements): MobileControls {
  const bottom = touch ? positive(safe.bottom) : 0;
  const right = touch ? positive(safe.right) : 0;
  const row = touch && layout === "bottom" && !bottomBesideStick(stage, touch, layout) ? 48 : 0;
  return {
    margin: [30, 54 + right, 30 + bottom + row, 30],
    center: {
      x: stage.x + stage.width - 126 - right,
      y: stage.y + stage.height - 103 - bottom - row,
    },
    radius: 62,
    touch,
  };
}

/** A press that began on one offer must never activate a replacement. */
export function offerPress<One>() {
  let pressed: One | undefined;
  let hasPointer = false;
  return {
    start(offer: One | undefined) {
      pressed = offer;
      hasPointer = true;
    },
    cancel() {
      pressed = undefined;
      hasPointer = true;
    },
    take(current: One | undefined, fromPointer: boolean): One | undefined {
      const answer = !fromPointer || (hasPointer && pressed === current) ? current : undefined;
      pressed = undefined;
      hasPointer = false;
      return answer;
    },
  };
}
