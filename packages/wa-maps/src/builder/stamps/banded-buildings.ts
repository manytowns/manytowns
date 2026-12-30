import { RoomBuilderCore, type Ctor } from "../core.ts";
import type { Prefab } from "../kits.ts";
import type { WithPrefabs } from "./prefabs.ts";
import {
  MANSARD_DETAIL,
  MANSARD_FAMILIES,
  MANSARD_PACKS,
  MANSARD_SCAFFOLD,
  FLAT_ROOF_FAMILIES,
  ROOF_FAMILIES,
  ROOF_OWN,
  SHOP_WINDOW,
  STOREFRONT_FAMILIES,
  STOREFRONT_PANEL,
  STOREFRONT_PILASTER,
  STOREFRONT_ROWS,
  WALL_VICTORIAN,
  chimneySpot,
  recipeOf,
  roofBodyRows,
  shopWindows,
  wallFamilies,
  type BandRef,
  type BandRow,
  type BuildingRecord,
  type MansardCell,
  type MansardRow,
  type StorefrontFamily,
  type WallFamily,
} from "../../../packs/building-bands.ts";
import { bentTile, cityCorners, STRAIGHT_LEDGE } from "../../../packs/bent-walls.ts";
import { isSlope } from "../../../packs/sloped-roofs.ts";
import { stampBroken } from "./broken-walls.ts";
import {
  anchorRow,
  blockGroup,
  canBend,
  cornerArt,
  damageArt,
  stoneOf,
} from "../../../packs/building-assembly.ts";
import { ladderRows, type RoofLadder } from "../../../packs/roof-walks.ts";
import { blockParts } from "../../../packs/building-footprint.ts";
import { gameTops, type GameWall } from "../../game-props.ts";
import {
  BRICK_FRONTS,
  brickFinish,
  type FinishArgs,
  type FinishCell,
  type FinishWindow,
} from "../../../packs/brick-fronts.ts";
import { type IronCell, type Ironwork } from "../../../packs/balconies.ts";
import {
  CITY_FRONTS,
  cityPiece,
  litShopWindow,
  parapetInnerOf,
  parapetOf,
  type CityPiece,
} from "../../../packs/city-fronts.ts";
import { facadePrefab } from "../../../packs/prop-prefabs.ts";

/** Tiled horizontal-flip flag — stampInto passes gids verbatim, so mirrored
 * right-edge tiles (quoins, pilasters) ride the standard TMJ flip bit, the
 * same mechanism the source pack's own preview TMX uses. */
const FLIP_H = 0x80000000;
const flipH = (gid: number) => (gid | FLIP_H) >>> 0;

/** A brick floor's plain middle row. The sheet's first row carries the shadow
 * line and capstones of a wall's top. Every floor here has more brick above it
 * (a cornice, a gable or a string course), so none of them starts with that. */
const PLAIN_ROW = 1;

/** A door on a brick front. `raised`: its picture stands on a step. `sign`: the
 * board that hangs over it. */
export interface BrickDoor {
  prefab: Prefab;
  col: number;
  raised?: boolean;
  sign?: Prefab;
}
export interface BrickWindow {
  prefab: Prefab;
  col: number;
  rowsUp?: number;
  /** The stone that goes over this style (windowHead in packs/brick-fronts.ts). */
  head?: FinishWindow["head"];
}

/** A tile of a wall. `pack` is its sheet, where that is not the bricks'. */
interface WallCell {
  ref: BandRef;
  flip: boolean;
  pack?: string;
}

/** One tile of a wall of the game's own, `row` rows down a floor that is `rows` high. */
const ownCell = ({ pack, tiles }: GameWall, edge: -1 | 0 | 1, row: number, rows: number) => ({
  pack,
  ref: tiles[row === 0 ? 0 : row === rows - 1 ? 2 : 1]![edge + 1]!,
  flip: false,
});

/** One tile of a family's plain wall. */
function brick(fam: WallFamily, edge: -1 | 0 | 1, row: number): WallCell {
  if (fam.baked !== undefined) {
    // The first and last of its three rows are edged; the middle one repeats.
    return { ref: [fam.baked + edge + 1, PLAIN_ROW], flip: false };
  }
  return { ref: [WALL_VICTORIAN.fieldMid[0], WALL_VICTORIAN.fieldMid[1] + row], flip: false };
}
const edgeOf = (cx: number, w: number) => (cx === 0 ? -1 : cx === w - 1 ? 1 : 0);

/** What brickFinish needs to know about a front, from a stamp's own options. */
function finishArgs(options: {
  w: number;
  wallRows: number;
  floors: readonly WallFamily[];
  storefront?: StorefrontFamily;
  shopLit?: boolean;
  door?: BrickDoor;
  windows?: readonly BrickWindow[];
}): FinishArgs {
  const { w, wallRows, floors, storefront, shopLit, door, windows = [] } = options;
  const at = door && { col: door.col, w: door.prefab.w, raised: door.raised === true };
  const floorRows = WALL_VICTORIAN.rowsPerFloor + 1;
  return {
    width: w,
    wallRows,
    wallFloors: floors.length,
    ...(storefront
      ? {
          shop: {
            panes: shopWindows(w, at),
            dark: storefront.dark === true,
            ...(shopLit ? { lit: true } : {}),
          },
        }
      : {}),
    ...(at ? { door: at } : {}),
    ...(floors[0]!.own ? { bareFoot: true } : {}),
    windows: windows.map((window) => ({
      col: window.col,
      rowsUp: window.rowsUp ?? 0,
      w: window.prefab.w,
      h: window.prefab.h,
      ...(window.head === undefined ? {} : { head: window.head }),
    })),
    // The line under each upper floor, where the brick below has none drawn.
    bands: floors
      .slice(0, -1)
      .flatMap((fam, i) =>
        fam.baked === undefined
          ? []
          : [(storefront ? STOREFRONT_ROWS : 0) + (i + 1) * floorRows - 1],
      ),
  };
}

/** Rows a chimney reaches from its foot up, that row included. */
const CHIMNEY_ROWS = 3;

