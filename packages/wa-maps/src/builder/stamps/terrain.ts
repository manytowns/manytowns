import { cellHash, resolveCornerTerrain, resolveWholeTiles } from "../../autotile.ts";
import { RoomBuilderCore, type Ctor } from "../core.ts";
import type { MesaKit, TileLayerHandle } from "../kits.ts";

/**
 * withTerrain: the terrain grammars — stampPlateau (mesa /
 * cliff / ramp), paintCornerTerrain (organic corner-wang fill), and paintPath
 * (blended earthen ribbons). Self-contained: touches only core state.
 */
export function withTerrain<TBase extends Ctor<RoomBuilderCore>>(Base: TBase) {
  return class extends Base {
    /**
     * Raise a mesa (town.tmx elevation grammar): scalloped N rim at `y`, cracked
     * plateau top (rows y+1..y+h-1, WALKABLE), then a S cliff face — lip row,
     * cycled strata, ragged base — occupying `faceRows` rows below the top.
     *
     * ALL art (rim, top, face) paints on `paths` — a BELOW band, so the avatar
     * always renders OVER the mesa. This is the correct model for a SOLID
     * cliff: unlike a tree canopy or a building roof — which go
     * above the player because you can walk BEHIND them — a cliff face is a wall
     * you can never get behind (collision stops you), so the avatar is always in
     * front of or on top of it. Routing the face above the player would draw the
     * wall over an avatar standing in front of it, which reads as clipping INTO
     * the cliff. "It's a wall" is the job of COLLISION, not of z-order.
     *
     * The mesa collides on ALL sides — the S face rows, the N rim, and the E/W
     * top edges — so it is an impassable raised BLOCK reachable only via a ramp
     * (whose channel clears collision). Ramp cells stay walkable on `paths`.
     * Total footprint: w x (h + faceRows).
     */
    stampPlateau(
      kit: MesaKit,
      x: number,
      y: number,
      w: number,
      h: number,
      options: {
        faceRows?: number;
        /** Walkable stair cuts through the face: building-relative col + width
         * (default 3, min 2). Requires kit.ramp and faceRows >= 2. */
        ramps?: { col: number; w?: number }[];
      } = {},
    ): void {
      const entry = this.packs.find((p) => p.pack.name === kit.pack);
      if (!entry) throw new Error(`Pack "${kit.pack}" is not registered`);
      const faceRows = options.faceRows ?? 3;
      if (w < 2 || h < 1 || faceRows < 1)
        throw new Error(
          `stampPlateau needs w>=2, h>=1, faceRows>=1 (got ${w},${h},${faceRows})`,
        );
      if (faceRows === 1 && kit.face.single == null)
        throw new Error("faceRows 1 needs a kit with face.single");
      // Paint on `paths`, ABOVE the intact base fill: the rim scallops and
      // ragged side/face edges are ALPHA tiles — on `ground` they would replace
      // the sand and expose the void (the soil-roads lesson).
      const surface = this.layer("paths");
      const put = (tx: number, ty: number, col: number, row: number) =>
        this.stampInto(
          surface,
          tx,
          ty,
          entry.firstgid + row * entry.pack.columns + col,
          false, // terrain composes over the base by design — not an L14 case
        );
      // N rim (scalloped edge of the top surface)
      for (let cx = 0; cx < w; cx++) {
        const col =
          cx === 0
            ? kit.rim.w
            : cx === w - 1
              ? kit.rim.e
              : kit.rim.fill[cellHash(x + cx, y) % kit.rim.fill.length]!;
        put(x + cx, y, col, kit.rim.row);
      }
      // top fill with side edges
      for (let cy = 1; cy < h; cy++) {
        for (let cx = 0; cx < w; cx++) {
          const row =
            kit.top.rows[cellHash(x + cx, y + cy) % kit.top.rows.length]!;
          const col =
            cx === 0
              ? kit.top.w
              : cx === w - 1
                ? kit.top.e
                : kit.top.cols[cellHash(y + cy, x + cx) % kit.top.cols.length]!;
          put(x + cx, y + cy, col, row);
        }
      }
      // S face: lip, strata, ragged base — collides (impassable wall). Edge
      // columns bracket the face (owner markup: the lip row's own W/E edge
      // tiles read correctly — the earlier interior-only face was a misread).
      const ramps = options.ramps ?? [];
      for (const ramp of ramps) {
        if (!kit.ramp)
          throw new Error("stampPlateau ramps need a kit with ramp data");
        if (faceRows < 2) throw new Error("ramps need faceRows >= 2");
        const rw = ramp.w ?? 2;
        if (rw < 2 || ramp.col < 1 || ramp.col + rw > w - 1)
          throw new Error(
            `ramp at col ${ramp.col} (w${rw}) must stay inside the face of a w${w} mesa`,
          );
      }
      const inChannel = (cx: number) =>
        ramps.some((r) => cx >= r.col && cx < r.col + (r.w ?? 2));
      for (let fy = 0; fy < faceRows; fy++) {
        const row =
          faceRows === 1
            ? kit.face.single!
            : fy === 0
              ? kit.face.lip
              : fy === faceRows - 1
                ? kit.face.base
                : kit.face.strata[(fy - 1) % kit.face.strata.length]!;
        for (let cx = 0; cx < w; cx++) {
          if (inChannel(cx)) continue; // the ramp paints these cells
          let col: number;
          if (cx === 0) col = kit.top.w;
          else if (cx === w - 1) col = kit.top.e;
          else if (kit.ramp && inChannel(cx + 1))
            col = kit.ramp.edgeBefore; // face ends with its E edge at the cut
          else if (kit.ramp && inChannel(cx - 1))
            col = kit.ramp.restartA; // tapered flank restarts the face
          else if (kit.ramp && cx >= 2 && inChannel(cx - 2))
            col = kit.ramp.restartB;
          else
            col =
              kit.top.cols[cellHash(y + h + fy, x + cx) % kit.top.cols.length]!;
          put(x + cx, y + h + fy, col, row); // below band — avatar draws over it
          this.collideTerrain(x + cx, y + h + fy);
        }
      }

      // Perimeter walls: the S face is not the only wall.
      // The N rim and the E/W top edges collide too, so the mesa is a proper
      // raised BLOCK — not a half-cliff you can stroll onto from the back or the
      // sides. The top interior stays walkable but is reachable ONLY via a ramp,
      // whose channel clears collision below. (A cliff blocks from every side.)
      for (let cx = 0; cx < w; cx++) this.collideTerrain(x + cx, y); // N rim
      for (let cy = 1; cy < h; cy++) {
        this.collideTerrain(x, y + cy); // W top edge
        this.collideTerrain(x + w - 1, y + cy); // E top edge
      }

      // Terrain ramps (owner markup): the plateau fill spills over the lip and
      // descends as a WALKABLE shaded tongue — material continuity + face
      // interruption is what reads as a slope. No art overwrite pass needed:
      // channel cells were skipped above.
      for (const ramp of ramps) {
        const rw = ramp.w ?? 2;
        for (let fy = 0; fy < faceRows; fy++) {
          for (let cx = 0; cx < rw; cx++) {
            const src =
              fy === 0
                ? kit.ramp!.channelTop
                : kit.ramp!.channelFill[
                    (cx + fy) % kit.ramp!.channelFill.length
                  ]!;
            put(x + ramp.col + cx, y + h + fy, src.col, src.row);
            this.clearCollision(x + ramp.col + cx, y + h + fy);
          }
        }
      }
    }

    /**
     * Paint corner-terrain over a layer through the pack's wang set.
     * skipBase leaves cells whose four corners are all `skipBaseColor`
     * untouched, so several materials can compose on one layer (paint the
     * broadest set first, accents after). The base color is a PARAMETER, not
     * a hard-coded 1: a feather whose accent happens to be wang color 1 (e.g.
     * Grass in Summer Terrain) and whose base is a higher-indexed material
     * (Dirt=3) must pass `skipBaseColor` or skipBase would skip the ACCENT.
     */
    paintCornerTerrain(
      handle: TileLayerHandle,
      packName: string,
      wangSetName: string,
      cornerGrid: number[][],
      options: {
        skipBase?: boolean;
        /** The wang color treated as the untouched base by skipBase (default 1). */
        skipBaseColor?: number;
        /** Collide every written cell — an impassable raised mass (organic cliffs). */
        collide?: boolean;
        /**
         * Only WRITE cells inside this rect (the grid still covers the whole
         * map and must resolve everywhere — keep the outside at a fill color).
         * Lets a room paint a terrain PANEL (gallery exhibits) instead of the
         * full canvas.
         */
        rect?: { x: number; y: number; w: number; h: number };
        /**
         * Route each written cell to a `<base>@<row>` depth sublayer:
         * a low WALL COURSE (stone precinct edge, parapet) is a solid
         * structure that must occlude buildings/props NORTH of it and be
         * occluded by those SOUTH — plain terrain layers can't. `handle`
         * must be a structures-family layer; each course row sorts by its
         * own y so a souther course renders in front. Registers a below-band
         * extent so the placement lints see it.
         */
        wallCourse?: boolean;
        /**
         * Closest-match on missing combos instead of throwing (Tiled's terrain
         * brush). For INTERIOR WALL sets (lpct-walls) whose annotation omits
         * inner corners — never for fully-annotated terrain/building sets. */
        fallback?: boolean;
      } = {},
    ): void {
      const entry = this.packs.find((p) => p.pack.name === packName);
      if (!entry) throw new Error(`Pack "${packName}" is not registered`);
      const set = entry.pack.wangSets.find((s) => s.name === wangSetName);
      if (!set)
        throw new Error(`Wang set "${wangSetName}" not in pack "${packName}"`);
      const courseBase = options.wallCourse
        ? handle.layer.name.replace(/@\d+$/, "")
        : undefined;
      // rect-limited paints resolve ONLY the rect's subgrid — cells outside
      // never resolve, so a partial-coverage family (street fill-only slabs)
      // can't throw on combos the rect excludes.
      const r = options.rect;
      const rx = r?.x ?? 0;
      const ry = r?.y ?? 0;
      const rw = r?.w ?? this.width;
      const rh = r?.h ?? this.height;
      const sub = r
        ? cornerGrid
            .slice(ry, ry + rh + 1)
            .map((row) => row.slice(rx, rx + rw + 1))
        : cornerGrid;
      const localIds = resolveCornerTerrain(sub, set, rw, rh, options.fallback);
      for (let i = 0; i < localIds.length; i++) {
        const x = rx + (i % rw);
        const y = ry + (i - (i % rw)) / rw;
        if (localIds[i] === -1) continue; // all-none cell (resolver sentinel)
        if (options.skipBase) {
          const base = options.skipBaseColor ?? 1;
          const allBase =
            cornerGrid[y]![x] === base &&
            cornerGrid[y]![x + 1] === base &&
            cornerGrid[y + 1]![x] === base &&
            cornerGrid[y + 1]![x + 1] === base;
          if (allBase) continue;
        }
        if (courseBase) {
          const target = this.layer(`${courseBase}@${y}`);
          target.layer.data[y * this.width + x] = entry.firstgid + localIds[i]!;
          this.claimCell(x, y, {
            kind: "below",
            row: y,
            label: `${courseBase}-course`,
          });
        } else {
          handle.layer.data[y * this.width + x] = entry.firstgid + localIds[i]!;
        }
        // opt-in: make every WRITTEN cell an impassable wall (organic cliffs — a
        // raised rock outcrop you can't walk through; the mesa's collision, but
        // for a blob whose cells the corner resolver picks, not a rectangle)
        if (options.collide) this.collideTerrain(x, y);
      }
    }

    /** Paint ground that fills whole tiles, where `presence` has it. */
    paintWholeTiles(
      handle: TileLayerHandle,
      packName: string,
      wangSetName: string,
      presence: readonly (readonly boolean[])[],
    ): void {
      const entry = this.packs.find((p) => p.pack.name === packName);
      const set = entry?.pack.wangSets.find((s) => s.name === wangSetName);
      if (!entry || !set) throw new Error(`Wang set "${wangSetName}" not in pack "${packName}"`);
      resolveWholeTiles(presence, set, this.width, this.height).forEach((tile, i) => {
        if (tile !== -1) handle.layer.data[i] = entry.firstgid + tile;
      });
    }

    /**
     * Rasterize an organic path into a corner grid (the (H+1)x(W+1) vertex grid
     * that paintCornerTerrain resolves): a jittered polyline from `from` to `to`,
     * stamped as width-varying discs. The room composes several calls into ONE
     * grid, then a single paintCornerTerrain(..., { skipBase: true }) feathers
     * every edge through the pack's transition art — so roads meander and blend
     * instead of being fillVariants rectangles. Deterministic: all jitter derives
     * from cellHash of the endpoints and step index, never Math.random.
     * Coordinates are vertex-space; endpoints are NOT jittered (paths still meet
     * their door/plaza/stage anchors exactly).
     */
    paintPath(
      cornerGrid: number[][],
      from: { x: number; y: number },
      to: { x: number; y: number },
      options: { width?: number; jitter?: number; color?: number } = {},
    ): void {
      const width = options.width ?? 2;
      const jitter = options.jitter ?? 1.5;
      const color = options.color ?? 2;
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const len = Math.hypot(dx, dy);
      if (len === 0) return;
      // unit perpendicular, for waypoint offsets
      const px = -dy / len;
      const py = dx / len;
      const seed = cellHash(from.x * 31 + to.x, from.y * 31 + to.y);
      // waypoints every ~4 vertices; interior ones jittered perpendicular
      const n = Math.max(2, Math.ceil(len / 4) + 1);
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i < n; i++) {
        const t = i / (n - 1);
        let wx = from.x + dx * t;
        let wy = from.y + dy * t;
        if (i > 0 && i < n - 1) {
          // hash in [-jitter, +jitter], quantized to quarter-vertices
          const h = cellHash(seed + i, i * 7) % 9; // 0..8
          const off = ((h - 4) / 4) * jitter;
          wx += px * off;
          wy += py * off;
        }
        pts.push({ x: wx, y: wy });
      }
      // walk the polyline in half-vertex steps, stamping width-varying discs
      const H = cornerGrid.length;
      const W = cornerGrid[0]!.length;
      for (let s = 0; s < pts.length - 1; s++) {
        const a = pts[s]!;
        const b = pts[s + 1]!;
        const segLen = Math.hypot(b.x - a.x, b.y - a.y);
        const steps = Math.max(1, Math.ceil(segLen * 2));
        // width breathes a little per segment (+0 / +0.5 vertex)
        const r = (width + (cellHash(seed, s) % 2) * 0.5) / 2;
        for (let k = 0; k <= steps; k++) {
          const t = k / steps;
          const cx = a.x + (b.x - a.x) * t;
          const cy = a.y + (b.y - a.y) * t;
          const y0 = Math.max(0, Math.floor(cy - r));
          const y1 = Math.min(H - 1, Math.ceil(cy + r));
          const x0 = Math.max(0, Math.floor(cx - r));
          const x1 = Math.min(W - 1, Math.ceil(cx + r));
          for (let yy = y0; yy <= y1; yy++) {
            for (let xx = x0; xx <= x1; xx++) {
              if (Math.hypot(xx - cx, yy - cy) <= r)
                cornerGrid[yy]![xx] = color;
            }
          }
        }
      }
      // Repair diagonal-only contacts: a checkerboard 2x2 (accent on one
      // diagonal, base on the other) resolves to a wangid no block ships — the
      // resolver would throw (its correct lint). Promote one base vertex so the
      // contact becomes edge-wise; deterministic scan order keeps builds stable.
      let changed = true;
      while (changed) {
        changed = false;
        for (let y = 0; y + 1 < H; y++) {
          for (let x = 0; x + 1 < W; x++) {
            const a = cornerGrid[y]![x] === color;
            const b = cornerGrid[y]![x + 1] === color;
            const c = cornerGrid[y + 1]![x] === color;
            const d = cornerGrid[y + 1]![x + 1] === color;
            if (a && d && !b && !c) {
              cornerGrid[y]![x + 1] = color;
              changed = true;
            } else if (b && c && !a && !d) {
              cornerGrid[y]![x] = color;
              changed = true;
            }
          }
        }
      }
    }
  };
}
