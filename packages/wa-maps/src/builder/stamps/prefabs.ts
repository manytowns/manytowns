import { RoomBuilderCore, type Ctor } from "../core.ts";
import type { Prefab, TileLayerHandle, Vignette } from "../kits.ts";

/**
 * The stampPrefab surface withBuildings depends on: its overlay pass calls
 * stampPrefab cross-mixin, so withBuildings constrains its base to include this
 * and the chain applies withBuildings OUTSIDE withPrefabs.
 */
export interface WithPrefabs {
  stampPrefab(
    prefab: Prefab,
    x: number,
    yBase: number,
    options?: {
      collide?: boolean;
      anchorRow?: number;
      drapeDetail?: boolean;
      onTop?: boolean;
      offsetY?: number;
    },
  ): void;
}

const CLASS_LAYERS: Record<
  NonNullable<Prefab["class"]>,
  { below: string; above: string }
> = {
  prop: { below: "props", above: "above-props" },
  structure: { below: "structures", above: "above-props" },
  // canopy = shelter on supports (awning/shed/stall): supports collide on
  // `structures`, the roof renders overhead — same routing as structure, its
  // own class for intent + so a room can special-case multi-pole collision.
  canopy: { below: "structures", above: "above-props" },
  vehicle: { below: "props", above: "above-props" },
  drape: { below: "props", above: "above-props" },
  // wall-mount = sign/lamp/banner on a host's face: renders over structures
  // (on `props`), never collides, no overhead (stays below the avatar).
  "wall-mount": { below: "props", above: "above-props" },
  "ground-decal": { below: "decals", above: "above-props" },
  flora: { below: "flora", above: "above-flora" },
};

/** Whether a prefab stands on this tile of its footprint rows. */
const standsAt = (prefab: Prefab, col: number, row: number): boolean =>
  !prefab.solid || prefab.solid[row]![col] === "#";

/** The tiles a piece keeps people off, with its bottom left at (x, yBase). */
export function footprintOf(prefab: Prefab, x: number, yBase: number): { x: number; y: number }[] {
  const { footprintRows: rows, footprint = { x: 0, w: prefab.w } } = prefab;
  return Array.from({ length: rows * footprint.w }, (_, i) => ({
    col: footprint.x + (i % footprint.w),
    row: Math.floor(i / footprint.w),
  }))
    .filter(({ col, row }) => standsAt(prefab, col, row))
    .map(({ col, row }) => ({ x: x + col, y: yBase - rows + 1 + row }));
}

/**
 * withPrefabs: the placeable grammar — stampPrefab and its
 * two composition helpers (stampVignette, stampInteractive). Owns CLASS_LAYERS,
 * the by-class layer routing table only stampPrefab consults.
 */
