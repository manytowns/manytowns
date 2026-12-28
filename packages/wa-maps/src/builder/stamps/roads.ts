import { resolveCornerTerrain, resolveEdgePaths, WangLookup } from "../../autotile.ts";
import type { WangSetDef } from "../../pack.ts";
import { RoomBuilderCore, type Ctor } from "../core.ts";
import type {
  GridCell,
  RoadMaterial,
  RoadKit,
  RoadNetworkOptions,
  TileLayerHandle,
} from "../kits.ts";

const cellKey = ({ x, y }: GridCell) => `${x},${y}`;

const edgeWang = (mask: number, color: number): number[] => [
  mask & 1 ? color : 0,
  0,
  mask & 2 ? color : 0,
  0,
  mask & 4 ? color : 0,
  0,
  mask & 8 ? color : 0,
  0,
];

function sortedUnique(cells: readonly GridCell[]): GridCell[] {
  const byKey = new Map<string, GridCell>();
  for (const cell of cells) byKey.set(cellKey(cell), cell);
  return [...byKey.values()].sort((a, b) => a.y - b.y || a.x - b.x);
}

/** Expand each centerline cell to an axis-aligned road body of exact width. */
export function roadSurfaceCells(
  centerline: readonly GridCell[],
  width: number,
): GridCell[] {
  if (!Number.isInteger(width) || width < 1)
    throw new Error(`road width must be a positive integer (got ${width})`);
  const before = Math.floor((width - 1) / 2);
  const after = width - before - 1;
  const cells: GridCell[] = [];
  for (const center of centerline)
    for (let dy = -before; dy <= after; dy++)
      for (let dx = -before; dx <= after; dx++)
        cells.push({ x: center.x + dx, y: center.y + dy });
  return sortedUnique(cells);
}

/** Ring outside an existing cell mass, using square/Chebyshev dilation. */
export function outsideBandCells(
  inner: readonly GridCell[],
  width: number,
): GridCell[] {
  if (!Number.isInteger(width) || width < 0)
    throw new Error(`band width must be a non-negative integer (got ${width})`);
  if (width === 0) return [];
  const occupied = new Set(inner.map(cellKey));
  const outer: GridCell[] = [];
  for (const cell of inner)
    for (let dy = -width; dy <= width; dy++)
      for (let dx = -width; dx <= width; dx++) {
        const candidate = { x: cell.x + dx, y: cell.y + dy };
        if (!occupied.has(cellKey(candidate))) outer.push(candidate);
      }
  return sortedUnique(outer);
}

/**
 * Resolve a readable dashed divider from the complete endpoint grammar in an
 * edge-WANG set. Straight runs alternate joined half-strokes; corners and
 * junction cells stay clear, matching the usual break in markings there.
 */
function resolveDashedMarkings(
  centers: readonly GridCell[],
  set: WangSetDef,
  width: number,
  height: number,
  color: number,
): number[] {
  const lookup = new WangLookup(set);
  const keys = new Set(centers.map(cellKey));
  const orientation = ({ x, y }: GridCell): "horizontal" | "vertical" | undefined => {
    if (!keys.has(`${x},${y}`)) return undefined;
    const horizontal = keys.has(`${x - 1},${y}`) || keys.has(`${x + 1},${y}`);
    const vertical = keys.has(`${x},${y - 1}`) || keys.has(`${x},${y + 1}`);
    if (horizontal === vertical) return undefined;
    return horizontal ? "horizontal" : "vertical";
  };
  const localIds = new Array<number>(width * height).fill(-1);

  for (const cell of centers) {
    const axis = orientation(cell);
    if (!axis) continue;
    let offset = 0;
    if (axis === "horizontal") {
      let x = cell.x;
      while (orientation({ x: x - 1, y: cell.y }) === axis) x--;
      offset = cell.x - x;
    } else {
      let y = cell.y;
      while (orientation({ x: cell.x, y: y - 1 }) === axis) y--;
      offset = cell.y - y;
    }
    // E/W and S/N pairs meet at alternating cell boundaries, leaving an
    // equally sized gap between each dash without introducing new source art.
    const mask = axis === "horizontal" ? (offset % 2 === 0 ? 2 : 8) : offset % 2 === 0 ? 4 : 1;
    localIds[cell.y * width + cell.x] = lookup.resolve(edgeWang(mask, color), cell.x, cell.y);
  }
  return localIds;
}

