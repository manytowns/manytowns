/** A cached reader for the public JSON files mt-utils publishes for the News Board. */

const TTL_MS = 30 * 60_000;
/** After a failure, soon enough to recover and rare enough not to hammer. */
const RETRY_MS = 60_000;
const TIMEOUT_MS = 4_000;

export interface PublishedListOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * Build a reader with its own cache. It answers null when the file has never
 * been read, or when no source is configured; after one good read, an outage
 * keeps serving that copy. Only the first caller ever waits for the network.
 * `parse` returns null for a payload it does not recognise.
 */
export function createPublishedList<T>(
  source: string,
  parse: (value: unknown, source: string) => T | null,
  options: PublishedListOptions = {},
): () => Promise<T | null> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  let current: T | null = null;
  let refreshAt = 0;
  let inFlight: Promise<void> | null = null;

  async function refresh(): Promise<void> {
    let fresh: T | null = null;
    try {
      const response = await fetchImpl(source, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (response.ok) fresh = parse(await response.json(), source);
    } catch {
      // Best effort: the caller sees the last good copy, or null.
    }
    if (fresh) current = fresh;
    refreshAt = now() + (fresh ? TTL_MS : RETRY_MS);
  }

  return async function read() {
    if (!source) return null;
    if (now() >= refreshAt) {
      inFlight ??= refresh().finally(() => {
        inFlight = null;
      });
      if (!current) await inFlight;
    }
    return current;
  };
}
