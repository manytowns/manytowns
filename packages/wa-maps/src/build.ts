import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readRootEnv, REPO_ROOT } from "./env.ts";
import { ALLOW_MISSING_DB_ENV, fetchRoomBuildings, fetchTown } from "./build-buildings.ts";
import { MODULE_DOORS } from "./module-doors.ts";
import type { BlockoutSpec } from "./rooms/blockout.ts";
import {
  buildAllRooms,
  makeBuildId,
  processAtlases,
  rewritePackGeometry,
  runCatalogLints,
  stageDrCollection,
  stampBuildId,
  writeDist,
} from "./build-lib.ts";
import { shippedPacks } from "../packs/shipped.ts";
import type { GameMaps } from "./game-maps.ts";
import { NO_GAME_ROOMS, useGameRooms } from "./game-rooms.ts";
import { assertExitsResolve, roundTripErrors } from "./validate.ts";
import type { WamFile } from "./wam.ts";
import { currentPublicRuntimeSnapshot } from "./spec/validate-inputs.ts";
import { ensureLpcCollectionManifestBoundary } from "./runtime-artifacts.ts";

/**
 * Emit dist/ ready for map-storage upload. Layout mirrors room URLs:
 * dist/<path>.wam -> /~/maps/<path>.wam (upload directory is "maps").
 * The rooms behind the lobby's doors are always the same ones; the platform's
 * schedule says which module is played in which.
 */
const DIST = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");

/** Load the local blockout only when a caller explicitly opts into dev output. */
export function loadBlockoutSpec(
  blockoutSpecPath: string,
  enabled: boolean,
): BlockoutSpec | undefined {
  if (!enabled) return undefined;
  if (!existsSync(blockoutSpecPath)) {
    throw new Error(`BUILD_BLOCKOUT=1 but no blockout spec exists at ${blockoutSpecPath}`);
  }
  return JSON.parse(readFileSync(blockoutSpecPath, "utf8")) as BlockoutSpec;
}

/** One immutable ignored-input snapshot supplied by V5b-H release preparation. */
export interface HydratedBuildInputs {
  /** Keyed by each `ProcessedPack.source.image` absolute path. */
  atlasSourceBytes: ReadonlyMap<string, Uint8Array>;
  /** Keyed by repository-relative `assets/...` elected credit paths. */
  creditSourceBytes: ReadonlyMap<string, Uint8Array>;
  /** Keyed relative to `packages/wa-maps/.lpc-wokas/`. */
  lpcSourceBytes: ReadonlyMap<string, Uint8Array>;
  /** Keyed relative to `assets/lpc-composed/props/`. */
  mtCollectionSourceBytes: ReadonlyMap<string, Uint8Array>;
  /** Keyed by repository-relative palette/support input paths. */
  supportSourceBytes: ReadonlyMap<string, Uint8Array>;
}

export interface BuildMainOptions {
  hydratedInputs?: HydratedBuildInputs;
  /** Include isolated proof rooms and the art gallery in an explicit development build. */
  diagnostics?: boolean;
}

