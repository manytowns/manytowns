import type { TilesetPack } from "../pack.ts";
import { LIGHT_MODE_PROPERTY, type LightMode } from "../light/bake.ts";
import {
  LIGHT_KEEPER_TAG,
  LIGHT_SWITCHES_VARIABLE,
  REAL_TIME,
  TOWN_CLOCK_VARIABLE,
} from "../light/room-light.ts";
import { STAGE_LIVE_VARIABLE, STAGE_RULES_VARIABLE } from "../stage.ts";
import { ON_DEMAND_PROP_PACKS } from "../../packs/prop-prefabs.ts";
import { gamePropPacks } from "../game-props.ts";
import { flickerAnimations } from "../light/flicker.ts";
import { toTmjTileset } from "../pack.ts";
import type {
  TmjGroupLayer,
  TmjMap,
  TmjObject,
  TmjObjectLayer,
  TmjProperty,
  TmjTileLayer,
} from "../tmj.ts";
import { INTENTIONAL_COLLISION, prop } from "../tmj.ts";
import { WORLD_TILE_PX } from "../tile-size.ts";
import type { TileLayerHandle } from "./kits.ts";

/** Tiles in front of one part of a building, each as "x,y". */
export interface NearerParts {
  /** All that is drawn of them. */
  drawn: ReadonlySet<string>;
  walls: ReadonlySet<string>;
  /** Where nobody can walk. */
  solid: ReadonlySet<string>;
}

/** Mixin base constructor: the stamp/paint grammars are
 * TypeScript mixin factories over RoomBuilderCore; each takes a `Ctor<…>` base
 * so the extends-chain in builder.ts composes them into one RoomBuilder. The
 * `any[]` rest param is mandated by TS's mixin rule (TS2545) — a narrower type
 * makes `class extends Base` reject the base as a mixin constructor. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Ctor<T = object> = new (...args: any[]) => T;

const GROUND_PICTURES = "ground-pictures";
/** The layer for a game's pictures of ground, from 1 up where they lie over each other. */
export const groundPictureLayer = (height: number): string => `${GROUND_PICTURES}-${height}`;

/**
 * Canonical layer taxonomy (town.tmx model). Prefabs route
 * to layers BY CLASS so overlapping features compose instead of overwriting on a
 * shared layer. build() emits below-layers in BELOW_ORDER and overhead in
 * ABOVE_ORDER regardless of creation order — so a room can stamp trees before
 * objects and still get flora behind props / canopies over object-tops. No
 * Y-sort, so this global order is the depth model: trunks recede (flora before
 * props below), foliage overhangs (flora-above after props-above).
 */
const BELOW_ORDER = [
  "ground",
  GROUND_PICTURES,
  "joining", // the game's own ground that joins up at its edges
  "water", // water bodies sit above base terrain, below paths (bridges cross over)
  "roads", // light asphalt, under the dark one on "paths"
  "paths",
  "sidewalks",
  "markings", // painted on a road
  "decals",
  "structures",
  // banded-building overlay strips (quoins/string/cornice) stack over the
  // brick field at the same anchor row — same-row tie broken by base index.
  "structures-detail",
  // footings, steps, door frames and window stone, under the doors and windows.
  "structures-trim",
  "flora",
  "props",
  "deco",
];
const ABOVE_ORDER = [
  // What stands on a roof people walk on, and what stands on that.
  "above-standing",
  "above-standing-on",
  "above-props",
  "above-props-detail",
  "above-props-chimneys",
  "above-props-dormers",
  "above-props-balcony",
  "above-props-railing",
  "above-props-posts",
  "above-flora",
];

