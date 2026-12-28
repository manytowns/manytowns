import { posix } from "node:path";
import { shippedPacks } from "@manytowns/wa-maps/packs/shipped.ts";
import { mergeOverlay, type OverlayWam } from "@manytowns/wa-maps/tools/merge-overlays.ts";
import {
  bundleMapPlan,
  isBuiltRoomOf,
  MapPlanError,
  type BundleOptions,
  type MapBundle,
} from "@manytowns/wa-maps/src/plan/bundle.ts";
import type { BuiltDoor } from "@manytowns/wa-maps/src/plan/built-doors.ts";
import type { MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import { makeBuildId } from "@manytowns/wa-maps/src/room-finish.ts";
import { currentEntityCollections } from "@manytowns/wa-maps/src/spec/validate-inputs.ts";
import { fetchServedMaps, fetchServedWam, mapStorageRoot, servedWamUrl } from "../served-wam.ts";
import { readArt, releasedArt } from "./released-art.ts";
import { zipFiles } from "./zip.ts";

const UPLOAD_DEADLINE_MS = 120_000;

/** The game a map is built for. */
export interface BuildTarget {
  internalMapStorageUrl: string;
  mapStorageAuthenticationToken: string;
  publicMapStorageUrl: string;
  playUrl: string;
  appExternalUrl: string;
}

export interface BuildMapJob extends BuildTarget {
  slug: string;
  plan: MapPlan;
  /** Draws from the release's own art where it lies, with no copy in the map's folder. Only
   * for a map that is gone before the next release moves that art. */
  sharesArt?: boolean;
  /** The game's hand-placed props, which cast shadows too. */
  placedProps?: BundleOptions["placedProps"];
  /** What the game adds to every room. */
  game: BundleOptions["game"];
}

export interface BuiltMap {
  buildId: string;
  rooms: { path: string; name: string; description: string }[];
  /** Its locked doors. They are nowhere in the files. */
  doors: BuiltDoor[];
}

/** Why a map did not reach the game, in words for the person building it. */
export class BuildMapError extends Error {
  override name = "BuildMapError";
}

type Workshop = Omit<BundleOptions, "slug" | "plan">;

/** What every build needs: the maps there are, and the art the game is serving. */
async function openWorkshop(
  job: BuildTarget & Pick<BuildMapJob, "game">,
  fetchImpl: typeof fetch,
): Promise<{ served: Set<string>; art: (tileset: string) => URL; options: Workshop }> {
  let served: Set<string>;
  let art: (tileset: string) => URL;
  try {
    served = new Set(await fetchServedMaps(job, fetchImpl));
    art = await releasedArt(job, fetchImpl);
  } catch (error) {
    throw new BuildMapError("The game's map storage did not answer. Try again in a minute.", {
      cause: error,
    });
  }
  return {
    served,
    art,
    options: {
      buildId: makeBuildId(),
      chatPanelUrl: new URL("/chat/panel", job.appExternalUrl).href,
      game: job.game,
      entityCollections: currentEntityCollections(job.playUrl, job.publicMapStorageUrl),
      hasRoom: (path) => served.has(path),
      atlas: async (tileset) => {
        try {
          return await readArt(job, art(tileset), fetchImpl);
        } catch (error) {
          throw new BuildMapError(`The game's art "${tileset}" could not be read.`, {
            cause: error,
          });
        }
      },
    },
  };
}

/** Say what is wrong with a map in words for whoever pressed the button. */
async function inWords<T>(bundle: Promise<T>): Promise<T> {
  try {
    return await bundle;
  } catch (error) {
    if (error instanceof MapPlanError) throw new BuildMapError(error.message, { cause: error });
    throw error;
  }
}

/** Places a player has made their own, by the area's id. */
function claimedIn({ areas = [] }: OverlayWam): Map<unknown, string> {
  const owned = areas.filter(({ properties }) =>
    properties?.some(
      ({ type, ownerId }) => type === "personalAreaPropertyData" && typeof ownerId === "string",
    ),
  );
  return new Map(owned.map(({ id, name }) => [id, String(name ?? "")]));
}

/** A home that is moved, resized or taken away has nobody in it any more. */
function assertNobodyMovedOut(room: string, now: OverlayWam, next: OverlayWam = {}): void {
  const kept = claimedIn(next);
  const lost = [...claimedIn(now)].find(([id]) => !kept.has(id));
  if (!lost) return;
  throw new BuildMapError(
    `"${lost[1]}" in "${room}" belongs to a player. Put it back as it was, or end their claim on the Players page first.`,
  );
}

/** A room that keeps its address among the released ones, where nothing can be uploaded
 * as a folder: its own file is changed in place, after its map is there. */
interface RoomInPlace {
  path: string;
  name: string;
  wam: OverlayWam;
  /** What is there now, or null for a new room. */
  now: OverlayWam | null;
}

/** A house of homes is on the list the last release brought, and only a release changes it. */
function assertHomesAsReleased({ name, wam, now }: RoomInPlace): void {
  const homes = (room: OverlayWam | null) =>
    (room?.vendor as { manytowns?: { plotType?: unknown } } | undefined)?.manytowns?.plotType;
  if (homes(wam) === homes(now)) return;
  throw new BuildMapError(
    `"${name}" would be a new place for homes in the town, and those only come with a game release. Leave it out for now.`,
  );
}

/**
 * The files to upload, and the rooms to change in place. Whatever staff placed in the
 * rooms from inside the game stays.
 */
async function zipBundle(
  job: BuildMapJob,
  bundle: MapBundle,
  served: ReadonlySet<string>,
  fetchImpl: typeof fetch,
): Promise<{ zip: Buffer; inPlace: RoomInPlace[] }> {
  // Never build over work staff did in the game that could not be read.
  const inGame = async (path: string, name: string): Promise<OverlayWam> => {
    try {
      return (await fetchServedWam(job, path, fetchImpl)) as unknown as OverlayWam;
    } catch (error) {
      throw new BuildMapError(
        `What is in "${name}" in the game could not be read, so nothing was changed.`,
        { cause: error },
      );
    }
  };
  const files = new Map(bundle.files);
  const inPlace: RoomInPlace[] = [];
  for (const room of bundle.rooms) {
    const { path, name } = room;
    let wam = room.wam as unknown as OverlayWam;
    const now = served.has(path) ? await inGame(path, name) : null;
    if (now) {
      wam = mergeOverlay(wam, now, "merge");
      assertNobodyMovedOut(name, now, wam);
    }
    if (path.startsWith(`${bundle.directory}/`)) {
      files.set(path.slice(bundle.directory.length + 1), Buffer.from(JSON.stringify(wam)));
      continue;
    }
    const change = { path, name, wam, now };
    assertHomesAsReleased(change);
    inPlace.push(change);
  }
  const still = new Set(bundle.rooms.map(({ path }) => path));
  for (const path of served) {
    if (!isBuiltRoomOf(job.slug, path) || still.has(path)) continue;
    const now = await inGame(path, path);
    assertNobodyMovedOut((now.metadata as { name?: string } | undefined)?.name ?? path, now);
  }
  return { zip: zipFiles(files), inPlace };
}

/**
 * Points a bundle's maps at the release's art and leaves the copies out. Visitors have that
 * art already, and a town is a few hundred kilobytes instead of twenty megabytes.
 *
 * Map storage refuses a .tmj whose pictures aren't in the same zip, so these go in as .map,
 * which is served as JSON all the same.
 */
export function shareArt(bundle: MapBundle, pathOf: (tileset: string) => string): MapBundle {
  const files = new Map(bundle.files);
  const drawnBefore = new Set(shippedPacks().map(({ pack }) => pack.name));
  for (const [file, bytes] of bundle.files) {
    if (!file.endsWith(".tmj")) continue;
    const folder = posix.dirname(file);
    const tmj = JSON.parse(Buffer.from(bytes).toString("utf8")) as {
      tilesets: { name: string; image: string }[];
    };
    for (const tileset of tmj.tilesets) {
      // Its light and the like are drawn for the map itself.
      if (!drawnBefore.has(tileset.name)) continue;
      files.delete(posix.join(folder, tileset.image));
      tileset.image = posix.relative(posix.join(bundle.directory, folder), pathOf(tileset.name));
    }
    files.delete(file);
    files.set(file.replace(/\.tmj$/u, ".map"), Buffer.from(JSON.stringify(tmj)));
  }
  const rooms = bundle.rooms.map((room) => ({
    ...room,
    wam: { ...room.wam, mapUrl: room.wam.mapUrl.replace(/\.tmj(?=$|\?)/u, ".map") },
  }));
  return { ...bundle, files, rooms };
}

const roomsOf = (bundle: MapBundle): BuiltMap["rooms"] =>
  bundle.rooms.map(({ path, name, description }) => ({ path, name, description }));

/** Areas map storage adds a lock to when it reads an older file, so what it compares with
 * is not what it sent. */
const LOCKED_WHEN_READ = new Set(["livekitRoomProperty", "jitsiRoomProperty", "speakerMegaphone"]);

/** Change one room where it is, unless somebody changed it since it was read. */
async function changeInPlace(
  job: BuildTarget,
  { path, name, wam, now }: RoomInPlace,
  fetchImpl: typeof fetch,
): Promise<void> {
  const init: RequestInit = {};
  const headers: Record<string, string> = {
    Authorization: `Bearer ${job.mapStorageAuthenticationToken}`,
  };
  if (now) {
    const { areas = [], entities } = now;
    const same = !areas.some(({ properties }) =>
      properties?.some(({ type }) => LOCKED_WHEN_READ.has(String(type))),
    );
    init.method = "PATCH";
    headers["Content-Type"] = "application/json-patch+json";
    init.body = JSON.stringify([
      ...(entities ? [{ op: "test", path: "/entities", value: entities }] : []),
      ...(same ? [{ op: "test", path: "/areas", value: areas }] : []),
      ...Object.entries(wam).map(([key, value]) => ({ op: "add", path: `/${key}`, value })),
    ]);
  } else {
    const form = new FormData();
    form.set("file", new Blob([JSON.stringify(wam)], { type: "application/json" }), "room.wam");
    init.method = "PUT";
    init.body = form;
  }
  const again = `"${name}" was not changed, and the rest of the map may be ahead of it. Put the map in the game again.`;
  let response: Response;
  try {
    response = await fetchImpl(servedWamUrl(mapStorageRoot(job), path), {
      ...init,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(UPLOAD_DEADLINE_MS),
    });
  } catch (error) {
    throw new BuildMapError(`The game's map storage did not answer. ${again}`, { cause: error });
  }
  if (response.ok) return;
  const answer = (await response.text().catch(() => "")).slice(0, 2_000);
  throw new BuildMapError(`Somebody may have changed something there just now. ${again}`, {
    cause: new Error(`map-storage returned HTTP ${response.status} for ${path}: ${answer}`),
  });
}

/**
 * Build a map from its plan and put it in map storage, in its own folder. Nothing is
 * written unless everything before the upload worked. The town's rooms keep their old
 * addresses, so they are changed there one by one.
 */
export async function buildMap(
  job: BuildMapJob,
  fetchImpl: typeof fetch = fetch,
): Promise<BuiltMap> {
  const { served, art, options } = await openWorkshop(job, fetchImpl);
  const whole = await inWords(
    bundleMapPlan({
      ...options,
      slug: job.slug,
      plan: job.plan,
      placedProps: job.placedProps,
    }),
  );
  const bundle = job.sharesArt
    ? shareArt(whole, (tileset) => decodeURIComponent(art(tileset).pathname.slice(1)))
    : whole;
  const { zip, inPlace } = await zipBundle(job, bundle, served, fetchImpl);
  await uploadToMapStorage(job, bundle.directory, zip, fetchImpl);
  // The map itself last, so no door in it leads to a room that is not there yet.
  for (const room of inPlace.reverse()) await changeInPlace(job, room, fetchImpl);
  return { buildId: options.buildId, rooms: roomsOf(bundle), doors: bundle.doors };
}

/**
 * Unpack a zip into a folder of map storage. Whatever else the folder held is deleted,
 * rooms aside.
 */
export async function uploadToMapStorage(
  job: BuildTarget,
  directory: string,
  zip: Buffer,
  fetchImpl: typeof fetch,
): Promise<void> {
  const form = new FormData();
  form.set("directory", directory);
  form.set("file", new Blob([new Uint8Array(zip)], { type: "application/zip" }), "map.zip");
  let response: Response;
  try {
    response = await fetchImpl(new URL("upload", mapStorageRoot(job)), {
      method: "POST",
      headers: { Authorization: `Bearer ${job.mapStorageAuthenticationToken}` },
      body: form,
      redirect: "error",
      signal: AbortSignal.timeout(UPLOAD_DEADLINE_MS),
    });
  } catch (error) {
    throw new BuildMapError(
      "The upload to the game's map storage was cut off. Try again; a second try replaces the first.",
      { cause: error },
    );
  }
  if (!response.ok) {
    const answer = (await response.text().catch(() => "")).slice(0, 2_000);
    throw new BuildMapError("The game's map storage did not accept the map.", {
      cause: new Error(`map-storage upload returned HTTP ${response.status}: ${answer}`),
    });
  }
}
