export interface IceServerConfig {
  urls: string[];
  username?: string;
  credential?: string;
  credentialType?: "password";
}

export interface CloudflareTurnOptions {
  keyId: string;
  apiToken: string;
  ttlSeconds: number;
}

interface CachedIceServers {
  iceServers: IceServerConfig[];
  refreshAt: number;
  expiresAt: number;
}

const CLOUDFLARE_TURN_API = "https://rtc.live.cloudflare.com/v1/turn/keys";
const MAX_CACHE_ENTRIES = 1_024;
/** It usually answers in a tenth of a second. */
const FIRST_TRY_MS = 1_000;
const SECOND_TRY_MS = 8_000;

export class CloudflareTurnService {
  private readonly cache = new Map<string, CachedIceServers>();
  private readonly inFlight = new Map<string, Promise<IceServerConfig[]>>();

  constructor(
    private readonly options: CloudflareTurnOptions,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {}

  async getIceServers(cacheKey: string): Promise<IceServerConfig[]> {
    const key = cacheKey.trim();
    if (!key) throw new Error("A TURN credential cache key is required");

    const now = Date.now();
    const cached = this.cache.get(key);
    if (cached && now < cached.refreshAt) return cached.iceServers;

    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const request = this.issueCredentials()
      .then((iceServers) => {
        this.pruneCache(now);
        const lifetimeMs = this.options.ttlSeconds * 1_000;
        this.cache.set(key, {
          iceServers,
          refreshAt: now + Math.floor(lifetimeMs * 0.75),
          expiresAt: now + lifetimeMs,
        });
        return iceServers;
      })
      .catch((error: unknown) => {
        // A cached credential remains usable until its actual expiry, even if a
        // proactive refresh fails.
        if (cached && now < cached.expiresAt) return cached.iceServers;
        throw error;
      })
      .finally(() => this.inFlight.delete(key));

    this.inFlight.set(key, request);
    return request;
  }

  /** Now and then a connection hangs for seconds, while whoever comes in waits for it. A new one doesn't. */
  private async issueCredentials(): Promise<IceServerConfig[]> {
    try {
      return await this.askFor(FIRST_TRY_MS);
    } catch (error) {
      if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
      return this.askFor(SECOND_TRY_MS);
    }
  }

  private async askFor(patienceMs: number): Promise<IceServerConfig[]> {
    const response = await this.fetchImpl(
      `${CLOUDFLARE_TURN_API}/${encodeURIComponent(this.options.keyId)}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.options.apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ttl: this.options.ttlSeconds }),
        signal: AbortSignal.timeout(patienceMs),
      },
    );

    if (!response.ok) {
      throw new Error(`Cloudflare TURN credential request failed with HTTP ${response.status}`);
    }

    return parseIceServers(await response.json());
  }

  private pruneCache(now: number): void {
    for (const [key, cached] of this.cache) {
      if (now >= cached.expiresAt) this.cache.delete(key);
    }
    while (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value as string | undefined;
      if (!oldestKey) break;
      this.cache.delete(oldestKey);
    }
  }
}

export function stunOnlyIceServers(urls: readonly string[]): IceServerConfig[] {
  return urls.length > 0 ? [{ urls: [...urls] }] : [];
}

function parseIceServers(payload: unknown): IceServerConfig[] {
  if (!isRecord(payload) || !Array.isArray(payload.iceServers)) {
    throw new Error("Cloudflare TURN response did not contain iceServers");
  }

  const iceServers: IceServerConfig[] = [];
  for (const candidate of payload.iceServers) {
    if (!isRecord(candidate) || !Array.isArray(candidate.urls)) {
      throw new Error("Cloudflare TURN response contained an invalid ICE server");
    }

    const validUrls = candidate.urls
      .filter((url): url is string => typeof url === "string")
      .filter((url) => /^(?:stun|turn|turns):/.test(url))
      // Browsers block the alternate port 53 and may wait for it to time out.
      .filter((url) => !/:53(?:\?|$)/.test(url));
    const preferredUrls = validUrls.filter(
      (url) =>
        url.startsWith("stun:") ||
        /^turn:.*:3478\?transport=udp$/.test(url) ||
        /^turns:.*:443\?transport=tcp$/.test(url),
    );
    // The game times out Firefox ICE negotiation after ten seconds. Keep
    // the fast UDP route and the HTTPS-compatible TLS fallback so redundant
    // candidates do not consume most of that window.
    const urls = preferredUrls.some((url) => url.startsWith("turn")) ? preferredUrls : validUrls;
    if (urls.length === 0) continue;

    const usesTurn = urls.some((url) => url.startsWith("turn:") || url.startsWith("turns:"));
    if (usesTurn) {
      if (typeof candidate.username !== "string" || typeof candidate.credential !== "string") {
        throw new Error("Cloudflare TURN response omitted relay credentials");
      }
      iceServers.push({
        urls,
        username: candidate.username,
        credential: candidate.credential,
        credentialType: "password",
      });
    } else {
      iceServers.push({ urls });
    }
  }

  if (!iceServers.some((server) => server.urls.some((url) => url.startsWith("turn")))) {
    throw new Error("Cloudflare TURN response did not contain a relay server");
  }
  return iceServers;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
