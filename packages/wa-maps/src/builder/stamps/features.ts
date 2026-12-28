import { cellHash, WangLookup } from "../../autotile.ts";
import { RoomBuilderCore, type Ctor } from "../core.ts";
import { ROLE_BY_MASK } from "../kits.ts";
import type {
  BridgeKitEW,
  FeatureKit,
  FeatureRole,
  TileLayerHandle,
} from "../kits.ts";

/**
 * withFeatures: the linear-feature grammars — paintEdgeFeature
 * (annotated edge-wangset fences/walls), the legacy paintLinearFeature
 * (hand-coded FeatureKit roles, kept for hub.ts's chainlink), and stampBridgeEW
 * (row-banded E-W bridge decks). Self-contained: touches only core state.
 */
export function withFeatures<TBase extends Ctor<RoomBuilderCore>>(Base: TBase) {
  return class extends Base {
    /**
     * Paint an already-resolved one-cell edge feature plan. Semantic lowerers
     * use this only after resolving every Wang role atomically before builder
     * creation; collision remains opt-in and is normally owned by MapIR.
     */
    paintResolvedEdgeFeature(
      packName: string,
      label: string,
      cells: readonly { x: number; y: number; localId: number }[],
      options: { collide?: boolean } = {},
    ): void {
      const entry = this.packs.find((candidate) => candidate.pack.name === packName);
      if (!entry) throw new Error(`Pack "${packName}" is not registered`);
      const coordinates = new Set<string>();
      for (const cell of cells) {
        if (
          !Number.isSafeInteger(cell.localId) ||
          cell.localId < 0 ||
          cell.localId >= entry.pack.tileCount
        ) {
          throw new RangeError(
            `${label} resolved tile ${cell.localId} outside pack ${JSON.stringify(packName)}`,
          );
        }
        if (
          !Number.isSafeInteger(cell.x) ||
          !Number.isSafeInteger(cell.y) ||
          cell.x < 0 ||
          cell.y < 0 ||
          cell.x >= this.width ||
          cell.y >= this.height
        ) {
          throw new RangeError(`${label} cell (${cell.x},${cell.y}) lies outside the room`);
        }
        const coordinate = `${cell.x},${cell.y}`;
        if (coordinates.has(coordinate)) {
          throw new TypeError(`${label} repeats cell (${cell.x},${cell.y})`);
        }
        coordinates.add(coordinate);
        if (entry.pack.collides.includes(cell.localId)) {
          throw new TypeError(`${label} resolved colliding art tile ${cell.localId}`);
        }
      }
      const layer = this.layer("structures");
      for (const cell of cells) {
        this.placeExtent({
          label: `${label}@(${cell.x},${cell.y})`,
          anchorRow: cell.y,
          extent: [{ x: cell.x, y: cell.y, band: "below" }],
          feature: [{ x: cell.x, y: cell.y }],
        });
        this.stampInto(layer, cell.x, cell.y, entry.firstgid + cell.localId, true);
        if (options.collide === true) this.collide(cell.x, cell.y);
      }
    }

    /**
     * Paint a connectivity-resolved linear feature from an ANNOTATED EDGE
     * wangset (the data-driven twin of paintLinearFeature's
     * hand-coded FeatureKit roles): each painted cell's 4-neighbor mask picks
     * the tile whose edge wangId matches, so runs/corners/T-junctions/crosses
     * resolve from the imported annotations. Single-row kits (LPC Revised
     * fences are 1 tile tall, drawn in-cell); cells land on `structures` and
     * collide by default — leave GAPS for gates (A3: pens have gate gaps
     * where paths enter).
     *
     * Sets rarely annotate every mask (none ship an isolated post) — the
     * fallbacks map remaps a missing 4-bit mask (T=1 R=2 B=4 L=8) to a shipped
     * one; the default maps isolated -> E-endpoint. Anything else missing
     * THROWS with the mask so the gallery run doubles as the coverage lint.
     */
    paintEdgeFeature(
      packName: string,
      wangSetName: string,
      cells: { x: number; y: number }[],
      options: {
        color: number;
        fallbacks?: Record<number, number>;
        collide?: boolean;
      },
    ): void {
      const entry = this.packs.find((p) => p.pack.name === packName);
      if (!entry) throw new Error(`Pack "${packName}" is not registered`);
      const set = entry.pack.wangSets.find((s) => s.name === wangSetName);
      if (!set)
        throw new Error(`Wang set "${wangSetName}" not in pack "${packName}"`);
      if (set.type !== "edge")
        throw new Error(`Wang set "${wangSetName}" is not an edge set`);
      const lookup = new WangLookup(set);
      const fallbacks: Record<number, number> = { 0: 2, ...options.fallbacks };
      const present = new Set(cells.map((c) => c.y * this.width + c.x));
      // dedupe: overlapping run lists (a cross's center) stamp once
      const unique = [...present].map((k) => ({
        x: k % this.width,
        y: (k - (k % this.width)) / this.width,
      }));
      const handle = this.layer("structures");
      // edge fences are 1x1 (below band): the cell is both the feature line and
      // its art extent, so a prop already on the line conflicts and a canopy
      // over it trips the occlusion lint
      for (const cell of unique) {
        this.placeExtent({
          label: `${wangSetName}-edge@(${cell.x},${cell.y})`,
          anchorRow: cell.y,
          extent: [{ x: cell.x, y: cell.y, band: "below" }],
          feature: [{ x: cell.x, y: cell.y }],
        });
      }
      const c = options.color;
      const wangIdFor = (mask: number) => [
        mask & 1 ? c : 0,
        0,
        mask & 2 ? c : 0,
        0,
        mask & 4 ? c : 0,
        0,
        mask & 8 ? c : 0,
        0,
      ];
      for (const cell of unique) {
        const at = (dx: number, dy: number) =>
          present.has((cell.y + dy) * this.width + cell.x + dx);
        const mask =
          (at(0, -1) ? 1 : 0) |
          (at(1, 0) ? 2 : 0) |
          (at(0, 1) ? 4 : 0) |
          (at(-1, 0) ? 8 : 0);
        let id: number;
        try {
          id = lookup.resolve(wangIdFor(mask), cell.x, cell.y);
        } catch (err) {
          const fb = fallbacks[mask];
          if (fb === undefined) throw err;
          id = lookup.resolve(wangIdFor(fb), cell.x, cell.y);
        }
        this.stampInto(handle, cell.x, cell.y, entry.firstgid + id, true);
        if (options.collide !== false) this.collide(cell.x, cell.y);
      }
    }

    /**
     * Paint a linear feature (fence/wall/pipe) over a set of base cells: each
     * cell's role is resolved from its 4-neighborhood, then stamped as a tile
     * column rising from the base cell. Only the base cell collides. Gaps in
     * the cell set produce end-caps automatically. The rows above the base are
     * drawn over whoever stands behind it. Throws if a needed role is
     * missing and has no fallback — annotate the kit or reroute the feature.
     */
    paintLinearFeature(
      kit: FeatureKit,
      cells: { x: number; y: number }[],
      options: { collide?: boolean } = {},
    ): void {
      const entry = this.packs.find((p) => p.pack.name === kit.pack);
      if (!entry) throw new Error(`Pack "${kit.pack}" is not registered`);
      if (kit.rowOffsets.length !== kit.height) {
        throw new Error("FeatureKit rowOffsets length must equal height");
      }
      const present = new Set(cells.map((c) => `${c.x},${c.y}`));
      const overhead = kit.overheadRows ?? kit.height - 1;
      // fences/walls stand on `structures`; the rows above their base join `above-props`
      const lower = this.layer("structures");
      // Register each cell's FULL art extent: the fence line is
      // the feature/collision cell, but the art rises `kit.height` rows — top
      // `overhead` rows are the above band. Registering the extent is what lets
      // the occlusion lint catch a tree canopy hanging over a fence south of it,
      // and the feature cell catches a prop already sitting on the line.
      for (const { x, y } of cells) {
        const extent: { x: number; y: number; band: "above" | "below" }[] = [];
        for (let i = 0; i < kit.height; i++)
          extent.push({
            x,
            y: y - kit.height + 1 + i,
            band: i < overhead ? "above" : "below",
          });
        this.placeExtent({
          label: `${kit.pack}-feature@(${x},${y})`,
          anchorRow: y,
          extent,
          feature: [{ x, y }],
        });
      }
      for (const { x, y } of cells) {
        const aboveLayer =
          overhead > 0 ? this.layer(`above-props@${y}`) : undefined;
        const mask =
          (present.has(`${x},${y - 1}`) ? 1 : 0) |
          (present.has(`${x + 1},${y}`) ? 2 : 0) |
          (present.has(`${x},${y + 1}`) ? 4 : 0) |
          (present.has(`${x - 1},${y}`) ? 8 : 0);
        let role = ROLE_BY_MASK[mask]!;
        let variants = kit.roles[role];
        const seen = new Set<FeatureRole>([role]);
        while (!variants) {
          const next = kit.fallbacks?.[role];
          if (!next || seen.has(next)) {
            throw new Error(
              `feature kit "${kit.pack}" has no tiles for role "${ROLE_BY_MASK[mask]}" ` +
                `at (${x},${y}) and no fallback — annotate the kit or reroute`,
            );
          }
          role = next;
          seen.add(role);
          variants = kit.roles[role];
        }
        const top = variants[cellHash(x, y) % variants.length]!;
        for (let i = 0; i < kit.height; i++) {
          const target = i < overhead ? aboveLayer! : lower;
          const gid =
            entry.firstgid +
            (top.row + kit.rowOffsets[i]!) * entry.pack.columns +
            top.col;
          this.stampInto(target, x, y - kit.height + 1 + i, gid);
        }
        if (options.collide ?? true) this.collide(x, y);
      }
    }

    /**
     * An east-west bridge over a water body (the bridge/dock archetype,
     * ASSET-PIPELINE): rails and underside band on `structures` (collided —
     * they are the parapets), the walkable deck rows on `paths` with collision
     * CLEARED, so a deck strip opens through a stampPond footprint laid earlier.
     * Everything renders below the avatar; the 2-tile avatar's head correctly
     * draws over the north rail when standing on the top deck row.
     *
     * (x, y) is the bridge's top-left: the north-rail row over the water span
     * `width`. Deck rows extend `apronW`/`apronE` tiles past the span onto each
     * shore so the avatar can step on and off. Total height = 2 + deckRows.
     */
    stampBridgeEW(
      kit: BridgeKitEW,
      x: number,
      y: number,
      width: number,
      options: { deckRows?: number; apronW?: number; apronE?: number } = {},
    ): void {
      const deckRows = options.deckRows ?? 2;
      const apronW = options.apronW ?? 1;
      const apronE = options.apronE ?? 1;
      if (deckRows < 1) throw new Error("bridge needs at least one deck row");
      const structures = this.layer("structures");
      const paths = this.layer("paths");
      // cycle the kit's seam-tiling column variants across the span; aprons start
      // west of x, so keep the modulo positive
      const variant = (xx: number) =>
        kit.col + ((((xx - x) % kit.variants) + kit.variants) % kit.variants);
      for (let xx = x; xx < x + width; xx++) {
        this.stampInto(
          structures,
          xx,
          y,
          this.tileAt(kit.pack, kit.rows.railN, variant(xx)),
        );
        this.stampInto(
          structures,
          xx,
          y + 1 + deckRows,
          this.tileAt(kit.pack, kit.rows.underside, variant(xx)),
        );
        this.collide(xx, y);
        this.collide(xx, y + 1 + deckRows);
      }
      for (let row = 0; row < deckRows; row++) {
        const sheetRow = row === 0 ? kit.rows.deckN : kit.rows.deck;
        for (let xx = x - apronW; xx < x + width + apronE; xx++) {
          this.stampInto(
            paths,
            xx,
            y + 1 + row,
            this.tileAt(kit.pack, sheetRow, variant(xx)),
          );
          this.clearCollision(xx, y + 1 + row);
        }
      }
    }
  };
}
