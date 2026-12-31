import {
  controlGeometry,
  interactionPreferenceOf,
  resolvedInteractionLayout,
  touchLayoutOf,
  type InteractionMeasurements,
  type InteractionPreference,
  type MobileControls,
  type TouchLayout,
} from "./interaction-layout.ts";

export const INTERACTION_PREFERENCE_KEY = "manytownsInteractionLayout";

let preference: InteractionPreference = "world";
try {
  preference = interactionPreferenceOf(localStorage.getItem(INTERACTION_PREFERENCE_KEY));
} catch {
  // The choice still works for this visit when the browser cannot keep it.
}
let world: TouchLayout = "bottom";
const layouts = new Set<() => void>();
const controls = new Set<() => void>();
let measured: MobileControls = controlGeometry({
  stage: { x: 0, y: 0, width: 0, height: 0 },
  safe: { top: 0, right: 0, bottom: 0, left: 0 },
  touch: false,
  layout: "bottom",
});

export const interactionPreference = () => preference;
export const worldInteractionLayout = () => world;
export const interactionLayout = () => resolvedInteractionLayout(world, preference);

export function setWorldInteractionLayout(value: unknown): void {
  const next = touchLayoutOf(value) ?? "bottom";
  if (next === world) return;
  world = next;
  for (const changed of layouts) changed();
}

export function setInteractionPreference(value: unknown): void {
  const next = interactionPreferenceOf(value);
  if (next === preference) return;
  preference = next;
  try {
    if (next === "world") localStorage.removeItem(INTERACTION_PREFERENCE_KEY);
    else localStorage.setItem(INTERACTION_PREFERENCE_KEY, next);
  } catch {
    // Storage can be blocked; the current choice still applies immediately.
  }
  for (const changed of layouts) changed();
}

export function onInteractionLayoutChange(changed: () => void): () => void {
  layouts.add(changed);
  return () => void layouts.delete(changed);
}

/** The screen supplies its size and safe areas; the canvas uses the same answer. */
export function measureMobileControls(measurements: InteractionMeasurements): void {
  const next = controlGeometry(measurements);
  if (JSON.stringify(next) === JSON.stringify(measured)) return;
  measured = next;
  for (const changed of controls) changed();
}

export const mobileControls = (): MobileControls => measured;

export function onMobileControlsChange(changed: () => void): () => void {
  controls.add(changed);
  return () => void controls.delete(changed);
}