// Everything side-effecting (env read, DB fetch, lints, room builds, all fs
// writes) runs inside main(), called by the
// game's `gen` script — importing it (for its tests) triggers
// nothing.
export async function main(game: GameMaps | undefined, options: BuildMainOptions = {}) {
  // `gen` owns dist completely. Delete it before reading any impure inputs so a
  // failed generation cannot leave a stale, apparently uploadable build behind.
  rmSync(DIST, { recursive: true, force: true });
  useGameRooms(game?.inEveryRoom ?? NO_GAME_ROOMS);

  const env = readRootEnv();
  const protocol = process.env.PROTOCOL ?? env.PROTOCOL ?? "http";
  const playDomain = process.env.PLAY_DOMAIN ?? env.PLAY_DOMAIN ?? "play.manytowns.localhost";
  const appDomain = process.env.APP_DOMAIN ?? env.APP_DOMAIN ?? "app.manytowns.localhost";
  // The prop collection is served by map-storage (the maps domain). Default
  // mirrors upload.ts's uploadTarget() so preparation + publication agree.
  const mapsDomain = process.env.MAPS_DOMAIN ?? env.MAPS_DOMAIN ?? "maps.manytowns.localhost";
  const mapStorageUrl =
    process.env.MAP_STORAGE_URL ?? env.MAP_STORAGE_URL ?? `${protocol}://${mapsDomain}`;
  // MT_COLLECTION_PATH (validate-inputs.ts) bakes in the "maps" upload directory,
  // so the compiled props URL must match where the release publisher ships it. Fail-closed if a
  // deploy overrides UPLOAD_DIRECTORY, rather than silently 404 the palette.
  const uploadDirectory = process.env.UPLOAD_DIRECTORY ?? env.UPLOAD_DIRECTORY ?? "maps";
  if (uploadDirectory !== "maps") {
    throw new Error(
      `UPLOAD_DIRECTORY="${uploadDirectory}" but the prop collection URL compiles under /maps/; ` +
        "update MT_COLLECTION_PATH in validate-inputs.ts to match before changing the upload directory.",
    );
  }
  const publicRuntime = currentPublicRuntimeSnapshot(
    `${protocol}://${playDomain}`,
    `${protocol}://${appDomain}/characters`,
    mapStorageUrl,
  );
  const viewerUrl = publicRuntime.viewerCharactersUrl;
  // The roleplay chat panel is served on the app origin; compose its opener onto
  // the module-lobby script.
  const chatPanelUrl = new URL("/chat/panel", viewerUrl).href;

  // Constructor buildings placed via the manager: read
  // the records the compiler stamps into each room. Fails closed when it can't,
  // unless WA_MAPS_ALLOW_MISSING_DB says otherwise.
  const roomBuildings = await fetchRoomBuildings();
  // The town as staff last put it in the game from the Maps page. Until they have,
  // the coded one is built.
  const town = await fetchTown();

  // Every player-facing art pack is extruded and shipped
  // at WORLD_TILE_PX. Set both BEFORE any room is built, so toTmjTileset
  // stamps the shipped tile size + extruded margin/spacing/image dims that match
  // the normalized+extruded atlas written below.
  // SINGLE SOURCE OF TRUTH: packs/shipped.ts. build.ts adds the geometry
  // rewrite (normalize to WORLD_TILE_PX + extrude) below; the catalog
  // utilization lint checks the SAME list, so a pack can't ship without a
  // catalog row, nor sit cataloged-active while wired into nothing.
  const ART_PACKS = shippedPacks();
  // Catalog hygiene (build-lib): assets/<->catalog sync + the dark-inventory
  // utilization guard. The returned dark list is the debt counter — warned as
  // one scannable summary, not 23 per-folder lines people learn to ignore.
  const { darkInventory } = runCatalogLints();
  if (darkInventory.length) {
    console.warn(
      `WARN: ${darkInventory.length} active-lpc folders are dark inventory ` +
        `(owned, cataloged, wired into nothing): ${darkInventory.join(", ")}`,
    );
  }

  // Overwrite each pack's emitted geometry to the shipped tile size + assert
  // it's shippable / author-sized / camera-attested (build-lib). MUST run
  // before any room is built (rooms read entry.pack.tileWidth).
  rewritePackGeometry(ART_PACKS);

  // Development-only walkable AI-concept blockout
  // (tools/image-blockout.py output). Merely having an ignored local file must
  // never change the shipping surface; inclusion requires an explicit opt-in.
  const blockoutSpecPath = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    ".blockout",
    "blockout-grid.json",
  );
  const INCLUDE_BLOCKOUT = options.diagnostics === true && process.env.BUILD_BLOCKOUT === "1";
  const blockoutSpec = loadBlockoutSpec(blockoutSpecPath, INCLUDE_BLOCKOUT);
  // Preserve the old opt-in as game input. The engine owns no legacy town plan.
  const LEGACY = process.env.BUILD_LEGACY_ROOMS === "1";

  const { rooms, lobby, galleryLegend } = buildAllRooms({
    playBaseUrl: publicRuntime.playBaseUrl,
    mapsBaseUrl: publicRuntime.mapsBaseUrl,
    viewerUrl,
    modules: MODULE_DOORS,
    legacy: LEGACY,
    diagnostics: options.diagnostics,
    blockoutSpec,
    roomBuildings,
    town,
    game,
  });
  // Cross-room exit check: every exit URL must resolve to a room
  // this build actually emitted — catches dangling back-exits to LEGACY-gated
  // rooms. Runs here because it needs the COMPLETE rooms set.
  assertExitsResolve(rooms as { path: string; wam: WamFile }[]);
  // Legacy round-trip compatibility check. This still roots traversal at the
  // module lobby; the WorldSpec shadow audit separately checks the configured
  // Main Street entry and the complete profile inventory without changing this
  // build's enforcement behavior.
  const traps = rooms.some(({ path }) => path === "lobby/module-lobby")
    ? roundTripErrors(rooms as { path: string; wam: WamFile }[], "lobby/module-lobby")
    : [];
  if (traps.length)
    throw new Error(`one-way trap(s) in the room graph:\n  - ${traps.join("\n  - ")}`);

  // Build fingerprint: stamped into every tmj so a deploy can PROVE the served
  // maps are this build (src/deploy.ts verifies).
  const BUILD_ID = makeBuildId();
  stampBuildId(rooms, BUILD_ID);

  // Tileset atlases (palette-injected): built here, written by writeDist.
  const masterPalettePath = "packages/wa-maps/palette/master-palette.json";
  const liberatedLutPath = "packages/wa-maps/palette/liberated-lut.json";
  const masterPaletteBytes = options.hydratedInputs?.supportSourceBytes.get(masterPalettePath);
  const liberatedLutBytes = options.hydratedInputs?.supportSourceBytes.get(liberatedLutPath);
  if (
    options.hydratedInputs &&
    (masterPaletteBytes === undefined || liberatedLutBytes === undefined)
  ) {
    throw new Error("hydrated build snapshot is missing palette or Liberated LUT bytes");
  }
  const masterPalette = JSON.parse(
    masterPaletteBytes === undefined
      ? readFileSync(new URL("../palette/master-palette.json", import.meta.url), "utf8")
      : Buffer.from(masterPaletteBytes).toString("utf8"),
  ).colors as [number, number, number][];
  const liberatedLut = JSON.parse(
    liberatedLutBytes === undefined
      ? readFileSync(new URL("../palette/liberated-lut.json", import.meta.url), "utf8")
      : Buffer.from(liberatedLutBytes).toString("utf8"),
  ) as {
    source: [number, number, number][];
    target: [number, number, number][];
  };
  const processed = processAtlases(
    ART_PACKS,
    { masterPalette, liberatedLut },
    options.hydratedInputs?.atlasSourceBytes,
  );

  const lpcManifestPath = ensureLpcCollectionManifestBoundary();
  writeDist({
    dist: DIST,
    rooms,
    processed,
    galleryLegend,
    lobbyDoors: lobby.doors,
    buildId: BUILD_ID,
    blockoutSpecPath: INCLUDE_BLOCKOUT ? blockoutSpecPath : undefined,
    allowMissingDatabase: process.env[ALLOW_MISSING_DB_ENV] === "1",
    moduleCount: MODULE_DOORS.length,
    chatPanelUrl,
    placedProps: game?.placedProps,
    inEveryRoom: game?.inEveryRoom,
    lpcCollectionMode: "production-hydrated",
    lpcManifestPath,
    creditSourceBytes: options.hydratedInputs?.creditSourceBytes,
    lpcSourceBytes: options.hydratedInputs?.lpcSourceBytes,
  });

  // Stage the prop collection into dist/collections/props/. Every WAM references it
  // as the third entityCollections entry, so it must ship with the WAMs on EVERY
  // path (generation then frozen release publication). It is a COMPOSED
  // asset like the tilesets: composed on a dev machine (PIL) and synced to the host,
  // then copied here — gen never runs the PIL/pnpm slice tool (the host has neither).
  // Lives UNDER the already-cataloged lpc-composed/ (as a subdir, not a top-level
  // assets/ entry) so the catalog-sync lint doesn't require a separate PACK_CATALOG
  // entry for this derived editor artifact.
  stageDrCollection(
    join(REPO_ROOT, "assets", "lpc-composed", "props"),
    join(DIST, "collections", "props"),
    options.hydratedInputs?.mtCollectionSourceBytes,
  );
}