const IRON_LAYERS: Record<IronCell["layer"], string> = {
  balcony: "above-props-balcony",
  railing: "above-props-railing",
  posts: "above-props-posts",
  foot: "structures",
};

/** Over a roof's edge, for the corners where it turns outwards. A tile has four at most. */
const TURN_LAYERS = [
  "above-props-chimneys",
  "above-props-dormers",
  "above-props-balcony",
  "above-props-railing",
];

/** The pieces of corners lie over each other on these, and over the two of a roof behind them. */
const CORNER_LAYERS = [
  "above-props",
  "above-props-detail",
  ...TURN_LAYERS,
  "above-props-posts",
  "above-flora",
];
const CORNER_WALL_LAYERS = ["structures", "structures-detail", "structures-trim", "flora", "props"];

const FINISH_LAYERS: Record<FinishCell["layer"], string> = {
  footing: "structures-detail",
  trim: "structures-trim",
  chimneys: "above-props-chimneys",
  dormers: "above-props-dormers",
};

/**
 * The brick floors of a building from the top down, a string course between
 * each two, and the shopfront under them: the part banded and mansard
 * buildings share. `put` writes one cell; "field" lies under "detail".
 */
function stampBrickFloors(
  put: (
    layer: "field" | "detail",
    cx: number,
    y: number,
    cell: WallCell,
    rowOffset: number,
  ) => void,
  options: {
    w: number;
    /** The map row of the top floor's first row. */
    top: number;
    /** The caller draws a row of that floor above these. */
    crowned?: boolean;
    /** Bottom-first. */
    floors: readonly WallFamily[];
    storefront?: StorefrontFamily;
    /** Its windows are drawn by stampLitShop instead. */
    shopLit?: boolean;
    door?: BrickDoor;
  },
): void {
  const { w, floors, crowned = false, storefront, shopLit, door } = options;
  const wall = WALL_VICTORIAN;
  let y = options.top;
  const cornerStones = (rowOffset: number) => {
    put("detail", 0, y, { ref: wall.quoin, flip: false }, rowOffset);
    put("detail", w - 1, y, { ref: wall.quoin, flip: true }, rowOffset);
  };
  for (let fi = floors.length - 1; fi >= 0; fi--) {
    const fam = floors[fi]!;
    // A floor of the game's own wall takes in the row above it, where the string course would be.
    const above = fi < floors.length - 1 || crowned ? 1 : 0;
    for (let dr = 0; dr < wall.rowsPerFloor; dr++, y++) {
      const row = Math.max(dr, PLAIN_ROW);
      for (let cx = 0; cx < w; cx++) {
        const cell = fam.own
          ? ownCell(fam.own, edgeOf(cx, w), above + dr, above + wall.rowsPerFloor)
          : brick(fam, edgeOf(cx, w), row);
        put("field", cx, y, cell, fam.rowOffset);
      }
      if (fam.baked === undefined && !fam.own) cornerStones(fam.rowOffset + row);
    }
    if (fi > 0) {
      // The string course belongs to the floor below it, and runs from corner
      // stone to corner stone.
      const below = floors[fi - 1]!;
      for (let cx = 0; cx < w; cx++) {
        const edge = edgeOf(cx, w);
        const cell = below.own
          ? ownCell(below.own, edge, 0, 1 + wall.rowsPerFloor)
          : below.baked === undefined
            ? { ref: edge ? wall.stringLeft : wall.stringMid, flip: edge === 1 }
            : brick(below, edge, PLAIN_ROW);
        put("field", cx, y, cell, below.rowOffset);
      }
      if (below.baked === undefined && !below.own) cornerStones(below.rowOffset + PLAIN_ROW);
      y++;
    }
  }
  if (!storefront) return;
  const panes = shopLit ? [] : shopWindows(w, door && { col: door.col, w: door.prefab.w });
  for (let dr = 0; dr < STOREFRONT_ROWS; dr++, y++) {
    const rowOffset = storefront.topRow + dr;
    for (let cx = 0; cx < w; cx++) {
      const edge = edgeOf(cx, w);
      const ref = edge ? STOREFRONT_PILASTER : STOREFRONT_PANEL;
      put("field", cx, y, { ref, flip: edge === 1 }, rowOffset);
    }
    for (const pane of panes) {
      // One tile takes a narrow window of its own: brickFinish.
      if (pane.w === 1) continue;
      for (let i = 0; i < pane.w; i++) {
        const ref =
          i === 0 ? SHOP_WINDOW.left : i === pane.w - 1 ? SHOP_WINDOW.right : SHOP_WINDOW.mid;
        put("detail", pane.col + i, y, { ref, flip: false }, rowOffset);
      }
    }
  }
}

/**
 * withBandedBuildings: stampBandedBuilding — the
 * v6 locked-target grammar as a stamp. Unlike stampWangBuilding (annotated
 * corner-wang planes), this composes ROLE-TABLED band rows from raw sheet
 * coordinates (packs/building-bands.ts), so the un-annotated hip/eave kits on
 * already-registered sheets are usable without wangset work.
 *
 * Layer model (mirrors the source pack's scaffold+overlay TMX idiom):
 *  - roof scaffold        → above-props@yBase
 *  - roof family recolor  → above-props-detail@yBase (offset-0 family skips)
 *  - wall brick field     → structures@yBase
 *  - wall overlays        → structures-detail@yBase (quoins / string course /
 *    cornice — top-anchored partial-alpha strips MUST sit over field cells;
 *    compositing them as standalone rows was the v5 verify-panel blocker)
 * Windows/doors mount as wall-mount prefabs through the same overlay pass as
 * stampWangBuilding, depth-anchored to the host yBase.
 */
