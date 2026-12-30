import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, posix } from "node:path";
import { assertCatalogSynced, assertCatalogUtilized } from "../packs/catalog.ts";
import { utilizedFolders } from "../packs/shipped.ts";
import type { ProcessedPack } from "../packs/types.ts";
import type { PackCatalogEntry } from "../packs/catalog/schema.ts";
import { REPO_ROOT } from "./env.ts";
import { slugToDistPath } from "./paths.ts";
import type { processAtlases } from "./process-atlases.ts";
import { AUTHOR_TILE_PX, WORLD_DOWNSCALE, WORLD_TILE_PX } from "./tile-size.ts";
import { buildAntechamber, type AntechamberModule } from "./rooms/antechamber.ts";
import { buildBlockout, type BlockoutSpec } from "./rooms/blockout.ts";
import { buildHub } from "./rooms/hub.ts";
import { buildOutpost } from "./rooms/outpost.ts";
import type { BuildingRecord } from "../packs/building-bands.ts";
import { buildBuildSandbox } from "./rooms/sandbox.ts";
import { compileMap } from "./plan/compile-map.ts";
import { townSlug, type MapPlan } from "./plan/map-plan.ts";
import { buildHall, hallBays } from "./rooms/zoo/hall.ts";
import { buildZooLobby } from "./rooms/zoo/lobby.ts";
import { halls } from "./gallery/index.ts";
import { buildLounge } from "./rooms/lounge.ts";
import { buildModuleLobby, type LobbyDoor } from "./rooms/module-lobby.ts";
import { buildTestRoom } from "./rooms/test-room.ts";
import { buildSpatialBotTestRoom, SPATIAL_BOT_TEST_ROOM_PATH } from "./rooms/test/spatial-bot.ts";
import type { GameMaps, RoomOut } from "./game-maps.ts";
import { NO_GAME_ROOMS, useGameRooms, type GameRooms } from "./game-rooms.ts";
import type { PlacedPropSnapshot } from "./light/placed-props.ts";
import { assertRoomValid } from "./validate.ts";
import { NPC_DRIVER_SCRIPT_NAME } from "../client/npc-driver-script.ts";
import { fadingRoofs } from "./roof-fade.ts";
import type { TmjMap, TmjProperty } from "./tmj.ts";
import { writeSyntheticPng } from "./synthetic-pack.ts";
import type { WamFile } from "./wam.ts";
import { PNG } from "pngjs";
import { writePng } from "./process-assets.ts";
import {
  buildLpcCollection,
  removeCollectionManifest,
  writeCollectionManifest,
  type LpcCollectionBuildMode,
} from "./woka-collection.ts";
import {
  renderShippedAttribution,
  shippedAttributionEntries,
  shippedCreditFiles,
} from "./attribution.ts";
import { currentEntityCollections } from "./spec/validate-inputs.ts";
import {
  bakeRoomLight,
  markRoomForScenes,
  composeRoomClientScript,
  hasLightSwitches,
  withBuildFilename,
} from "./room-finish.ts";

export { rewritePackGeometry } from "./pack-geometry.ts";
export {
  composeRoomClientScript,
  makeBuildId,
  stampBuildId,
  withBuildFilename,
  withBuildVersion,
} from "./room-finish.ts";

/**
 * The pure, import-safe build steps: the fs-free
 * lint/geometry/id passes lifted out of build.ts so they can be unit-tested
 * without the DB or a real dist/. No top-level side effects; any fs here is a
 * READ inside a function, never at import.
 */

export type { RoomOut } from "./game-maps.ts";

/**
 * Catalog hygiene lints and the dark-inventory guard. Reads the
 * assets/ folder list, asserts every folder has a catalog row and no stale
 * row, and that each entry's `utilized` flag matches what shipped.ts consumes
 * (THROWS on a dishonest field). Returns the dark-inventory list — folders that
 * are cataloged-active but wired into nothing — for the caller to warn on (it
 * is the debt counter, not an error).
 */
export function runCatalogLints(): { darkInventory: string[] } {
  // perEntry: report EVERY intake gap at once (a multi-folder pull shouldn't be
  // a fix-one-rerun-repeat slog).
  assertCatalogSynced(
    readdirSync(join(REPO_ROOT, "assets"), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name),
    { perEntry: true },
  );
  const darkInventory = assertCatalogUtilized(utilizedFolders(), () => {}, {
    perEntry: true,
  });
  return { darkInventory };
}

