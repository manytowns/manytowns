/**
 * Shop interiors as a recipe: a few layout plans, any room size.
 *
 * A trade is written once, with every piece measured from the wall it
 * belongs to, and `layoutShop` places it in a room of any width and depth:
 *
 *  - `back`: stock against the back wall and fixtures on the wall face,
 *    measured from the west or the east side wall. A wider room opens a gap
 *    in the middle of the back wall, which `fill` pieces close;
 *  - `counter`: one unbroken counter, laid out by its `plan`, so the shops of
 *    a street are not all the same room:
 *      - "across": out from one side wall, with a passage at the far side;
 *      - "centre": the same run centred, with a passage at both ends;
 *      - "side": down the room beside one side wall, the keeper's lane
 *        between counter and wall;
 *      - "till": a small paying table by one side wall, for a workshop
 *        whose floor is the work;
 *  - `tables`: free-standing display or work tables on the floor;
 *  - `front`: display stock on the row inside the street wall, measured
 *    from a side wall, never on the door columns;
 *  - wall lamps are not authored: every shop gets one matched pair, mirrored
 *    about the middle of the back wall, on the upper wall row.
 */

/** Which side wall a piece is measured from. */
export type ShopSide = "w" | "e";

/**
 * [prefab key, side, dx, dy]. `dx` is the gap between the side wall and the
 * piece's near edge. `dy` is the base row counted from the first floor row:
 * 0 stands against the back wall, negative rows are on the wall face.
 */
export type ShopBackPiece = readonly [key: string, side: ShopSide, dx: number, dy: number];

/** [prefab key, side, dx]: display stock on the row inside the street wall. */
export type ShopFrontPiece = readonly [key: string, side: ShopSide, dx: number];

export type CounterPlan = "across" | "centre" | "side" | "till";

/** [prefab key, dx, dy]: a one-tile ware on a table top, from its north-west tile. */
export type ShopWare = readonly [key: string, dx: number, dy?: number];

/** A free-standing table, measured like a back piece (dy = its top row). */
export interface ShopTableSpec {
  side: ShopSide;
  dx: number;
  dy: number;
  w: number;
  h: number;
  /** A cloth over the top instead of bare planks. */
  cloth?: boolean;
  wares: readonly ShopWare[];
}

export interface ShopRecipe {
  name: string;
  counter: {
    plan?: CounterPlan;
    /** The side wall the counter belongs to (ignored by "centre"). */
    side: ShopSide;
    cloth?: boolean;
    wares: readonly ShopWare[];
  };
  tables?: readonly ShopTableSpec[];
  /** The wall lamp both sides carry. */
  lamp?: string;
  back: readonly ShopBackPiece[];
  front: readonly ShopFrontPiece[];
  /** One-tile stock that closes the back-wall gap in a room wider than 12. */
  fill?: readonly string[];
  /** Things are made here, so the whole shop is an Artisan Zone. */
  workshop?: boolean;
}

export interface ShopRoom {
  W: number;
  H: number;
  /** Rows the back wall takes (ceiling and face); the floor starts below. */
  backRows: number;
  doorX: number;
  doorW: number;
}

/** A table in map tiles. Its last row carries the legs; the rows above are the top. */
export interface ShopTable {
  x: number;
  y: number;
  w: number;
  h: number;
  cloth: boolean;
  /** [prefab key, x, y] on the top. */
  wares: (readonly [string, number, number])[];
}

export interface ShopLayout {
  /** [prefab key, x, base row], in stamping order. */
  stamps: (readonly [string, number, number])[];
  /** The counter first, then the free-standing tables. */
  tables: ShopTable[];
  /** Where the keeper's seat stands. */
  seat: { x: number; y: number };
}

/** The width each side's authored pieces may take: half of a 12-wide room's floor. */
const SIDE_SPAN = 5;
/** Rows from the first floor row to an across counter's base row. */
const COUNTER_DEPTH = 3;
/** Tiles an across or centre counter runs. */
const COUNTER_RUN = 6;
/** The lamp every shop carries unless its recipe names another. */
export const SHOP_LAMP = "HANGING_CAGE_OR_LANTERN_W";
/** The gap between a side wall and its lamp. */
const LAMP_INSET = 1;

function tableOf(
  name: string,
  rect: { x: number; y: number; w: number; h: number },
  cloth: boolean,
  wares: readonly ShopWare[],
): ShopTable {
  if (rect.w < 2 || rect.h < 2) throw new Error(`shop "${name}": a table is at least 2 by 2`);
  return {
    ...rect,
    cloth,
    wares: wares.map(([key, dx, dy = 0]) => {
      if (dx < 0 || dx >= rect.w || dy < 0 || dy >= rect.h - 1) {
        throw new Error(`shop "${name}": ware "${key}" is off its table top`);
      }
      return [key, rect.x + dx, rect.y + dy] as const;
    }),
  };
}