export function withBandedBuildings<TBase extends Ctor<RoomBuilderCore & WithPrefabs>>(
  Base: TBase,
) {
  return class extends Base {
    /** Draw a front's finishing pieces, and hang its sign over the door. */
    stampBrickFinish(
      x: number,
      yBase: number,
      args: FinishArgs,
      door: BrickDoor | undefined,
    ): void {
      const entry = this.packs.find((p) => p.pack.name === BRICK_FRONTS);
      if (!entry) throw new Error(`Pack "${BRICK_FRONTS}" is not registered`);
      for (const { layer, col, up, ref } of brickFinish(args)) {
        const gid = entry.firstgid + ref[1] * entry.pack.columns + ref[0];
        const target = this.layer(`${FINISH_LAYERS[layer]}@${yBase}`);
        this.stampInto(target, x + col, yBase - up, gid, false);
      }
      if (!door?.sign) return;
      if (door.prefab.w > 1) throw new Error("stampBrickFinish: a sign needs a single door");
      // On a shopfront's own board, or on the wall between the two floors.
      const up = args.shop ? STOREFRONT_ROWS - 1 : Math.min(3, args.wallRows - 1);
      this.stampPrefab(door.sign, x + door.col, yBase - up, { anchorRow: yBase });
    }

    /** Stamp one tile of the modern street's sheet. */
    stampCityTile(layer: string, x: number, y: number, name: CityPiece, col = 0, row = 0): void {
      const piece = cityPiece(name);
      const gid = this.tileAt(CITY_FRONTS, piece.y + row, piece.x + col);
      this.stampInto(this.layer(layer), x, y, gid, false);
    }

    /** A shopfront's windows with the lights on. */
    stampLitShop(
      x: number,
      yBase: number,
      w: number,
      storefront: StorefrontFamily,
      door: BrickDoor | undefined,
    ): void {
      for (const pane of shopWindows(w, door && { col: door.col, w: door.prefab.w })) {
        const name = litShopWindow(storefront.id, pane.w, storefront.dark === true);
        const layer = pane.w === 1 ? "structures-trim" : "structures-detail";
        for (let row = 0; row < STOREFRONT_ROWS; row++) {
          for (let col = 0; col < pane.w; col++) {
            const y = yBase - STOREFRONT_ROWS + 1 + row;
            this.stampCityTile(`${layer}@${yBase}`, x + pane.col + col, y, name, col, row);
          }
        }
      }
    }

    /** The balconies, galleries and fire escapes of a building. */
    stampIronwork(ironwork: readonly Ironwork[]): void {
      for (const { row, cells } of ironwork) {
        if (row >= this.height) {
          throw new Error(`stampIronwork: row ${row} under a balcony is off the map`);
        }
        const feet = cells.filter(({ layer }) => layer === "foot");
        const above = new Map(
          cells.filter(({ layer }) => layer !== "foot").map(({ x, y }) => [`${x},${y}`, { x, y }]),
        );
        this.placeExtent({
          label: `ironwork@(${cells[0]!.x},${row})`,
          anchorRow: row,
          extent: [
            ...[...above.values()].map((c) => ({ ...c, band: "above" as const })),
            ...feet.map(({ x, y }) => ({ x, y, band: "below" as const })),
          ],
          footprint: feet.map(({ x, y }) => ({ x, y })),
        });
        for (const { layer, x, y, piece, col, row: down } of cells) {
          const at = `${IRON_LAYERS[layer]}@${row}`;
          if ("city" in piece) {
            this.stampCityTile(at, x, y, piece.city, col, down);
            continue;
          }
          const art = facadePrefab(piece.prefab);
          if (art?.w !== 3) throw new Error(`stampIronwork: no railing "${piece.prefab}"`);
          const gid = this.tileAt(art.pack, art.y + down, art.x + col);
          this.stampInto(this.layer(at), x, y, gid, false);
        }
        for (const { x, y } of feet) this.collideRect(x, y, 1, 1);
      }
    }

    stampBandedBuilding(
      x: number,
      yBase: number,
      w: number,
      options: {
        /** Roof recipe id from ROOF_RECIPES (e.g. "pyramid-hip"). */
        roofRecipe: string;
        /** Roof family id from ROOF_FAMILIES (e.g. "slate-mauve"). */
        roofFamily: string;
        /**
         * Wall floors, BOTTOM-FIRST (index 0 sits on the storefront or the
         * ground). Each floor is rowsPerFloor tall; floors are separated by
         * the lower floor's string-course row; the top floor carries the
         * cornice row under the eave.
         */
        floors: { family: string }[];
        /** Storefront family id — adds a 3-row ground band. */
        storefront?: string;
        shopLit?: boolean;
        door?: BrickDoor;
        windows?: BrickWindow[];
      },
    ): void {
      const recipe = recipeOf(options.roofRecipe, options.roofFamily);
      if (!recipe)
        throw new Error(`stampBandedBuilding: unknown roof recipe "${options.roofRecipe}"`);
      const flatFamily = recipe.flat
        ? FLAT_ROOF_FAMILIES.find((f) => f.id === options.roofFamily)
        : undefined;
      const isOwnRoof = recipe.id === ROOF_OWN.id;
      const roofFamily =
        recipe.flat || isOwnRoof
          ? undefined
          : ROOF_FAMILIES.find((f) => f.id === options.roofFamily);
      if (!roofFamily && !flatFamily && !isOwnRoof)
        throw new Error(`stampBandedBuilding: unknown roof family "${options.roofFamily}"`);
      if (options.floors.length < 1) {
        throw new Error("stampBandedBuilding: at least one wall floor is required");
      }
      const wall = WALL_VICTORIAN;
      const floorFams = options.floors.map((f) => {
        const fam = wallFamilies().find((wf) => wf.id === f.family);
        if (!fam) throw new Error(`stampBandedBuilding: unknown wall family "${f.family}"`);
        return fam;
      });
      const storefront = options.storefront
        ? STOREFRONT_FAMILIES.find((s) => s.id === options.storefront)
        : undefined;
      if (options.storefront && !storefront) {
        throw new Error(`stampBandedBuilding: unknown storefront family "${options.storefront}"`);
      }
      if (w < recipe.minWidth || (recipe.maxWidth != null && w > recipe.maxWidth)) {
        throw new Error(
          `stampBandedBuilding: recipe "${recipe.id}" supports width ` +
            `${recipe.minWidth}${recipe.maxWidth != null ? `-${recipe.maxWidth}` : "+"} (got ${w})`,
        );
      }

      const packEntry = (name: string) => this.packEntry(name);
      const roofEntry = packEntry(recipe.pack);
      const wallEntry = packEntry(wall.pack);
      const gidOf = (e: typeof roofEntry, ref: BandRef, colOffset = 0, rowOffset = 0) => {
        const c = ref[0] + colOffset;
        const r = ref[1] + rowOffset;
        const id = r * e.pack.columns + c;
        if (c < 0 || c >= e.pack.columns || id >= e.pack.tileCount) {
          throw new Error(
            `stampBandedBuilding: ref (${c},${r}) leaves pack "${e.pack.name}" ` +
              `(${e.pack.columns} cols, ${e.pack.tileCount} tiles)`,
          );
        }
        return e.firstgid + id;
      };

      // Expand one band row to `w` cells (null = leave empty).
      const expandRow = (row: BandRow): (BandRef | null)[] => {
        if (row.role === "cap") {
          const inset = row.inset ?? 0;
          return Array.from({ length: w }, (_, i) =>
            i >= inset && i < w - inset ? row.rep! : null,
          );
        }
        if (row.role === "finial") {
          if (w % 2 === 0) return Array.from({ length: w }, () => null);
          return Array.from({ length: w }, (_, i) =>
            i === (w - 1) / 2 && row.center ? row.center : null,
          );
        }
        const centerUsed = row.center != null && w % 2 === 1;
        const mid = w - row.left.length - row.right.length - (centerUsed ? 1 : 0);
        if (mid < 0 || (mid > 0 && !row.rep)) {
          throw new Error(
            `stampBandedBuilding: recipe "${recipe.id}" row "${row.role}" ` +
              `cannot expand to width ${w}`,
          );
        }
        const a = Math.floor(mid / 2);
        const cells: (BandRef | null)[] = [...row.left];
        const { turns = [row.rep!] } = row;
        for (let i = 0; i < a; i++) cells.push(turns[i % turns.length]!);
        if (centerUsed) cells.push(row.center!);
        for (let i = a; i < mid; i++) cells.push(turns[i % turns.length]!);
        cells.push(...row.right);
        return cells;
      };

      // Geometry, bottom-up from yBase.
      const storeRows = storefront ? STOREFRONT_ROWS : 0;
      const floors = floorFams.length;
      const wallRows = storeRows + floors * wall.rowsPerFloor + (floors - 1) + 1; /* cornice row */
      const wallTop = yBase - wallRows + 1;
      const roofRowDefs = roofBodyRows(recipe, w);
      const lip = recipe.rows.find((r) => r.role === "lip");
      const roofRows = roofRowDefs.length;
      const roofTop = wallTop - roofRows;

      // Extent registration: wall band below, roof band above,
      // both anchored at yBase.
      const bExtent: { x: number; y: number; band: "above" | "below" }[] = [];
      for (let ry = wallTop; ry <= yBase; ry++)
        for (let cx = x; cx < x + w; cx++) bExtent.push({ x: cx, y: ry, band: "below" });
      for (let ry = roofTop; ry < wallTop + (lip ? 1 : 0); ry++)
        for (let cx = x; cx < x + w; cx++) bExtent.push({ x: cx, y: ry, band: "above" });
      const bFootprint: { x: number; y: number }[] = [];
      for (let ry = wallTop; ry <= yBase; ry++)
        for (let cx = x; cx < x + w; cx++) bFootprint.push({ x: cx, y: ry });
      this.placeExtent({
        label: `banded-building@(${x},${yBase})`,
        anchorRow: yBase,
        extent: bExtent,
        footprint: bFootprint,
      });

      const roofScaffold = this.layer(`above-props@${yBase}`);
      const roofDetail =
        flatFamily || (roofFamily?.colOffset ?? 0) > 0
          ? this.layer(`above-props-detail@${yBase}`)
          : undefined;
      const field = this.layer(`structures@${yBase}`);
      const detail = this.layer(`structures-detail@${yBase}`);

      // ── roof: scaffold + family recolor stacked (TMX idiom). Drawing only
      // the offset family leaves transparent notches at the apex (v5 verify
      // finding) — the scaffold underlay is load-bearing.
      const topFam = floorFams[floors - 1]!;
      const drawFlatRow = (row: BandRow, y: number) => {
        expandRow(row).forEach((ref, cx) => {
          // Its first or last few tiles have a crack or a patch, so they come seldom.
          const { w: kinds } = cityPiece(flatFamily!.piece);
          const kind = (cx * 7 + y * 3) % kinds;
          this.stampCityTile(`above-props@${yBase}`, x + cx, y, flatFamily!.piece, kind);
          const edge = parapetOf(topFam.own ? "brick-slate" : topFam.id);
          this.stampCityTile(`above-props-detail@${yBase}`, x + cx, y, edge, ref![0], ref![1]);
        });
      };
      const drawRoofRow = (row: BandRow, y: number) => {
        if (flatFamily) return drawFlatRow(row, y);
        expandRow(row).forEach((ref, cx) => {
          if (!ref) return;
          this.stampInto(roofScaffold, x + cx, y, gidOf(roofEntry, ref), true);
          if (roofDetail) {
            this.stampInto(
              roofDetail,
              x + cx,
              y,
              gidOf(roofEntry, ref, roofFamily!.colOffset),
              false,
            );
          }
        });
      };
      roofRowDefs.forEach((row, i) => drawRoofRow(row, roofTop + i));
      // The ridge board is a few pixels high and stands on the roof's top edge.
      // It takes up no room of its own, and a roof at the map's edge has none.
      const cap = recipe.rows.find((r) => r.role === "cap");
      if (cap && roofTop > 0) drawRoofRow(cap, roofTop - 1);
      if (lip) drawRoofRow(lip, wallTop);

      // ── walls, top-down: cornice row, then the shared brick stack.
      // The cornice row's corner cells carry their stones baked in, because the
      // strip already takes the one overlay layer there.
      for (let cx = 0; cx < w; cx++) {
        const edge = edgeOf(cx, w);
        if (topFam.own) {
          const { pack, ref } = ownCell(topFam.own, edge, 0, 1 + wall.rowsPerFloor);
          this.stampInto(field, x + cx, wallTop, gidOf(packEntry(pack), ref), true);
          continue;
        }
        const cell = topFam.baked === undefined ? undefined : brick(topFam, edge, PLAIN_ROW);
        const back = cell
          ? gidOf(wallEntry, cell.ref, 0, topFam.rowOffset)
          : gidOf(
              wallEntry,
              edge ? wall.fieldCorner : wall.fieldMid,
              0,
              topFam.rowOffset + PLAIN_ROW,
            );
        this.stampInto(field, x + cx, wallTop, !cell && edge === 1 ? flipH(back) : back, true);
        const strip = edge === -1 ? wall.corniceLeft : edge ? wall.corniceRight : wall.corniceMid;
        const row = topFam.cornice ?? strip[1];
        this.stampInto(detail, x + cx, wallTop, gidOf(wallEntry, [strip[0], row]), false);
      }
      stampBrickFloors(
        (layer, cx, y, { ref, flip, pack }, rowOffset) => {
          const gid = gidOf(pack ? packEntry(pack) : wallEntry, ref, 0, rowOffset);
          const under = layer === "field";
          this.stampInto(under ? field : detail, x + cx, y, flip ? flipH(gid) : gid, under);
        },
        {
          w,
          top: wallTop + 1,
          crowned: true,
          floors: floorFams,
          storefront,
          shopLit: options.shopLit,
          door: options.door,
        },
      );
      if (storefront && options.shopLit) this.stampLitShop(x, yBase, w, storefront, options.door);
      this.collideRect(x, wallTop, w, wallRows);
      const chimney = chimneySpot(recipe, w);
      const chimneyRow = wallRows + (chimney?.up ?? 0);
      this.stampBrickFinish(
        x,
        yBase,
        {
          ...finishArgs({ ...options, w, wallRows, floors: floorFams, storefront }),
          // At the map's top edge there is no sky for it to stand in.
          ...(chimney && yBase - chimneyRow - (chimney.peak ? CHIMNEY_ROWS : CHIMNEY_ROWS - 1) >= 0
            ? {
                chimney: {
                  color: topFam.chimney,
                  peak: chimney.peak,
                  col: chimney.col,
                  up: chimneyRow,
                },
              }
            : {}),
          ...(recipe.dormers && roofFamily
            ? { dormers: { style: roofFamily.dormers, size: recipe.dormers, up: wallRows } }
            : {}),
        },
        options.door,
      );

      // ── wall-mount overlays (same contract as stampWangBuilding): sprite
      // climbs the facade, depth stays anchored to the host building.
      for (const window of options.windows ?? []) {
        if (window.prefab.class !== "wall-mount") {
          throw new Error(
            `stampBandedBuilding: window at col ${window.col} must use a wall-mount prefab`,
          );
        }
      }
      const overlays = [...(options.windows ?? [])];
      if (options.door) overlays.push({ ...options.door, rowsUp: 0 });
      for (const ov of overlays) {
        const rowsUp = ov.rowsUp ?? 0;
        if (ov.col < 0 || ov.col + ov.prefab.w > w || rowsUp + ov.prefab.h > wallRows + 1) {
          throw new Error(
            `stampBandedBuilding: overlay at col ${ov.col} (w ${ov.prefab.w}, ` +
              `h ${ov.prefab.h}, rowsUp ${rowsUp}) leaves the ${w}-wide, ` +
              `${wallRows}-row facade`,
          );
        }
        this.stampPrefab(ov.prefab, x + ov.col, yBase - rowsUp, { anchorRow: yBase });
      }
      if (options.door) {
        for (let col = 0; col < options.door.prefab.w; col++) {
          this.clearCollision(x + options.door.col + col, yBase);
        }
      }
    }

    /**
     * Flat blocks that make up one building, or a single one (packs/building-assembly.ts): walls of
     * any height, and the whole of each roof over them. What nobody can stand before is over
     * whoever walks by: the roofs, and a wall that stands on a lower roof.
     */
    stampFlatBlocks(
      blocks: readonly {
        record: BuildingRecord;
        door?: { prefab: Prefab; col: number; rowsUp?: number };
        windows?: readonly BrickWindow[];
        ladder?: RoofLadder;
      }[],
    ): void {
      const records = blocks.map(({ record }) => record);
      const { cells } = blockGroup(records);
      const arts = blocks.map(({ record }) => {
        const fams = record.floors.map(({ family }) => {
          const fam = wallFamilies().find(({ id }) => id === family);
          if (!fam) throw new Error(`stampFlatBlocks: unknown wall family "${family}"`);
          return fam;
        });
        const top = gameTops()[record.roofFamily];
        const flat = FLAT_ROOF_FAMILIES.find(({ id }) => id === record.roofFamily);
        const isSloped = isSlope(record.roofRecipe);
        if (!top && !flat && !isSloped)
          throw new Error(`stampFlatBlocks: unknown roof "${record.roofFamily}"`);
        const bent =
          isSloped || (record.corners && canBend(record)) ? cornerArt(record) : undefined;
        return { fams, top, flat, bent };
      });
      for (const { row, below, above, solid } of blockParts(records)) {
        this.placeExtent({
          label: `flat-block@(${below[0]?.x ?? above[0]?.x},${row})`,
          anchorRow: row,
          extent: [
            ...below.map((cell) => ({ ...cell, band: "below" as const })),
            ...above.map((cell) => ({ ...cell, band: "above" as const })),
          ],
          footprint: solid,
        });
        for (const { x, y } of solid) this.collide(x, y);
      }

      // How many layers over whoever walks by each tile has, by the row they are anchored on.
      const layers = new Map<string, number>();
      const broken = new Map<string, number>();
      const laid: Parameters<typeof stampBroken>[0] = (layer, { x, y }, { pack, row, col }) =>
        this.stampInto(this.layer(layer), x, y, this.tileAt(pack, row, col), false);
      for (const cell of cells) {
        const { x, y, of, kind, around, raised, bent, over, floor = 0, ledge } = cell;
        const { fams, top, flat, bent: turned } = arts[of]!;
        const row = anchorRow(blocks[of]!.record, kind);
        if (cell.broken || cell.crack) {
          stampBroken(laid, cell, row, damageArt(blocks[of]!.record)[floor]!, broken);
          if (cell.gone) continue;
        }
        if (bent !== undefined) {
          const { walls, ledges, top: roof, edge } = turned!;
          const wall = (ledge ? ledges : walls)[floor]!;
          const isAbove = kind === "roof" || raised || over !== undefined;
          for (const art of kind === "wall" ? [wall] : edge ? [roof, edge] : [roof]) {
            const [col, down] = bentTile(art, bent);
            const depth = over ?? row;
            const at = `${isAbove ? "above" : "below"} ${x},${y},${depth}`;
            const used = layers.get(at) ?? (over === undefined ? 0 : 2);
            layers.set(at, used + 1);
            const name = (isAbove ? CORNER_LAYERS : CORNER_WALL_LAYERS)[used];
            if (!name) throw new Error(`stampFlatBlocks: too much lies at (${x},${y})`);
            const layer = this.layer(`${name}@${depth}`);
            this.stampInto(layer, x, y, this.tileAt(art.pack, down, col), false);
          }
          continue;
        }
        const [north, east, south, west] = [1, 3, 5, 7].map((at) => around[at] === "1");
        if (kind === "roof" && top) {
          const [col, down] = top.around[around]!;
          this.stampInto(this.layer(`above-props@${row}`), x, y, this.tileAt(top.pack, down, col));
          continue;
        }
        if (kind === "roof") {
          const { piece } = flat!;
          const { x: left } = blocks[of]!.record;
          const kinds = cityPiece(piece).w;
          this.stampCityTile(`above-props@${row}`, x, y, piece, ((x - left) * 7 + y * 3) % kinds);
          const bricks = stoneOf(fams.at(-1)!.id);
          const edge = parapetOf(bricks);
          const across = !west ? 0 : east ? 1 : 2;
          const down = !north ? 0 : south ? 1 : 2;
          this.stampCityTile(`above-props-detail@${row}`, x, y, edge, across, down);
          // A roof one tile wide has an edge on both sides.
          if (!west && !east) {
            this.stampCityTile(`above-props-chimneys@${row}`, x, y, edge, 2, down);
          }
          if (!north && !south) {
            this.stampCityTile(`above-props-dormers@${row}`, x, y, edge, across, 2);
          }
          const turns = (
            [
              [0, 0, 0, west && north],
              [2, 1, 0, east && north],
              [4, 1, 1, east && south],
              [6, 0, 1, west && south],
            ] as const
          ).filter(([at, , , isBetween]) => isBetween && around[at] === "0");
          // The sheet has one corner to a tile, so a second goes over the first.
          turns.forEach(([, cx, cy], i) => {
            const layer = TURN_LAYERS[i]!;
            this.stampCityTile(`${layer}@${row}`, x, y, parapetInnerOf(bricks), cx, cy);
          });
          continue;
        }
        const fam = fams[floor]!;
        const [field, detail, trim] = raised
          ? ["above-props", "above-props-detail", "above-props-chimneys"]
          : ["structures", "structures-detail", "structures-trim"];
        if (ledge) {
          const art = cityCorners(stoneOf(fam.id)).ledge;
          const [col, down] = bentTile(art, STRAIGHT_LEDGE);
          const gid = this.tileAt(art.pack, down, col);
          this.stampInto(this.layer(`${trim}@${row}`), x, y, gid, false);
        }
        if (fam.own) {
          const [col, down] = fam.own.around[around]!;
          const gid = this.tileAt(fam.own.pack, down, col);
          this.stampInto(this.layer(`${field}@${row}`), x, y, gid);
          continue;
        }
        const wall = WALL_VICTORIAN;
        const { ref } = brick(fam, !west ? -1 : east ? 0 : 1, PLAIN_ROW);
        const gid = this.tileAt(wall.pack, ref[1] + fam.rowOffset, ref[0]);
        this.stampInto(this.layer(`${field}@${row}`), x, y, gid);
        if (fam.baked !== undefined || (west && east)) continue;
        const [col, stone] = wall.quoin;
        const corner = this.tileAt(wall.pack, stone + fam.rowOffset + PLAIN_ROW, col);
        this.stampInto(this.layer(`${detail}@${row}`), x, y, west ? flipH(corner) : corner, false);
      }

      const walls = new Map(
        cells
          .filter(({ kind, gone }) => kind === "wall" && !gone)
          .map((cell) => [`${cell.x},${cell.y}`, cell]),
      );
      blocks.forEach(({ record, door, windows = [], ladder }, of) => {
        const row = record.y + record.depth - 1;
        for (const { prefab, col, rowsUp = 0 } of [...windows, ...(door ? [door] : [])]) {
          const [left, foot] = [record.x + col, row - rowsUp];
          const tiles = Array.from({ length: prefab.w * prefab.h }, (_, i) => ({
            dx: i % prefab.w,
            dy: Math.floor(i / prefab.w),
            wall: walls.get(
              `${left + (i % prefab.w)},${foot - prefab.h + 1 + Math.floor(i / prefab.w)}`,
            ),
          }));
          if (tiles.some(({ wall }) => wall?.of !== of)) {
            throw new Error(
              `stampFlatBlocks: a door or window at col ${col} (w ${prefab.w}, h ${prefab.h}, ` +
                `rowsUp ${rowsUp}) leaves the wall`,
            );
          }
          if (!tiles[0]!.wall!.raised) {
            this.stampPrefab(prefab, left, foot, { anchorRow: row });
            continue;
          }
          const isHidden = tiles.some(({ wall }) =>
            this.behind?.(row).drawn.has(`${wall!.x},${wall!.y}`),
          );
          if (isHidden) continue;
          for (const { dx, dy, wall } of tiles) {
            const gid = this.tileAt(prefab.pack, prefab.y + dy, prefab.x + dx);
            this.stampInto(this.layer(`above-props-dormers@${row}`), wall!.x, wall!.y, gid);
          }
        }
        if (ladder) this.stampLadder(ladder, record);
        if (!door || door.rowsUp) return;
        for (let i = 0; i < door.prefab.w; i++) this.clearCollision(record.x + door.col + i, row);
      });
    }

    /** A ladder up the wall of a flat block, and over the edge of its roof. */
    stampLadder(ladder: RoofLadder, record: BuildingRecord): void {
      const { x, top, low } = ladder;
      const foot = anchorRow(record, "wall");
      const wall = low ? `above-props-dormers@${foot}` : `props@${foot}`;
      const { h } = cityPiece("IRON_LADDER");
      this.stampCityTile(`above-flora@${anchorRow(record, "roof")}`, x, top, "IRON_LADDER", 0, 0);
      ladderRows(ladder).forEach((y, i) => {
        this.stampCityTile(wall, x, y, "IRON_LADDER", 0, (i + 1) % h);
      });
    }

    /** A ladder from one row up to another, up a cliff or a wall. The heights are those of the roofs
     * its ends are on, 0 for the ground. */
    stampLooseLadder(x: number, top: number, foot: number, height: number, low: number): void {
      const { h } = cityPiece("IRON_LADDER");
      const front = foot + low - 1;
      const wall = low ? `above-props-dormers@${front}` : `props@${front}`;
      for (let y = top; y < foot; y++) {
        const isRail = y === top;
        const layer = isRail && height ? `above-flora@${top + height}` : wall;
        this.stampCityTile(layer, x, y, "IRON_LADDER", 0, isRail ? 0 : (y - top) % h);
      }
    }

    /**
     * LPC-Revised mansard building: the pixel-derived
     * lpcr-mansard recipe over victorian wall floors. Two structural
     * differences from stampBandedBuilding: cells carry per-pack refs
     * (gable/flat/trim/composed), and the bottom two roof rows are FLANK
     * columns that render AT the top wall rows (the roof embraces the
     * facade). The fascia trim replaces the victorian cornice, so the wall
     * stack here has no cornice row; the rest is the shared stampBrickFloors.
     */
    stampMansardBuilding(
      x: number,
      yBase: number,
      w: number,
      options: {
        /** Mansard family id from MANSARD_FAMILIES (e.g. "shingle-bluegrey"). */
        roofFamily: string;
        /** Wall floors, BOTTOM-FIRST, as in stampBandedBuilding. */
        floors: { family: string }[];
        storefront?: string;
        shopLit?: boolean;
        door?: BrickDoor;
        windows?: BrickWindow[];
      },
    ): void {
      const family = MANSARD_FAMILIES.find((f) => f.id === options.roofFamily);
      if (!family)
        throw new Error(`stampMansardBuilding: unknown mansard family "${options.roofFamily}"`);
      if (options.floors.length < 1) {
        throw new Error("stampMansardBuilding: at least one wall floor is required");
      }
      const wall = WALL_VICTORIAN;
      const floorFams = options.floors.map((f) => {
        const fam = wallFamilies().find((wf) => wf.id === f.family);
        if (!fam) throw new Error(`stampMansardBuilding: unknown wall family "${f.family}"`);
        return fam;
      });
      const storefront = options.storefront
        ? STOREFRONT_FAMILIES.find((s) => s.id === options.storefront)
        : undefined;
      if (options.storefront && !storefront) {
        throw new Error(`stampMansardBuilding: unknown storefront family "${options.storefront}"`);
      }
      if (w < 7) {
        throw new Error(`stampMansardBuilding: minimum width is 7 (got ${w})`);
      }
      // The recipe's ROOF FRAME is two columns wider than the wall: the
      // upstream Test Landscape house's roof overhangs the facade by one
      // tile each side (its widest rows span w+2). Expanding to w and
      // stamping at the wall columns — the original bug — cropped the
      // overhang and compressed every roof row into a pinched tent.
      const roofW = w + 2;
      const roofX = x - 1;
      if (roofX < 0 || roofX + roofW > this.width) {
        throw new Error(
          `stampMansardBuilding: the roof overhang leaves the room ` +
            `(wall x ${x}..${x + w - 1}, roof x ${roofX}..${roofX + roofW - 1})`,
        );
      }

      const entries = {
        gable: this.packs.find((p) => p.pack.name === MANSARD_PACKS.gable),
        flat: this.packs.find((p) => p.pack.name === MANSARD_PACKS.flat),
        trim: this.packs.find((p) => p.pack.name === MANSARD_PACKS.trim),
        composed: this.packs.find((p) => p.pack.name === MANSARD_PACKS.composed),
      };
      for (const [key, e] of Object.entries(entries)) {
        if (!e)
          throw new Error(
            `Pack "${MANSARD_PACKS[key as keyof typeof MANSARD_PACKS]}" is not registered`,
          );
      }
      const wallEntry = this.packs.find((p) => p.pack.name === wall.pack);
      if (!wallEntry) throw new Error(`Pack "${wall.pack}" is not registered`);
      const cellGid = (cell: MansardCell) => {
        const e = entries[cell.p]!;
        const [oc, or] = family.origins[cell.p];
        const c = cell.c + oc;
        const r = cell.r + or;
        const id = r * e.pack.columns + c;
        if (c < 0 || c >= e.pack.columns || id >= e.pack.tileCount) {
          throw new Error(`stampMansardBuilding: ref (${c},${r}) leaves pack "${e.pack.name}"`);
        }
        return e.firstgid + id;
      };
      const topFam = floorFams[floorFams.length - 1]!;
      const wallGid = (ref: BandRef, rowOffset: number) => {
        const e = wallEntry;
        const id = (ref[1] + rowOffset) * e.pack.columns + (ref[0] + 0);
        return e.firstgid + id;
      };

      // Geometry: no cornice row (the fascia is the crown).
      const storeRows = storefront ? STOREFRONT_ROWS : 0;
      const floors = floorFams.length;
      const wallRows = storeRows + floors * wall.rowsPerFloor + (floors - 1);
      const wallTop = yBase - wallRows + 1;
      const overhead = MANSARD_SCAFFOLD.filter((r) => !r.overlapsWall).length; // 3
      const roofTop = wallTop - overhead;

      const expand = (row: MansardRow): (MansardCell | null)[] => {
        const cells: (MansardCell | null)[] = Array.from({ length: roofW }, () => null);
        row.left.forEach((c, i) => (cells[i] = c));
        row.right.forEach((c, i) => (cells[roofW - row.right.length + i] = c));
        if (row.rep) {
          for (let i = row.left.length; i < roofW - row.right.length; i++) cells[i] = row.rep;
        } else if (row.left.length + row.right.length > roofW) {
          throw new Error(`stampMansardBuilding: width ${w} below the row's fixed cells`);
        }
        return cells;
      };

      // Extent: full-width wall band below; roof band above covers the three
      // overhead rows across the ROOF frame (wall + overhang) plus the flank
      // columns at the top wall rows.
      const bExtent: { x: number; y: number; band: "above" | "below" }[] = [];
      for (let ry = wallTop; ry <= yBase; ry++)
        for (let cx = x; cx < x + w; cx++) bExtent.push({ x: cx, y: ry, band: "below" });
      for (let ry = roofTop; ry < wallTop; ry++)
        for (let cx = roofX; cx < roofX + roofW; cx++)
          bExtent.push({ x: cx, y: ry, band: "above" });
      MANSARD_SCAFFOLD.forEach((row, i) => {
        if (!row.overlapsWall) return;
        const ry = roofTop + i;
        expand(row).forEach((cell, cx) => {
          if (cell) bExtent.push({ x: roofX + cx, y: ry, band: "above" });
        });
      });
      const bFootprint: { x: number; y: number }[] = [];
      for (let ry = wallTop; ry <= yBase; ry++)
        for (let cx = x; cx < x + w; cx++) bFootprint.push({ x: cx, y: ry });
      this.placeExtent({
        label: `mansard-building@(${x},${yBase})`,
        anchorRow: yBase,
        extent: bExtent,
        footprint: bFootprint,
      });

      const roofScaffold = this.layer(`above-props@${yBase}`);
      const roofDetail = this.layer(`above-props-detail@${yBase}`);
      const field = this.layer(`structures@${yBase}`);
      const detail = this.layer(`structures-detail@${yBase}`);

      MANSARD_SCAFFOLD.forEach((row, i) => {
        expand(row).forEach((cell, cx) => {
          if (cell) this.stampInto(roofScaffold, roofX + cx, roofTop + i, cellGid(cell), true);
        });
      });
      MANSARD_DETAIL.forEach((row, i) => {
        expand(row).forEach((cell, cx) => {
          if (cell) this.stampInto(roofDetail, roofX + cx, roofTop + i, cellGid(cell), false);
        });
      });

      // Backdrop row: the upstream scene draws BRICK one row above the
      // collidable wall block — the fascia row's sweep diagonals and the
      // fascia strip's 8px straddle foot are partly transparent, and the
      // wall shows through them (verified per-pixel against the Test
      // Landscape house; grass shows only OUTSIDE the wall columns). Plain
      // top-floor field, no quoins, not collided; the roof renders over it.
      {
        const { ref } = brick(topFam, 0, topFam.baked === undefined ? 0 : PLAIN_ROW);
        for (let cx = 0; cx < w; cx++) {
          this.stampInto(field, x + cx, wallTop - 1, wallGid(ref, topFam.rowOffset), true);
        }
      }

      // Wall stack (no cornice; the fascia is the crown).
      stampBrickFloors(
        (layer, cx, y, { ref, flip, pack }, rowOffset) => {
          const gid = pack ? this.tileAt(pack, ref[1], ref[0]) : wallGid(ref, rowOffset);
          const under = layer === "field";
          this.stampInto(under ? field : detail, x + cx, y, flip ? flipH(gid) : gid, under);
        },
        {
          w,
          top: wallTop,
          floors: floorFams,
          storefront,
          shopLit: options.shopLit,
          door: options.door,
        },
      );
      if (storefront && options.shopLit) this.stampLitShop(x, yBase, w, storefront, options.door);
      this.collideRect(x, wallTop, w, wallRows);
      this.stampBrickFinish(
        x,
        yBase,
        {
          ...finishArgs({ ...options, w, wallRows, floors: floorFams, storefront }),
          ...(roofTop - (CHIMNEY_ROWS - 1) >= 0
            ? {
                chimney: {
                  color: topFam.chimney,
                  peak: false,
                  col: w - 3,
                  up: wallRows + overhead - 1,
                },
              }
            : {}),
        },
        options.door,
      );

      const overlays = [...(options.windows ?? [])];
      for (const window of overlays) {
        if (window.prefab.class !== "wall-mount") {
          throw new Error(
            `stampMansardBuilding: window at col ${window.col} must use a wall-mount prefab`,
          );
        }
      }
      if (options.door) overlays.push({ ...options.door, rowsUp: 0 });
      for (const ov of overlays) {
        const rowsUp = ov.rowsUp ?? 0;
        if (ov.col < 0 || ov.col + ov.prefab.w > w || rowsUp + ov.prefab.h > wallRows + 1) {
          throw new Error(`stampMansardBuilding: overlay at col ${ov.col} leaves the facade`);
        }
        this.stampPrefab(ov.prefab, x + ov.col, yBase - rowsUp, { anchorRow: yBase });
      }
      if (options.door) {
        for (let col = 0; col < options.door.prefab.w; col++) {
          this.clearCollision(x + options.door.col + col, yBase);
        }
      }
    }
  };
}