export class RoomBuilderCore {
  protected packs: { pack: TilesetPack; firstgid: number }[] = [];
  private layers: (TmjTileLayer | TmjObjectLayer)[] = [];
  /** Conflict index: what claims each cell.
   * feature = fence/wall linear cells; footprint = colliding prop base;
   * below/above = full extent cells per depth band with the anchor row —
   * cross-band overlap against a southern below-extent is an occlusion
   * CYCLE banded rendering cannot draw (canopy over the car that should
   * cover it), so it fails the build like an unshipped wang combo. */
  private cellClaims = new Map<
    number,
    {
      kind: "feature" | "footprint" | "below" | "above";
      row: number;
      label: string;
    }[]
  >();
  private aboveLayers: TmjTileLayer[] = [];
  private nextLayerId = 1;
  private nextObjectId = 1;
  private mapProperties: TmjProperty[] = [];
  private collisions?: TileLayerHandle;
  private colliderGid?: number;
  /**
   * Cells collided ON PURPOSE with no prop sprite over them: pocket seals
   * (unreachable strips) and impassable-terrain cores (rock fill on `ground`).
   * The orphan-collider check (L11) would otherwise flag these every build,
   * drowning out a genuinely misaligned footprint collider. Keyed by linear
   * index; surfaced to the linter as a NON-ENUMERABLE field on build() so it
   * never serializes into the shipped .tmj.
   */
  private intentionalCollision = new Set<number>();
  // Cells claimed by a STAMP op (prefab/feature/block/patch), per layer — a
  // second stamp landing on a claimed cell is the silent same-layer overwrite
  // (a hole / cut-off prop). Fills/terrain are
  // NOT tracked, so a stamp over a base fill is fine.
  private stampedCells = new Map<TileLayerHandle, Set<number>>();
  private overlaps: string[] = [];
  // Named layers owned by the builder (the class taxonomy). Created on demand,
  // emitted in canonical order by build() (BELOW_ORDER / ABOVE_ORDER).
  protected namedLayers = new Map<string, TileLayerHandle>();

  constructor(
    readonly width: number,
    readonly height: number,
  ) {}

  registerPack(pack: TilesetPack): void {
    if (pack.collides.length > 0 && pack.name !== "synthetic-test") {
      // L8: art tilesets must not carry collides (per-GID and global)
      throw new Error(
        `pack "${pack.name}" declares collides on art tiles — collision belongs on the collisions layer only`,
      );
    }
    const previous = this.packs[this.packs.length - 1];
    const firstgid = previous ? previous.firstgid + previous.pack.tileCount : 1;
    this.packs.push({ pack, firstgid });
  }

  hasPack(packName: string): boolean {
    return this.packs.some((p) => p.pack.name === packName);
  }

  /** A sheet of this map's. One the game brings, or one of the engine's that not every map has, is
   * added when something is first drawn from it. */
  protected packEntry(packName: string): { pack: TilesetPack; firstgid: number } {
    const find = () => this.packs.find((p) => p.pack.name === packName);
    const entry = find();
    if (entry) return entry;
    const own = [...ON_DEMAND_PROP_PACKS, ...gamePropPacks()].find(
      ({ pack }) => pack.name === packName,
    );
    if (!own) throw new Error(`Pack "${packName}" is not registered`);
    this.registerPack(own.pack);
    return find()!;
  }

  /** Puts a sheet the game brings on this map, for drawing from it by its sets. */
  useGamePack(packName: string): void {
    this.packEntry(packName);
  }

  /** Global GID for a pack-local tile id. */
  gid(packName: string, localId: number): number {
    const entry = this.packEntry(packName);
    if (localId < 0 || localId >= entry.pack.tileCount) {
      throw new Error(`Tile ${localId} out of range for pack "${packName}"`);
    }
    return entry.firstgid + localId;
  }

  /**
   * Global GID for a tile addressed by its (row, col) in the pack's atlas.
   * Removes hand-rolled `row * columns + col` math from rooms:
   * the stride is the pack's OWN column count, so a magic multiplier
   * can never drift from the sheet it indexes. Delegates to gid() for the range
   * check, so an off-sheet (row,col) throws at build time.
   */
  tileAt(packName: string, row: number, col: number): number {
    const entry = this.packEntry(packName);
    const { columns } = entry.pack;
    if (col < 0 || col >= columns) {
      throw new Error(`col ${col} out of range (0..${columns - 1}) for pack "${packName}"`);
    }
    return this.gid(packName, row * columns + col);
  }

  setMapProperty(name: string, value: string | number | boolean): void {
    this.mapProperties.push(prop(name, value));
  }

