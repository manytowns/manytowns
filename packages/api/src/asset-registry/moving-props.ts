/**
 * The props of a game's own that move, for the browser: `flicker` of its GamePieces. The same list
 * moves them where they are painted into a map (wa-maps, src/light/flicker.ts). The town knows the
 * engine's own by itself (rpgjs/src/shared/prop-flicker.ts), and reads this answer there.
 */
import { NO_PIECES, type GamePieces } from "@manytowns/wa-maps/src/game-pieces.ts";
import type { WorldPropManifest, WorldPropManifestItem } from "./prop-manifest.ts";

export interface MovingProp {
  /** Drawings of one thing, in playing order. */
  prefabIds: string[];
  /** Milliseconds per drawing. */
  duration: number;
}

const shapeOf = ({ sourceAtlas, geometry }: WorldPropManifestItem) =>
  JSON.stringify([sourceAtlas.packName, geometry.width, geometry.height]);

export function movingProps(
  manifest: WorldPropManifest,
  { flicker }: Pick<GamePieces, "flicker"> = NO_PIECES,
): MovingProp[] {
  if (flicker.length === 0) return [];
  const items = new Map(manifest.items.map((item) => [item.prefabName, item]));
  return flicker.flatMap(({ frames, duration }) => {
    const which = `"flicker" of ${frames.join(", ")}`;
    const drawings = frames.flatMap((name) => items.get(name) ?? []);
    // Some things are only ever painted into maps. Nobody can put those down.
    if (drawings.length === 0) return [];
    const missing = frames.filter((name) => !items.has(name));
    if (missing.length > 0) throw new Error(`${which}: there is no prop ${missing.join(", ")}.`);
    if (new Set(drawings.map(shapeOf)).size > 1) {
      throw new Error(`${which}: they differ in sheet or size.`);
    }
    if (!(duration > 0)) throw new Error(`${which}: "duration" is in milliseconds, above 0.`);
    return [{ prefabIds: drawings.map(({ manifestKey }) => manifestKey), duration }];
  });
}
