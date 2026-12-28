/**
 * What a compiled room still needs before the game can serve it: its build id,
 * its client script and its baked light. The release build and the map builder
 * (plan/bundle.ts) both finish their rooms here.
 */
import { posix } from "node:path";
import { PNG } from "pngjs";
import { emitChatPanelScript } from "../client/chat-panel-script.ts";
import { emitHostedGameScript } from "../client/hosted-game-script.ts";
import { emitLobbyScript } from "../client/lobby-script.ts";
import { emitNpcDriverScript } from "../client/npc-driver-script.ts";
import { emitNpcMovementDriverScript } from "../client/npc-movement-driver-script.ts";
import { emitNpcScript } from "../client/npc-script.ts";
import { emitRoofFadeScript } from "../client/roof-fade-script.ts";
import type { GameRooms } from "./game-rooms.ts";
import { bakeLight, isLightMode, LIGHT_MODE_PROPERTY, type TmjLike } from "./light/bake.ts";
import { placedSprites, type PlacedPropSnapshot } from "./light/placed-props.ts";
import { LIGHT_SWITCHES_VARIABLE, ROOM_LIGHT_PROPERTY, roomLightFor } from "./light/room-light.ts";
import { lightTilesByTileset } from "./light/sources.ts";
import { MODULE_DOORS } from "./module-doors.ts";
import type { FadingRoof } from "./roof-fade.ts";
import { townSlug } from "./plan/map-plan.ts";
import { SPATIAL_BOT_TEST_ROOM_PATH } from "./rooms/test/spatial-bot.ts";
import { addSceneMarks, SCENE_MARKS_TILESET, sceneMarksPng } from "./scene-marks.ts";
import { syntheticPngBytes } from "./synthetic-pack.ts";
import type { TmjMap, TmjProperty } from "./tmj.ts";

/**
 * A per-run build fingerprint (ISO timestamp + pid), stamped into every tmj so
 * a deploy can PROVE the served maps are this build (src/deploy.ts verifies).
 * `now`/`pid` are injectable for deterministic tests.
 */
export function makeBuildId(now: Date = new Date(), pid: number = process.pid): string {
  return `${now.toISOString().replace(/[:.]/g, "-")}-${pid.toString(36)}`;
}

/** Attach one cache-busting build id without changing the underlying relative path. */
export function withBuildVersion(url: string, buildId: string): string {
  const [withoutFragment, fragment] = url.split("#", 2);
  const [path, query = ""] = withoutFragment!.split("?", 2);
  const params = new URLSearchParams(query);
  params.set("v", buildId);
  return `${path}?${params.toString()}${fragment === undefined ? "" : `#${fragment}`}`;
}

/** Put the build id in a bundled asset's physical filename for map-storage validation. */
export function withBuildFilename(path: string, buildId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(buildId)) {
    throw new Error(`build id is not filename-safe: ${buildId}`);
  }
  if (path.includes("?") || path.includes("#")) {
    throw new Error(`bundled asset path must not contain a query or fragment: ${path}`);
  }
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  if (dot <= slash || dot === path.length - 1) {
    throw new Error(`bundled asset path must have a file extension: ${path}`);
  }
  return `${path.slice(0, dot)}.${buildId}${path.slice(dot)}`;
}

/**
 * Stamp the buildId and version every mutable runtime reference in place.
 *
 * The public map host permits browsers to retain PNGs for hours. A stable image
 * URL can therefore combine a new TMJ grid with an old atlas, corrupting every
 * rendered tile. The WAM must select this build's TMJ, and that TMJ must select
 * this build's tileset and room-script bytes.
 */
export function stampBuildId(
  rooms: readonly { tmj: unknown; wam: unknown }[],
  buildId: string,
): void {
  for (const room of rooms) {
    const tmj = room.tmj as {
      properties?: { name: string; type: string; value: string }[];
      tilesets?: { image: string }[];
    };
    (tmj.properties ??= []).push({
      name: "buildId",
      type: "string",
      value: buildId,
    });
    for (const property of tmj.properties) {
      if (property.name === "script" && typeof property.value === "string") {
        property.value = withBuildFilename(property.value, buildId);
      }
    }
    for (const tileset of tmj.tilesets ?? []) {
      tileset.image = withBuildFilename(tileset.image, buildId);
    }
    const wam = room.wam as { mapUrl?: unknown };
    if (typeof wam.mapUrl === "string") {
      wam.mapUrl = withBuildVersion(wam.mapUrl, buildId);
    }
  }
}

/**
 * Compose a room's client script: its base behaviour (the
 * module-lobby doors, the town's registry-backed NPC areas, or the
 * spatial-bot NPC driver), the production-safe NPC movement driver, and the
 * roleplay chat panel opener. Every player-facing room gets the movement driver
 * except the isolated spatial-bot range, which keeps the full NPC driver alone.
 * The opener, the script that follows a hosted game, and the game's own are only added when
 * `chatPanelUrl` is set (production -- the hermetic compatibility build omits it). A room with roofs that clear for a
 * walker under them (roof-fade.ts) gets the script that does it; a room with
 * none gets nothing added.
 */