  /**
   * Light this room: the build bakes its shadows and lists its lights
   * (src/light/room-light.ts), and the game client paints the light. `sun`
   * follows the time of day; `indoor` is lit by its own lamps. The shared
   * variables are what staff and scripts have set, kept by the server; with
   * `anybodySwitches`, players may put lights out and light them too.
   */
  enableLight(mode: LightMode, options: { anybodySwitches?: boolean } = {}): void {
    this.setMapProperty(LIGHT_MODE_PROPERTY, mode);
    this.addVariable(LIGHT_SWITCHES_VARIABLE, "", { anybody: options.anybodySwitches });
    if (mode === "sun") this.addVariable(TOWN_CLOCK_VARIABLE, REAL_TIME);
  }

  /** Let this room have a stage; drawing its two areas makes one (src/stage.ts). */
  enableStage(): void {
    this.addVariable(STAGE_RULES_VARIABLE, "");
    this.addVariable(STAGE_LIVE_VARIABLE, "", { anybody: true, persist: false });
  }

  /** A shared variable, which only staff may write unless `anybody` may. */
  private addVariable(
    name: string,
    initial: string,
    { anybody = false, persist = true }: { anybody?: boolean; persist?: boolean } = {},
  ): void {
    this.floorLayer().objects.push({
      id: this.nextObjectId++,
      name,
      type: "variable",
      class: "variable",
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      rotation: 0,
      visible: true,
      point: true,
      properties: [
        prop("default", initial),
        prop("persist", persist),
        ...(anybody ? [] : [prop("writableBy", LIGHT_KEEPER_TAG)]),
      ],
    });
  }

  // ── Collision (builder-owned) ─────────────────────────

  private flicker = false;

  /**
   * Let this room's flames move: fire and lamp tiles get the tile animations
   * of src/light/flicker.ts. Off by default so rooms whose bytes are pinned
   * stay as approved.
   */
  enableFlicker(): void {
    this.flicker = true;
  }

  /** Declare the single invisible collider tile (from the synthetic pack). */
  setColliderGid(gid: number): void {
    this.colliderGid = gid;
  }

  private collisionsLayer(): TileLayerHandle {
    if (!this.collisions) {
      if (this.colliderGid === undefined) {
        throw new Error("setColliderGid() before any collision call");
      }
      this.collisions = this.addTileLayer("collisions", { visible: true });
    }
    return this.collisions;
  }

  isShut(x: number, y: number): boolean {
    return !!this.collisions?.layer.data[y * this.width + x];
  }

  collide(x: number, y: number): void {
    this.collisionsLayer().set(x, y, this.colliderGid!);
  }

  collideRect(x: number, y: number, w: number, h: number): void {
    this.collisionsLayer().fillRect(x, y, w, h, this.colliderGid!);
  }

  collideOutline(x: number, y: number, w: number, h: number): void {
    this.collisionsLayer().outlineRect(x, y, w, h, this.colliderGid!);
  }

  /**
   * What nearer parts of the same building have in front of the one that is drawn now, by the row
   * that one is anchored on: its roof stops at their walls, what hangs on it is left out where they
   * hide it, and their ground is theirs (packs/building-footprint.ts).
   */
  protected behind: ((row: number) => NearerParts) | undefined;

  /** Draw one part of a building behind the others. */
  drawBehind(nearer: (row: number) => NearerParts, draw: () => void): void {
    this.behind = nearer;
    try {
      draw();
    } finally {
      this.behind = undefined;
    }
  }

  clearCollision(x: number, y: number): void {
    if (this.behind?.(y).solid.has(`${x},${y}`)) return;
    this.collisionsLayer().set(x, y, 0);
  }

  /**
   * Seal an unreachable region (a strip behind a fence, a fence-to-wall gap):
   * collides it AND marks it intentional, so L11 doesn't read a deliberate seal
   * as a misaligned footprint. Use this — not collideRect — when the collision
   * is by design and no sprite backs it.
   */
  sealRect(x: number, y: number, w: number, h: number): void {
    this.collideRect(x, y, w, h);
    for (let dy = 0; dy < h; dy++)
      for (let dx = 0; dx < w; dx++)
        this.intentionalCollision.add((y + dy) * this.width + (x + dx));
  }

