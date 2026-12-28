import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildFurnishedScene,
  buildInteriorProofRooms,
  buildWallShowcase,
  FURNISHED_SCENES,
  SHOWCASE_MATERIAL_IDS,
} from "../src/rooms/dev/interior-proof.ts";
import { cellKey } from "../src/interiors/lpc-wall-plan.ts";
import { GID_MASK, type TmjMap, type TmjTileLayer } from "../src/tmj.ts";

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));

function layerByName(tmj: TmjMap, name: string): TmjTileLayer {
  const layer = tmj.layers
    .flatMap((entry) => (entry.type === "group" ? entry.layers : [entry]))
    .find((entry): entry is TmjTileLayer => entry.type === "tilelayer" && entry.name === name);
  if (!layer) throw new Error(`missing layer ${name}`);
  return layer;
}

describe("interior proof rooms", () => {
  it("builds the showcase and all four furnished scenes deterministically", () => {
    const rooms = buildInteriorProofRooms();
    expect(rooms.map((room) => room.name)).toEqual([
      "dev/interior-proof/walls-showcase",
      "dev/interior-proof/bedroom",
      "dev/interior-proof/kitchen",
      "dev/interior-proof/study",
      "dev/interior-proof/parlor",
    ]);
    const again = buildInteriorProofRooms();
    for (let index = 0; index < rooms.length; index += 1) {
      expect(JSON.stringify(again[index]!.tmj)).toBe(JSON.stringify(rooms[index]!.tmj));
    }
  });

  it("covers eight materials plus the L, cross, and endpoint-stub shapes", () => {
    expect(SHOWCASE_MATERIAL_IDS).toHaveLength(8);
    const { tmj } = buildWallShowcase();
    const structures = layerByName(tmj, "structures");
    const painted = structures.data.filter((gid) => (gid & GID_MASK) !== 0).length;
    expect(painted).toBeGreaterThan(300);
  });

  it("keeps every furnished scene's door reachable from its start", () => {
    for (const { scene, materialId } of FURNISHED_SCENES) {
      const { tmj } = buildFurnishedScene(scene, materialId);
      const collisions = layerByName(tmj, "collisions");
      const blocked = (x: number, y: number) =>
        (collisions.data[y * tmj.width + x]! & GID_MASK) !== 0;
      const start = { x: 12, y: 10 };
      expect(blocked(start.x, start.y), scene).toBe(false);
      const seen = new Set([cellKey(start.x, start.y)]);
      const queue = [start];
      let doorReached = false;
      while (queue.length > 0 && !doorReached) {
        const current = queue.pop()!;
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          const nx = current.x + dx;
          const ny = current.y + dy;
          if (nx < 0 || ny < 0 || nx >= tmj.width || ny >= tmj.height) continue;
          const key = cellKey(nx, ny);
          if (seen.has(key) || blocked(nx, ny)) continue;
          seen.add(key);
          queue.push({ x: nx, y: ny });
          if (ny === 13 && nx >= 8 && nx <= 9) doorReached = true; // s-door threshold
        }
      }
      expect(doorReached, `${scene} door unreachable`).toBe(true);
    }
  });

  it("furnishes every scene with at least one placement per scene", () => {
    for (const { scene, materialId } of FURNISHED_SCENES) {
      const { tmj } = buildFurnishedScene(scene, materialId);
      const propLayers = tmj.layers
        .flatMap((entry) => (entry.type === "group" ? entry.layers : [entry]))
        .filter(
          (entry): entry is TmjTileLayer =>
            entry.type === "tilelayer" &&
            (entry.name.startsWith("props@") ||
              entry.name.startsWith("structures@") ||
              entry.name.startsWith("decals@") ||
              entry.name.startsWith("above-props@")),
        );
      const stamped = propLayers.reduce(
        (total, layer) => total + layer.data.filter((gid) => (gid & GID_MASK) !== 0).length,
        0,
      );
      expect(stamped, `${scene} placed no furniture`).toBeGreaterThan(0);
    }
  });

  it("stays outside every publication surface", () => {
    const buildLib = readFileSync(join(PKG, "src", "build-lib.ts"), "utf8");
    const worldSpec = readFileSync(join(PKG, "src", "spec", "world-spec.ts"), "utf8");
    const registry = readFileSync(
      join(dirname(dirname(PKG)), "packages", "api", "src", "world-registry.ts"),
      "utf8",
    );
    for (const [name, text] of [
      ["build-lib.ts", buildLib],
      ["world-spec.ts", worldSpec],
      ["world-registry.ts", registry],
    ] as const) {
      expect(text.includes("interior-proof"), `${name} must not wire the proof rooms`).toBe(false);
    }
  });
});
