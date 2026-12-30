import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { extname } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import {
  PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH,
  assertPlotClassificationParity,
  parsePlotClassificationManifestBytes,
  plotTypeFromWam,
} from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import { PROP_COLLECTION_FOLDER } from "../map-builder/released-art.ts";
import { readForm } from "../read-form.ts";
import {
  parsePublishedWamDigestManifest,
  type PublishedWamDigestManifest,
} from "../routes/plot-claim-reconciliation.ts";
import { matchesSecret } from "../secret-equality.ts";
import { MapFiles, storePath } from "./files.ts";
import { PatchRefused, applyPatch, isPatch } from "./json-patch.ts";
import { Frozen, RoomsRefused, type Platform, type PlotClaimSummary } from "./platform.ts";
import { BadZip, MOST_UNPACKED_BYTES, unzipFiles } from "@manytowns/wa-maps/src/unzip.ts";

/** The released world. Only a whole release may replace it. */
const WORLD = "maps";
const CLASSIFICATION = `${WORLD}/${PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH}`;
/** Folders an ordinary upload may replace: one built map, one picture, or the test rooms. */
const UPLOAD_FOLDER = /^(?:(?:built|pictures)\/[^/]+|maps\/test(?:\/[^/]+)*)$/u;

/** What people can place in their homes. Only a release puts it here; a site without one keeps its own
 * in the other folder, and is answered from there. */
const RELEASED_PROPS = `${WORLD}/collections/props/`;

const MB = 1024 * 1024;
const MOST_UPLOAD_BYTES = 512 * MB;
const MOST_WAM_BYTES = 16 * MB;
const MOST_WORLD_WAM_BYTES = 256 * MB;
const MOST_WAMS = 512;
const MOST_RECONCILE_BYTES = 2_000_256;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".tmj": "application/json; charset=utf-8",
  ".wam": "application/json; charset=utf-8",
  ".webp": "image/webp",
};

export interface MapStoreOptions {
  files: MapFiles;
  platform: Platform;
  /** The game's own address, whose pages may read the maps. */
  playUrl: string;
  /** For every change to a map. */
  token: string;
  /** Our own server's, for reading what is in the released world. */
  registryToken: string;
  /** How long to wait before asking again to settle homes and shops, each time. */
  retryDelays?: readonly number[];
}

class Refusal extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(code);
  }
}

type Room = Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

function parseRoom(bytes: Uint8Array): Room {
  let room: unknown;
  try {
    room = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Refusal(400, "invalid_wam");
  }
  return checkRoom(room);
}

/** What every reader of a room counts on. */
function checkRoom(room: unknown): Room {
  const isRoom =
    isObject(room) &&
    typeof room.version === "string" &&
    typeof room.mapUrl === "string" &&
    room.mapUrl !== "" &&
    isObject(room.entities) &&
    Object.values(room.entities).every(isObject) &&
    Array.isArray(room.areas) &&
    room.areas.every(isObject) &&
    (room.entityCollections === undefined || Array.isArray(room.entityCollections)) &&
    (room.metadata === undefined || isObject(room.metadata)) &&
    (room.vendor === undefined || isObject(room.vendor));
  if (!isRoom) throw new Refusal(400, "invalid_wam");
  return room;
}

/**
 * The maps' own web server: anybody may read a map, and only our own server and a release may
 * change one. Changes happen one at a time.
 */