  /**
   * Collide an impassable-terrain core (e.g. the solid centre of a rock field,
   * whose fill tile lives on `ground` where L11 can't see it as "art") AND mark
   * it intentional. Distinct from a prop footprint, which is backed by a sprite.
   */
  collideTerrain(x: number, y: number): void {
    this.collide(x, y);
    this.intentionalCollision.add(y * this.width + x);
  }

  /**
   * Mark collision that was applied from an external semantic authority as
   * intentional for L11 without creating or clearing collision here.
   *
   * Semantic lowerers use this only after applying their complete MapIR
   * collision mask once. Keeping the marker separate prevents renderer or art
   * selection from becoming a second physical authority.
   */
  markIntentionalCollision(x: number, y: number): void {
    if (x < 0 || x >= this.width || y < 0 || y >= this.height) {
      throw new RangeError(
        `intentional collision marker (${x},${y}) outside ${this.width}x${this.height}`,
      );
    }
    if (!this.collisions || !this.collisions.layer.data[y * this.width + x]) {
      throw new Error(`intentional collision marker (${x},${y}) requires collision to exist first`);
    }
    this.intentionalCollision.add(y * this.width + x);
  }

  // ── Layers ─────────────────────────────────────────────────────────────────

  private makeTileLayer(
    name: string,
    options: { visible?: boolean; opacity?: number } = {},
  ): TileLayerHandle {
    const layer: TmjTileLayer = {
      id: this.nextLayerId++,
      type: "tilelayer",
      name,
      width: this.width,
      height: this.height,
      x: 0,
      y: 0,
      visible: options.visible ?? true,
      opacity: options.opacity ?? 1,
      data: new Array<number>(this.width * this.height).fill(0),
    };
    const inBounds = (x: number, y: number) =>
      x >= 0 && x < this.width && y >= 0 && y < this.height;
    const handle: TileLayerHandle = {
      layer,
      set: (x, y, gid) => {
        if (!inBounds(x, y)) throw new Error(`(${x},${y}) outside ${this.width}x${this.height}`);
        layer.data[y * this.width + x] = gid;
      },
      fillRect: (x, y, w, h, gid) => {
        for (let yy = y; yy < y + h; yy++)
          for (let xx = x; xx < x + w; xx++) handle.set(xx, yy, gid);
      },
      outlineRect: (x, y, w, h, gid) => {
        for (let xx = x; xx < x + w; xx++) {
          handle.set(xx, y, gid);
          handle.set(xx, y + h - 1, gid);
        }
        for (let yy = y; yy < y + h; yy++) {
          handle.set(x, yy, gid);
          handle.set(x + w - 1, yy, gid);
        }
      },
    };
    return handle;
  }

  /** Tile layer rendered BELOW the avatar (normal stack position). */
  addTileLayer(
    name: string,
    options: { visible?: boolean; opacity?: number } = {},
  ): TileLayerHandle {
    const handle = this.makeTileLayer(name, options);
    this.layers.push(handle.layer);
    if (!this.namedLayers.has(name)) this.namedLayers.set(name, handle);
    return handle;
  }

  /** Tile layer rendered ABOVE the avatar (emitted in the `above` group). */
  addAboveLayer(
    name: string,
    options: { visible?: boolean; opacity?: number } = {},
  ): TileLayerHandle {
    const handle = this.makeTileLayer(name, options);
    this.aboveLayers.push(handle.layer);
    if (!this.namedLayers.has(name)) this.namedLayers.set(name, handle);
    return handle;
  }

  /**
   * Get or create a builder-owned named layer (the class taxonomy). Its
   * position in the emitted stack is canonical (BELOW_ORDER / ABOVE_ORDER),
   * enforced at build() — so creation order is free. `above-*` names become
   * overhead layers; everything else is a below-layer.
   */
  layer(name: string): TileLayerHandle {
    const existing = this.namedLayers.get(name);
    if (existing) return existing;
    // addTileLayer/addAboveLayer self-register, so a room-created layer of the
    // same name is reused here rather than duplicated.
    return name.startsWith("above-") ? this.addAboveLayer(name) : this.addTileLayer(name);
  }

