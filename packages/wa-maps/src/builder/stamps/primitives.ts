import { RoomBuilderCore, type Ctor } from "../core.ts";
import type { TileLayerHandle } from "../kits.ts";

/**
 * withPrimitives: the low-level tiling primitives —
 * stampNineSlice (3x3 corner/edge/center), stampPond (collided 9-slice water
 * body), stampBlock (verbatim rectangle copy). stampPond calls stampNineSlice
 * intra-mixin. Self-contained: touches only core state.
 */
export function withPrimitives<TBase extends Ctor<RoomBuilderCore>>(
  Base: TBase,
) {
  return class extends Base {
    /**
     * Stamp a 3x3 nine-slice block (corners/edges/center) over a rectangle.
     * topLeftGid is the GLOBAL gid of the slice's top-left tile; sheetColumns is
     * the pack's column count (slice rows are one sheet-row apart).
     */
    stampNineSlice(
      handle: TileLayerHandle,
      topLeftGid: number,
      sheetColumns: number,
      x: number,
      y: number,
      width: number,
      height: number,
    ): void {
      if (width < 2 || height < 2)
        throw new Error("nine-slice needs at least 2x2");
      for (let yy = 0; yy < height; yy++) {
        for (let xx = 0; xx < width; xx++) {
          const sliceCol = xx === 0 ? 0 : xx === width - 1 ? 2 : 1;
          const sliceRow = yy === 0 ? 0 : yy === height - 1 ? 2 : 1;
          this.stampInto(
            handle,
            x + xx,
            y + yy,
            topLeftGid + sliceRow * sheetColumns + sliceCol,
          );
        }
      }
    }

    /**
     * A water body: a 9-slice pond block (shore ring + open-water center) laid on
     * the builder-owned `water` layer, with the whole footprint collided so the
     * avatar walks AROUND it (the shore tiles are the water's edge; land is the
     * cell outside). Bridges/docks go on paths/props over it and clear collision
     * on their span. `topLeftGid`/`sheetColumns` address the pond's 3x3 block in
     * whatever pack the room registered (e.g. Kenney POND_GREEN_9).
     */
    stampPond(
      topLeftGid: number,
      sheetColumns: number,
      x: number,
      y: number,
      width: number,
      height: number,
      options: { collide?: boolean } = {},
    ): void {
      this.stampNineSlice(
        this.layer("water"),
        topLeftGid,
        sheetColumns,
        x,
        y,
        width,
        height,
      );
      if (options.collide ?? true) this.collideRect(x, y, width, height);
    }

    /**
     * Copy a rectangular region of a tileset verbatim. LOW-LEVEL primitive —
     * prefer stampPrefab, which carries catalog extents and the above/below
     * split. Legit uses: terrain blocks, blockout grids.
     */
    stampBlock(
      handle: TileLayerHandle,
      topLeftGid: number,
      sheetColumns: number,
      x: number,
      y: number,
      width: number,
      height: number,
    ): void {
      for (let yy = 0; yy < height; yy++) {
        for (let xx = 0; xx < width; xx++) {
          this.stampInto(
            handle,
            x + xx,
            y + yy,
            topLeftGid + yy * sheetColumns + xx,
          );
        }
      }
    }
  };
}
