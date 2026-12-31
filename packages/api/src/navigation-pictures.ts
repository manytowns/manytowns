/** Session approval belongs to the routes. This cache reads only served, published files. */
import { createHash } from "node:crypto";
import type { ApiConfig } from "./config.ts";
import { drawMapOverview, type MapPicture } from "./map-builder/map-picture.ts";
import type { NavigationRegion } from "./navigation.ts";
import { isCanonicalRoomStoragePath } from "./registry/room-path.ts";

export interface NavigationRenderedPicture extends MapPicture {
  version: string;
  bounds: NavigationRegion["bounds"];
}

const CHECK_MS = 5_000;
const MAX_ROOMS = 8;
const MAX_FILES = 128;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_SOURCE_BYTES = 32 * 1024 * 1024;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const DEADLINE_MS = 15_000;
const RENDER_VERSION = "navigation-picture-1";

type Target = Pick<
  ApiConfig,
  "internalMapStorageUrl" | "publicMapStorageUrl" | "playUrl" | "mapStorageAuthenticationToken"
>;
type Overview = MapPicture & { bounds: NavigationRegion["bounds"] };
interface Source {
  bytes: Buffer;
  status: number;
  headers: Headers;
  requestHeaders: Headers;
}
interface Snapshot {
  sources: Map<string, Source>;
  picture: NavigationRenderedPicture;
  bytes: number;
}
interface Entry {
  at: number;
  pending: boolean;
  bytes: number;
  result: Promise<Snapshot>;
}