  /** A detail can stand between tile rows without moving its carrier's depth or collision. */
  protected shiftedLayer(from: TileLayerHandle, offsetY = 0): TileLayerHandle {
    if (offsetY === 0) return from;
    if (!Number.isInteger(offsetY) || !from.layer.name.startsWith("above-")) {
      throw new Error("a pixel offset needs a whole-pixel overhead drawing layer");
    }
    const [base, row] = from.layer.name.split("@");
    const layer = this.addAboveLayer(`${base}[${this.nextLayerId}]@${row}`);
    layer.layer.offsety = offsetY;
    return layer;
  }

  protected claimCell(
    x: number,
    y: number,
    claim: {
      kind: "feature" | "footprint" | "below" | "above";
      row: number;
      label: string;
    },
  ): void {
    const idx = y * this.width + x;
    const list = this.cellClaims.get(idx) ?? [];
    list.push(claim);
    this.cellClaims.set(idx, list);
  }

  private claimsAt(x: number, y: number) {
    return this.cellClaims.get(y * this.width + x) ?? [];
  }

  /**
   * The one placement gate every painter passes through:
   * given a stamp's ART extent (each cell tagged with its depth band),
   * its collision footprint, and any linear-feature cells, verify the
   * placement is DRAWABLE and COLLIDABLE against everything already
   * placed, then record its claims. Throws on:
   *  - occlusion cycle: an `above` cell over a `below` extent anchored
   *    SOUTH of it (or the mirror) — banded rendering always draws the
   *    above group on top, so a southern object can never cover a
   *    northern overhang. Undrawable.
   *  - identical-depth overlap: two solid extents sharing a cell at the
   *    SAME band AND SAME anchor row — ambiguous z (the limo-over-wall
   *    case; both anchored at the same row, row-sort can't separate them).
   *  - footprint/feature collision: a colliding base landing on a fence
   *    line or another footprint.
   * `exempt` skips the drawability checks for host-seeking art (drapes,
   * wall-mounts, ground-decals) that intentionally sits on other tiles.
   */
  protected placeExtent(opts: {
    label: string;
    anchorRow: number;
    extent: { x: number; y: number; band: "above" | "below" }[];
    footprint?: { x: number; y: number }[];
    feature?: { x: number; y: number }[];
    exempt?: boolean;
  }): void {
    const { label, anchorRow, feature = [] } = opts;
    let { extent, footprint = [] } = opts;
    if (this.behind) {
      const { walls, solid } = this.behind(anchorRow);
      const isIn = (cells: ReadonlySet<string>, { x, y }: { x: number; y: number }) =>
        cells.has(`${x},${y}`);
      extent = extent.filter((cell) => cell.band === "below" || !isIn(walls, cell));
      footprint = footprint.filter((cell) => !isIn(solid, cell));
    }
    // Collision conflicts first — the most specific, actionable diagnostic
    // (a prop on a fence line / another footprint) before depth ambiguity.
    for (const cell of [...footprint, ...feature]) {
      const hit = this.claimsAt(cell.x, cell.y).find(
        (c) => c.kind === "feature" || c.kind === "footprint",
      );
      if (hit) {
        throw new Error(
          `placement conflict: ${label} footprint/feature lands on ` +
            `${hit.kind} ${hit.label} at (${cell.x},${cell.y}) — move it clear`,
        );
      }
    }
    if (!opts.exempt) {
      for (const cell of extent) {
        for (const c of this.claimsAt(cell.x, cell.y)) {
          const cycle =
            (cell.band === "above" && c.kind === "below" && c.row > anchorRow) ||
            (cell.band === "below" && c.kind === "above" && c.row < anchorRow);
          if (cycle) {
            throw new Error(
              `occlusion cycle: ${label} vs ${c.label} at (${cell.x},${cell.y}) — ` +
                `a canopy/overhead would render over the object that should ` +
                `cover it; keep southern objects clear of northern overhangs`,
            );
          }
          const sameDepth =
            (c.kind === "above" || c.kind === "below") &&
            c.kind === cell.band &&
            c.row === anchorRow;
          if (sameDepth) {
            throw new Error(
              `identical-depth overlap: ${label} vs ${c.label} at ` +
                `(${cell.x},${cell.y}) — two solid extents claim the same band ` +
                `and anchor row; move one clear or offset its row`,
            );
          }
        }
      }
    }
    for (const cell of extent)
      this.claimCell(cell.x, cell.y, {
        kind: cell.band,
        row: anchorRow,
        label,
      });
    for (const cell of footprint)
      this.claimCell(cell.x, cell.y, {
        kind: "footprint",
        row: anchorRow,
        label,
      });
    for (const cell of feature)
      this.claimCell(cell.x, cell.y, {
        kind: "feature",
        row: anchorRow,
        label,
      });
  }

