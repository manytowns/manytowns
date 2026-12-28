import { describe, expect, it } from "vitest";
import { RoomBuilder } from "../src/builder.ts";
import { importedColors, PACK_LPCT_BRICKS } from "../packs/lpc-imported.ts";
import { PACK_LPCR_BRICK_EDGING, PACK_LPCR_TERRAIN } from "../packs/lpc-revised.ts";
import { COLLIDER_TILE, MARKER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import { stampRoom, type DoorSide } from "../src/rooms/interior.ts";
import { brickEdgingKit } from "../src/rooms/wall-kits.ts";
import { areaProps, buildWam } from "../src/wam.ts";
import { reachabilityErrors } from "../src/validate.ts";
import { GID_MASK } from "../src/tmj.ts";
import type { TmjTileLayer } from "../src/tmj.ts";
import { TEST_ENTITY_COLLECTIONS } from "./runtime-fixture.ts";

/**
 * stampRoom / cutDoor structure tests. Art/feel is owner-side (needs the
 * asset atlases + a live walk); what's testable here is STRUCTURE: the wall ring
 * seals, collision is coupled to the painted wall, and a cut door is the only
 * passage — proven by running the enclosure through the reachability lint.
 */

function buildInterior(
  W: number,
  H: number,
  door?: { side: DoorSide; pos: number; width?: number },
) {
  const room = new RoomBuilder(W, H);
  room.registerPack(PACK_LPCR_TERRAIN.pack);
  room.registerPack(PACK_LPCT_BRICKS.pack);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  const BC = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
  const shell = stampRoom(room, {
    x: 0,
    y: 0,
    w: W,
    h: H,
    floor: {
      pack: PACK_LPCT_BRICKS.pack.name,
      wangSet: "Terrains (legacy)",
      color: BC["Pavers_Grey"] ?? 1,
    },
    wall: { pack: PACK_LPCR_TERRAIN.pack.name, wangSet: "Walls", color: 2 },
  });
  const cut = door ? shell.cutDoor(door.side, door.pos, door.width) : undefined;
  const start = room.addTileLayer("start");
  start.set(shell.interior.x, shell.interior.y, room.gid(SYNTHETIC_PACK.name, MARKER_TILE));
  return { room, shell, cut };
}

describe("stampRoom / cutDoor", () => {
  it("resolves the Walls set and scans an interior strictly inside the ring", () => {
    const { shell } = buildInterior(12, 9);
    expect(shell.interior.x).toBeGreaterThan(0);
    expect(shell.interior.y).toBeGreaterThan(0);
    expect(shell.interior.x + shell.interior.w).toBeLessThan(12);
    expect(shell.interior.y + shell.interior.h).toBeLessThan(9);
    expect(shell.interior.w).toBeGreaterThan(0);
    expect(shell.interior.h).toBeGreaterThan(0);
  });

  it("collision is COUPLED to the wall art — no visible wall cell is walkable", () => {
    const { room } = buildInterior(12, 9);
    const tmj = room.build();
    const flat = tmj.layers
      .flatMap((l) => (l.type === "group" ? l.layers : [l]))
      .filter((l): l is TmjTileLayer => l.type === "tilelayer");
    const str = flat.find((l) => l.name === "structures")!;
    const col = flat.find((l) => l.name === "collisions")!;
    // every structures (wall-art) cell must also be a collision cell
    const uncoupled: number[] = [];
    for (let i = 0; i < str.data.length; i++)
      if ((str.data[i]! & GID_MASK) !== 0 && (col.data[i]! & GID_MASK) === 0) uncoupled.push(i);
    expect(uncoupled).toEqual([]);
  });

  it("SEALS: an exit on the intact wall is unreachable (the enclosure works)", () => {
    // whole-map room, no door; put an exit ON the south wall cell.
    const { room } = buildInterior(12, 9);
    const tmj = room.build();
    const wam = buildWam({
      mapUrl: "./x.tmj",
      name: "x",
      entityCollections: TEST_ENTITY_COLLECTIONS,
      areas: [
        {
          name: "blocked",
          tiles: { x: 5, y: 8, width: 2, height: 1 },
          properties: [areaProps.exit("./y.wam")],
        },
      ],
    });
    const errs = reachabilityErrors(tmj, wam);
    expect(errs.length).toBeGreaterThan(0);
    expect(errs[0]).toMatch(/blocked/);
  });

  it("a cut door makes that same exit reachable (door is the only passage)", () => {
    const { room, cut } = buildInterior(12, 9, { side: "s", pos: 5, width: 2 });
    const tmj = room.build();
    const wam = buildWam({
      mapUrl: "./x.tmj",
      name: "x",
      entityCollections: TEST_ENTITY_COLLECTIONS,
      areas: [
        {
          name: "door-out",
          tiles: {
            x: cut!.x,
            y: cut!.y,
            width: cut!.width,
            height: cut!.height,
          },
          properties: [areaProps.exit("./y.wam")],
        },
      ],
    });
    expect(reachabilityErrors(tmj, wam)).toEqual([]);
  });

  it("cutDoor clears collision across the returned threshold cells", () => {
    const { room, cut } = buildInterior(12, 9, { side: "s", pos: 5, width: 2 });
    const tmj = room.build();
    const W = tmj.width;
    const flat = tmj.layers
      .flatMap((l) => (l.type === "group" ? l.layers : [l]))
      .filter((l): l is TmjTileLayer => l.type === "tilelayer");
    const col = flat.find((l) => l.name === "collisions")!;
    for (let dx = 0; dx < cut!.width; dx++) {
      const i = cut!.y * W + (cut!.x + dx);
      expect(col.data[i]! & GID_MASK).toBe(0); // walkable at the threshold
    }
  });
});

/**
 * Nine-slice WallKit path: walls placed EXPLICITLY by ring role from a
 * clean LPC kit, not autotiled. Structure is testable here — the exact kit tile
 * lands in each ring cell, collision stays coupled, and a cut door is the only
 * passage. Visual feel is owner-side (a live walk of the shipped, retoned art).
 */
function buildKitInterior(
  W: number,
  H: number,
  door?: { side: DoorSide; pos: number; width?: number },
) {
  const room = new RoomBuilder(W, H);
  room.registerPack(PACK_LPCR_BRICK_EDGING.pack);
  room.registerPack(PACK_LPCT_BRICKS.pack);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  const BC = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
  const kit = brickEdgingKit("grey");
  const shell = stampRoom(room, {
    x: 0,
    y: 0,
    w: W,
    h: H,
    floor: {
      pack: PACK_LPCT_BRICKS.pack.name,
      wangSet: "Terrains (legacy)",
      color: BC["Pavers_Grey"] ?? 1,
    },
    wall: kit,
  });
  const cut = door ? shell.cutDoor(door.side, door.pos, door.width) : undefined;
  const start = room.addTileLayer("start");
  start.set(shell.interior.x, shell.interior.y, room.gid(SYNTHETIC_PACK.name, MARKER_TILE));
  return { room, shell, cut, kit };
}

describe("stampRoom nine-slice WallKit", () => {
  const flatLayers = (tmj: ReturnType<RoomBuilder["build"]>) =>
    tmj.layers
      .flatMap((l) => (l.type === "group" ? l.layers : [l]))
      .filter((l): l is TmjTileLayer => l.type === "tilelayer");

  it("places the exact kit tile for each ring role — no autotiling", () => {
    const W = 10;
    const H = 8;
    const { room, kit } = buildKitInterior(W, H);
    const tmj = room.build();
    const str = flatLayers(tmj).find((l) => l.name === "structures")!;
    const at = (x: number, y: number) => str.data[y * W + x]! & GID_MASK;
    const g = (id: number) => room.gid(kit.pack, id) & GID_MASK;
    expect(at(0, 0)).toBe(g(kit.nw));
    expect(at(W - 1, 0)).toBe(g(kit.ne));
    expect(at(0, H - 1)).toBe(g(kit.sw));
    expect(at(W - 1, H - 1)).toBe(g(kit.se));
    expect(at(3, 0)).toBe(g(kit.n)); // north edge run
    expect(at(3, H - 1)).toBe(g(kit.s)); // south edge run
    expect(at(0, 3)).toBe(g(kit.w)); // west edge run
    expect(at(W - 1, 3)).toBe(g(kit.e)); // east edge run
    expect(at(3, 3)).toBe(0); // interior carries no wall art
  });

  it("collision stays coupled to the placed wall art", () => {
    const { room } = buildKitInterior(10, 8);
    const tmj = room.build();
    const str = flatLayers(tmj).find((l) => l.name === "structures")!;
    const col = flatLayers(tmj).find((l) => l.name === "collisions")!;
    const uncoupled: number[] = [];
    for (let i = 0; i < str.data.length; i++)
      if ((str.data[i]! & GID_MASK) !== 0 && (col.data[i]! & GID_MASK) === 0) uncoupled.push(i);
    expect(uncoupled).toEqual([]);
  });

  it("seals until a door is cut, then the door is the only passage", () => {
    const sealed = buildKitInterior(12, 9);
    const wamBlocked = buildWam({
      mapUrl: "./x.tmj",
      name: "x",
      entityCollections: TEST_ENTITY_COLLECTIONS,
      areas: [
        {
          name: "blocked",
          tiles: { x: 5, y: 8, width: 2, height: 1 },
          properties: [areaProps.exit("./y.wam")],
        },
      ],
    });
    expect(reachabilityErrors(sealed.room.build(), wamBlocked).length).toBeGreaterThan(0);

    const holed = buildKitInterior(12, 9, { side: "s", pos: 5, width: 2 });
    const wamDoor = buildWam({
      mapUrl: "./x.tmj",
      name: "x",
      entityCollections: TEST_ENTITY_COLLECTIONS,
      areas: [
        {
          name: "door-out",
          tiles: {
            x: holed.cut!.x,
            y: holed.cut!.y,
            width: holed.cut!.width,
            height: holed.cut!.height,
          },
          properties: [areaProps.exit("./y.wam")],
        },
      ],
    });
    expect(reachabilityErrors(holed.room.build(), wamDoor)).toEqual([]);
  });
});