/** Topology-aware road and paved-area painters. */
export function withRoads<TBase extends Ctor<RoomBuilderCore>>(Base: TBase) {
  return class extends Base {
    private roadMaterial(material: RoadMaterial): {
      firstgid: number;
      set: WangSetDef;
    } {
      const entry = this.packs.find((p) => p.pack.name === material.pack);
      if (!entry) throw new Error(`Pack "${material.pack}" is not registered`);
      const set = entry.pack.wangSets.find((candidate) => candidate.name === material.wangSet);
      if (!set)
        throw new Error(`Wang set "${material.wangSet}" not in pack "${material.pack}"`);
      if (material.color < 1 || material.color > set.colors.length)
        throw new Error(
          `Wang color ${material.color} out of range for "${material.wangSet}" ` +
            `(1..${set.colors.length})`,
        );
      return { firstgid: entry.firstgid, set };
    }

    private assertRoadCells(cells: readonly GridCell[], label: string): void {
      for (const cell of cells) {
        if (!Number.isInteger(cell.x) || !Number.isInteger(cell.y))
          throw new Error(`${label} coordinates must be integers (got ${cell.x},${cell.y})`);
        if (cell.x < 0 || cell.x >= this.width || cell.y < 0 || cell.y >= this.height)
          throw new Error(
            `${label} cell (${cell.x},${cell.y}) outside ${this.width}x${this.height}`,
          );
      }
    }

    private paintFillMaterial(
      handle: TileLayerHandle,
      material: RoadMaterial,
      cells: readonly GridCell[],
    ): void {
      const { firstgid, set } = this.roadMaterial(material);
      if (set.type !== "corner")
        throw new Error(`Road surface set "${set.name}" must be a corner set`);
      const lookup = new WangLookup(set);
      const full = [0, material.color, 0, material.color, 0, material.color, 0, material.color];
      for (const cell of cells)
        handle.set(cell.x, cell.y, firstgid + lookup.resolve(full, cell.x, cell.y));
    }

    private paintCornerCells(
      handle: TileLayerHandle,
      material: RoadMaterial,
      cells: readonly GridCell[],
    ): void {
      const { firstgid, set } = this.roadMaterial(material);
      if (set.type !== "corner")
        throw new Error(`Paved-area set "${set.name}" must be a corner set`);
      const grid = Array.from({ length: this.height + 1 }, () =>
        new Array<number>(this.width + 1).fill(0),
      );
      for (const { x, y } of cells) {
        grid[y]![x] = material.color;
        grid[y]![x + 1] = material.color;
        grid[y + 1]![x] = material.color;
        grid[y + 1]![x + 1] = material.color;
      }
      const localIds = resolveCornerTerrain(grid, set, this.width, this.height);
      for (let i = 0; i < localIds.length; i++) {
        const localId = localIds[i]!;
        if (localId !== -1) handle.layer.data[i] = firstgid + localId;
      }
    }

    /** Paint a walkable corner-WANG paved mass on the canonical sidewalk band. */
    paintPavedArea(material: RoadMaterial, cells: readonly GridCell[]): void {
      const unique = sortedUnique(cells);
      if (unique.length === 0) throw new Error("paintPavedArea needs at least one cell");
      this.assertRoadCells(unique, "paved-area");
      this.paintCornerCells(this.layer("sidewalks"), material, unique);
    }

    /**
     * Expand an orthogonal centerline into a walkable asphalt body, optional
     * sidewalk band, and connectivity-resolved center markings. Branches and
     * crossings are represented once in `centerline`; no manual junction tile
     * selection is needed.
     */
    paintRoadNetwork(
      kit: RoadKit,
      centerline: readonly GridCell[],
      options: RoadNetworkOptions = {},
    ): void {
      const centers = sortedUnique(centerline);
      if (centers.length === 0) throw new Error("paintRoadNetwork needs at least one centerline cell");
      this.assertRoadCells(centers, "road centerline");

      const width = options.width ?? 5;
      const surface = roadSurfaceCells(centers, width);
      this.assertRoadCells(surface, "road surface");
      const surfaceSet = this.roadMaterial(kit.surface).set;
      if (surfaceSet.type !== "corner")
        throw new Error(`Road surface set "${surfaceSet.name}" must be a corner set`);

      const sidewalkWidth = options.sidewalkWidth ?? (kit.sidewalk ? 1 : 0);
      if (!Number.isInteger(sidewalkWidth) || sidewalkWidth < 0)
        throw new Error(
          `sidewalk width must be a non-negative integer (got ${sidewalkWidth})`,
        );
      let sidewalk: GridCell[] = [];
      if (sidewalkWidth > 0) {
        if (!kit.sidewalk)
          throw new Error("road requests sidewalks but the kit has no sidewalk material");
        const sidewalkSet = this.roadMaterial(kit.sidewalk).set;
        if (sidewalkSet.type !== "corner")
          throw new Error(`Road sidewalk set "${sidewalkSet.name}" must be a corner set`);
        sidewalk = outsideBandCells(surface, sidewalkWidth);
        this.assertRoadCells(sidewalk, "road sidewalk");
      }

      const markings = options.markings ?? kit.markings !== undefined;
      let resolvedMarkings: { firstgid: number; localIds: number[] } | undefined;
      if (markings) {
        if (!kit.markings)
          throw new Error("road requests markings but the kit has no marking material");
        if (width % 2 === 0)
          throw new Error(
            `marked roads need an odd width so the centerline is centered (got ${width})`,
          );
        if (width < 5)
          throw new Error(
            `marked roads need width 5 or greater so each lane is at least two tiles (got ${width})`,
          );
        const centerKeys = new Set(centers.map(cellKey));
        for (const cell of centers) {
          const connected =
            centerKeys.has(`${cell.x},${cell.y - 1}`) ||
            centerKeys.has(`${cell.x + 1},${cell.y}`) ||
            centerKeys.has(`${cell.x},${cell.y + 1}`) ||
            centerKeys.has(`${cell.x - 1},${cell.y}`);
          if (!connected)
            throw new Error(
              `road marking centerline has an isolated cell at (${cell.x},${cell.y}); ` +
                "connect it orthogonally or disable markings",
            );
        }
        const { firstgid, set } = this.roadMaterial(kit.markings);
        if (set.type !== "edge")
          throw new Error(`Road marking set "${set.name}" must be an edge set`);
        const presence = Array.from({ length: this.height }, () =>
          new Array<boolean>(this.width).fill(false),
        );
        for (const { x, y } of centers) presence[y]![x] = true;
        const markingStyle = options.markingStyle ?? "dashed";
        resolvedMarkings = {
          firstgid,
          localIds:
            markingStyle === "dashed"
              ? resolveDashedMarkings(
                  centers,
                  set,
                  this.width,
                  this.height,
                  kit.markings.color,
                )
              : resolveEdgePaths(
                  presence,
                  set,
                  this.width,
                  this.height,
                  kit.markings.color,
                ),
        };
      }

      this.paintFillMaterial(this.layer("paths"), kit.surface, surface);
      if (kit.sidewalk && sidewalk.length > 0)
        this.paintCornerCells(this.layer("sidewalks"), kit.sidewalk, sidewalk);
      if (!resolvedMarkings) return;
      const layer = this.layer("decals");
      for (let i = 0; i < resolvedMarkings.localIds.length; i++) {
        const localId = resolvedMarkings.localIds[i]!;
        if (localId !== -1) layer.layer.data[i] = resolvedMarkings.firstgid + localId;
      }
    }
  };
}