  addObjectLayer(name: string): TmjObjectLayer {
    const layer: TmjObjectLayer = {
      id: this.nextLayerId++,
      type: "objectgroup",
      name,
      draworder: "topdown",
      x: 0,
      y: 0,
      visible: true,
      opacity: 1,
      objects: [],
    };
    this.layers.push(layer);
    return layer;
  }

  /** Get-or-create the required floorLayer objectgroup. */
  floorLayer(): TmjObjectLayer {
    const existing = this.layers.find(
      (l): l is TmjObjectLayer => l.type === "objectgroup" && l.name === "floorLayer",
    );
    return existing ?? this.addObjectLayer("floorLayer");
  }

  /**
   * Scripting-API area object (class "area"; WA.room.area.onEnter matches by
   * name). Coordinates in tiles, stored in pixels per the Tiled object model.
   */
  addAreaObject(
    layer: TmjObjectLayer,
    name: string,
    tiles: { x: number; y: number; width: number; height: number },
  ): TmjObject {
    const object: TmjObject = {
      id: this.nextObjectId++,
      name,
      type: "area",
      x: tiles.x * WORLD_TILE_PX,
      y: tiles.y * WORLD_TILE_PX,
      width: tiles.width * WORLD_TILE_PX,
      height: tiles.height * WORLD_TILE_PX,
      rotation: 0,
      visible: true,
    };
    layer.objects.push(object);
    return object;
  }

  // ── Stamping ───────────────────────────────────────────────────────────────

  /** The layer for something that lies over all that is drawn on these tiles with this row
   * already, `from` being the lowest it can be on. */
  protected layerOver(
    from: "above-props" | "above-props-detail",
    row: number,
    tiles: readonly { x: number; y: number }[],
  ): TileLayerHandle {
    const all = ABOVE_ORDER.filter((name) => name.startsWith("above-props"));
    const least = all.indexOf(from);
    const top = all.findLastIndex((name) => {
      const data = this.namedLayers.get(`${name}@${row}`)?.layer.data;
      return data && tiles.some(({ x, y }) => data[y * this.width + x]);
    });
    return this.layer(`${all[Math.min(all.length - 1, Math.max(least, top + 1))]}@${row}`);
  }

  /**
   * Write one STAMP tile, flagging a same-layer overwrite (L14): if a prior
   * stamp already claimed this cell on this layer, the write silently erases it
   * — a hole in a fence / a cut-off prop. Fills and terrain do NOT route here,
   * so a stamp over a base fill is legitimate; only stamp-over-stamp is caught.
   */
  protected stampInto(
    handle: TileLayerHandle,
    x: number,
    y: number,
    gid: number,
    track = true,
  ): void {
    if (this.behind && handle.layer.name.startsWith("above-")) {
      const row = Number(handle.layer.name.split("@")[1]);
      if (this.behind(row).walls.has(`${x},${y}`)) return;
    }
    if (gid !== 0 && track) {
      const idx = y * this.width + x;
      let claimed = this.stampedCells.get(handle);
      if (!claimed) {
        claimed = new Set<number>();
        this.stampedCells.set(handle, claimed);
      }
      if (claimed.has(idx)) {
        if (this.overlaps.length < 16) {
          this.overlaps.push(`(${x},${y}) on "${handle.layer.name}"`);
        }
      } else {
        claimed.add(idx);
      }
    }
    handle.set(x, y, gid);
  }