/** The zoo bay legend: per hall, the numbered bays and what each proves. */
export type GalleryLegend = Record<string, { n: number; id: string; proves: string }[]>;

/**
 * Assemble every emitted room into `rooms[]`, validating each (assertRoomValid)
 * as it is built. Pure: builds tmj/wam OBJECTS, does no fs (the caller writes
 * dist/ and the zoo legend from the returned data) and does NOT run
 * assertExitsResolve (the caller does, once the set is complete). `legacy`
 * gates the hand-authored hub/outpost/primitive-gallery rooms; `blockoutSpec`,
 * when the caller loaded one, adds the walkable AI-concept blockout. Returns
 * the rooms, the module lobby (its door sensors feed the lobby script), and the
 * gallery legend.
 */
/**
 * Copy the pre-composed prop collection into dist/collections/props/. The collection
 * is a COMPOSED asset (per-prop PNGs cropped from the prop atlases) — like the atlases
 * themselves it is composed on a dev machine (tools/emit-entity-collection.py, needs
 * PIL) and synced to the deploy host; gen must NOT compose it here because the host
 * has no PIL/pnpm. gen copies it so it ships with the WAMs that reference it on every
 * path (gen && upload, or deploy). Fail-closed if it was never composed/synced.
 */
export function stageDrCollection(
  assetsSrc: string,
  distDest: string,
  sourceBytes?: ReadonlyMap<string, Uint8Array>,
): void {
  if (sourceBytes) {
    if (!sourceBytes.has("PropCollection.json")) {
      throw new Error("immutable prop collection snapshot is missing PropCollection.json");
    }
    for (const [relativePath, bytes] of [...sourceBytes].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    )) {
      if (
        relativePath.length === 0 ||
        relativePath !== relativePath.normalize("NFC") ||
        relativePath.includes("\\") ||
        posix.isAbsolute(relativePath) ||
        relativePath
          .split("/")
          .some((segment) => segment === "" || segment === "." || segment === "..")
      ) {
        throw new Error(`immutable prop collection snapshot has unsafe path ${relativePath}`);
      }
      const target = join(distDest, ...relativePath.split("/"));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
    return;
  }
  if (!existsSync(join(assetsSrc, "PropCollection.json"))) {
    throw new Error(
      `prop collection not composed at ${join(assetsSrc, "PropCollection.json")}. Compose it on a ` +
        `dev machine (python3 packages/wa-maps/tools/emit-entity-collection.py assets/lpc-composed/props — ` +
        `needs PIL + every prop atlas) and sync assets/lpc-composed/props/ to the deploy host, alongside ` +
        `the composed atlases in assets/lpc-composed/.`,
    );
  }
  cpSync(assetsSrc, distDest, { recursive: true });
}