export function withPrefabs<TBase extends Ctor<RoomBuilderCore>>(Base: TBase) {
  return class extends Base {
    stampPrefab(
      prefab: Prefab,
      x: number,
      yBase: number,
      options: {
        collide?: boolean;
        anchorRow?: number;
        drapeDetail?: boolean;
        onTop?: boolean;
        offsetY?: number;
      } = {},
    ): void {
      const entry = this.packEntry(prefab.pack);
      const kind = prefab.class ?? "prop";
      if (options.drapeDetail === true && kind !== "drape") {
        throw new Error("stampPrefab drapeDetail is valid only for drape-class prefabs");
      }
      if (options.offsetY && (kind !== "drape" || !options.onTop || options.collide)) {
        throw new Error("a pixel offset is only for a nonblocking detail on its carrier");
      }
      const yTop = yBase - prefab.h + 1;
      // What lies flat goes in with its top row, so that it is under all that stands on it: a
      // throne on its dais, a chair on the back of a rug.
      const anchorRow = options.anchorRow ?? (kind === "ground-decal" ? yTop : yBase);
      // Route BY CLASS to the taxonomy layers: a tree's base lands on `flora`,
      // its canopy on `flora-above`, an object on `props`/`props-above`, etc. — so
      // they compose instead of overwriting on a shared layer.
      const { below, above } = CLASS_LAYERS[kind];
      // Depth sub-bands: every object routes to `base@anchorRow`
      // sublayers; build() emits them row-sorted so southern objects paint
      // over northern ones deterministically (paint order used to decide).
      const lower = this.layer(`${below}@${anchorRow}`);
      // Drapes sit ON hosts (tarp over a pile) entirely above the avatar.
      // Ground decals and wall mounts lie flat below; physical objects,
      // including vehicles, split at their collision footprint so their upper
      // rows occlude an avatar standing behind them.
      const overhead =
        kind === "drape"
          ? prefab.h
          : kind === "ground-decal" || kind === "wall-mount"
            ? 0
            : (prefab.overheadRows ??
              Math.max(0, prefab.h - prefab.footprintRows));
      const aboveLayer =
        overhead > 0 && !options.onTop
          ? this.layer(
              `${options.drapeDetail === true ? "above-props-detail" : above}@${anchorRow}`,
            )
          : undefined;

      // ── Placement gate — host-seeking classes are exempt from
      // the DRAWABILITY checks (they intentionally sit on other art) but
      // still record their extent so later stamps see them.
      const exempt =
        kind === "drape" || kind === "wall-mount" || kind === "ground-decal";
      const label = `${prefab.pack}(${prefab.x},${prefab.y})@(${x},${yBase})`;
      const extent: { x: number; y: number; band: "above" | "below" }[] = [];
      for (let row = 0; row < prefab.h; row++)
        for (let col = 0; col < prefab.w; col++)
          extent.push({
            x: x + col,
            y: yTop + row,
            band: row < overhead ? "above" : "below",
          });
      const footprint = exempt ? [] : footprintOf(prefab, x, yBase);
      // Nothing that overlaps it can be anchored further north than its top row, so it is always
      // underneath and has nothing to claim.
      if (kind !== "ground-decal") {
        this.placeExtent({ label, anchorRow, extent, footprint, exempt });
      }
      if (kind === "wall-mount" && this.behind) {
        // Half a window looks worse than none.
        const { drawn } = this.behind(anchorRow);
        if (extent.some((cell) => drawn.has(`${cell.x},${cell.y}`))) return;
      }
      const { drawnFrom } = prefab;
      // Once what is behind it is known: several things can hang over each other.
      const over =
        options.onTop && kind === "drape"
          ? this.layerOver(
              options.drapeDetail ? "above-props-detail" : "above-props",
              anchorRow,
              extent,
            )
          : aboveLayer;
      const shifted = over && this.shiftedLayer(over, options.offsetY);
      for (let row = 0; row < prefab.h; row++) {
        const target = row < overhead ? shifted! : lower;
        for (let col = 0; col < prefab.w; col++) {
          const gid =
            entry.firstgid +
            (prefab.y + (drawnFrom?.rows[row] ?? row)) * entry.pack.columns +
            (prefab.x + (drawnFrom?.columns[col] ?? col));
          // drapes intentionally overlay their host (tarp over logs) — don't
          // track/flag them as overwrites (L14 false-positive otherwise).
          this.stampInto(target, x + col, yTop + row, gid, kind !== "drape");
        }
      }
      const shouldCollide =
        options.collide ??
        (kind !== "drape" && kind !== "ground-decal" && kind !== "wall-mount");
      if (shouldCollide && prefab.footprintRows > 0) {
        const footTop = yBase - prefab.footprintRows + 1;
        if (prefab.solid) {
          for (let row = 0; row < prefab.footprintRows; row++)
            for (let col = 0; col < prefab.w; col++)
              if (standsAt(prefab, col, row)) this.collideRect(x + col, footTop + row, 1, 1);
        } else {
          this.collideRect(
            x + (prefab.footprint?.x ?? 0),
            footTop,
            prefab.footprint?.w ?? prefab.w,
            prefab.footprintRows,
          );
        }
      }
    }

    /** Put a piece on a roof that people walk on, this many rows over the ground. All of it is
     * drawn at its own row there, so whoever stands before it is seen in front of it. */
    stampOnRoof(
      prefab: Prefab,
      x: number,
      yBase: number,
      height: number,
      isOn = false,
      offsetY = 0,
    ): void {
      const isFlat = prefab.class === "ground-decal";
      const row = (isFlat ? yBase - prefab.h : yBase) + 1 + height;
      const base = isFlat ? "above-flora" : isOn ? "above-standing-on" : "above-standing";
      const layer = this.shiftedLayer(this.layer(`${base}@${row}`), offsetY);
      for (let i = 0; i < prefab.w * prefab.h; i++) {
        const [col, down] = [i % prefab.w, Math.floor(i / prefab.w)];
        const [left, top] = [
          prefab.drawnFrom?.columns[col] ?? col,
          prefab.drawnFrom?.rows[down] ?? down,
        ];
        const gid = this.tileAt(prefab.pack, prefab.y + top, prefab.x + left);
        this.stampInto(layer, x + col, yBase - prefab.h + 1 + down, gid, !isFlat);
      }
    }

    /**
     * Stamp a prop-cluster recipe: props are placed as ANCHORED
     * functional clusters — "frozen verbs" — never as loose singles scattered in
     * room code. Item offsets are relative to the anchor cell; each dy is that
     * prefab's yBase row. The anchor kind is VERIFIED at stamp time (stamp the
     * host first), so an unanchored cluster fails the build the way an unshipped
     * wang combo does:
     *   structure / door / feature-end — a `structures` cell within 1 tile of
     *     the anchor (facade base, fence run/terminal; the three names carry
     *     intent: door = anchor IS the door cell, feature-end = anchor is a
     *     linear feature's terminal and a prop plugs the line's end)
     *   patch — a `paths` cell AT the anchor (soil patch, apron — the Kenney
     *     campsite sits ON its dirt patch)
     *   self-decal — the recipe carries its own ground anchor: items[0] must be
     *     a ground-decal prefab (rug/mat), stamped first, group on top
     */
    stampVignette(vignette: Vignette, x: number, y: number): void {
      if (vignette.anchor === "self-decal") {
        const first = vignette.items[0];
        if (!first || first.prefab.class !== "ground-decal") {
          throw new Error(
            `Vignette at (${x},${y}): "self-decal" anchor requires items[0] ` +
              `to be a ground-decal prefab (the rug that anchors the group)`,
          );
        }
      } else {
        const layerName =
          vignette.anchor === "patch"
            ? "paths"
            : vignette.anchor === "decal"
              ? "decals"
              : "structures";
        const radius =
          vignette.anchor === "patch" || vignette.anchor === "decal" ? 0 : 1;
        // hosts may live on the base layer OR its depth sublayers (base@row)
        const handles = [...this.namedLayers.entries()]
          .filter(([n]) => n === layerName || n.startsWith(`${layerName}@`))
          .map(([, h]) => h);
        let anchored = false;
        for (const handle of handles) {
          for (let dy = -radius; dy <= radius && !anchored; dy++) {
            for (let dx = -radius; dx <= radius && !anchored; dx++) {
              const xx = x + dx;
              const yy = y + dy;
              if (xx < 0 || yy < 0 || xx >= this.width || yy >= this.height)
                continue;
              if (handle.layer.data[yy * this.width + xx] !== 0)
                anchored = true;
            }
          }
          if (anchored) break;
        }
        if (!anchored) {
          throw new Error(
            `Vignette anchor "${vignette.anchor}" at (${x},${y}) has no ` +
              `${layerName} art within ${radius} tile(s) — stamp the host ` +
              `first or move the anchor (no free-floating clusters)`,
          );
        }
      }
      for (const item of vignette.items) {
        this.stampPrefab(item.prefab, x + item.dx, y + item.dy);
      }
    }

    /**
     * Stamp an interactive prefab (terminal, sign, chest) AND return its WAM
     * interaction area in ONE call, so the sprite and the trigger zone can't drift
     * apart. The default zone is the row just SOUTH of the base (where the avatar
     * stands to interact), prefab-wide; override with `area` offsets. Generic over
     * the property type so the builder needn't import WAM types — the returned
     * shape IS an AreaSpec; spread it into buildWam({ areas }).
     */
    stampInteractive<P>(
      prefab: Prefab,
      x: number,
      yBase: number,
      spec: {
        name: string;
        properties: P[];
        area?: { dx?: number; dy?: number; w?: number; h?: number };
      },
    ): {
      name: string;
      tiles: { x: number; y: number; width: number; height: number };
      properties: P[];
    } {
      this.stampPrefab(prefab, x, yBase);
      const a = spec.area ?? {};
      return {
        name: spec.name,
        tiles: {
          x: x + (a.dx ?? 0),
          y: yBase + (a.dy ?? 1),
          width: a.w ?? prefab.w,
          height: a.h ?? 1,
        },
        properties: spec.properties,
      };
    }
  };
}