  /**
   * Cells where a stamp overwrote a prior stamp on the SAME layer (L14). Empty
   * when clean. The fix is usually a separate layer for one of the features (the
   * fence/props split), not moving props.
   */
  stampOverlaps(): string[] {
    return this.overlaps;
  }

  // ── Assembly ───────────────────────────────────────────────────────────────

  build(): TmjMap {
    // Canonical order: below-layers (sorted to BELOW_ORDER), floorLayer (avatar
    // plane), above group (sorted to ABOVE_ORDER). Sorting at emit time makes
    // layer CREATION order free — a room can stamp trees before objects and
    // still get flora behind props / canopies over object-tops. Stable, so
    // unknown layers (collisions/start) keep their relative order at the end.
    const floor = this.floorLayer();
    // Depth sub-bands: object layers are `base@row`
    // (props@14, above-flora@8) — WITHIN each band, sublayers emit in
    // anchor-row order so southern objects paint over northern ones, the
    // property paint order used to decide by accident. Static layers
    // (ground/paths/decals/structures) stay ahead of all sublayers; deco
    // and unknown trailers (collisions/start) stay behind them.
    const rank = (order: string[], name: string): [number, number, number] => {
      const at = name.indexOf("@");
      if (at >= 0) {
        const base = name.slice(0, at).split("[")[0]!;
        const row = Number(name.slice(at + 1));
        const i = order.indexOf(base);
        return [1, row, i >= 0 ? i : order.length];
      }
      if (name.startsWith(`${GROUND_PICTURES}-`)) {
        return [0, order.indexOf(GROUND_PICTURES), Number(name.slice(GROUND_PICTURES.length + 1))];
      }
      const i = order.indexOf(name);
      if (name === "deco" || i < 0) return [2, i >= 0 ? i : order.length, 0];
      return [0, i, 0];
    };
    const cmp = (a: [number, number, number], b: [number, number, number]) =>
      a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
    const below = this.layers.filter((l) => l !== floor);
    below.sort((a, b) => cmp(rank(BELOW_ORDER, a.name), rank(BELOW_ORDER, b.name)));
    const ordered: TmjMap["layers"] = [...below, floor];
    if (this.aboveLayers.length > 0) {
      this.aboveLayers.sort((a, b) => cmp(rank(ABOVE_ORDER, a.name), rank(ABOVE_ORDER, b.name)));
      const group: TmjGroupLayer = {
        id: this.nextLayerId++,
        type: "group",
        name: "above",
        x: 0,
        y: 0,
        visible: true,
        opacity: 1,
        layers: this.aboveLayers,
      };
      ordered.push(group);
    }
    if (this.overlaps.length > 0) {
      console.warn(
        `WARN [${this.width}x${this.height}]: ${this.overlaps.length} same-layer ` +
          `stamp overwrite(s) (L14): ${this.overlaps.join(" ")} — ` +
          `give one feature its own layer`,
      );
    }
    const map: TmjMap = {
      type: "map",
      version: "1.10",
      tiledversion: "1.11.2",
      orientation: "orthogonal",
      renderorder: "right-down",
      infinite: false,
      width: this.width,
      height: this.height,
      tilewidth: WORLD_TILE_PX,
      tileheight: WORLD_TILE_PX,
      compressionlevel: -1,
      nextlayerid: this.nextLayerId,
      nextobjectid: this.nextObjectId,
      layers: ordered,
      tilesets: this.packs.map(({ pack, firstgid }) =>
        toTmjTileset(
          pack,
          firstgid,
          this.flicker ? flickerAnimations(pack.name, pack.columns) : undefined,
        ),
      ),
      ...(this.mapProperties.length ? { properties: this.mapProperties } : {}),
    };
    // Hand the linter the intentional-collision set WITHOUT shipping it: a
    // non-enumerable property is invisible to JSON.stringify (build.ts writes
    // the .tmj), so the seam between build-time lint state and the shipped map
    // stays clean.
    Object.defineProperty(map, INTENTIONAL_COLLISION, {
      value: this.intentionalCollision,
      enumerable: false,
    });
    return map;
  }
}