export function buildAllRooms(opts: {
  playBaseUrl: string;
  mapsBaseUrl: string;
  viewerUrl: string;
  /** The lobby's doors and the rooms behind them (module-doors.ts). */
  modules: readonly AntechamberModule[];
  legacy: boolean;
  blockoutSpec?: BlockoutSpec;
  /** Constructor building records by room path. The deploy
   * path loads these from the DB; a build with none is byte-identical. */
  roomBuildings?: Record<string, readonly BuildingRecord[]>;
  /** The town from the Maps page. Without one the game's own is built. */
  town?: MapPlan | undefined;
  /** The game whose rooms are built beside the engine's. */
  game?: GameMaps | undefined;
}): {
  rooms: RoomOut[];
  lobby: ReturnType<typeof buildModuleLobby>;
  galleryLegend: GalleryLegend;
} {
  const { playBaseUrl, mapsBaseUrl, viewerUrl, modules, legacy, blockoutSpec } = opts;
  if (opts.game) useGameRooms(opts.game.inEveryRoom);
  const roomBuildings = opts.roomBuildings ?? {};
  const entityCollections = currentEntityCollections(playBaseUrl, mapsBaseUrl);
  const rooms: RoomOut[] = [];

  {
    const { tmj, wam } = buildTestRoom(viewerUrl, entityCollections);
    assertRoomValid("test/generator-test", tmj, wam);
    rooms.push({ path: "test/generator-test", tmj, wam });
  }
  {
    const { tmj, wam } = buildSpatialBotTestRoom({
      backUrl: "../lobby/module-lobby.wam",
      entityCollections,
    });
    assertRoomValid(SPATIAL_BOT_TEST_ROOM_PATH, tmj, wam);
    rooms.push({ path: SPATIAL_BOT_TEST_ROOM_PATH, tmj, wam });
  }

  // The player-building sandbox: six claimable personal-area plots on
  // the full prop palette. Always shipped; overlay_policy=merge preserves claims
  // and furnishings across releases. The map-storage fork makes per-plot editing grief-safe.
  {
    const { tmj, wam } = buildBuildSandbox({
      lobbyUrl: "../lobby/module-lobby.wam",
      entityCollections,
      ...(roomBuildings["sandbox/build-sandbox"]
        ? { buildings: roomBuildings["sandbox/build-sandbox"] }
        : {}),
    });
    assertRoomValid("sandbox/build-sandbox", tmj, wam);
    rooms.push({ path: "sandbox/build-sandbox", tmj, wam });
  }

  // Legacy hand-authored outdoor rooms (hub, outpost) are OFF by default since
  // the placement lints: they predate the depth/conflict rules.
  // Set BUILD_LEGACY_ROOMS=1 to include them. The zoo + galleries are the surface.
  if (legacy) {
    const hub = buildHub({
      viewerUrl,
      lobbyUrl: "../lobby/module-lobby.wam",
      entityCollections,
    });
    assertRoomValid("hub/settlement", hub.tmj, hub.wam);
    rooms.push({ path: "hub/settlement", tmj: hub.tmj, wam: hub.wam });
  }

  // Optional walkable AI-concept blockout (tools/image-blockout.py output).
  if (blockoutSpec) {
    const blockout = buildBlockout(blockoutSpec, {
      hubUrl: "../lobby/module-lobby.wam",
      entityCollections,
    });
    assertRoomValid("demo/blockout", blockout.tmj, blockout.wam);
    rooms.push({ path: "demo/blockout", tmj: blockout.tmj, wam: blockout.wam });
  }

  if (legacy) {
    const outpost = buildOutpost({
      hubUrl: "../hub/settlement.wam",
      entityCollections,
    });
    assertRoomValid("demo/outpost", outpost.tmj, outpost.wam);
    rooms.push({ path: "demo/outpost", tmj: outpost.tmj, wam: outpost.wam });
  }
  const addRoom = ({ path, tmj, wam }: RoomOut) => {
    assertRoomValid(path, tmj as TmjMap, wam as WamFile);
    rooms.push({ path, tmj, wam });
  };
  const town = opts.town
    ? compileMap(opts.town, { slug: townSlug(), entityCollections })
    : opts.game?.town({ entityCollections, buildings: roomBuildings[townSlug()] ?? [] });
  town?.forEach(addRoom);
  opts.game?.rooms({ entityCollections }).forEach(addRoom);
  // The Test Gallery: a zoo LOBBY with a door per hall, and one walkable
  // room per hall of composition cases (bays); assertions live in the tests.
  {
    const zl = buildZooLobby({
      backUrl: "../lobby/module-lobby.wam",
      entityCollections,
    });
    assertRoomValid("zoo/lobby", zl.tmj, zl.wam);
    rooms.push({ path: "zoo/lobby", tmj: zl.tmj, wam: zl.wam });
  }
  const galleryLegend: GalleryLegend = {};
  for (const hall of halls()) {
    const room = buildHall(hall, {
      lobbyUrl: "./lobby.wam",
      entityCollections,
    });
    assertRoomValid(`zoo/${hall}`, room.tmj, room.wam);
    rooms.push({ path: `zoo/${hall}`, tmj: room.tmj, wam: room.wam });
    galleryLegend[hall] = hallBays(hall).map(({ n, case: c }) => ({
      n,
      id: c.id,
      proves: c.proves,
    }));
    console.log(`  zoo/${hall}: ${galleryLegend[hall].length} numbered bays`);
    for (const b of galleryLegend[hall])
      console.log(`    ${String(b.n).padStart(2, "0")}  ${b.id} — ${b.proves}`);
  }

  // The module lobby is the central return room for demos, zoo rooms, and the module
  // rooms behind its doors. Its own way out leads to town, as does the Lounge's.
  const townUrl = `../${townSlug()}.wam`;
  const lobby = buildModuleLobby(modules, { townUrl, entityCollections });
  assertRoomValid("lobby/module-lobby", lobby.tmj, lobby.wam);
  rooms.push({ path: "lobby/module-lobby", tmj: lobby.tmj, wam: lobby.wam });

  const lounge = buildLounge({ townUrl, entityCollections });
  assertRoomValid("lobby/lounge", lounge.tmj, lounge.wam);
  rooms.push({ path: "lobby/lounge", tmj: lounge.tmj, wam: lounge.wam });

  for (const module of modules) {
    const path = slugToDistPath(module.slug);
    const depth = path.split("/").length - 1;
    const lobbyUrl = `${"../".repeat(depth)}lobby/module-lobby.wam`;
    const { tmj, wam } = buildAntechamber(module, {
      lobbyUrl,
      entityCollections,
    });
    assertRoomValid(path, tmj, wam);
    rooms.push({ path, tmj, wam });
  }

  return { rooms, lobby, galleryLegend };
}