/** A bounded read, including empty error responses, without trusting Content-Length. */
async function readSource(response: Response, account: (size: number) => void): Promise<Buffer> {
  if (response.redirected) throw new Error("navigation art redirected");
  const length = response.headers.get("content-length");
  if (
    length !== null &&
    (!Number.isSafeInteger(Number(length)) || Number(length) < 0 || Number(length) > MAX_FILE_BYTES)
  ) {
    await response.body?.cancel();
    throw new Error("navigation art exceeded its byte limit");
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_FILE_BYTES) throw new Error("navigation art exceeded its byte limit");
      account(next.value.byteLength);
      chunks.push(next.value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

function responseOf(source: Source): Response {
  // The stored body is already decoded by fetch; do not preserve transfer/content encoding.
  const headers = new Headers(source.headers);
  headers.delete("content-encoding");
  headers.delete("transfer-encoding");
  headers.set("content-length", String(source.bytes.byteLength));
  return new Response(source.bytes.byteLength ? new Uint8Array(source.bytes) : null, {
    status: source.status,
    headers,
  });
}

function versionOf(sources: ReadonlyMap<string, Source>): string {
  const hash = createHash("sha256").update(RENDER_VERSION);
  for (const [url, source] of [...sources].sort(([a], [b]) => a.localeCompare(b))) {
    hash.update(JSON.stringify([url, source.status, source.bytes.byteLength])).update(source.bytes);
  }
  return hash.digest("hex");
}

/**
 * Revalidate the WAM, TMJ, collections and actual art, including edits made without a build.
 * Unchanged source versions reuse their pixels. One render runs at a time, with bounded storage.
 * Nothing here uploads a picture or makes a storage URL/token available to a browser.
 */
export function createNavigationPictures(
  config: Target,
  options: {
    fetchImpl?: typeof fetch;
    now?: () => number;
    render?: (target: Target, room: string, read: typeof fetch) => Promise<Overview>;
  } = {},
) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const render = options.render ?? drawMapOverview;
  const entries = new Map<string, Entry>();
  let tail: Promise<unknown> = Promise.resolve();

  async function refresh(room: string, previous?: Snapshot): Promise<Snapshot> {
    const refreshSignal = AbortSignal.timeout(30_000);
    let sourceBytes = 0;
    const account = (size: number) => {
      refreshSignal.throwIfAborted();
      sourceBytes += size;
      if (sourceBytes > MAX_SOURCE_BYTES)
        throw new Error("navigation art exceeded its total byte limit");
    };
    const checked = new Map<string, Source>();
    async function read(url: string, requestHeaders: Headers, old?: Source): Promise<Source> {
      const headers = new Headers(requestHeaders);
      const etag = old?.headers.get("etag");
      if (etag && old?.status === 200) headers.set("if-none-match", etag);
      const response = await fetchImpl(url, {
        headers,
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.any([refreshSignal, AbortSignal.timeout(DEADLINE_MS)]),
      });
      if (response.redirected || (response.url && response.url !== url)) {
        await response.body?.cancel();
        throw new Error("navigation art redirected");
      }
      if (response.status === 304 && old) {
        account(old.bytes.byteLength);
        return old;
      }
      return {
        bytes: await readSource(response, account),
        status: response.status,
        headers: new Headers(response.headers),
        requestHeaders,
      };
    }
    // Revalidate in small groups, rather than opening a connection for every prop at once.
    const oldSources = [...(previous?.sources ?? [])];
    for (let offset = 0; offset < oldSources.length; offset += 4) {
      await Promise.all(
        oldSources.slice(offset, offset + 4).map(async ([url, old]) => {
          checked.set(url, await read(url, old.requestHeaders, old));
        }),
      );
    }
    if (
      previous &&
      previous.picture.missing === 0 &&
      versionOf(checked) === previous.picture.version
    ) {
      return { ...previous, sources: checked };
    }
    // A publication can replace every art URL. Budget the sources of the new render on their
    // own, rather than charging it for the old snapshot as well.
    sourceBytes = 0;
    const used = new Map<string, Source>();
    const pending = new Map<string, Promise<Source>>();
    const requested = new Set<string>();
    const readForRender: typeof fetch = async (input, init) => {
      const url = String(input);
      requested.add(url);
      if (requested.size > MAX_FILES) throw new Error("navigation art has too many files");
      let source = checked.get(url);
      if (source && !used.has(url)) account(source.bytes.byteLength);
      if (!source) {
        let loading = pending.get(url);
        if (!loading) {
          loading = read(url, new Headers(init?.headers));
          pending.set(url, loading);
        }
        source = await loading;
      }
      used.set(url, source);
      return responseOf(source);
    };
    const overview = await render(config, room, readForRender);
    refreshSignal.throwIfAborted();
    const picture = { ...overview, version: versionOf(used) };
    return {
      sources: used,
      picture,
      bytes:
        overview.png.byteLength +
        [...used.values()].reduce((size, source) => size + source.bytes.byteLength, 0),
    };
  }

  function evict(except: string, mustRemove = false): void {
    let bytes = [...entries.values()].reduce((size, entry) => size + entry.bytes, 0);
    for (const [room, entry] of entries) {
      if (!mustRemove && entries.size <= MAX_ROOMS && bytes <= MAX_CACHE_BYTES) break;
      if (room === except || entry.pending) continue;
      entries.delete(room);
      bytes -= entry.bytes;
      if (mustRemove) break;
    }
  }

  return {
    async get(room: string): Promise<NavigationRenderedPicture> {
      if (!isCanonicalRoomStoragePath(room)) throw new Error("invalid navigation room");
      const known = entries.get(room);
      if (known) {
        entries.delete(room);
        entries.set(room, known);
        if (known.pending || now() - known.at < CHECK_MS) return (await known.result).picture;
      } else if (entries.size >= MAX_ROOMS) {
        evict(room, true);
        if (entries.size >= MAX_ROOMS) throw new Error("navigation pictures are busy");
      }
      const result = tail.then(async () =>
        refresh(room, await known?.result.catch(() => undefined)),
      );
      const entry: Entry = { at: now(), pending: true, bytes: 0, result };
      entries.set(room, entry);
      tail = result.then(
        () => {},
        () => {},
      );
      try {
        const snapshot = await result;
        entry.bytes = snapshot.bytes;
        return snapshot.picture;
      } finally {
        entry.pending = false;
        entry.at = now();
        evict(room);
      }
    },
  };
}
