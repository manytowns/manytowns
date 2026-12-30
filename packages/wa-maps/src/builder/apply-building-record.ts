import type { BuildingRecord } from "../../packs/building-bands.ts";
import {
  blockWallRows,
  blockWindowLayout,
  buildingWindowLayout,
  ROOF_FLAT,
  ROOF_OWN,
  STOREFRONT_ROWS,
  WALL_VICTORIAN,
  validateBuildingRecord,
} from "../../packs/building-bands.ts";
import { blockFloors } from "../../packs/block-floors.ts";
import { blockIronwork, buildingIronwork } from "../../packs/balconies.ts";
import { CITY_CORNER_PACKS } from "../../packs/bent-walls.ts";
import { isSlope, SLOPED_ROOF_PACKS } from "../../packs/sloped-roofs.ts";
import { PACK_CITY_DAMAGE } from "../../packs/broken-walls.ts";
import {
  assembled,
  assembly,
  blockFronts,
  blockGroup,
  canBend,
  cornerArt,
  damageArt,
  type BlockFront,
} from "../../packs/building-assembly.ts";
import {
  assemblyFault,
  buildingMembers,
  buildingWalks,
  doorRise,
  nearerParts,
  openParts,
  type BuildingMember,
} from "../../packs/building-footprint.ts";
import { FRONT_PREFABS, PACK_BRICK_FRONTS, windowHead } from "../../packs/brick-fronts.ts";
import {
  CENTRED_DOORS,
  PACK_CABIN_DOORS,
  PACK_CABIN_WINDOWS,
  PACK_STEP_DOORS,
  RAISED_WINDOWS,
  STEP_DOORS,
} from "../../packs/cabin-fronts.ts";
import type { RoofWalks } from "../../packs/roof-walks.ts";
import { PACK_CITY_FRONTS } from "../../packs/city-fronts.ts";
import { PACK_CABIN_PORCH } from "../../packs/cabin-porch.ts";
import {
  PACK_LPCT_FENCE_MED,
  PACK_LPCT_ROOFS,
  PACK_LPCT_VICTORIAN,
  PACK_LPCT_WALLS,
} from "../../packs/lpc-imported.ts";
import { PACK_LPCR_BUILDINGS, PACK_LPCR_TERRAIN } from "../../packs/lpc-revised.ts";
import { LPCR_ROOFING_PACKS } from "../../packs/lpcr-roofing.ts";
import { gamePropPacks, gameRoofs, gameTops, gameWalls } from "../game-props.ts";
import { ENGINE_PROP_PACKS, facadePrefab, PROPS } from "../../packs/prop-prefabs.ts";
import type { ProcessedPack } from "../../packs/types.ts";
import type { Prefab } from "./kits.ts";
import type { BrickDoor, BrickWindow } from "./stamps/banded-buildings.ts";
import type { RoomBuilder } from "../builder.ts";

/**
 * Stamp one constructor building RECORD into a room. The
 * record's footprint is a ground plan whose NW tile is (x,y) and whose facade
 * spans `width`; the facade's base row (yBase) sits at the SOUTH edge of the
 * footprint so the building rises northward out of its plan — the "footprint,
 * building above it" semantics the constructor UX locked. `depth` reserves the
 * ground rows behind the facade (future deep footprints); the facade stamp
 * registers its own art extent + collision.
 *
 * The record is re-validated here (defence in depth — the API validates on
 * write, but a stamp on unvalidated data would throw deep in the builder).
 */
export function applyBuildingRecord(room: RoomBuilder, record: BuildingRecord): void {
  const reason = validateBuildingRecord(record);
  if (reason) throw new Error(`applyBuildingRecord: invalid record — ${reason}`);
  const fault = assemblyFault(record);
  if (fault) throw new Error(`applyBuildingRecord: invalid record — ${fault}`);
  // Every door is looked up, also one that another part hides.
  assembly(record).forEach(resolveDoor);
  const members = buildingMembers(assembled(openParts(record, facadePrefab)));
  const [only] = members;
  const walks = buildingWalks(record);
  if (members.length === 1) {
    applyMember(room, only!, walks);
    return;
  }
  for (const member of members) {
    const nearer = nearerParts(members, member);
    room.drawBehind(nearer, () => applyMember(room, member, walks, (row) => nearer(row).drawn));
  }
}