export function buildMapStore(options: MapStoreOptions): FastifyInstance {
  const { files, platform } = options;
  const retryDelays = options.retryDelays ?? [1_000, 3_000, 9_000];
  const app = Fastify({
    // A page asks for hundreds of files, so only what goes wrong is written down.
    logger: process.env.VITEST ? false : { level: "warn" },
    bodyLimit: MOST_WAM_BYTES,
  });

  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = last.then(work, work);
    last = mine.catch(() => undefined);
    return mine;
  };
  const change = <T>(work: () => Promise<T>): Promise<T> => inTurn(() => platform.whileOpen(work));

  for (const type of ["application/zip", "multipart/form-data", "application/json-patch+json"])
    app.addContentTypeParser(type, { parseAs: "buffer" }, (_request, body, done) =>
      done(null, body),
    );

  app.addHook("onRequest", async (_request, reply) => {
    reply.headers({
      "access-control-allow-origin": options.playUrl,
      // A map keeps its name when it changes, so ask each time whether it did.
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
    });
  });

  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    if (error instanceof Refusal) return reply.code(error.statusCode).send({ error: error.code });
    if (error instanceof BadZip)
      return reply.code(400).send({ error: "invalid_zip", message: error.message });
    if (error instanceof PatchRefused)
      return reply.code(409).send({ error: "room_has_changed", message: error.message });
    if (error instanceof Frozen) return reply.code(409).send({ error: "freeze_active" });
    if (error instanceof RoomsRefused)
      return reply.code(409).send({ error: "rooms_refused", message: error.message });
    if (error.statusCode === 413) {
      const most = (request.routeOptions.bodyLimit ?? MOST_WAM_BYTES) / MB;
      const message = `That is over ${most} MB, the most that map storage takes here.`;
      return reply.code(413).send({ error: "too_large", message });
    }
    if (error.statusCode && error.statusCode < 500)
      return reply.code(error.statusCode).send({ error: "bad_request" });
    request.log.error({ err: error }, "map store");
    return reply.code(503).send({ error: "map_store_unavailable" });
  });

  const needs = (token: string, status: number) => async (request: FastifyRequest) => {
    if (!matchesSecret(request.headers.authorization, `Bearer ${token}`))
      throw new Refusal(status, status === 401 ? "unauthorized" : "forbidden");
  };
  const forChanges = needs(options.token, 401);
  const isOurs = ({ headers: { authorization } }: FastifyRequest) =>
    [options.token, options.registryToken].some((token) =>
      matchesSecret(authorization, `Bearer ${token}`),
    );

  /** A change made room by room must leave homes and shops where the release put them. */
  const checkPlot = async (path: string, room: Room): Promise<void> => {
    if (!path.startsWith(`${WORLD}/`)) return;
    const bytes = await files.read(CLASSIFICATION);
    const listed = bytes
      ? parsePlotClassificationManifestBytes(bytes).rooms.find((entry) => entry.path === path)
      : undefined;
    let marked: string | null;
    try {
      marked = plotTypeFromWam(room, path);
    } catch {
      throw new Refusal(400, "invalid_wam");
    }
    if (marked !== null || listed)
      if (marked !== listed?.plotType) throw new Refusal(409, "plot_marker_changed");
  };

  const writeRoom = async (path: string, room: Room): Promise<void> => {
    await checkPlot(path, checkRoom(room));
    const bytes = Buffer.from(JSON.stringify(room));
    if (bytes.length > MOST_WAM_BYTES) throw new Refusal(413, "wam_too_large");
    await files.write(path, bytes);
  };

  /** Every room of the released world, with its bytes. */
  const worldRooms = async (): Promise<Map<string, Buffer>> => {
    const rooms = new Map<string, Buffer>();
    for (const path of await files.list(WORLD)) {
      const bytes = path.endsWith(".wam") ? await files.read(path) : null;
      if (bytes) rooms.set(path, bytes);
    }
    return rooms;
  };

  const settle = async (manifest: PublishedWamDigestManifest): Promise<PlotClaimSummary> => {
    for (const delay of [...retryDelays, null]) {
      try {
        return await platform.reconcile(manifest);
      } catch (error) {
        app.log.error({ err: error }, "homes and shops not settled yet");
        if (delay !== null) await wait(delay);
      }
    }
    // The maps are in place. `reconcile-published-plot-claims` finishes the rest later.
    throw new Refusal(503, "plot_claims_not_settled");
  };

  app.get("/healthz", async (_request, reply) => {
    // An empty folder is a volume that isn't there.
    if ((await files.list(WORLD)).length === 0) return reply.code(503).send({ ok: false });
    return { ok: true };
  });

  app.get("/maps", { onRequest: forChanges }, async () => {
    const maps: Record<string, unknown> = {};
    for (const path of await files.list(".")) {
      const bytes = path.endsWith(".wam") ? await files.read(path) : null;
      if (!bytes) continue;
      try {
        const { mapUrl, metadata } = parseRoom(bytes);
        maps[path] = { mapUrl, metadata: metadata ?? {} };
      } catch {
        // It is still there. One broken room must not hide the others.
        maps[path] = {};
      }
    }
    return { version: "1.0.0", maps };
  });

  app.get("/internal/published-wam-digests", { onRequest: needs(options.registryToken, 403) }, () =>
    worldRooms().then(digests),
  );

  app.post(
    "/internal/plot-claims/settlement-fence",
    { onRequest: forChanges },
    async (request, reply) => {
      if (request.body !== undefined && request.body !== null)
        throw new Refusal(400, "request_body_not_allowed");
      await inTurn(async () => undefined);
      return reply.code(204).send();
    },
  );

  app.post(
    "/internal/reconcile-published-plot-claims",
    { onRequest: forChanges, bodyLimit: MOST_RECONCILE_BYTES },
    async (request) => {
      const asked = parseReconciliation(request.body);
      if (!asked) throw new Refusal(400, "invalid_world_publication_reconciliation");
      return change(async () => {
        const live = digests(await worldRooms());
        if (JSON.stringify(live) !== JSON.stringify(asked.published))
          throw new Refusal(409, "published_plot_claim_candidate_not_live");
        const classification = await files.read(CLASSIFICATION);
        if (!classification || sha256(classification) !== asked.classification)
          throw new Refusal(409, "published_plot_classification_candidate_not_live");
        return published(await settle(live));
      });
    },
  );

  app.post(
    "/upload",
    { onRequest: forChanges, bodyLimit: MOST_UPLOAD_BYTES },
    async (request, reply) => {
      const retired = Object.keys(request.headers).some((name) =>
        name.startsWith("x-manytowns-release-"),
      );
      if (retired) throw new Refusal(409, "canonical_publication_retired");
      const form = await formOf(request);
      const directory = form.get("directory");
      const file = form.get("file");
      if (typeof directory !== "string" || !(file instanceof File))
        throw new Refusal(400, "invalid_upload");
      const isWorld = directory === WORLD;
      if (!isWorld && !(UPLOAD_FOLDER.test(directory) && storePath(directory)))
        throw new Refusal(400, "invalid_upload_directory");

      const zipped = unzipFiles(Buffer.from(await file.arrayBuffer()), MOST_UNPACKED_BYTES);
      if (zipped.size === 0) throw new Refusal(400, "empty_upload");
      for (const [path, bytes] of zipped) {
        if (!storePath(path)) throw new Refusal(400, "invalid_upload_path");
        if (!path.endsWith(".wam")) continue;
        if (bytes.length > MOST_WAM_BYTES) throw new Refusal(413, "wam_too_large");
        parseRoom(bytes);
      }

      if (isWorld) {
        const { rooms, manifest } = checkWorld(zipped);
        const expected = parsePredecessor(form.get("predecessorWamDigests"));
        return change(async () => {
          const live = digests(await worldRooms());
          if (JSON.stringify(live.wams) !== JSON.stringify(expected))
            throw new Refusal(409, "world_predecessor_wam_digests_not_live");
          await platform.activate(rooms);
          await files.replaceFolder(WORLD, zipped);
          return published(await settle(manifest));
        });
      }

      await change(async () => {
        // A room people have changed stays as it is when the upload has only its drawing.
        for (const path of await files.list(directory)) {
          const name = path.slice(directory.length + 1);
          if (!name.endsWith(".wam") || zipped.has(name)) continue;
          const bytes = zipped.has(name.replace(/\.wam$/u, ".tmj")) && (await files.read(path));
          if (bytes) zipped.set(name, bytes);
        }
        await files.replaceFolder(directory, zipped);
      });
      return reply.type("text/plain").send("File successfully uploaded.");
    },
  );

  app.patch("/*", { onRequest: forChanges }, async (request) => {
    const path = roomPath(request);
    const steps = bodyJson(request.body);
    if (!isPatch(steps)) throw new Refusal(400, "invalid_patch");
    await change(async () => {
      const bytes = await files.read(path);
      if (!bytes) throw new Refusal(404, "no_such_room");
      await writeRoom(path, applyPatch(parseRoom(bytes), steps));
    });
    return { ok: true };
  });

  // Only for a room that isn't there yet: one that is may have been changed since it was read.
  app.put("/*", { onRequest: forChanges }, async (request) => {
    const path = roomPath(request);
    const file = (await formOf(request)).get("file");
    if (!(file instanceof File)) throw new Refusal(400, "invalid_upload");
    const room = parseRoom(new Uint8Array(await file.arrayBuffer()));
    await change(async () => {
      if (await files.isFile(path)) throw new Refusal(409, "room_exists");
      await writeRoom(path, room);
    });
    return { ok: true };
  });

  // The demo takes a visitor's town away after a day.
  app.delete("/built/:slug", { onRequest: forChanges }, async (request, reply) => {
    const folder = storePath(`built/${(request.params as { slug: string }).slug}`);
    if (!folder) throw new Refusal(400, "invalid_folder");
    await change(() => files.removeFolder(folder));
    return reply.code(204).send();
  });

  app.get("/*", (request, reply) => send(files, request, reply, isOurs(request)));

  return app;
}