export function composeRoomClientScript(
  roomPath: string,
  opts: {
    lobbyDoors: Parameters<typeof emitLobbyScript>[0];
    chatPanelUrl?: string;
    /** What the game adds to every room. */
    game: GameRooms;
    /** Roofs of this room that clear for a walker under them (roof-fade.ts). */
    roofs?: readonly FadingRoof[];
    /** The room has lights to switch, so staff get a button for them. */
    lights?: boolean;
  },
): string {
  const baseScript =
    roomPath === "lobby/module-lobby"
      ? emitLobbyScript(opts.lobbyDoors)
      : roomPath === townSlug()
        ? emitNpcScript(
            opts.chatPanelUrl
              ? new URL("/chat/npcs.json", opts.chatPanelUrl).href
              : "/chat/npcs.json",
          )
        : roomPath === SPATIAL_BOT_TEST_ROOM_PATH
          ? emitNpcDriverScript()
          : "";
  const movementScript =
    roomPath === SPATIAL_BOT_TEST_ROOM_PATH ? "" : emitNpcMovementDriverScript();
  const panelScript = opts.chatPanelUrl
    ? emitChatPanelScript(opts.chatPanelUrl, { lights: opts.lights, game: opts.game })
    : "";
  const gameScript = opts.chatPanelUrl
    ? emitHostedGameScript(opts.chatPanelUrl.replace(/\/panel$/, ""), {
        game: opts.game,
        table: MODULE_DOORS.some(({ slug }) => slug === `maps/${roomPath}.wam`),
      })
    : "";
  const chatUrl = JSON.stringify(opts.chatPanelUrl?.replace(/\/panel$/, ""));
  const ownScripts = opts.chatPanelUrl
    ? opts.game.scripts.map((script) => `(${script})(${chatUrl});\n`)
    : [];
  const roofScript = opts.roofs?.length ? emitRoofFadeScript(opts.roofs) : "";
  return [baseScript, movementScript, panelScript, gameScript, ...ownScripts, roofScript]
    .filter(Boolean)
    .join("\n");
}

export function hasLightSwitches(tmj: Partial<TmjMap>): boolean {
  return (tmj.layers ?? []).some(
    (layer) =>
      layer.type === "objectgroup" &&
      layer.objects.some(
        ({ name, type }) => type === "variable" && name === LIGHT_SWITCHES_VARIABLE,
      ),
  );
}

/** Where a picture made for one room goes, under the build's name if the room has one. */
function ownPicture(
  tileset: string,
  properties: readonly TmjProperty[],
  buildId: string | undefined,
): string {
  const image = `tilesets/${tileset}.png`;
  const stamped = buildId !== undefined && properties.some(({ name }) => name === "buildId");
  return stamped ? withBuildFilename(image, buildId) : image;
}

/** Lay the ground action mode draws on (scene-marks.ts). Its picture comes back to be stored. */
export function markRoomForScenes(
  room: { tmj: unknown },
  buildId: string | undefined,
): { image: string; bytes: Buffer } {
  const tmj = room.tmj as TmjMap;
  const image = ownPicture(SCENE_MARKS_TILESET, tmj.properties ?? [], buildId);
  addSceneMarks(tmj, image);
  return { image, bytes: sceneMarksPng() };
}

/** The tileset holding a room's own baked shadows. */
export const shadowTilesetName = (roomPath: string): string => `${posix.basename(roomPath)}-light`;

/**
 * Bake the shadows of a room that asks for light with the `lightMode` map
 * property (light/bake.ts), and list its lights for the game client
 * (light/room-light.ts). The shadow picture is the room's own and comes back to
 * be stored beside the room at `image`; null when the room asks for no light.
 * `atlas` finds a tileset's finished picture by the tileset's name.
 */
export function bakeRoomLight(
  room: { path: string; tmj: unknown },
  atlas: (tileset: string) => PNG | undefined,
  buildId: string | undefined,
  /** The game's hand-placed props, by room path. */
  placedProps: PlacedPropSnapshot = {},
): { image: string; png: PNG } | null {
  const tmj = room.tmj as TmjLike & { properties?: TmjProperty[] };
  const properties = tmj.properties ?? [];
  const mode = properties.find((property) => property.name === LIGHT_MODE_PROPERTY)?.value;
  if (!isLightMode(mode)) return null;
  const name = shadowTilesetName(room.path);
  const image = ownPicture(name, properties, buildId);
  let synthetic: PNG | undefined;
  const columns = new Map(tmj.tilesets.map((tileset) => [tileset.name, tileset.columns]));
  const baked = bakeLight(
    tmj,
    (tileset) =>
      atlas(tileset.name) ??
      (tileset.name.startsWith("synthetic")
        ? (synthetic ??= PNG.sync.read(syntheticPngBytes()))
        : undefined),
    lightTilesByTileset((tileset) => columns.get(tileset)),
    // Hand-placed props, from the tracked snapshot, cast shadows too.
    placedSprites(placedProps[room.path] ?? [], atlas),
    { name, image },
    mode,
  );
  const png = new PNG({ width: baked.atlas.width, height: baked.atlas.height });
  png.data = Buffer.from(baked.atlas.data);
  properties.push({
    name: ROOM_LIGHT_PROPERTY,
    type: "string",
    value: JSON.stringify(roomLightFor(tmj.tilesets, baked, mode)),
  });
  return { image, png };
}