/** Draw what is drawn together of a building. `hidden` says what other parts have in front of what
 * is anchored on a row. */
function applyMember(
  room: RoomBuilder,
  { records }: BuildingMember,
  walks: RoofWalks,
  hidden: (row: number) => ReadonlySet<string> = () => new Set(),
): void {
  const [record] = records as [BuildingRecord];
  if (record.kind === "block") {
    const { cells } = blockGroup(records);
    // Its windows are where they were before any of it came down.
    const whole = blockGroup(records.map(({ damage: _damage, ...one }) => one)).cells;
    const left = new Set(
      cells
        .filter(({ kind, bent, gone }) => kind === "wall" && bent === undefined && !gone)
        .map(({ x, y, of }) => `${of},${x},${y}`),
    );
    const { ladders } = walks;
    room.stampFlatBlocks(
      records.map((one, of) => {
        const hung = resolveDoor(one);
        const door = hung && { ...hung, rowsUp: doorRise(records, of, hung.prefab.w) ?? 0 };
        const row = one.y + one.depth - 1;
        const ladder = ladders.find(
          ({ x, top }) =>
            x === one.x + (one.terrace?.ladder ?? NaN) && top === row - blockWallRows(one),
        );
        const windows = blockWindows(one, blockFronts(one, of, whole), door).filter(
          ({ prefab, col, rowsUp = 0 }) =>
            (!ladder || one.x + col > ladder.x || one.x + col + prefab.w <= ladder.x) &&
            Array.from({ length: prefab.w * prefab.h }, (_, i) => {
              const up = rowsUp + Math.floor(i / prefab.w);
              return `${of},${one.x + col + (i % prefab.w)},${row - up}`;
            }).every((tile) => left.has(tile)),
        );
        return {
          record: one,
          windows,
          ...(door ? { door } : {}),
          ...(ladder ? { ladder } : {}),
        };
      }),
    );
    room.stampIronwork(blockIronwork(records).ironwork);
    return;
  }
  const yBase = record.y + record.depth - 1;
  const door = resolveDoor(record);
  if (record.kind === "timber") {
    applyTimberRecord(room, record, yBase, door);
    return;
  }
  const unseen = hidden(yBase);
  // The stone round a window goes with it.
  const windows = resolveWindows(record, door).filter(({ prefab, col, rowsUp = 0 }) =>
    Array.from({ length: prefab.w * prefab.h }, (_, i) => {
      const [x, y] = [record.x + col + (i % prefab.w), yBase - rowsUp - Math.floor(i / prefab.w)];
      return `${x},${y}`;
    }).every((tile) => !unseen.has(tile)),
  );
  const front = door && brickDoor(record, door);
  if (record.kind === "mansard") {
    room.stampMansardBuilding(record.x, yBase, record.width, {
      roofFamily: record.roofFamily,
      floors: record.floors,
      ...(record.storefront ? { storefront: record.storefront } : {}),
      ...(record.shopLit ? { shopLit: true } : {}),
      ...(front ? { door: front } : {}),
      ...(windows.length ? { windows } : {}),
    });
    room.stampIronwork(buildingIronwork(record));
    return;
  }
  room.stampBandedBuilding(record.x, yBase, record.width, {
    roofRecipe: record.roofRecipe!,
    roofFamily: record.roofFamily,
    floors: record.floors,
    ...(record.storefront ? { storefront: record.storefront } : {}),
    ...(record.shopLit ? { shopLit: true } : {}),
    ...(front ? { door: front } : {}),
    ...(windows.length ? { windows } : {}),
  });
  room.stampIronwork(buildingIronwork(record));
}

function applyTimberRecord(
  room: RoomBuilder,
  record: BuildingRecord,
  yBase: number,
  door: { prefab: Prefab; col: number } | undefined,
): void {
  const window = resolveWindowStyle(record);
  const raised = record.windows && RAISED_WINDOWS[record.windows.prefab];
  const centred = record.door && CENTRED_DOORS[record.door.prefab];
  room.stampTimberBuilding(record.x, yBase, record.width, {
    recipe: record.roofRecipe!,
    roofFamily: record.roofFamily,
    wallFamily: record.floors[0]!.family,
    chimney: PROPS.CHIMNEY_BRICK_BROWN!,
    ...(door ? { door: { ...door, ...(centred ? { centred } : {}) } } : {}),
    ...(window ? { window: { prefab: window, ...(raised ? { raised } : {}) } } : {}),
  });
}