/** A room without its owners' email addresses, which were once the ids of some. */
function withoutAddresses(bytes: Buffer): Buffer {
  if (!bytes.includes("@")) return bytes;
  const room = JSON.stringify(JSON.parse(bytes.toString("utf8")), (name, value) =>
    name === "ownerId" && typeof value === "string" && value.includes("@") ? "hidden" : value,
  );
  return Buffer.from(room);
}

/**
 * One file, whole, as it was when it was opened: a change puts a new file in its place. Anybody may
 * read a room, but only our own programs are told every owner in it.
 */
async function send(
  files: MapFiles,
  request: FastifyRequest,
  reply: FastifyReply,
  isOurs: boolean,
) {
  const path = storePath((request.params as { "*": string })["*"]);
  const openFile = (name: string) => open(files.at(name), "r").catch(() => null);
  let handle = path === null ? null : await openFile(path);
  if (!handle && path?.startsWith(RELEASED_PROPS)) {
    handle = await openFile(`${PROP_COLLECTION_FOLDER}/${path.slice(RELEASED_PROPS.length)}`);
  }
  if (!path || !handle) return reply.code(404).send({ error: "not_found" });
  let isSent = false;
  try {
    const found = await handle.stat({ bigint: true });
    if (!found.isFile()) return reply.code(404).send({ error: "not_found" });
    const isRoom = path.endsWith(".wam");
    const isForAnybody = isRoom && !isOurs;
    // Marked, so that nobody keeps a copy from before the addresses were taken out.
    const mark = isForAnybody ? "-open" : "";
    const tag = `"${found.ino.toString(36)}-${found.mtimeNs.toString(36)}-${found.size.toString(36)}${mark}"`;
    reply.header("etag", tag);
    if (isRoom) reply.header("vary", "authorization");
    // A server in front that packs the answer marks the tag as weak.
    const known = request.headers["if-none-match"]?.split(",").map((one) => one.trim());
    if (known?.some((one) => one.replace(/^W\//u, "") === tag)) return reply.code(304).send();
    reply.type(TYPES[extname(path).toLowerCase()] ?? "application/octet-stream");
    if (isForAnybody) {
      const room = withoutAddresses(await handle.readFile());
      reply.header("content-length", room.length);
      return reply.send(room);
    }
    reply.header("content-length", Number(found.size));
    if (request.method === "HEAD") return reply.send();
    isSent = true;
    return reply.send(handle.createReadStream());
  } finally {
    if (!isSent) await handle.close();
  }
}

function roomPath(request: FastifyRequest): string {
  const path = storePath((request.params as { "*": string })["*"]);
  if (!path?.endsWith(".wam")) throw new Refusal(400, "not_a_room");
  return path;
}

function bodyJson(body: unknown): unknown {
  if (!Buffer.isBuffer(body)) return body;
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw new Refusal(400, "invalid_json");
  }
}

async function formOf(request: FastifyRequest): Promise<FormData> {
  const form = await readForm(request);
  if (!form) throw new Refusal(400, "invalid_upload");
  return form;
}

function digests(rooms: ReadonlyMap<string, Uint8Array>): PublishedWamDigestManifest {
  return {
    schemaVersion: "published-plot-claim-reconciliation@1",
    wams: [...rooms]
      .map(([path, bytes]) => ({ path, sha256: sha256(bytes) }))
      .sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path))),
  };
}

