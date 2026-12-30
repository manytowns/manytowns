/**
 * What the map-building page does to a plan. Every edit takes a plan and gives
 * a new one back, so undo is keeping the old one, and none of it needs a
 * screen (test/map-plan-edit.test.ts).
 */
import { CROSSING_KINDS, type CrossingKind, tilesBetween, waysAcross } from "../crossings.ts";
import { floorsOf, NO_ROOFS, type WrittenRoofs } from "../roofs.ts";
import { areaTitle, isHeardOnly, spotRow } from "./zones.ts";
import { assembly } from "../../packs/building-assembly.ts";
import {
  buildingDoorways,
  doorRise,
  buildingShape,
  openParts,
  partShapes,
  seenOfPart,
} from "../../packs/building-footprint.ts";
import type { BuildingRecord } from "../../packs/building-bands.ts";
import { CENTRED_DOORS } from "../../packs/cabin-fronts.ts";
import { PACK_LPCR_TERRAIN } from "../../packs/lpc-revised.ts";
import { frontDoor, isOnThis, MARK, placePiece } from "./fronts.ts";
import {
  groundNames,
  placeOf,
  rectTiles,
  SIDE_GATE_HEIGHT,
  type FencePlan,
  type MarkingPlan,
  type GroundPlan,
  type MapPlan,
  type PlanArea,
  type PlanPiece,
  type PlanPoint,
  type PlanRect,
} from "./map-plan.ts";
import { heldBy, holdsOf, nearestHeld, type Hold } from "./on-buildings.ts";
import { BARE, canTouch, fillsTiles, MARKINGS, type Laid } from "./overlays.ts";
import { artOf, pieceBox, pieceFoot, PIECES } from "./pieces.ts";
import { type Size, sizeWithin } from "../stretch.ts";

export const MAP_SIZE = { min: 20, max: 200 } as const;

/** Grounds a map can be painted with, each with what it can lie beside. */
export const GROUNDS = ["Grass", "Dirt", "Sand", "Shallow Water", "Deep Water"] as const;
export type Ground = (typeof GROUNDS)[number];

const SPARE_LETTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const LETTERS: Readonly<Record<string, string>> = {
  Grass: "g",
  Dirt: "d",
  Sand: "a",
  "Shallow Water": "s",
  "Deep Water": "w",
};

export function blankPlan(name: string, width: number, height: number): MapPlan {
  const mid = { x: Math.floor(width / 2), y: Math.floor(height / 2) };
  return {
    version: 1,
    name,
    description: "",
    width,
    height,
    ground: {
      legend: { g: "Grass" },
      rows: Array.from({ length: height + 1 }, () => "g".repeat(width + 1)),
    },
    decks: [],
    rocks: [],
    wall: { runs: [], sides: [], gates: [] },
    buildings: [],
    pieces: [],
    spawn: [mid],
    areas: [],
    rooms: [],
  };
}

// ---- ground ----

/** Every set of four corners the terrain sheet has a tile for. */
const JOINS: ReadonlySet<string> = (() => {
  const set = PACK_LPCR_TERRAIN.pack.wangSets.find((s) => s.name === "Summer Terrain")!;
  const names = set.colors;
  const joins = new Set<string>();
  for (const tile of set.tiles) {
    // Tiled lists the corners clockwise from the top right, between the edges.
    const [, ne, , se, , sw, , nw] = tile.wangId;
    const corners = [nw, ne, sw, se].map((color) => names[(color ?? 0) - 1]);
    if (corners.every((c) => c !== undefined)) joins.add(corners.join("|"));
  }
  return joins;
})();

function rowsOf(names: readonly (readonly string[])[], legend: GroundPlan["legend"]): GroundPlan {
  const letterOf = new Map(Object.entries(legend).map(([letter, name]) => [name, letter]));
  const letter = (name: string): string => {
    const known = letterOf.get(name);
    if (known) return known;
    const taken = new Set(letterOf.values());
    const free = [LETTERS[name] ?? "", ...SPARE_LETTERS].find((l) => l && !taken.has(l))!;
    letterOf.set(name, free);
    return free;
  };
  const rows = names.map((row) => row.map(letter).join(""));
  const used = new Set(rows.join(""));
  return {
    legend: Object.fromEntries(
      [...letterOf].filter(([, l]) => used.has(l)).map(([name, l]) => [l, name]),
    ),
    rows,
  };
}

/**
 * Paint these corners with a ground, and carry the edge outward where the two
 * grounds have no tile to meet on: deep water laid on grass gets its shallows.
 */
export function paintGround(plan: MapPlan, corners: readonly PlanPoint[], ground: string): MapPlan {
  const names = groundNames(plan.ground);
  const painted = new Set<string>();
  const changes = new Map<string, number>();
  const queue: PlanPoint[] = [];
  const touch = (x: number, y: number) => {
    for (const [tx, ty] of [
      [x - 1, y - 1],
      [x, y - 1],
      [x - 1, y],
      [x, y],
    ] as const) {
      if (tx >= 0 && ty >= 0 && tx < plan.width && ty < plan.height) queue.push({ x: tx, y: ty });
    }
  };
  for (const { x, y } of corners) {
    if (x < 0 || y < 0 || x > plan.width || y > plan.height) continue;
    names[y]![x] = ground;
    painted.add(`${x},${y}`);
  }
  if (!painted.size) return plan;
  for (const { x, y } of corners) touch(x, y);
  // First in, first out, so the edge is worked out from the brush outward.
  for (let next = 0; next < queue.length; next++) {
    const { x, y } = queue[next]!;
    const at = [
      { x, y },
      { x: x + 1, y },
      { x, y: y + 1 },
      { x: x + 1, y: y + 1 },
    ];
    const now = at.map((c) => names[c.y]![c.x]!);
    if (JOINS.has(now.join("|"))) continue;
    const key = (i: number) => `${at[i]!.x},${at[i]!.y}`;
    const join =
      cheapestJoin(now, ground, (i) => painted.has(key(i)) || changes.has(key(i))) ??
      cheapestJoin(now, ground, (i) => painted.has(key(i))) ??
      now.map(() => ground);
    at.forEach((c, i) => {
      if (join[i] === now[i]) return;
      const times = (changes.get(key(i)) ?? 0) + 1;
      changes.set(key(i), times);
      // A corner that will not settle takes the brush's own ground. That
      // always ends: there are only so many corners to give it to.
      if (times > 3) painted.add(key(i));
      names[c.y]![c.x] = times > 3 ? ground : join[i]!;
      touch(c.x, c.y);
    });
  }
  return { ...plan, ground: rowsOf(names, plan.ground.legend) };
}

/**
 * The fewest changes to the corners that are free that make a real tile. Of two
 * that cost the same, the one that spreads the brush's ground less.
 */
function cheapestJoin(
  now: readonly string[],
  ground: string,
  fixed: (i: number) => boolean,
): string[] | null {
  let best: string[] | null = null;
  let cost = 5;
  for (const join of JOINS) {
    const corners = join.split("|");
    let count = 0;
    for (let i = 0; i < 4; i++) {
      if (corners[i] === now[i]) continue;
      if (fixed(i) || !(GROUNDS as readonly string[]).includes(corners[i]!)) {
        count = 5;
        break;
      }
      count += corners[i] === ground ? 1.1 : 1;
    }
    if (count < cost) {
      best = corners;
      cost = count;
    }
  }
  return best;
}