/**
 * The folder that has every finished sheet. Maps that staff build later show the pictures from
 * here, and the map maker reads them here (packages/api/src/map-builder/released-art.ts).
 */
export const EVERY_SHEET_FOLDER = "lobby";

export interface MapRuntimeArtifactWriteArgs {
  root: string;
  rooms: RoomOut[];
  processed: ReturnType<typeof processAtlases>;
  lobbyDoors: LobbyDoor[];
  /**
   * Absolute `<app>/chat/panel` URL. When set, the roleplay chat panel opener
   * is composed onto the module-lobby script so the comms co-website opens in the
   * central return room. Omitted in the
   * hermetic compatibility build, which has no app origin.
   */
  chatPanelUrl?: string;
  /** Build id used to version generated room-script references. */
  buildId?: string;
  /** The game's hand-placed props, which cast shadows too. */
  placedProps?: PlacedPropSnapshot;
  /** What the game adds to every room. Default: a town for plain roleplay. */
  inEveryRoom?: GameRooms;
  /** Captured attribution authority for hermetic compatibility builds. */
  mainAttributionBytes?: Uint8Array;
  /** Captured ordered catalog authority for credit targets. */
  creditEntries?: readonly PackCatalogEntry[];
  /**
   * Optional immutable source snapshot keyed by repo-relative `assets/...`
   * paths. Compatibility builds inject verified bytes so credit output cannot
   * drift between input verification and this write; production keeps the
   * existing direct-copy behavior when this is omitted.
   */
  creditSourceBytes?: ReadonlyMap<string, Uint8Array>;
  /** Injectable so compatibility fixtures can stay quiet without changing bytes. */
  log?: (message: string) => void;
}

/**
 * Side-effect-bounded runtime writer shared by production and compatibility
 * fixtures. Every write stays below `root`: room JSON, map-relative processed
 * and synthetic atlases, the lobby script, generated attribution, and nested
 * elected credit files. It deliberately excludes WOKA output and neutral
 * runtime collection data,
 * BUILD_ID, development markers, blockout inputs, upload, and deployment.
 */
