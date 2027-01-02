import type { BuildingRecord } from "../../../../packs/building-bands.ts";
import { PACK_LPCT_ROOFS, PACK_LPCT_VICTORIAN } from "../../../../packs/lpc-imported.ts";
import { LPCR_TERRAIN_COLOR, PACK_LPCR_TERRAIN } from "../../../../packs/lpc-revised.ts";
import { LPCR_ROOFING_PACKS } from "../../../../packs/lpcr-roofing.ts";
import { applyBuildingRecords } from "../../../../src/builder/apply-building-record.ts";
import { RoomBuilder } from "../../../../src/builder.ts";
import { COLLIDER_TILE, MARKER_TILE, SYNTHETIC_PACK } from "../../../../src/synthetic-pack.ts";
import type { TmjMap } from "../../../../src/tmj.ts";
import type { WamEntityCollection, WamFile } from "../../../../src/wam.ts";
import { areaProps, buildWam } from "../../../../src/wam.ts";

// A 3x2 grid of claimable building plots. Each plot's top-left tile +
// its size; sand-floored on a dirt aisle so plots read clearly.
const PLOT_COLS = [2, 11, 20];
const PLOT_ROWS = [2, 11];
const PLOT_W = 7;
const PLOT_H = 6;

/**
 * Build Sandbox — the first PLAYER-building room. A flat yard of six
 * claimable personal-area plots: a player walks onto an empty plot, claims it,
 * and can place/delete props inside it — and ONLY inside it (the map-storage
 * fork enforces per-area edit rights). The room's overlay_policy stays
 * `regenerate`, so plots reset to unclaimed + empty on every deploy — an
 * ephemeral sandbox to validate the fork + zone model. Reachable at
 * /~/maps/sandbox/build-sandbox.wam.
 */
export function buildBuildSandbox(options: {
  lobbyUrl: string;
  entityCollections: readonly WamEntityCollection[];
  /** Constructor building records placed in this room. */
  buildings?: readonly BuildingRecord[];
}): { tmj: TmjMap; wam: WamFile } {
  const W = 30;
  const H = 24;
  const room = new RoomBuilder(W, H);
  room.registerPack(PACK_LPCR_TERRAIN.pack);
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  room.setMapProperty("mapName", "Build Sandbox");
  room.setMapProperty("mapDescription", "Claim a plot and build. Resets each deploy.");
  room.setMapProperty(
    "mapCopyright",
    "Tiles: LPC Revised (OGA-BY 3.0) — credits in ATTRIBUTION.md",
  );

  // Ground: dirt aisles, each claimable plot floored in sand so plots read clearly.
  const ground = room.layer("ground");
  const C = LPCR_TERRAIN_COLOR;
  const base = Array.from({ length: H + 1 }, () => new Array<number>(W + 1).fill(C["Dirt"]!));
  const plots: { name: string; tiles: { x: number; y: number; width: number; height: number } }[] =
    [];
  let n = 0;
  for (const py of PLOT_ROWS) {
    for (const px of PLOT_COLS) {
      n += 1;
      for (let y = py; y < py + PLOT_H; y++) {
        for (let x = px; x < px + PLOT_W; x++) base[y]![x] = C["Sand"]!;
      }
      plots.push({ name: `plot-${n}`, tiles: { x: px, y: py, width: PLOT_W, height: PLOT_H } });
    }
  }
  room.paintCornerTerrain(ground, PACK_LPCR_TERRAIN.pack.name, "Summer Terrain", base);

  // Border + a south spawn well clear of the exit (spawn-on-exit guard).
  room.collideOutline(0, 0, W, H);
  const start = room.addTileLayer("start");
  const markerGid = room.gid(SYNTHETIC_PACK.name, MARKER_TILE);
  start.set(14, 20, markerGid);
  start.set(15, 20, markerGid);
  room.clearCollision(14, H - 1);
  room.clearCollision(15, H - 1);

  // Constructor buildings: register the building packs and
  // stamp each placed record. Registered only when records exist, so a sandbox
  // with no buildings ships no extra tilesets (and its golden is unchanged).
  if (options.buildings?.length) {
    room.registerPack(PACK_LPCT_ROOFS.pack);
    room.registerPack(PACK_LPCT_VICTORIAN.pack);
    for (const pack of LPCR_ROOFING_PACKS) room.registerPack(pack.pack);
    applyBuildingRecords(room, options.buildings);
  }

  const tmj = room.build();
  const wam = buildWam({
    mapUrl: "./build-sandbox.tmj",
    name: "Build Sandbox",
    description: "Claim a plot and build. Resets each deploy.",
    entityCollections: options.entityCollections,
    areas: [
      ...plots.map((plot) => ({
        name: plot.name,
        tiles: plot.tiles,
        // Unowned at build time; any player may claim an empty plot by entering.
        properties: [areaProps.personalArea("dynamic")],
      })),
      {
        name: "exit-to-lobby",
        tiles: { x: 14, y: H - 1, width: 2, height: 1 },
        properties: [areaProps.exit(options.lobbyUrl)],
      },
    ],
  });

  return { tmj, wam };
}