const published = (plotClaims: PlotClaimSummary) => ({
  schemaVersion: "world-publication-result@1",
  plotClaims,
});

/** A whole release: a room for every drawing, and homes and shops that match their list. */
function checkWorld(zipped: ReadonlyMap<string, Buffer>): {
  rooms: string[];
  manifest: PublishedWamDigestManifest;
} {
  const rooms = new Map<string, Buffer>();
  let total = 0;
  for (const [path, bytes] of zipped) {
    if (path.endsWith(".tmj") && !zipped.has(path.replace(/\.tmj$/u, ".wam")))
      throw new Refusal(400, "map_without_wam");
    if (!path.endsWith(".wam")) continue;
    rooms.set(`${WORLD}/${path}`, bytes);
    total += bytes.length;
  }
  if (rooms.size === 0 || rooms.size > MOST_WAMS || total > MOST_WORLD_WAM_BYTES)
    throw new Refusal(400, "invalid_world_size");
  const classification = zipped.get(PLOT_CLASSIFICATION_MANIFEST_ARCHIVE_PATH);
  if (!classification) throw new Refusal(400, "plot_classification_missing");
  try {
    assertPlotClassificationParity(parsePlotClassificationManifestBytes(classification), {
      inventoryPaths: [...rooms.keys()],
      snapshotBytes: rooms,
    });
  } catch {
    throw new Refusal(400, "plot_classification_mismatch");
  }
  return { rooms: [...rooms.keys()], manifest: digests(rooms) };
}

