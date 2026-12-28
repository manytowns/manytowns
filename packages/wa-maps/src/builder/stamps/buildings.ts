import { cellHash, resolveCornerTerrain } from "../../autotile.ts";
import { RoomBuilderCore, type Ctor } from "../core.ts";
import type { Prefab, TileLayerHandle, WangBuildingKit } from "../kits.ts";
import type { WithPrefabs } from "./prefabs.ts";

/**
 * withBuildings: stampWangBuilding, the wang-plane building
 * grammar. Applied OUTSIDE withPrefabs in the chain because its door/window
 * overlay pass calls stampPrefab — hence the `& WithPrefabs` base constraint.
 */
export function withBuildings<TBase extends Ctor<RoomBuilderCore & WithPrefabs>>(Base: TBase) {
  return class extends Base {
    /**
     * Compose a building from ANNOTATED wang planes (the LPC
     * Revised model): the wall is a corner-wang FIELD whose boundary treatment
     * (top shadow under the eave, side/bottom trim) is baked into the set's
     * edge tiles, and the roof is a second corner-wang plane stacked above it —
     * so unlike stampBuilding there are no corner strips and no eave overlay;
     * the annotations carry the anatomy. Wall rows land on `structures` and
     * collide; roof rows land on `above-props` (walk-behind). Colors select the
     * material family (e.g. "Red Brick w/Shadow", "Gray Jagged" =
     * irregular masonry; "Gray Flat Roof"). Doors/windows are wall-mount overlays; the door clears
     * its threshold columns.
     *
     * Corner-grid geometry: a w-tile-wide plane colors the INTERIOR vertex box
     * (w-1 x rows-1) so every boundary tile resolves an edge against 0/none —
     * hence min w 3 and min rows 2 for a readable plane.
     */
    stampWangBuilding(
      kit: WangBuildingKit,
      x: number,
      yBase: number,
      w: number,
      options: {
        facadeRows?: number;
        roofRows?: number;
        wallColor: number;
        roofColor: number;
        door?: { prefab: Prefab; col: number };
        windows?: { prefab: Prefab; col: number; rowsUp?: number }[];
        overlays?: { prefab: Prefab; col: number; rowsUp?: number }[];
      },
    ): void {
      const facadeRows = options.facadeRows ?? 3;
      const roofRows = options.roofRows ?? 3;
      // roofRows 0 = roofless mode: the wall plane stands alone with its own
      // top-edge trim exposed — walled enclosures, pens, shells. (Probe note
      // 2026-07-06: the "Jagged" colors are an irregular-masonry STYLE, not
      // ruined crowns — true rubble ruins come from the desert-ruins kit.)
      if (w < 3 || facadeRows < 2 || (roofRows !== 0 && roofRows < 2)) {
        throw new Error(
          `stampWangBuilding: min size is w 3 / facadeRows 2 / roofRows 2 ` +
            `or 0 for a roofless ruin ` +
            `(got w ${w}, facadeRows ${facadeRows}, roofRows ${roofRows})`,
        );
      }
      const packEntry = (name: string) => this.packEntry(name);
      const entry = packEntry(kit.pack);
      const roofEntry = kit.roofPack ? packEntry(kit.roofPack) : entry;
      const findSet = (e: typeof entry, name: string) => {
        const set = e.pack.wangSets.find((s) => s.name === name);
        if (!set) throw new Error(`Wang set "${name}" not in pack "${e.pack.name}"`);
        return set;
      };
      const paintPlane = (
        e: typeof entry,
        setName: string,
        color: number,
        x0: number,
        y0: number,
        pw: number,
        ph: number,
        handle: TileLayerHandle,
      ) => {
        const set = findSet(e, setName);
        // local vertex grid: (ph+1) x (pw+1), interior box colored
        const grid = Array.from({ length: ph + 1 }, (_, vy) =>
          Array.from({ length: pw + 1 }, (_, vx) =>
            vx >= 1 && vx <= pw - 1 && vy >= 1 && vy <= ph - 1 ? color : 0,
          ),
        );
        // JOINT resolution for projected MIXED sets: a "(corners)" projection
        // conflates true border tiles with interior tiles (edge data is what
        // distinguishes them), which mis-picks roof edges/corners. When the
        // "(edges)" sibling exists, rebuild each tile's FULL mixed wangId by
        // merging the two projections per tileId, synthesize the cell's edge
        // slots from rect adjacency (edge = color iff the neighboring cell is
        // inside the plane), and exact-match the merged key.
        const sibling = setName.endsWith(" (corners)")
          ? e.pack.wangSets.find((w) => w.name === setName.replace(" (corners)", " (edges)"))
          : undefined;
        let ids: number[];
        if (sibling) {
          const full = new Map<string, number[]>();
          const byTile = new Map<number, number[]>();
          for (const t of set.tiles) byTile.set(t.tileId, [...t.wangId]);
          for (const t of sibling.tiles) {
            const merged = byTile.get(t.tileId) ?? [0, 0, 0, 0, 0, 0, 0, 0];
            for (let i = 0; i < 8; i += 2) merged[i] = t.wangId[i]!;
            byTile.set(t.tileId, merged);
          }
          for (const [tileId, wangId] of byTile) {
            const key = wangId.join(",");
            const list = full.get(key) ?? [];
            list.push(tileId);
            full.set(key, list);
          }
          const inPlane = (cx: number, cy: number) => cx >= 0 && cx < pw && cy >= 0 && cy < ph;
          ids = [];
          for (let cy = 0; cy < ph; cy++) {
            for (let cx = 0; cx < pw; cx++) {
              const tl = grid[cy]![cx]!;
              const tr = grid[cy]![cx + 1]!;
              const bl = grid[cy + 1]![cx]!;
              const br = grid[cy + 1]![cx + 1]!;
              const edge = (nx: number, ny: number) => (inPlane(nx, ny) ? color : 0);
              const key = [
                edge(cx, cy - 1),
                tr,
                edge(cx + 1, cy),
                br,
                edge(cx, cy + 1),
                bl,
                edge(cx - 1, cy),
                tl,
              ].join(",");
              const candidates = full.get(key);
              if (!candidates) {
                throw new Error(
                  `stampWangBuilding: merged mixed set "${set.name}" has no ` +
                    `tile for wangid [${key}] at plane cell (${cx},${cy})`,
                );
              }
              ids.push(candidates[cellHash(x0 + cx, y0 + cy) % candidates.length]!);
            }
          }
        } else {
          ids = resolveCornerTerrain(grid, set, pw, ph);
        }
        for (let yy = 0; yy < ph; yy++) {
          for (let xx = 0; xx < pw; xx++) {
            const id = ids[yy * pw + xx]!;
            if (id === -1) continue;
            this.stampInto(handle, x0 + xx, y0 + yy, e.firstgid + id, true);
          }
        }
      };
      const wallTop = yBase - facadeRows + 1;
      // Register the building's ART EXTENT before painting:
      // wall plane is the below band, roof plane the above band, both anchored
      // at yBase so row-sort places a souther building/course/prop in front.
      // This is what catches a vehicle or prop overlapping the facade.
      const bExtent: { x: number; y: number; band: "above" | "below" }[] = [];
      for (let ry = wallTop; ry <= yBase; ry++)
        for (let cx = x; cx < x + w; cx++) bExtent.push({ x: cx, y: ry, band: "below" });
      for (let ry = wallTop - roofRows; ry < wallTop; ry++)
        for (let cx = x; cx < x + w; cx++) bExtent.push({ x: cx, y: ry, band: "above" });
      const bFootprint: { x: number; y: number }[] = [];
      for (let ry = wallTop; ry <= yBase; ry++)
        for (let cx = x; cx < x + w; cx++) bFootprint.push({ x: cx, y: ry });
      this.placeExtent({
        label: `wang-building@(${x},${yBase})`,
        anchorRow: yBase,
        extent: bExtent,
        footprint: bFootprint,
      });
      if (roofRows > 0) {
        paintPlane(
          roofEntry,
          kit.roofWang,
          options.roofColor,
          x,
          wallTop - roofRows,
          w,
          roofRows,
          this.layer(`above-props@${yBase}`),
        );
      }
      paintPlane(
        entry,
        kit.wallWang,
        options.wallColor,
        x,
        wallTop,
        w,
        facadeRows,
        this.layer(`structures@${yBase}`),
      );
      this.collideRect(x, wallTop, w, facadeRows);
      for (const window of options.windows ?? []) {
        if (window.prefab.class !== "wall-mount") {
          throw new Error(
            `stampWangBuilding: window at col ${window.col} must use a wall-mount prefab`,
          );
        }
        const windowStart = window.col;
        const windowEnd = window.col + window.prefab.w - 1;
        const clearsCorners = windowStart >= 2 && windowEnd <= w - 3;
        const doorStart = options.door?.col;
        const doorEnd = options.door ? options.door.col + options.door.prefab.w - 1 : undefined;
        const clearsDoor =
          doorStart == null ||
          doorEnd == null ||
          windowEnd <= doorStart - 2 ||
          windowStart >= doorEnd + 2;
        if (!clearsCorners || !clearsDoor) {
          throw new Error(
            `stampWangBuilding: window at cols ${windowStart}-${windowEnd} needs ` +
              `one full clear tile from facade corners and the door`,
          );
        }
      }
      const overlays = [...(options.windows ?? []), ...(options.overlays ?? [])];
      if (options.door) overlays.push({ ...options.door, rowsUp: 0 });
      for (const ov of overlays) {
        const rowsUp = ov.rowsUp ?? 0;
        if (ov.col < 0 || ov.col + ov.prefab.w > w || rowsUp + ov.prefab.h > facadeRows + 1) {
          throw new Error(
            `stampWangBuilding: overlay at col ${ov.col} (w ${ov.prefab.w}, ` +
              `h ${ov.prefab.h}, rowsUp ${rowsUp}) leaves the ${w}-wide, ` +
              `${facadeRows}-row facade`,
          );
        }
        // The mount's sprite moves up the facade, but its depth stays tied to
        // the host building. Otherwise props@(yBase-rowsUp) emits before
        // structures@yBase and the wall paints over its own window.
        this.stampPrefab(ov.prefab, x + ov.col, yBase - rowsUp, {
          anchorRow: yBase,
        });
      }
      if (options.door) {
        for (let col = 0; col < options.door.prefab.w; col++) {
          this.clearCollision(x + options.door.col + col, yBase);
        }
      }
    }
  };
}