export function writeMapRuntimeArtifacts(args: MapRuntimeArtifactWriteArgs): void {
  const {
    root,
    rooms,
    processed,
    lobbyDoors,
    chatPanelUrl,
    buildId,
    placedProps,
    inEveryRoom: game = NO_GAME_ROOMS,
    mainAttributionBytes,
    creditEntries,
    creditSourceBytes,
    log = console.log,
  } = args;
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "ATTRIBUTION.md"), mainAttributionBytes ?? renderShippedAttribution());
  for (const creditFile of shippedCreditFiles(creditEntries ?? shippedAttributionEntries())) {
    const { sourcePath, targetPath } = creditFile;
    const target = join(root, ...targetPath.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    if (creditSourceBytes) {
      const bytes = creditSourceBytes.get(sourcePath);
      if (!bytes) {
        throw new Error(`immutable credit source snapshot is missing ${sourcePath}`);
      }
      writeFileSync(target, bytes);
    } else {
      copyFileSync(join(REPO_ROOT, ...sourcePath.split("/")), target);
    }
  }

  const atlases = new Map(processed.map(({ name, png }) => [name, png]));
  const sheetsUsedIn = new Map<string, Set<string>>();
  for (const room of rooms) {
    const base = join(root, room.path);
    mkdirSync(dirname(base), { recursive: true });

    // Every play room (all but the lobby + spatial-bot, which ship their own base
    // scripts below) receives the movement driver, its map-specific base behavior,
    // and the optional chat panel opener. Most builders do not declare a
    // `script`, so name it after the room and set the property when needed.
    // A town declares its stable script name itself because its NPC behavior
    // exists even in the hermetic build.
    if (room.path !== "lobby/module-lobby" && room.path !== SPATIAL_BOT_TEST_ROOM_PATH) {
      const roomScript = composeRoomClientScript(room.path, {
        lobbyDoors,
        chatPanelUrl,
        game,
        roofs: fadingRoofs(room.tmj as Partial<TmjMap>),
        lights: hasLightSwitches(room.tmj as Partial<TmjMap>),
      });
      if (roomScript) {
        const baseScriptName = `${basename(room.path)}.js`;
        const scriptName = buildId ? withBuildFilename(baseScriptName, buildId) : baseScriptName;
        writeFileSync(join(dirname(base), scriptName), roomScript);
        const tmj = room.tmj as { properties?: TmjProperty[] };
        const props = (tmj.properties ??= []);
        if (!props.some((property) => property.name === "script")) {
          props.push({
            name: "script",
            type: "string",
            value: scriptName,
          });
        }
      }
    }

    const shadows = bakeRoomLight(room, (name) => atlases.get(name), buildId, placedProps);
    if (shadows) writePng(shadows.png, join(dirname(base), shadows.image));
    if (chatPanelUrl) {
      const marks = markRoomForScenes(room, buildId);
      const target = join(dirname(base), marks.image);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, marks.bytes);
    }
    writeFileSync(`${base}.tmj`, JSON.stringify(room.tmj, null, 1));
    writeFileSync(`${base}.wam`, JSON.stringify(room.wam, null, 1));
    const used = sheetsUsedIn.get(dirname(base)) ?? new Set<string>();
    sheetsUsedIn.set(dirname(base), used);
    for (const { name } of (room.tmj as Partial<TmjMap>).tilesets ?? []) used.add(name);
    log(`built ${room.path} (.tmj + .wam)`);
  }
  // Tileset images are map-relative, so each map directory has a copy of those its own maps use.
  for (const [dir, used] of sheetsUsedIn) {
    const syntheticName = buildId ? withBuildFilename("synthetic.png", buildId) : "synthetic.png";
    writeSyntheticPng(join(dir, "tilesets", syntheticName));
    if (dir.endsWith("/test")) continue; // test room stays synthetic-only
    const all = dir === join(root, EVERY_SHEET_FOLDER);
    for (const { name, png } of processed) {
      if (!all && !used.has(name)) continue;
      const baseName = `${name}.png`;
      const fileName = buildId ? withBuildFilename(baseName, buildId) : baseName;
      writePng(png, join(dir, "tilesets", fileName));
    }
  }
  // The module lobby always ships its door-sensor script plus the movement driver
  // (composed with the optional chat panel opener); the spatial-bot full NPC driver
  // ships only when its isolated range is emitted. Both rooms declare their
  // `script` map property in their builders.
  mkdirSync(join(root, "lobby"), { recursive: true });
  const lobbyScriptName = buildId
    ? withBuildFilename("module-lobby.js", buildId)
    : "module-lobby.js";
  writeFileSync(
    join(root, "lobby", lobbyScriptName),
    composeRoomClientScript("lobby/module-lobby", { lobbyDoors, chatPanelUrl, game }),
  );
  if (rooms.some((room) => room.path === SPATIAL_BOT_TEST_ROOM_PATH)) {
    const npcDriverScriptName = buildId
      ? withBuildFilename(NPC_DRIVER_SCRIPT_NAME, buildId)
      : NPC_DRIVER_SCRIPT_NAME;
    writeFileSync(
      join(root, "test", npcDriverScriptName),
      composeRoomClientScript(SPATIAL_BOT_TEST_ROOM_PATH, { lobbyDoors, chatPanelUrl, game }),
    );
  }
}