/** The door as a brick front hangs it: up on a step where its picture has room,
 * with the record's sign over it. */
function brickDoor(record: BuildingRecord, door: { prefab: Prefab; col: number }): BrickDoor {
  const { prefab: name, sign } = record.door!;
  // The doors drawn for these fronts already stand a step up.
  const isPlain = !record.storefront && isOwnWall(record.floors[0]!.family);
  const raised =
    (isPlain ? undefined : STEP_DOORS[name]) ?? (name in FRONT_PREFABS ? door.prefab : undefined);
  const board = sign === undefined ? undefined : PROPS[sign];
  if (sign !== undefined && board?.class !== "wall-mount") {
    throw new Error(`applyBuildingRecord: unknown sign "${sign}"`);
  }
  return {
    prefab: raised ?? door.prefab,
    col: door.col,
    ...(raised ? { raised: true } : {}),
    ...(board ? { sign: board } : {}),
  };
}

/** Resolve the record's door name to a stamp prefab, with the checks that
 * need prefab DIMENSIONS (the grammar validated shape only). */
function resolveDoor(record: BuildingRecord): { prefab: Prefab; col: number } | undefined {
  if (!record.door) return undefined;
  const prefab = facadePrefab(record.door.prefab);
  if (!prefab) {
    throw new Error(`applyBuildingRecord: unknown door prefab "${record.door.prefab}"`);
  }
  if (prefab.class !== "wall-mount") {
    throw new Error(`applyBuildingRecord: door "${record.door.prefab}" is not a wall-mount prefab`);
  }
  if (record.door.col + prefab.w > record.width) {
    throw new Error(
      `applyBuildingRecord: door "${record.door.prefab}" (w ${prefab.w}) at col ` +
        `${record.door.col} leaves the ${record.width}-wide facade`,
    );
  }
  return { prefab, col: record.door.col };
}

/** Resolve the record's window STYLE to its wall-mount prefab. */
function resolveWindowStyle(record: BuildingRecord): Prefab | undefined {
  if (!record.windows) return undefined;
  const prefab = facadePrefab(record.windows.prefab);
  if (!prefab) {
    throw new Error(`applyBuildingRecord: unknown window prefab "${record.windows.prefab}"`);
  }
  if (prefab.class !== "wall-mount") {
    throw new Error(
      `applyBuildingRecord: window "${record.windows.prefab}" is not a wall-mount prefab`,
    );
  }
  return prefab;
}

/** Concrete window placements via the shared buildingWindowLayout rule (the
 * same rule the studio ghost mirrors). */
function resolveWindows(
  record: BuildingRecord,
  door: { prefab: Prefab; col: number } | undefined,
): BrickWindow[] {
  const prefab = resolveWindowStyle(record);
  if (!prefab) return [];
  const head = windowHead(record.windows!.prefab, prefab.h);
  return buildingWindowLayout({
    width: record.width,
    wallFloors: record.floors.length,
    storefront: Boolean(record.storefront),
    window: { w: prefab.w, h: prefab.h },
    ...(door ? { door: { col: door.col, w: door.prefab.w } } : {}),
  }).map((p) => {
    const up = p.rowsUp - (record.storefront ? STOREFRONT_ROWS : 0);
    const { family } = record.floors[Math.floor(up / (WALL_VICTORIAN.rowsPerFloor + 1))]!;
    return { prefab, ...p, ...(head === undefined || isOwnWall(family) ? {} : { head }) };
  });
}

/** The same for a flat block, on each stretch of its front that is seen. */
function blockWindows(
  record: BuildingRecord,
  fronts: readonly BlockFront[],
  door: { prefab: Prefab; col: number; rowsUp: number } | undefined,
): BrickWindow[] {
  const prefab = resolveWindowStyle(record);
  if (!prefab) return [];
  return fronts.flatMap(({ col, w, low }) => {
    const wallRows = blockWallRows(record) - low;
    const floors = blockFloors(record, blockWallRows(record))
      .filter(({ to }) => to > low)
      .map(({ from, to }) => ({ from: Math.max(0, from - low), to: to - low }));
    if (prefab.w > w || prefab.h > wallRows) return [];
    const isHere = door && low === door.rowsUp && door.col >= col && door.col < col + w;
    return blockWindowLayout({
      width: w,
      wallRows,
      floors,
      window: { w: prefab.w, h: prefab.h },
      ...(isHere ? { door: { col: door.col - col, w: door.prefab.w, h: door.prefab.h } } : {}),
    }).map((at) => ({ prefab, col: col + at.col, rowsUp: low + at.rowsUp }));
  });
}