/**
 * Lay a track or a paving over these corners, or take it up again where there is no
 * name. Two kinds (but for the two asphalts) have no tile to meet on, so the one laid last clears a tile's
 * width of bare ground beside it. A game's ground that fills whole `tiles` needs none beside
 * others that do: it lies on those with all four corners here, unless the tiles are given.
 */
export function layOverlay(
  plan: MapPlan,
  kind: Laid,
  corners: readonly PlanPoint[],
  name: string,
  tiles?: readonly PlanPoint[],
): MapPlan {
  const names = plan[kind]
    ? groundNames(plan[kind])
    : Array.from({ length: plan.height + 1 }, () => new Array<string>(plan.width + 1).fill(""));
  const inside = corners.filter(
    ({ x, y }) => x >= 0 && y >= 0 && x <= plan.width && y <= plan.height,
  );
  const whole = () =>
    (tiles ?? tilesWithin(corners)).filter(
      ({ x, y }) => x >= 0 && y >= 0 && x < plan.width && y < plan.height,
    );
  let changed = false;
  const put = (x: number, y: number, to: string) => {
    if (names[y]![x] === to) return;
    names[y]![x] = to;
    changed = true;
  };
  /** Takes ground away that reaches a tile which other ground now has. */
  const clear = (x: number, y: number, isInTheWay: (other: string) => boolean) => {
    const other = names[y]?.[x];
    if (other && isInTheWay(other)) put(x, y, "");
  };
  if (!name) {
    for (const { x, y } of inside) clear(x, y, (other) => !fillsTiles(other));
    for (const { x, y } of whole()) clear(x, y, fillsTiles);
  } else if (fillsTiles(name)) {
    for (const { x, y } of whole()) {
      put(x, y, name);
      for (const [cx, cy] of [
        [x + 1, y],
        [x, y + 1],
        [x + 1, y + 1],
      ] as const) {
        clear(cx, cy, (other) => !fillsTiles(other));
      }
    }
  } else {
    for (const { x, y } of inside) put(x, y, name);
    for (const { x, y } of inside) {
      for (let vy = Math.max(0, y - 1); vy <= Math.min(plan.height, y + 1); vy++) {
        for (let vx = Math.max(0, x - 1); vx <= Math.min(plan.width, x + 1); vx++) {
          const other = names[vy]![vx]!;
          // Of whole tiles, only those that this corner is one of.
          if (fillsTiles(other) && (vx > x || vy > y)) continue;
          if (!canTouch(other, name)) put(vx, vy, "");
        }
      }
    }
  }
  if (!changed) return plan;
  const { [kind]: _was, ...rest } = plan;
  if (names.every((row) => row.every((one) => !one))) return rest;
  return { ...rest, [kind]: rowsOf(names, { ...plan[kind]?.legend, [BARE]: "" }) };
}

/** The tiles that have all four of their corners here. */
function tilesWithin(corners: readonly PlanPoint[]): PlanPoint[] {
  const all = new Set(corners.map(({ x, y }) => `${x},${y}`));
  return corners.filter(
    ({ x, y }) =>
      all.has(`${x + 1},${y}`) && all.has(`${x},${y + 1}`) && all.has(`${x + 1},${y + 1}`),
  );
}

/** The corners a round brush of this size covers, dragged from a to b. For tiles, the same. */
export function brushCorners(a: PlanPoint, b: PlanPoint, size: number): PlanPoint[] {
  const reach = size / 2;
  const out: PlanPoint[] = [];
  const [x0, x1] = [Math.min(a.x, b.x) - reach, Math.max(a.x, b.x) + reach];
  const [y0, y1] = [Math.min(a.y, b.y) - reach, Math.max(a.y, b.y) + reach];
  for (let y = Math.ceil(y0); y <= y1; y++) {
    for (let x = Math.ceil(x0); x <= x1; x++) {
      if (distanceToLine({ x, y }, a, b) <= reach) out.push({ x, y });
    }
  }
  return out;
}

export function rectCorners(rect: PlanRect): PlanPoint[] {
  return Array.from({ length: (rect.w + 1) * (rect.h + 1) }, (_, i) => ({
    x: rect.x + (i % (rect.w + 1)),
    y: rect.y + Math.floor(i / (rect.w + 1)),
  }));
}

function distanceToLine(p: PlanPoint, a: PlanPoint, b: PlanPoint): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

// ---- things ----

export { pieceBox, pieceFoot };

/**
 * A thing that stretches, dragged out from one tile to another: the largest it can be in between,
 * from where the drag began. On one tile it is as it was drawn, standing there.
 */
export function dragOut(
  prefab: string,
  from: PlanPoint,
  to: PlanPoint,
  place: { width: number; height: number },
): PlanPiece {
  const art = PIECES[prefab]!;
  if (from.x === to.x && from.y === to.y) return { prefab, ...from };
  const w = sizeWithin(art, "across", Math.abs(to.x - from.x) + 1);
  const h = sizeWithin(art, "down", Math.abs(to.y - from.y) + 1);
  const isLeftward = art.stretch?.across && to.x < from.x;
  const isDownward = art.stretch?.down && to.y > from.y;
  const x = isLeftward ? from.x - w + 1 : from.x;
  const y = isDownward ? from.y + h - 1 : from.y;
  return {
    prefab,
    // Its smallest can be more than there is room for between here and the edge.
    x: Math.max(0, Math.min(x, place.width - w)),
    y: Math.min(place.height - 1, Math.max(y, h - 1)),
    ...(art.stretch?.across ? { w } : {}),
    ...(art.stretch?.down ? { h } : {}),
  };
}

/**
 * Another size for a thing that stretches. Its top left corner stays where it is, and so does what
 * stands on it. Null when that would be left standing on nothing.
 */
export function resizePiece(
  pieces: readonly PlanPiece[],
  piece: PlanPiece,
  size: Size,
): PlanPiece[] | null {
  const box = pieceBox(piece);
  const art = PIECES[piece.prefab]!;
  const grown: PlanPiece = {
    ...piece,
    ...(size.w === undefined ? {} : { w: sizeWithin(art, "across", size.w) }),
    ...(size.h === undefined ? {} : { h: sizeWithin(art, "down", size.h) }),
  };
  // What is on a building keeps its foot, which may be all the way down the wall.
  const isHung = piece.anchor !== undefined && !piece.on;
  const down = isHung ? 0 : pieceBox(grown).h - box.h;
  const next: PlanPiece = { ...grown, y: piece.y + down };
  const onIt = new Set(
    piece.on
      ? []
      : pieces.filter(
          (one) =>
            one.on &&
            (one.anchor === undefined || isOnThis(one, piece)) &&
            overlap(pieceBox(one), box),
        ),
  );
  if ([...onIt].some((one) => !overlap(pieceBox(one), pieceBox(next)))) return null;
  return pieces.map((one) => {
    if (one === piece) return next;
    // On a roof it is the roof that says which row they are drawn with.
    return onIt.has(one) && one.anchor !== undefined && !one.over
      ? { ...one, anchor: next.y }
      : one;
  });
}