export function layoutShop(
  recipe: ShopRecipe,
  room: ShopRoom,
  widthOf: (key: string) => number,
): ShopLayout {
  const { W, H, backRows, doorX, doorW } = room;
  if (W < 2 * SIDE_SPAN + 2) throw new Error(`shop "${recipe.name}": room narrower than 12`);
  const floorTop = backRows;
  const counterRow = floorTop + COUNTER_DEPTH;
  const frontRow = H - 2;
  if (frontRow < counterRow + 2) throw new Error(`shop "${recipe.name}": room too shallow`);

  const xOf = (key: string, side: ShopSide, dx: number): number =>
    side === "w" ? 1 + dx : W - 1 - dx - widthOf(key);

  const stamps: (readonly [string, number, number])[] = [];
  for (const [key, side, dx, dy] of recipe.back) {
    if (dy < 0 && key === (recipe.lamp ?? SHOP_LAMP)) {
      throw new Error(`shop "${recipe.name}": wall lamps are placed by the recipe, not authored`);
    }
    stamps.push([key, xOf(key, side, dx), floorTop + dy]);
  }

  // One matched pair of lamps, mirrored, on the upper wall row.
  const lamp = recipe.lamp ?? SHOP_LAMP;
  for (const side of ["w", "e"] as const) {
    const x = xOf(lamp, side, LAMP_INSET);
    if (stamps.some(([key, sx, row]) => row === floorTop - 2 && x >= sx && x < sx + widthOf(key))) {
      throw new Error(`shop "${recipe.name}": a wall piece is where the ${side} lamp hangs`);
    }
    stamps.push([lamp, x, floorTop - 2]);
  }

  // A wider room: close the gap between the two sides of the back wall.
  const fill = recipe.fill ?? [];
  for (let x = 1 + SIDE_SPAN, i = 0; x < W - 1 - SIDE_SPAN && fill.length > 0; x++, i++) {
    const key = fill[i % fill.length]!;
    if (widthOf(key) !== 1) throw new Error(`shop "${recipe.name}": fill "${key}" is not one tile`);
    stamps.push([key, x, floorTop]);
  }

  for (const [key, side, dx] of recipe.front) {
    const x = xOf(key, side, dx);
    if (x < doorX + doorW && x + widthOf(key) > doorX) {
      throw new Error(`shop "${recipe.name}": "${key}" stands in the doorway`);
    }
    stamps.push([key, x, frontRow]);
  }

  // The counter keeps its size; extra room goes to the customers.
  const { side, wares } = recipe.counter;
  const plan = recipe.counter.plan ?? "across";
  const west = side === "w";
  let rect: { x: number; y: number; w: number; h: number };
  let seat: { x: number; y: number };
  if (plan === "across" || plan === "centre") {
    const x =
      plan === "centre" ? Math.floor((W - COUNTER_RUN) / 2) : west ? 1 : W - 1 - COUNTER_RUN;
    rect = { x, y: counterRow - 1, w: COUNTER_RUN, h: 2 };
    seat = { x: x + COUNTER_RUN / 2 - 1, y: counterRow - 2 };
  } else if (plan === "side") {
    // A two-tile lane between the counter and its wall, open at the street end.
    const x = west ? 3 : W - 5;
    rect = { x, y: floorTop + 1, w: 2, h: frontRow - floorTop - 1 };
    seat = { x: west ? 1 : W - 2, y: floorTop + 2 };
  } else {
    const x = west ? 1 : W - 3;
    rect = { x, y: counterRow - 1, w: 2, h: 2 };
    seat = { x: west ? 1 : W - 2, y: counterRow - 2 };
  }
  const tables = [tableOf(recipe.name, rect, recipe.counter.cloth ?? false, wares)];
  for (const spec of recipe.tables ?? []) {
    const x = spec.side === "w" ? 1 + spec.dx : W - 1 - spec.dx - spec.w;
    tables.push(
      tableOf(
        recipe.name,
        { x, y: floorTop + spec.dy, w: spec.w, h: spec.h },
        spec.cloth ?? false,
        spec.wares,
      ),
    );
  }
  // Nobody may arrive standing on a table: the two rows inside the door stay clear.
  for (const table of tables) {
    const inDoorColumns = table.x < doorX + doorW && table.x + table.w > doorX;
    if (inDoorColumns && table.y + table.h - 1 >= H - 3) {
      throw new Error(`shop "${recipe.name}": a table stands where people arrive`);
    }
  }

  return {
    stamps,
    tables,
    seat,
  };
}