/** Whether it is a wall of the game's own, which takes no cut stone. */
const isOwnWall = (family: string): boolean => Object.hasOwn(gameWalls(), family);

/** The art sheets a record is drawn from. */
function buildingPacks(record: BuildingRecord): ProcessedPack[] {
  const packs: ProcessedPack[] =
    record.kind === "timber"
      ? [
          PACK_LPCT_ROOFS,
          PACK_LPCT_WALLS,
          PACK_LPCR_BUILDINGS,
          PACK_LPCR_TERRAIN,
          PACK_LPCT_FENCE_MED,
          PACK_CABIN_PORCH,
          PACK_CABIN_DOORS,
          PACK_CABIN_WINDOWS,
        ]
      : [
          PACK_LPCT_ROOFS,
          PACK_LPCT_VICTORIAN,
          ...LPCR_ROOFING_PACKS,
          PACK_BRICK_FRONTS,
          PACK_STEP_DOORS,
        ];
  const pieces = [
    record.door?.prefab,
    record.door?.sign,
    record.windows?.prefab,
    record.kind === "timber" ? "CHIMNEY_BRICK_BROWN" : undefined,
    ...(record.balconies ?? []).map(({ railing }) => railing),
  ];
  for (const name of pieces) {
    const pack =
      name && [...ENGINE_PROP_PACKS, ...gamePropPacks()].find((p) => p.pack.name === PROPS[name]?.pack);
    if (pack) packs.push(pack);
  }
  const own = [
    ...record.floors.map(({ family }) => (isOwnWall(family) ? gameWalls()[family] : undefined)),
    record.roofRecipe === ROOF_OWN.id ? gameRoofs()[record.roofFamily] : undefined,
    record.kind === "block" ? gameTops()[record.roofFamily] : undefined,
  ];
  packs.push(...gamePropPacks().filter(({ pack }) => own.some((art) => art?.pack === pack.name)));
  if (isOfCity(record) || record.terrace?.ladder !== undefined) packs.push(PACK_CITY_FRONTS);
  const sheets = new Set<string>();
  if (record.kind === "block" && isSlope(record.roofRecipe)) {
    sheets.add(cornerArt(record).top.pack);
  } else if (record.kind === "block" && record.corners && canBend(record)) {
    const { walls, top, edge } = cornerArt(record);
    for (const art of [...walls, top, edge]) if (art) sheets.add(art.pack);
  }
  if (record.ledges) {
    for (const art of cornerArt(record).ledges.slice(0, -1)) sheets.add(art.pack);
  }
  if (sheets.size) {
    const all = [...CITY_CORNER_PACKS, ...SLOPED_ROOF_PACKS, ...gamePropPacks()];
    packs.push(...all.filter(({ pack }) => sheets.has(pack.name)));
  }
  if (record.kind === "block" && record.damage) {
    const sheets = new Set(damageArt(record).map(({ pack }) => pack));
    packs.push(PACK_CITY_DAMAGE, ...gamePropPacks().filter(({ pack }) => sheets.has(pack.name)));
  }
  return packs;
}

/** Whether any of it is drawn from the modern street's sheet. */
const isOfCity = (record: BuildingRecord): boolean =>
  record.roofRecipe === ROOF_FLAT.id ||
  (record.kind === "block" &&
    !record.roofRecipe &&
    !Object.hasOwn(gameTops(), record.roofFamily)) ||
  Boolean((record.storefront && record.shopLit) || record.balconies?.length || record.fireEscape);

/**
 * Stamp a room's full record set in order (later records draw over earlier).
 * Art sheets the room does not carry yet are added first, so any map can take
 * any kind of building and a map without cabins does not load their art.
 */
export function applyBuildingRecords(room: RoomBuilder, records: readonly BuildingRecord[]): void {
  for (const { pack } of records.flatMap(assembly).flatMap(buildingPacks)) {
    if (!room.hasPack(pack.name)) room.registerPack(pack);
  }
  for (const record of records) applyBuildingRecord(room, record);
}
