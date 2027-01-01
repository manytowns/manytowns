import type { SoundscapeArea } from "./soundscape.ts";

interface Point {
  x: number;
  y: number;
}

/** Find an audible floor point from the nearest edge toward the middle. Coordinates are feet. */
export function soundscapeAreaPoint(
  area: SoundscapeArea,
  listener: Point,
  isInWall: (point: Point) => boolean,
  tile: number,
): Point | null {
  const edge = {
    x: Math.max(area.x, Math.min(listener.x, area.x + Math.max(area.w - 1, 0))),
    y: Math.max(area.y, Math.min(listener.y, area.y + Math.max(area.h - 1, 0))),
  };
  const middle = { x: area.x + area.w / 2, y: area.y + area.h / 2 };
  const steps = Math.max(1, Math.ceil(Math.hypot(middle.x - edge.x, middle.y - edge.y) / tile));
  for (let step = 0; step <= steps; step++) {
    const point = {
      x: edge.x + ((middle.x - edge.x) * step) / steps,
      y: edge.y + ((middle.y - edge.y) * step) / steps,
    };
    if (!isInWall(point)) return point;
  }
  return null;
}
