/**
 * Clash check for the overlay merge: hand-placed props that land on something
 * the build stamps. A merge keeps every staff prop where staff put it, and the
 * compiler does not know they are there, so a new compiled lamp can come down
 * on a placed sapling, or a placed tree can hide compiled dressing. This lists
 * those overlaps so the deploy log shows them. It never blocks and never
 * moves anything.
 *
 * In tools/ (outside the compiler-fingerprint closure).
 */

/** Layers that hold things standing on the ground (as src/light/bake.ts). */
const STANDING_LAYER = /^(structures|flora|props|deco|above-)/;
const TILE = 32;

export interface ClashTmj {
  width: number;
  height: number;
  layers: readonly ClashLayer[];
}

interface ClashLayer {
  type: string;
  name: string;
  data?: readonly number[];
  layers?: readonly ClashLayer[];
}

export interface ClashEntity {
  x: number;
  y: number;
  prefabRef?: { id?: string };
}

/** What the check needs to know about a placed prop: its size in tiles. */
export interface ClashPropInfo {
  width: number;
  height: number;
  /** Wall-mounted props (shop signs, wall lamps) belong on a facade. */
  wallMount: boolean;
}

export interface OverlayClash {
  entityId: string;
  prefab: string;
  /** The prop's top-left tile. */
  x: number;
  y: number;
  /** Tiles of the prop that hold compiled standing art, as "x,y". */
  cells: string[];
  /** The compiled layers found there (row suffixes dropped). */
  layers: string[];
}

function standingCells(tmj: ClashTmj): Map<number, Set<string>> {
  const out = new Map<number, Set<string>>();
  const walk = (layers: readonly ClashLayer[]) => {
    for (const layer of layers) {
      if (layer.layers) walk(layer.layers);
      if (layer.type !== "tilelayer" || !layer.data || !STANDING_LAYER.test(layer.name)) continue;
      const name = layer.name.split("@")[0]!;
      layer.data.forEach((gid, index) => {
        if (gid === 0) return;
        let names = out.get(index);
        if (!names) out.set(index, (names = new Set()));
        names.add(name);
      });
    }
  };
  walk(tmj.layers);
  return out;
}

/** Placed props whose tiles hold compiled standing art. Wall mounts are skipped. */
export function findOverlayClashes(
  tmj: ClashTmj,
  entities: Readonly<Record<string, ClashEntity>>,
  propInfo: (prefabId: string) => ClashPropInfo | undefined,
): OverlayClash[] {
  const standing = standingCells(tmj);
  const clashes: OverlayClash[] = [];
  for (const [entityId, entity] of Object.entries(entities)) {
    const prefab = entity.prefabRef?.id;
    if (!prefab) continue;
    const info = propInfo(prefab);
    if (!info || info.wallMount) continue;
    const x0 = Math.floor(entity.x / TILE);
    const y0 = Math.floor(entity.y / TILE);
    const x1 = Math.ceil((entity.x + info.width * TILE) / TILE);
    const y1 = Math.ceil((entity.y + info.height * TILE) / TILE);
    const cells: string[] = [];
    const layers = new Set<string>();
    for (let y = Math.max(0, y0); y < Math.min(tmj.height, y1); y++) {
      for (let x = Math.max(0, x0); x < Math.min(tmj.width, x1); x++) {
        const names = standing.get(y * tmj.width + x);
        if (!names) continue;
        cells.push(`${x},${y}`);
        for (const name of names) layers.add(name);
      }
    }
    if (cells.length > 0) {
      clashes.push({ entityId, prefab, x: x0, y: y0, cells, layers: [...layers].sort() });
    }
  }
  return clashes.sort(
    (a, b) => b.cells.length - a.cells.length || a.entityId.localeCompare(b.entityId),
  );
}

/** One line per clash, for the deploy log. */
export function formatOverlayClashes(
  registryPath: string,
  clashes: readonly OverlayClash[],
): string[] {
  return clashes.map(
    (clash) =>
      `WARN overlay clash in ${registryPath}: placed ${clash.prefab} at (${clash.x},${clash.y}) ` +
      `[${clash.entityId}] overlaps compiled ${clash.layers.join(", ")} on ` +
      `${clash.cells.length} tile(s): ${clash.cells.join(" ")}`,
  );
}