export function overlap(a: PlanRect, b: PlanRect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export const grow = (r: PlanRect, by: number): PlanRect => ({
  x: r.x - by,
  y: r.y - by,
  w: r.w + 2 * by,
  h: r.h + 2 * by,
});

/** What the tree brush can plant. */
export const WOODS = {
  evergreens: {
    label: "Evergreens",
    pieces: ["2", "C", "H", "L", "N", "F", "G", "J", "K", "O"].map((l) => `CONIFER_GREEN_${l}`),
  },
  mixed: {
    label: "Mixed woods",
    pieces: [
      ..."2CHLNFGJKO".split("").map((l) => `CONIFER_GREEN_${l}`),
      "TREE_BARE_BROAD",
      "TREE_BARE_TWIN_B",
      "TREE_BARE_CROOKED",
      "TREE_BARE_POPLAR",
      "TREE_AUT_OAK_A",
    ],
  },
  bare: {
    label: "Bare trees",
    pieces: ["TREE_BARE_BROAD", "TREE_BARE_TWIN_B", "TREE_BARE_CROOKED", "TREE_BARE_POPLAR"],
  },
} as const satisfies Record<string, { label: string; pieces: readonly string[] }>;
export type Wood = keyof typeof WOODS;

/** Seeded, so a stroke plants the same trees each time it is worked out. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Plant trees where the brush went. They keep off water, bare earth, walls,
 * buildings and things already there, and no two share a row where their
 * pictures would meet.
 */
export function plantTrees(
  plan: MapPlan,
  stroke: { from: PlanPoint; to: PlanPoint; size: number },
  options: { wood: Wood; apart: number; seed: number },
): MapPlan {
  const { from, to, size } = stroke;
  const reach = size / 2;
  const area = {
    x: Math.min(from.x, to.x) - reach,
    y: Math.min(from.y, to.y) - reach,
    w: Math.abs(from.x - to.x) + size,
    h: Math.abs(from.y - to.y) + size,
  };
  const names = groundNames(plan.ground);
  const near = grow(area, 8);
  const keepOff: PlanRect[] = [
    ...plan.buildings.filter((b) => overlap(near, buildingBox(b))).map(buildingBox),
    ...plan.rocks,
    ...(plan.closed ?? []),
    ...plan.wall.runs.map((run) => ({ x: run.x, y: run.y - 1, w: run.w, h: 3 })),
    ...plan.wall.sides.map((side) => ({ x: side.x, y: side.y, w: 1, h: side.h })),
    ...(plan.wall.sideGates ?? []).map(sideGateBox),
    ...(plan.fences ?? []),
    ...plan.areas,
  ];
  const laid = [plan.tracks, plan.paving].flatMap((overlay) =>
    overlay ? [groundNames(overlay)] : [],
  );
  const isTree = (piece: PlanPiece) => PIECES[piece.prefab]?.class === "flora";
  const standing = plan.pieces.filter((piece) => overlap(near, pieceBox(piece)));
  const trees = standing.filter(isTree).map(pieceBox);
  keepOff.push(...standing.filter((piece) => !isTree(piece)).map((p) => grow(pieceBox(p), 1)));
  const trunks = standing.filter(isTree).map((tree) => {
    const foot = pieceFoot(tree);
    return { x: foot.x + foot.w / 2, y: tree.y };
  });
  const random = seeded(options.seed);
  const pieces: PlanPiece[] = [];
  const kinds = WOODS[options.wood].pieces;
  for (let attempt = 0; attempt < area.w * area.h * 3; attempt++) {
    const trunk = {
      x: area.x + random() * area.w,
      y: Math.round(area.y + random() * area.h),
    };
    const prefab = kinds[Math.floor(random() * kinds.length)]!;
    if (distanceToLine(trunk, from, to) > reach) continue;
    const art = PIECES[prefab]!;
    const tree: PlanPiece = { prefab, x: Math.round(trunk.x - art.w / 2), y: trunk.y };
    const box = pieceBox(tree);
    if (box.x < 0 || box.y < 0 || box.x + box.w > plan.width || tree.y > plan.height - 1) continue;
    const foot = pieceFoot(tree);
    const corners = rectCorners(foot).map((c) => names[c.y]?.[c.x]);
    if (corners.some((name) => name !== "Grass" && name !== "Sand")) continue;
    if (laid.some((over) => rectCorners(foot).some((c) => over[c.y]?.[c.x]))) continue;
    if (keepOff.some((r) => overlap(grow(foot, 1), r))) continue;
    const at = { x: foot.x + foot.w / 2, y: tree.y };
    if (distanceToLine(at, from, to) > reach) continue;
    if (trunks.some((t) => Math.hypot(t.x - at.x, (t.y - at.y) * 1.15) < options.apart)) continue;
    if (trees.some((t) => t.y + t.h === box.y + box.h && overlap(grow(box, 1), t))) continue;
    trunks.push(at);
    trees.push(box);
    pieces.push(tree);
  }
  return pieces.length ? { ...plan, pieces: [...plan.pieces, ...pieces] } : plan;
}

/** Take away the trees and plants the brush went over. */
export function clearTrees(plan: MapPlan, from: PlanPoint, to: PlanPoint, size: number): MapPlan {
  const pieces = plan.pieces.filter((piece) => {
    if (PIECES[piece.prefab]?.class !== "flora") return true;
    const foot = pieceFoot(piece);
    return distanceToLine({ x: foot.x + foot.w / 2, y: piece.y }, from, to) > size / 2;
  });
  return pieces.length === plan.pieces.length ? plan : { ...plan, pieces };
}

export function buildingBox(record: BuildingRecord): PlanRect {
  const shape = buildingShape(record);
  return boxAround([...shape.walls, ...shape.roof, ...shape.deck].map(([x, y]) => ({ x, y })));
}

/** The smallest box with all of these tiles in it. */
export function boxAround(tiles: readonly PlanPoint[]): PlanRect {
  const xs = tiles.map(({ x }) => x);
  const ys = tiles.map(({ y }) => y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, w: Math.max(...xs) - x + 1, h: Math.max(...ys) - y + 1 };
}

// ---- the wall ----

/** Raise a straight stretch of wall, joining any it runs on from. */
export function raiseWall(plan: MapPlan, a: PlanPoint, b: PlanPoint): MapPlan {
  const { runs, sides } = plan.wall;
  if (Math.abs(b.x - a.x) >= Math.abs(b.y - a.y)) {
    const joined = join(
      runs.map((run) => ({ line: run.y, from: run.x, to: run.x + run.w })),
      { line: a.y, from: Math.min(a.x, b.x), to: Math.max(a.x, b.x) + 1 },
    );
    return {
      ...plan,
      wall: { ...plan.wall, runs: joined.map((s) => ({ x: s.from, y: s.line, w: s.to - s.from })) },
    };
  }
  const joined = join(
    sides.map((side) => ({ line: side.x, from: side.y, to: side.y + side.h })),
    { line: a.x, from: Math.min(a.y, b.y), to: Math.max(a.y, b.y) + 1 },
  );
  return {
    ...plan,
    wall: { ...plan.wall, sides: joined.map((s) => ({ x: s.line, y: s.from, h: s.to - s.from })) },
  };
}

interface Stretch {
  line: number;
  from: number;
  to: number;
}

function join(stretches: readonly Stretch[], added: Stretch): Stretch[] {
  const meets = (s: Stretch) => s.line === added.line && s.from <= added.to && added.from <= s.to;
  const met = [added, ...stretches.filter(meets)];
  return [
    ...stretches.filter((s) => !meets(s)),
    {
      line: added.line,
      from: Math.min(...met.map((s) => s.from)),
      to: Math.max(...met.map((s) => s.to)),
    },
  ];
}

/** Width of a gate, open or shut: a shut one is two leaves of two tiles. */
export const GATE_WIDTH = 4;

/** Hang a gate in the wall under this tile, or null if there is no room for one. */
export function hangGate(plan: MapPlan, at: PlanPoint, open: boolean): MapPlan | null {
  return gateInRun(plan, at, open) ?? gateInSide(plan, at, open);
}

/** The tiles of a gate in a side wall, with its porch. */
export const sideGateBox = ({ x, y, out }: SideGate): PlanRect => ({
  x: out > 0 ? x : x - 2,
  y: y - 2,
  w: 3,
  h: SIDE_GATE_HEIGHT + 3,
});
export type SideGate = NonNullable<MapPlan["wall"]["sideGates"]>[number];

function gateInSide(plan: MapPlan, at: PlanPoint, open: boolean): MapPlan | null {
  const { wall } = plan;
  const side = wall.sides.find((s) => s.x === at.x && at.y >= s.y && at.y < s.y + s.h);
  if (!side) return null;
  // A log of wall stays above and below its porch.
  const least = side.y + 2;
  const most = side.y + side.h - SIDE_GATE_HEIGHT - 2;
  const y = Math.min(Math.max(at.y - SIDE_GATE_HEIGHT / 2, least), most);
  if (y < least) return null;
  // The porch steps out of the town: toward the nearer edge of the map.
  const gate: SideGate = { x: side.x, y, out: side.x * 2 < plan.width ? -1 : 1, open };
  return fitsBeside(plan, gate, wall.sideGates ?? [])
    ? { ...plan, wall: { ...wall, sideGates: [...(wall.sideGates ?? []), gate] } }
    : null;
}

function fitsBeside(plan: MapPlan, gate: SideGate, others: readonly SideGate[]): boolean {
  const box = sideGateBox(gate);
  return (
    box.x >= 0 && box.x + box.w <= plan.width && !others.some((g) => overlap(sideGateBox(g), box))
  );
}

/** Turn a side gate's porch to the wall's other side, or null at the map's edge. */
export function turnSideGate(plan: MapPlan, index: number): MapPlan | null {
  const { wall } = plan;
  const gates = wall.sideGates ?? [];
  const turned: SideGate = { ...gates[index]!, out: gates[index]!.out > 0 ? -1 : 1 };
  return fitsBeside(plan, turned, without(gates, index))
    ? { ...plan, wall: { ...wall, sideGates: swap(gates, index, () => turned) } }
    : null;
}

function gateInRun(plan: MapPlan, at: PlanPoint, open: boolean): MapPlan | null {
  // The logs stand two tiles tall, so a click on their tops counts.
  const run = plan.wall.runs.find(
    (r) => (r.y === at.y || r.y === at.y + 1) && at.x >= r.x && at.x < r.x + r.w,
  );
  if (!run) return null;
  const leaves = open ? 2 : 0;
  const x = Math.min(
    Math.max(at.x - GATE_WIDTH / 2, run.x + 1 + leaves),
    run.x + run.w - GATE_WIDTH - 1 - leaves,
  );
  if (x < run.x + 1 + leaves) return null;
  const spread = { x: x - 3, y: run.y, w: GATE_WIDTH + 6, h: 1 };
  if (plan.wall.gates.some((g) => overlap(spread, { x: g.x - 2, y: g.y, w: g.w + 4, h: 1 }))) {
    return null;
  }
  const gate = { x, y: run.y, w: GATE_WIDTH, open };
  return { ...plan, wall: { ...plan.wall, gates: [...plan.wall.gates, gate] } };
}

// ---- fences ----

/** Raise a straight line of fence, joining any of its kind it runs on from. */
export const raiseFence = (plan: MapPlan, a: PlanPoint, b: PlanPoint, kind: string): MapPlan => ({
  ...plan,
  fences: withLine(plan.fences ?? [], a, b, kind),
});

function withLine<T extends FencePlan | MarkingPlan>(
  lines: readonly T[],
  a: PlanPoint,
  b: PlanPoint,
  kind: string,
): (T | (PlanRect & { kind: string }))[] {
  const across = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
  const alike = (f: T) => f.kind === kind && (across ? f.h === 1 : f.w === 1);
  const joined = across
    ? join(
        lines.filter(alike).map((f) => ({ line: f.y, from: f.x, to: f.x + f.w })),
        { line: a.y, from: Math.min(a.x, b.x), to: Math.max(a.x, b.x) + 1 },
      ).map((s) => ({ x: s.from, y: s.line, w: s.to - s.from, h: 1, kind }))
    : join(
        lines.filter(alike).map((f) => ({ line: f.x, from: f.y, to: f.y + f.h })),
        { line: a.x, from: Math.min(a.y, b.y), to: Math.max(a.y, b.y) + 1 },
      ).map((s) => ({ x: s.line, y: s.from, w: 1, h: s.to - s.from, kind }));
  return [...lines.filter((f) => !alike(f)), ...joined];
}

/** Leave this tile out of every fence that crosses it, or null if none does. */
export function openFence(plan: MapPlan, at: PlanPoint): MapPlan | null {
  const fences = plan.fences ?? [];
  const spot = { ...at, w: 1, h: 1 };
  if (!fences.some((fence) => overlap(fence, spot))) return null;
  return {
    ...plan,
    fences: fences.flatMap((fence) => {
      if (!overlap(fence, spot)) return [fence];
      const parts =
        fence.h === 1
          ? [
              { ...fence, w: at.x - fence.x },
              { ...fence, x: at.x + 1, w: fence.x + fence.w - at.x - 1 },
            ]
          : [
              { ...fence, h: at.y - fence.y },
              { ...fence, y: at.y + 1, h: fence.y + fence.h - at.y - 1 },
            ];
      return parts.filter(({ w, h }) => w > 0 && h > 0);
    }),
  };
}

// ---- road markings ----

/** Paint a line, or fill the rectangle between two tiles with a crosswalk. */
export function paintMarking(plan: MapPlan, a: PlanPoint, b: PlanPoint, kind: string): MapPlan {
  const markings = plan.markings ?? [];
  if (MARKINGS.find(({ id }) => id === kind)!.line) {
    return { ...plan, markings: withLine(markings, a, b, kind) };
  }
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  const box = { x, y, w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1 };
  return { ...plan, markings: [...markings, { ...box, kind }] };
}

// ---- picking things up ----

export type Picked =
  | {
      kind:
        | "piece"
        | "building"
        | "area"
        | "deck"
        | "rock"
        | "closed"
        | "picture"
        | "run"
        | "side"
        | "gate"
        | "sideGate"
        | "fence"
        | "marking"
        | "crossing";
      index: number;
    }
  | { kind: "spawn"; index: number };

/** Everything under a tile, the one drawn on top first. */
export function pickAt(plan: MapPlan, at: PlanPoint): Picked[] {
  const spot = { ...at, w: 1, h: 1 };
  const hits: { picked: Picked; row: number }[] = [];
  const add = (kind: Picked["kind"], index: number, row: number) =>
    hits.push({ picked: { kind, index } as Picked, row });
  plan.pieces.forEach((piece, i) => {
    if (!overlap(spot, pieceBox(piece))) return;
    // What stands on something else is in front of it, and what hangs on a building before that.
    if (piece.on) add("piece", i, piece.anchor! + 0.6);
    else add("piece", i, Math.max(piece.y, piece.anchor ?? 0) + 0.5);
  });
  plan.buildings.forEach((building, i) => {
    const rows = partShapes(building)
      .filter(({ walls, roof, deck }) =>
        [...walls, ...roof, ...deck].some(([x, y]) => x === at.x && y === at.y),
      )
      .map(({ row }) => row);
    if (rows.length) add("building", i, Math.max(...rows));
  });
  plan.wall.gates.forEach((g, i) => {
    if (overlap(spot, { x: g.x, y: g.y - 1, w: g.w, h: 2 })) add("gate", i, g.y + 0.3);
  });
  plan.wall.runs.forEach((r, i) => {
    if (overlap(spot, { x: r.x, y: r.y - 1, w: r.w, h: 2 })) add("run", i, r.y + 0.2);
  });
  plan.wall.sideGates?.forEach((g, i) => {
    if (overlap(spot, sideGateBox(g))) add("sideGate", i, at.y + 0.3);
  });
  plan.fences?.forEach((fence, i) => {
    if (overlap(spot, fence)) add("fence", i, at.y + 0.1);
  });
  plan.crossings?.forEach((crossing, i) => {
    // By its ends, or between them. A long rope would otherwise be over everything under it.
    if ([crossing.from, crossing.to].some(({ x, y }) => x === at.x && y === at.y))
      add("crossing", i, 1000.5);
    else if (tilesBetween(crossing).some(({ x, y }) => x === at.x && y === at.y))
      add("crossing", i, crossing.kind === "ladder" || crossing.kind === "rubble" ? 999 : 0);
  });
  plan.wall.sides.forEach((s, i) => {
    if (overlap(spot, { x: s.x, y: s.y, w: 1, h: s.h })) add("side", i, at.y + 0.1);
  });
  plan.areas.forEach((area, i) => {
    if (overlap(spot, area)) add("area", i, spotRow(area));
  });
  plan.spawn.forEach((s, i) => {
    if (s.x === at.x && s.y === at.y) add("spawn", i, 1001);
  });
  plan.rocks.forEach((rock, i) => {
    if (overlap(spot, rock)) add("rock", i, -1);
  });
  plan.decks.forEach((deck, i) => {
    if (overlap(spot, deck)) add("deck", i, -2);
  });
  plan.closed?.forEach((rect, i) => {
    if (overlap(spot, rect)) add("closed", i, -3);
  });
  plan.markings?.forEach((marking, i) => {
    if (overlap(spot, marking)) add("marking", i, -3.5 + i / (4 * plan.markings!.length));
  });
  plan.pictures?.forEach((laid, i) => {
    if (overlap(spot, laid)) add("picture", i, -4 + i / plan.pictures!.length);
  });
  return hits.sort((a, b) => b.row - a.row).map((hit) => hit.picked);
}

export function boxOf(plan: MapPlan, { kind, index }: Picked): PlanRect | null {
  switch (kind) {
    case "piece":
      return plan.pieces[index] ? pieceBox(plan.pieces[index]) : null;
    case "building":
      return plan.buildings[index] ? buildingBox(plan.buildings[index]) : null;
    case "area":
      return plan.areas[index] ?? null;
    case "deck":
      return plan.decks[index] ?? null;
    case "rock":
      return plan.rocks[index] ?? null;
    case "closed":
      return plan.closed?.[index] ?? null;
    case "picture":
      return plan.pictures?.[index] ?? null;
    case "spawn":
      return plan.spawn[index] ? { ...plan.spawn[index], w: 1, h: 1 } : null;
    case "run": {
      const run = plan.wall.runs[index];
      return run ? { x: run.x, y: run.y - 1, w: run.w, h: 2 } : null;
    }
    case "side": {
      const side = plan.wall.sides[index];
      return side ? { x: side.x, y: side.y, w: 1, h: side.h } : null;
    }
    case "gate": {
      const gate = plan.wall.gates[index];
      return gate ? { x: gate.x, y: gate.y - 1, w: gate.w, h: 2 } : null;
    }
    case "sideGate": {
      const gate = plan.wall.sideGates?.[index];
      return gate ? sideGateBox(gate) : null;
    }
    case "fence":
      return plan.fences?.[index] ?? null;
    case "marking":
      return plan.markings?.[index] ?? null;
    case "crossing": {
      const crossing = plan.crossings?.[index];
      return crossing ? boxAround([crossing.from, crossing.to]) : null;
    }
  }
}

/** Where people stand when they come out of a room of this map by its door. */
export const comingOut = (key: string): string => `from-${key}`;

/** A building, or a front drawn as one piece. */
export type House = BuildingRecord | PlanPiece;
const isPiece = (house: House): house is PlanPiece => "prefab" in house;

/** What is picked, if it is a house with a door to walk in by. */
export function houseAt(plan: MapPlan, { kind, index }: Picked): House | undefined {
  if (kind === "building") return plan.buildings[index];
  const piece = kind === "piece" ? plan.pieces[index] : undefined;
  return piece && frontDoor(piece) ? piece : undefined;
}

/** A house's doors, each with the way in that lies on it, if there is one. */
export function doorsOfBuilding(plan: MapPlan, house: House): { door: PlanRect; way?: PlanArea }[] {
  const withWay = (door: PlanRect) => {
    const way = plan.areas.find((area) => area.exit && overlap(area, door));
    return { door, ...(way ? { way } : {}) };
  };
  if (isPiece(house)) {
    const door = frontDoor(house);
    return door ? [withWay(door)] : [];
  }
  const parts = openParts(house, (door) => PIECES[door]);
  const blocks = parts.filter(({ kind }) => kind === "block");
  return parts.flatMap((part) => {
    const name = part.door?.prefab ?? "";
    const art = { w: PIECES[name]?.w ?? 1, centres: name in CENTRED_DOORS };
    const up = part.kind === "block" ? (doorRise(blocks, blocks.indexOf(part), art.w) ?? 0) : 0;
    return buildingDoorways(part, art).map(({ x, y, w }) => withWay({ x, y: y - up, w, h: 1 }));
  });
}

/**
 * What goes where a house goes: the ways into this map's own rooms that lie against
 * it, the spots before it where people come out of them, and what hangs on it.
 */
function belongings(plan: MapPlan, house: House): ReadonlySet<PlanArea | PlanPiece> {
  const box = isPiece(house) ? pieceBox(house) : buildingBox(house);
  const bases = isPiece(house) ? [house.y] : partShapes(house).map(({ row }) => row);
  const waysIn = (one: House) => doorsOfBuilding(plan, one).map(({ way }) => way);
  const own = waysIn(house);
  // A neighbour's front may stand within reach. The way in through it stays there.
  const others = [
    ...plan.buildings,
    ...plan.pieces.filter((piece) => frontDoor(piece) !== undefined),
  ]
    .filter((one) => one !== house)
    .flatMap(waysIn)
    .filter((way) => !own.includes(way));
  const ways = plan.areas.filter(
    (area) =>
      area.exit && placeOf(area.exit.url) && overlap(grow(box, 1), area) && !others.includes(area),
  );
  const outs = ways.map(({ exit }) => comingOut(placeOf(exit!.url)!));
  const spots = plan.areas.filter(
    (area) =>
      area.arrive &&
      outs.some((name) => area.name === name || area.name.startsWith(`${name}-`)) &&
      overlap(grow(box, 3), area),
  );
  const hung = plan.pieces.filter(
    (piece) => bases.includes(piece.anchor!) && overlap(pieceBox(piece), box),
  );
  return new Set([...ways, ...spots, ...hung]);
}

/**
 * Build a building another way. What stands on the roof of a part goes up or down with it, and
 * what hangs on one that is moved goes along. Where there is no wall or no roof left behind it, it
 * goes to the nearest there is. What was on a part that is taken away goes with it.
 */
export function changeBuilding(plan: MapPlan, index: number, next: BuildingRecord): MapPlan {
  const was = plan.buildings[index]!;
  const [before, after] = [assembly(was), assembly(next)];
  // Parts come and go one at a time, and the rest stay as they are.
  const alike = after.map((part) => JSON.stringify(part));
  const nowOf = (i: number): BuildingRecord | undefined =>
    before.length === after.length
      ? after[i]
      : (after[alike.indexOf(JSON.stringify(before[i]))] ?? (i === 0 ? after[0] : undefined));
  const seen = before.map((_, i) => new Set(seenOfPart(was, i).map(({ x, y }) => `${x},${y}`)));
  const [had, has] = [holdsOf([was]), holdsOf([next])];
  const top = (record: BuildingRecord) => Math.min(...buildingShape(record).roof.map(([, y]) => y));
  const moved = (piece: PlanPiece): PlanPiece | null => {
    if (piece.anchor === undefined || piece.on) return piece;
    const isIts = (part: BuildingRecord) =>
      part.y + part.depth - 1 === piece.anchor &&
      piece.x >= part.x &&
      piece.x < part.x + part.width;
    const found = before.findIndex(
      (part, i) => isIts(part) && seen[i]!.has(`${piece.x},${piece.y}`),
    );
    const at = found < 0 && isIts(before[0]!) ? 0 : found;
    if (at < 0) return piece;
    const [from, to] = [before[at]!, nowOf(at)];
    if (!to) return null;
    const foot = pieceFoot(piece);
    const uses: readonly Hold[] = MARK.test(piece.prefab) ? ["flat", "slope"] : ["flat"];
    const onRoof = piece.over && heldBy(had, { ...foot, w: 1, h: 1 }, ["flat", "slope"]);
    const down = to.y + to.depth - (from.y + from.depth);
    const across = down || to.width === from.width ? to.x - from.x : 0;
    const dy = onRoof ? top(to) - top(from) : down;
    const there =
      across || dy || down
        ? { ...piece, x: piece.x + across, y: piece.y + dy, anchor: piece.anchor + down }
        : piece;
    const by: readonly Hold[] = onRoof ? uses : ["wall", "raised"];
    if (!heldBy(had, foot, by)) return there;
    const box = buildingBox(next);
    const near = nearestHeld(has, pieceFoot(there), by, { across: box.w, down: box.h });
    if (!near) return there;
    const { dx, dy: up, row, hold } = near;
    const over = hold !== "wall" || MARK.test(piece.prefab);
    if (!dx && !up && row === there.anchor && over === Boolean(there.over)) return there;
    const { over: _over, ...bare } = there;
    const spot = { x: there.x + dx, y: there.y + up, anchor: row };
    return { ...bare, ...spot, ...(over ? { over } : {}) };
  };
  const now = new Map(plan.pieces.map((piece) => [piece, moved(piece)]));
  for (const [piece, to] of now) {
    if (to !== piece)
      for (const one of carriedBy(plan, piece)) now.set(one, to && along(one, piece, to));
  }
  return {
    ...plan,
    buildings: swap(plan.buildings, index, () => next),
    pieces: plan.pieces.flatMap((piece) => now.get(piece) ?? []),
  };
}

/** A thing that stands on another, once that has gone from one place to the next. */
function along(piece: PlanPiece, from: PlanPiece, to: PlanPiece): PlanPiece {
  const { over: _over, ...bare } = piece;
  return {
    ...bare,
    x: piece.x + to.x - from.x,
    y: piece.y + to.y - from.y,
    anchor: to.over ? to.anchor! : to.y,
    ...(to.over ? { over: true } : {}),
  };
}

/** Put a thing down again this far off, so that it hangs from or stands on what is there. What
 * stands on it comes along. */
export function placeAgain(plan: MapPlan, index: number, dx: number, dy: number): MapPlan {
  const piece = plan.pieces[index]!;
  const { prefab, x, y, w, h, walk } = piece;
  const its = carriedBy(plan, piece);
  const others = plan.pieces.filter((one) => one !== piece && !its.has(one));
  const size = { ...(w === undefined ? {} : { w }), ...(h === undefined ? {} : { h }) };
  const put: PlanPiece = {
    ...placePiece({ ...plan, pieces: others }, prefab, { x: x + dx, y: y + dy }, size),
    ...(walk ? { walk } : {}),
  };
  return {
    ...plan,
    pieces: plan.pieces.map((one) => {
      if (one === piece) return put;
      return its.has(one) ? along(one, piece, put) : one;
    }),
  };
}

/** Move a thing that was put down before. It keeps what it hangs from where nothing here can hold
 * it: a map can come with things on what isn't a building. */
export function movePiece(plan: MapPlan, index: number, dx: number, dy: number): MapPlan {
  const piece = plan.pieces[index]!;
  const shifted = () => movePicked(plan, { kind: "piece", index }, dx, dy);
  if (frontDoor(piece) || (piece.on && !piece.over)) return shifted();
  const next = placeAgain(plan, index, dx, dy);
  if (piece.anchor === undefined || next.pieces[index]!.anchor !== undefined) return next;
  const foot = pieceFoot(piece);
  const isHeld = heldBy(holdsOf(plan.buildings), { ...foot, w: 1, h: 1 }, [
    "wall",
    "raised",
    "flat",
    "slope",
  ]);
  return isHeld || piece.over ? next : shifted();
}

/** What stands on a piece, or hangs from it, and goes where it goes. */
export function carriedBy(plan: MapPlan, carrier: PlanPiece): ReadonlySet<PlanPiece> {
  const box = pieceBox(carrier);
  return new Set(
    plan.pieces.filter(
      (piece) =>
        piece !== carrier && piece.on && isOnThis(piece, carrier) && overlap(pieceBox(piece), box),
    ),
  );
}

export const without = <T>(list: readonly T[], index: number): T[] =>
  list.filter((_, i) => i !== index);
export const swap = <T>(list: readonly T[], index: number, change: (item: T) => T): T[] =>
  list.map((item, i) => (i === index ? change(item) : item));

export function removePicked(plan: MapPlan, { kind, index }: Picked): MapPlan {
  const house = houseAt(plan, { kind, index });
  if (house) {
    // Its doors go with it. The rooms stay, for another door to lead to.
    const its = belongings(plan, house);
    const stays = (one: object) => one !== house && !its.has(one as PlanArea);
    return {
      ...plan,
      buildings: plan.buildings.filter(stays),
      pieces: plan.pieces.filter(stays),
      areas: plan.areas.filter(stays),
    };
  }
  const { wall } = plan;
  switch (kind) {
    case "piece": {
      const gone = plan.pieces[index]!;
      const its = carriedBy(plan, gone);
      return { ...plan, pieces: plan.pieces.filter((one) => one !== gone && !its.has(one)) };
    }
    case "building":
      return plan;
    case "area":
      return { ...plan, areas: without(plan.areas, index) };
    case "deck":
      return { ...plan, decks: without(plan.decks, index) };
    case "rock":
      return { ...plan, rocks: without(plan.rocks, index) };
    case "closed":
      return { ...plan, closed: without(plan.closed ?? [], index) };
    case "picture":
      return { ...plan, pictures: without(plan.pictures ?? [], index) };
    case "spawn":
      return { ...plan, spawn: without(plan.spawn, index) };
    case "side": {
      const side = wall.sides[index]!;
      const sideGates = wall.sideGates?.filter((gate) => !hangsIn(gate, side));
      return {
        ...plan,
        wall: {
          ...wall,
          sides: without(wall.sides, index),
          ...(sideGates ? { sideGates } : {}),
        },
      };
    }
    case "sideGate":
      return { ...plan, wall: { ...wall, sideGates: without(wall.sideGates ?? [], index) } };
    case "fence":
      return { ...plan, fences: without(plan.fences ?? [], index) };
    case "marking":
      return { ...plan, markings: without(plan.markings ?? [], index) };
    case "crossing":
      return { ...plan, crossings: without(plan.crossings ?? [], index) };
    case "gate":
      return { ...plan, wall: { ...wall, gates: without(wall.gates, index) } };
    case "run": {
      const run = wall.runs[index];
      // A gate goes with the wall it hangs in.
      const gates = wall.gates.filter(
        (g) => !run || g.y !== run.y || g.x < run.x || g.x >= run.x + run.w,
      );
      return { ...plan, wall: { ...wall, runs: without(wall.runs, index), gates } };
    }
  }
}

const hangsIn = (gate: SideGate, side: MapPlan["wall"]["sides"][number]): boolean =>
  gate.x === side.x && gate.y >= side.y && gate.y < side.y + side.h;

/** Move a spot, and with a hidden door the wall that opens for it. */
export function shiftArea(area: PlanArea, dx: number, dy: number): PlanArea {
  const at = { ...area, x: area.x + dx, y: area.y + dy };
  const opening = area.lock?.hidden?.opening;
  if (!opening) return at;
  const hidden = {
    ...area.lock!.hidden!,
    opening: { ...opening, x: opening.x + dx, y: opening.y + dy },
  };
  return { ...at, lock: { ...area.lock!, hidden } };
}

export function movePicked(
  plan: MapPlan,
  { kind, index }: Picked,
  dx: number,
  dy: number,
): MapPlan {
  const shift = <T extends PlanPoint>(item: T): T => ({ ...item, x: item.x + dx, y: item.y + dy });
  const shiftPiece = (piece: PlanPiece): PlanPiece => ({
    ...shift(piece),
    ...(piece.anchor === undefined ? {} : { anchor: piece.anchor + dy }),
  });
  const house = houseAt(plan, { kind, index });
  if (house) {
    const its = belongings(plan, house);
    return {
      ...plan,
      buildings: plan.buildings.map((one) => (one === house ? shift(one) : one)),
      pieces: plan.pieces.map((one) => (one === house || its.has(one) ? shiftPiece(one) : one)),
      areas: plan.areas.map((one) => (its.has(one) ? shift(one) : one)),
    };
  }
  const { wall } = plan;
  switch (kind) {
    case "piece": {
      const carrier = plan.pieces[index]!;
      const its = carriedBy(plan, carrier);
      return {
        ...plan,
        pieces: plan.pieces.map((one) => (one === carrier || its.has(one) ? shiftPiece(one) : one)),
      };
    }
    case "building":
      return plan;
    case "area":
      return { ...plan, areas: swap(plan.areas, index, (area) => shiftArea(area, dx, dy)) };
    case "deck":
      return { ...plan, decks: swap(plan.decks, index, shift) };
    case "rock":
      return {
        ...plan,
        rocks: swap(plan.rocks, index, (rock) => ({
          ...shift(rock),
          ...(rock.mouth === undefined ? {} : { mouth: rock.mouth + dx }),
        })),
      };
    case "closed":
      return { ...plan, closed: swap(plan.closed ?? [], index, shift) };
    case "picture":
      return { ...plan, pictures: swap(plan.pictures ?? [], index, shift) };
    case "spawn":
      return { ...plan, spawn: swap(plan.spawn, index, shift) };
    case "run": {
      const run = wall.runs[index]!;
      const its = (g: PlanPoint) => g.y === run.y && g.x >= run.x && g.x < run.x + run.w;
      return {
        ...plan,
        wall: {
          ...wall,
          runs: swap(wall.runs, index, shift),
          gates: wall.gates.map((gate) => (its(gate) ? shift(gate) : gate)),
        },
      };
    }
    case "side": {
      const side = wall.sides[index]!;
      const sideGates = wall.sideGates?.map((gate) => (hangsIn(gate, side) ? shift(gate) : gate));
      return {
        ...plan,
        wall: {
          ...wall,
          sides: swap(wall.sides, index, shift),
          ...(sideGates ? { sideGates } : {}),
        },
      };
    }
    case "sideGate":
      return {
        ...plan,
        wall: {
          ...wall,
          sideGates: swap(wall.sideGates ?? [], index, (g) => ({ ...g, y: g.y + dy })),
        },
      };
    case "fence":
      return { ...plan, fences: swap(plan.fences ?? [], index, shift) };
    case "marking":
      return { ...plan, markings: swap(plan.markings ?? [], index, shift) };
    case "crossing":
      return {
        ...plan,
        crossings: swap(plan.crossings ?? [], index, (one) => ({
          ...one,
          from: shift(one.from),
          to: shift(one.to),
        })),
      };
    case "gate":
      return {
        ...plan,
        wall: { ...wall, gates: swap(wall.gates, index, (g) => ({ ...g, x: g.x + dx })) },
      };
  }
}

/** An id for one more of this kind: "rope-2". */
export function freeCrossingId(crossings: readonly { id: string }[], kind: CrossingKind): string {
  const taken = new Set(crossings.map(({ id }) => id));
  let number = 1;
  while (taken.has(`${kind}-${number}`)) number++;
  return `${kind}-${number}`;
}

/** A new crossing between two tiles. It is named after its kind until somebody names it. */
export function addCrossing(
  plan: MapPlan,
  kind: CrossingKind,
  from: PlanPoint,
  to: PlanPoint,
): MapPlan {
  const { crossings = [] } = plan;
  const id = freeCrossingId(crossings, kind);
  const crossing = { id, kind, name: CROSSING_KINDS[kind], from, to };
  return { ...plan, crossings: [...crossings, crossing] };
}

/** A new area name that is not taken in this place: "way-out-2". */
export function freeAreaName(place: { areas: readonly PlanArea[] }, stem: string): string {
  const taken = new Set(place.areas.map((area) => area.name));
  for (let i = 1; ; i++) {
    const name = i === 1 ? stem : `${stem}-${i}`;
    if (!taken.has(name)) return name;
  }
}

// ---- before it is built ----

export interface Concern {
  text: string;
  at?: PlanPoint;
  /** The room it is in, by its key; the outdoors when absent. */
  room?: string;
  /** What puts it right, when that is not at one spot: a tool, or the map's name. */
  fix?: "way-out" | "arrival" | "name";
}

/**
 * What a player would trip over outdoors: nowhere to arrive, a way out nobody
 * can walk to. `shut` says which tiles the built map keeps walkers off, row by
 * row, and `up` the roofs people walk on. Rooms, and how they join up, are in edit-room.ts.
 */
export function planConcerns(
  plan: MapPlan,
  shut: (x: number, y: number) => boolean,
  up?: WrittenRoofs,
): Concern[] {
  const concerns: Concern[] = [];
  if (!plan.name.trim()) concerns.push({ text: "The map has no name.", fix: "name" });
  if (!plan.spawn.length)
    concerns.push({ text: "There is nowhere for players to arrive.", fix: "arrival" });
  const isShut = shutToStand(shut, up);
  for (const spot of plan.spawn) {
    if (isShut(spot.x, spot.y))
      concerns.push({ text: "Players would arrive inside something.", at: spot });
  }
  concerns.push(...crossingConcerns(plan, isShut));
  if (!plan.areas.some((area) => area.exit))
    concerns.push({ text: "There is no way out yet.", fix: "way-out" });
  return [...concerns, ...walkConcerns(plan, plan.spawn, shut, up)];
}

/** Crossings that nobody can get onto or off. */
function crossingConcerns(
  { crossings = [] }: MapPlan,
  isShut: (x: number, y: number) => boolean,
): Concern[] {
  const starts = new Map<string, string>();
  return crossings.flatMap(({ name, from, to, oneWay }) => {
    const blocked = [from, to].find(({ x, y }) => isShut(x, y));
    if (blocked) return [{ text: `Nobody can stand at this end of "${name}".`, at: blocked }];
    return (oneWay ? [from] : [from, to]).flatMap((at) => {
      const other = starts.get(`${at.x},${at.y}`);
      starts.set(`${at.x},${at.y}`, name);
      return other
        ? [{ text: `"${other}" and "${name}" start on one tile. Move one of them.`, at }]
        : [];
    });
  });
}

/** Which tiles nobody can stand on, also counting the roofs: whoever is put down where one is seen
 * stands on that. */
export function shutToStand(
  shut: (x: number, y: number) => boolean,
  up: WrittenRoofs = NO_ROOFS,
): (x: number, y: number) => boolean {
  const roofs = [...floorsOf(up)].sort(([a], [b]) => b - a).map(([, roof]) => roof);
  return (x, y) => {
    const here = roofs.find(({ floor }) => floor.has(`${x},${y}`));
    return here ? here.solid.has(`${x},${y}`) : shut(x, y);
  };
}

/** Ways out that lead nowhere yet, and spots nobody can walk to from `starts`. */
export function walkConcerns(
  place: Pick<MapPlan, "width" | "height" | "areas" | "crossings">,
  starts: readonly PlanPoint[],
  shut: (x: number, y: number) => boolean,
  up: WrittenRoofs = NO_ROOFS,
): Concern[] {
  const { width, height, areas } = place;
  const floors = floorsOf(up);
  const levels = [0, ...floors.keys()];
  const levelAt = ({ x, y }: PlanPoint) =>
    Math.max(0, ...levels.filter((level) => floors.get(level)?.floor.has(`${x},${y}`)));
  const isShut = (x: number, y: number, level: number) => {
    const roof = floors.get(level);
    return roof ? !roof.floor.has(`${x},${y}`) || roof.solid.has(`${x},${y}`) : shut(x, y);
  };
  const across = waysAcross(
    (place.crossings ?? []).map(({ from, to, oneWay }) => ({
      ...{ from: [from.x, from.y], to: [to.x, to.y] },
      ...(oneWay ? { oneWay } : {}),
    })),
    (x, y) => levelAt({ x, y }),
  );
  const reached = new Set<number>();
  const keyOf = (x: number, y: number, level: number) => (level * height + y) * width + x;
  const queue: (PlanPoint & { level: number })[] = [];
  const step = (x: number, y: number, level: number) => {
    const key = keyOf(x, y, level);
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    if (reached.has(key) || isShut(x, y, level)) return;
    reached.add(key);
    queue.push({ x, y, level });
  };
  for (const spot of starts) step(spot.x, spot.y, levelAt(spot));
  const isEmpty = !reached.size;
  // Whoever comes out of a door up there is on that roof.
  for (const area of areas.filter(({ arrive }) => arrive)) {
    for (const spot of rectTiles(area)) if (levelAt(spot)) step(spot.x, spot.y, levelAt(spot));
  }
  while (queue.length) {
    const { x, y, level } = queue.pop()!;
    step(x + 1, y, level);
    step(x - 1, y, level);
    step(x, y + 1, level);
    step(x, y - 1, level);
    for (const { x: at, foot, low, top, height: high } of up.ladders) {
      if (at !== x) continue;
      if (y === foot && level === low) step(x, top, high);
      if (y === top && level === high) step(x, foot, low);
    }
    for (const to of across({ x, y, level })) step(to.x, to.y, to.level);
  }
  /** Nobody stands in a door that is up on a wall. They stand before it. */
  const isReached = ({ x, y }: PlanPoint) => {
    const door = up.doors.find((one) => one.y === y && x >= one.x && x < one.x + one.w);
    return reached.has(door ? keyOf(x, y + 1, door.height) : keyOf(x, y, levelAt({ x, y })));
  };
  const concerns: Concern[] = [];
  for (const [level, { floor, solid }] of isEmpty ? [] : floors) {
    const cells = [...floor]
      .filter((cell) => !solid.has(cell))
      .map((cell) => cell.split(",").map(Number) as [number, number]);
    if (!cells.length || cells.some(([x, y]) => reached.has(keyOf(x, y, level)))) continue;
    const [x, y] = cells[Math.floor(cells.length / 2)]!;
    concerns.push({
      text: "Nobody can get up to this roof. Give it a ladder or a door.",
      at: { x, y },
    });
  }
  for (const area of areas) {
    const at = { x: area.x, y: area.y };
    if (area.exit && !area.exit.url.trim()) {
      concerns.push({ text: `"${area.name}" does not lead anywhere yet.`, at });
    }
    // A sound can come from inside a forge.
    if (isEmpty || isHeardOnly(area)) continue;
    const walkable = rectTiles(area).some(isReached);
    if (!walkable) concerns.push({ text: `Nobody can walk to "${areaTitle(area)}".`, at });
  }
  return [...concerns, ...doorwayConcerns(areas, shut)];
}

/** A door in a doorway that does not reach the wall on both sides. */
function doorwayConcerns(
  areas: readonly PlanArea[],
  shut: (x: number, y: number) => boolean,
): Concern[] {
  return areas
    .filter(({ lock, exit }) => lock && !exit)
    .filter(({ x, y, w, h }) => {
      const walled = (cells: [number, number][]) => cells.every(([cx, cy]) => shut(cx, cy));
      const down = Array.from({ length: h }, (_, i) => y + i);
      const across = Array.from({ length: w }, (_, i) => x + i);
      return !(
        walled(
          down.flatMap((cy): [number, number][] => [
            [x - 1, cy],
            [x + w, cy],
          ]),
        ) ||
        walled(
          across.flatMap((cx): [number, number][] => [
            [cx, y - 1],
            [cx, y + h],
          ]),
        )
      );
    })
    .map(({ x, y, lock }) => ({
      text: `The door "${lock!.name}" does not fill its doorway. Draw it from wall to wall.`,
      at: { x, y },
    }));
}
