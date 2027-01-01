/** Selection and gestures used by the map's staff controls. */
import { canDirectFigures } from "../shared/placed-figures.ts";
export interface SelectableFigure {
  id: string;
  isMine: boolean;
  steppedInBy: string | null;
}
export interface ScreenFigure extends SelectableFigure {
  x: number;
  y: number;
}
export const mayDirectFigure = (figure: SelectableFigure): boolean =>
  figure.isMine && figure.steppedInBy === null;

/** The same movement facts are readable without the decorative map labels. */
export function figureSummary(
  figures: readonly (SelectableFigure & {
    isWalking: boolean;
    why: string | null;
  })[],
): string {
  if (!figures.length) return "No figures picked.";
  const moving = figures.filter(({ isWalking }) => isWalking).length;
  const stopped = figures.filter(({ why }) => !!why);
  const parts: string[] = [];
  if (moving) parts.push(`${moving} walking.`);
  if (stopped.length) {
    const reasons = new Set(stopped.map(({ why }) => why));
    parts.push(
      reasons.size === 1
        ? `${stopped.length} stopped: ${stopped[0]!.why}`
        : `${stopped.length} stopped. Their reasons are in the list.`,
    );
  }
  if (figures.some((figure) => !mayDirectFigure(figure)))
    parts.push("Go back to the list to take over a figure before directing it.");
  return parts.join(" ") || "Ready.";
}

export function boxFigures(
  figures: readonly ScreenFigure[],
  from: { x: number; y: number },
  to: { x: number; y: number },
): string[] {
  const [left, right] = [Math.min(from.x, to.x), Math.max(from.x, to.x)];
  const [top, bottom] = [Math.min(from.y, to.y), Math.max(from.y, to.y)];
  return figures
    .filter(
      (figure) =>
        mayDirectFigure(figure) &&
        figure.x >= left &&
        figure.x <= right &&
        figure.y >= top &&
        figure.y <= bottom,
    )
    .map(({ id }) => id);
}

export function pickFigure(selected: readonly string[], id: string, add: boolean): string[] {
  if (!add) return [id];
  return selected.includes(id) ? selected.filter((one) => one !== id) : [...selected, id];
}

export interface FigureGesture {
  id: number;
  pointer: string;
  button: number;
  from: { x: number; y: number };
  last: { x: number; y: number };
  pan: boolean;
  far: boolean;
  add: boolean;
}

export function moveFigureGesture(gesture: FigureGesture, at: { x: number; y: number }): void {
  gesture.far ||= Math.hypot(at.x - gesture.from.x, at.y - gesture.from.y) > 8;
  gesture.last = at;
}

/** A drag ends in selection or panning. It can never become a walk order. */
export function finishFigureGesture(gesture: FigureGesture): "pan" | "box" | "tap" {
  return gesture.far ? (gesture.pan || gesture.pointer !== "mouse" ? "pan" : "box") : "tap";
}

export function trustedFigurePage(
  pagesUrl: string,
  frameUrl: string,
  tags: readonly string[],
): boolean {
  if (!canDirectFigures(tags)) return false;
  try {
    const page = new URL(frameUrl);
    return page.origin === new URL(pagesUrl).origin && page.pathname === "/chat/npc";
  } catch {
    return false;
  }
}