/** The rooms a release was made against. Empty for the very first one. */
function parseRooms(value: unknown): PublishedWamDigestManifest["wams"] | null {
  if (
    !isObject(value) ||
    Object.keys(value).length !== 2 ||
    value.schemaVersion !== "world-predecessor-wam-digests@1" ||
    !Array.isArray(value.wams)
  )
    return null;
  if (value.wams.length === 0) return [];
  const schemaVersion = "published-plot-claim-reconciliation@1";
  return parsePublishedWamDigestManifest({ schemaVersion, wams: value.wams })?.wams ?? null;
}

function parsePredecessor(value: unknown): PublishedWamDigestManifest["wams"] {
  let parsed: unknown = null;
  try {
    parsed = typeof value === "string" ? JSON.parse(value) : null;
  } catch {
    // Refused below.
  }
  const rooms = parseRooms(parsed);
  if (!rooms) throw new Refusal(400, "invalid_predecessor_wam_digests");
  return rooms;
}

function parseReconciliation(
  value: unknown,
): { published: PublishedWamDigestManifest; classification: string } | null {
  if (!isObject(value) || Object.keys(value).length !== 4) return null;
  const { schemaVersion, publishedWams, predecessorWams, plotClassificationSha256 } = value;
  const manifest = parsePublishedWamDigestManifest(publishedWams);
  if (schemaVersion !== "world-publication-reconciliation@1") return null;
  if (!manifest || !parseRooms(predecessorWams)) return null;
  if (typeof plotClassificationSha256 !== "string") return null;
  return { published: manifest, classification: plotClassificationSha256 };
}