/**
 * The complete legacy dist sink: canonical map runtime artifacts plus the zoo
 * legend, optional development blockout, WOKAs/runtime collection data,
 * development marker, deployment BUILD_ID, and completion logs. Preserves the
 * exact JSON indentation (tmj/wam indent 1, legend indent 2).
 */
export function writeDist(args: {
  dist: string;
  rooms: RoomOut[];
  processed: ReturnType<typeof processAtlases>;
  galleryLegend: GalleryLegend;
  lobbyDoors: LobbyDoor[];
  buildId: string;
  blockoutSpecPath?: string;
  allowMissingDatabase: boolean;
  moduleCount: number;
  /** Explicitly controls whether ignored/licensed LPC roster inputs are required. */
  lpcCollectionMode: LpcCollectionBuildMode;
  /** Explicit neutral handoff path for the generated LPC roster manifest. */
  lpcManifestPath: string;
  /** Absolute `<app>/chat/panel` URL; composes the chat panel onto the lobby. */
  chatPanelUrl?: string;
  /** The game's hand-placed props, which cast shadows too. */
  placedProps?: PlacedPropSnapshot;
  /** What the game adds to every room. Default: a town for plain roleplay. */
  inEveryRoom?: GameRooms;
  /** Immutable ignored inputs supplied only by hydrated release preparation. */
  creditSourceBytes?: ReadonlyMap<string, Uint8Array>;
  lpcSourceBytes?: ReadonlyMap<string, Uint8Array>;
}): void {
  const {
    dist,
    rooms,
    processed,
    galleryLegend,
    lobbyDoors,
    buildId,
    blockoutSpecPath,
    allowMissingDatabase,
    moduleCount,
    lpcCollectionMode,
    lpcManifestPath,
    chatPanelUrl,
    placedProps,
    inEveryRoom,
    creditSourceBytes,
    lpcSourceBytes,
  } = args;
  mkdirSync(join(dist, "zoo"), { recursive: true });
  writeFileSync(join(dist, "zoo", "legend.json"), JSON.stringify(galleryLegend, null, 2) + "\n");
  writeMapRuntimeArtifacts({
    root: dist,
    rooms,
    processed,
    lobbyDoors,
    chatPanelUrl,
    buildId,
    placedProps,
    inEveryRoom,
    creditSourceBytes,
  });
  if (blockoutSpecPath) {
    const blockoutName = withBuildFilename("blockout.png", buildId);
    copyFileSync(
      join(dirname(blockoutSpecPath), "blockout-tileset.png"),
      join(dist, "demo", "tilesets", blockoutName),
    );
  }
  const developmentOnlyReasons = [
    blockoutSpecPath ? "includes BUILD_BLOCKOUT=1 output" : undefined,
    allowMissingDatabase ? "was generated with WA_MAPS_ALLOW_MISSING_DB=1" : undefined,
  ].filter((reason): reason is string => reason !== undefined);
  if (developmentOnlyReasons.length) {
    writeFileSync(
      join(dist, "DO_NOT_UPLOAD"),
      `Development-only map build: ${developmentOnlyReasons.join("; ")}.\n`,
    );
  }
  // LPC-native roster only; per-character WOKAs derive
  // at runtime on save, not at build time. Clear ignored runtime metadata first so
  // a missing or rejected roster cannot leave a stale collection advertised.
  removeCollectionManifest(lpcManifestPath);
  const wokas = buildLpcCollection(dist, {
    mode: lpcCollectionMode,
    sourceBytes: lpcSourceBytes,
  });
  if (wokas.length > 0) writeCollectionManifest(wokas, lpcManifestPath);
  console.log(`built lobby/module-lobby.js (${lobbyDoors.length} door sensor(s))`);
  writeFileSync(join(dist, "BUILD_ID"), buildId);
  console.log(`buildId ${buildId}`);
  console.log(`dist ready: ${dist} — ${rooms.length} room(s), ${moduleCount} module room(s)`);
}

export { processAtlases } from "./process-atlases.ts";
