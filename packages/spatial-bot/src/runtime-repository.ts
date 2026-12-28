// @5 drops `lifecycle` and gives a summon its own window. The bump is
// load-bearing for the same reason @4 was: an older supervisor would read a
// missing lifecycle as unsupported and refuse to stand anything, and a newer one
// reading @4 would treat every summon's window as a schedule. Fail closed.
export const NPC_RUNTIME_ROSTER_SCHEMA = "npc-runtime-roster@6" as const;
export const NPC_RUNTIME_PRESENCE_SCHEMA = "npc-runtime-presence@1" as const;
export const NPC_RUNTIME_NEWS_SCHEMA = "npc-runtime-news@1" as const;
export const NPC_RUNTIME_SPEECH_SCHEMA = "npc-runtime-speech@1" as const;
export const NPC_RUNTIME_STATUS_SCHEMA = "npc-runtime-status@2" as const;

const RUNTIME_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const STATES = new Set<NpcRuntimeState>(["stopped", "starting", "running", "failed"]);
const STATION_FACINGS = new Set<NpcStationFacing>(["north", "south", "east", "west"]);

export type NpcRuntimeState = "stopped" | "starting" | "running" | "failed";
export type NpcStationFacing = "north" | "south" | "east" | "west";

export interface NpcRuntimeRosterRow {
  key: string;
  displayName: string;
  playerId: string;
  characterId: string;
  characterName: string;
  playerIsNpc: boolean;
  roomPath: string;
  scenarioKey: string;
  /** When it should stand. Null means whenever it is on duty. */
  scheduleWindow: unknown;
  /**
   * A posting that overrides the schedule while its window is open, and is
   * simply absent otherwise. Its own window, never the schedule's.
   */
  summonWindow: unknown;
  /** Pending go-back-off-duty intent; travels with the summon group. */
  summonRestoresEnabled: boolean | null;
  stationX: number | null;
  stationY: number | null;
  stationFacing: NpcStationFacing | null;
  summonedByPlayerId: string | null;
  requireAudience: boolean;
  speechGapSeconds: number | null;
  startOffsetSeconds: number | null;
  npcPlayerUuids: readonly string[];
  enabled: boolean;
  /**
   * A director holds the stage. This is a hard stop that outranks `enabled` and
   * the lifecycle window: the runtime is not failing, it is standing aside, so
   * it must consume no restart budget and must not launch a session.
   */
  possessed: boolean;
  state: NpcRuntimeState;
  configurationUpdatedAt: string;
  lastHeartbeatAt: string | null;
  lastError: string | null;
  restartCount: number;
}

export interface NpcRuntimeStatusPatch {
  /**
   * Fencing token for the launch this report belongs to. The api compares it
   * against the stored one so a supervisor cannot acknowledge a stop for a
   * session another supervisor owns.
   */
  launchId: string;
  /**
   * Set only when this write claims the runtime (before creating a session) or
   * disclaims it (asserting it is not running here). Reserving writes are not
   * compare-and-set, so a supervisor that died mid-launch cannot strand a row.
   */
  reserveLaunch?: boolean;
  state?: NpcRuntimeState;
  lastHeartbeatAt?: string | null;
  lastError?: string | null;
  restartCount?: number;
}

/**
 * A newer launch owns the runtime. Retrying loses the same race, so the
 * supervisor must stop managing it rather than back off and try again.
 */
export class LaunchSupersededError extends Error {
  public constructor(key: string) {
    super(`NPC runtime ${JSON.stringify(key)} is owned by a newer launch.`);
    this.name = "LaunchSupersededError";
  }
}

/** Who an NPC appears as and where. */
export interface NpcRuntimePresence {
  name: string;
  userUuid: string;
  textures: { id: string; url: string }[];
  roomUrl: string;
  playUrl: string;
  wamUrl: string;
  publicMapStorageUrl: string;
  internalMapStorageUrl: string;
}

export interface NpcRuntimeSpeech {
  launchId: string;
  message: string;
  x: number;
  y: number;
}

/** What an NPC calls out while a game has it calling the news. */
export interface TownNews {
  /** Newest first. */
  news: readonly string[];
  /** What it says in between. */
  usual: readonly string[];
}

/** The api calls a session makes for itself. */
export interface NpcRuntimeStage {
  getPresence(key: string, launchId: string): Promise<NpcRuntimePresence>;
  /** Null while it keeps to its own routine's lines. */
  getNews(key: string, launchId: string): Promise<TownNews | null>;
  /** Signs and records a line; resolves to the event every chat panel expects. */
  speak(key: string, speech: NpcRuntimeSpeech): Promise<Record<string, unknown>>;
}

export interface NpcRuntimeRepository {
  listRuntimes(): Promise<NpcRuntimeRosterRow[]>;
  updateStatus(key: string, patch: NpcRuntimeStatusPatch): Promise<void>;
  /**
   * An ENABLED authored scenario's parser-ready document, or null when the
   * api authoritatively reports none — a disabled or deleted scenario fails
   * the launch closed with that message.
   */
  getScenarioDocument(key: string): Promise<Record<string, unknown> | null>;
}

export interface HttpRuntimeRepositoryOptions {
  fetch?: typeof fetch;
  requestTimeoutMs?: number;
}

export class HttpRuntimeRepository implements NpcRuntimeRepository, NpcRuntimeStage {
  private readonly baseUrl: string;
  private readonly fetch: typeof fetch;
  private readonly requestTimeoutMs: number;

  public constructor(
    baseUrl: string,
    private readonly token: string,
    options: HttpRuntimeRepositoryOptions = {},
  ) {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("NPC supervisor API URL must use HTTP or HTTPS.");
    }
    if (
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    ) {
      throw new Error(
        "NPC supervisor API URL must be an origin without credentials, path, query, or fragment.",
      );
    }
    if (!token) throw new Error("NPC_SUPERVISOR_TOKEN is required.");
    this.baseUrl = parsed.toString().replace(/\/$/u, "");
    this.fetch = options.fetch ?? globalThis.fetch;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 5_000;
  }

  public async listRuntimes(): Promise<NpcRuntimeRosterRow[]> {
    const response = await this.request("/internal/npc-runtimes", { method: "GET" });
    if (!response.ok) {
      throw new Error(`NPC roster request failed with HTTP ${response.status}.`);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      throw new Error("NPC roster response was not valid JSON.", { cause: error });
    }
    return parseRoster(payload);
  }

  public async getScenarioDocument(key: string): Promise<Record<string, unknown> | null> {
    if (!RUNTIME_KEY.test(key)) throw new Error(`Invalid NPC scenario key ${JSON.stringify(key)}.`);
    const response = await this.request(`/internal/npc-scenarios/${encodeURIComponent(key)}`, {
      method: "GET",
    });
    if (response.status === 404) {
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new Error(`NPC scenario request for ${JSON.stringify(key)} failed with HTTP 404.`);
      }
      const record =
        payload && typeof payload === "object" && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : null;
      if (record && Object.keys(record).length === 1 && record.error === "scenario_not_found") {
        return null;
      }
      throw new Error(`NPC scenario request for ${JSON.stringify(key)} failed with HTTP 404.`);
    }
    if (!response.ok) {
      throw new Error(
        `NPC scenario request for ${JSON.stringify(key)} failed with HTTP ${response.status}.`,
      );
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      throw new Error("NPC scenario response was not valid JSON.", { cause: error });
    }
    const record =
      payload && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : null;
    const document = record?.document;
    if (
      !record ||
      record.schemaVersion !== "npc-scenario-document@1" ||
      typeof document !== "object" ||
      document === null ||
      Array.isArray(document)
    ) {
      throw new Error("NPC scenario response has an unsupported schema.");
    }
    return document as Record<string, unknown>;
  }

  public async updateStatus(key: string, patch: NpcRuntimeStatusPatch): Promise<void> {
    if (!RUNTIME_KEY.test(key)) throw new Error(`Invalid NPC runtime key ${JSON.stringify(key)}.`);
    const response = await this.request(
      `/internal/npc-runtimes/${encodeURIComponent(key)}/status`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ schemaVersion: NPC_RUNTIME_STATUS_SCHEMA, ...patch }),
      },
    );
    if (response.status === 409) throw new LaunchSupersededError(key);
    if (response.status !== 204) {
      throw new Error(
        `NPC status update for ${JSON.stringify(key)} failed with HTTP ${response.status}.`,
      );
    }
  }

  public async getPresence(key: string, launchId: string): Promise<NpcRuntimePresence> {
    const record = await this.stageRequest(key, "presence", {
      schemaVersion: NPC_RUNTIME_PRESENCE_SCHEMA,
      launchId,
    });
    if (record.schemaVersion !== NPC_RUNTIME_PRESENCE_SCHEMA || !Array.isArray(record.textures)) {
      throw new Error("NPC presence response used an unsupported schema.");
    }
    const text = (name: string): string =>
      boundedString(record[name], `NPC presence ${name}`, 2_000);
    return {
      name: text("name"),
      userUuid: text("userUuid"),
      textures: record.textures.map((value, index) => {
        const texture = asRecord(value, `NPC presence texture ${index}`);
        return {
          id: boundedString(texture.id, `NPC presence texture ${index} id`, 500),
          url: boundedString(texture.url, `NPC presence texture ${index} url`, 2_000),
        };
      }),
      roomUrl: text("roomUrl"),
      playUrl: text("playUrl"),
      wamUrl: text("wamUrl"),
      publicMapStorageUrl: text("publicMapStorageUrl"),
      internalMapStorageUrl: text("internalMapStorageUrl"),
    };
  }

  public async getNews(key: string, launchId: string): Promise<TownNews | null> {
    const record = await this.stageRequest(key, "news", {
      schemaVersion: NPC_RUNTIME_NEWS_SCHEMA,
      launchId,
    });
    if (record.schemaVersion !== NPC_RUNTIME_NEWS_SCHEMA) {
      throw new Error("NPC news response used an unsupported schema.");
    }
    if (record.calls === null) return null;
    const calls = asRecord(record.calls, "NPC news calls");
    const lines = (name: "news" | "usual"): string[] => {
      const value = calls[name];
      if (!Array.isArray(value)) throw new Error(`NPC news ${name} must be an array.`);
      return value.map((line) => boundedString(line, `NPC news ${name} line`, 500));
    };
    return { news: lines("news"), usual: lines("usual") };
  }

  public async speak(key: string, speech: NpcRuntimeSpeech): Promise<Record<string, unknown>> {
    const record = await this.stageRequest(key, "speech", {
      schemaVersion: NPC_RUNTIME_SPEECH_SCHEMA,
      ...speech,
    });
    if (record.schemaVersion !== NPC_RUNTIME_SPEECH_SCHEMA) {
      throw new Error("NPC speech response used an unsupported schema.");
    }
    return asRecord(record.wire, "NPC speech line");
  }

  private async stageRequest(
    key: string,
    action: "presence" | "news" | "speech",
    body: object,
  ): Promise<Record<string, unknown>> {
    if (!RUNTIME_KEY.test(key)) throw new Error(`Invalid NPC runtime key ${JSON.stringify(key)}.`);
    const response = await this.request(
      `/internal/npc-runtimes/${encodeURIComponent(key)}/${action}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok) {
      const answer = (await response.json().catch(() => null)) as { error?: unknown } | null;
      if (response.status === 409 && answer?.error === "launch_superseded") {
        throw new LaunchSupersededError(key);
      }
      // The api names what staff have to put right, and it ends up on the NPC's
      // page as its last error.
      const reason = typeof answer?.error === "string" ? `: ${answer.error}` : "";
      throw new Error(
        `NPC ${action} request for ${JSON.stringify(key)} failed with HTTP ` +
          `${response.status}${reason}.`,
      );
    }
    return asRecord(await response.json(), `NPC ${action} response`);
  }

  private request(path: string, init: RequestInit): Promise<Response> {
    return this.fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${this.token}`,
        ...init.headers,
      },
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
  }
}

export function parseRoster(value: unknown): NpcRuntimeRosterRow[] {
  const record = asRecord(value, "NPC roster response");
  if (record.schemaVersion !== NPC_RUNTIME_ROSTER_SCHEMA || !Array.isArray(record.runtimes)) {
    throw new Error("NPC roster response used an unsupported schema.");
  }
  const npcPlayerUuids = canonicalStringSet(
    record.npcPlayerUuids,
    "NPC roster player UUIDs",
    10_000,
    512,
  );
  const seen = new Set<string>();
  return record.runtimes.map((entry, index) => {
    const row = { ...parseRuntimeRow(entry, index), npcPlayerUuids };
    if (seen.has(row.key))
      throw new Error(`NPC roster repeated runtime key ${JSON.stringify(row.key)}.`);
    seen.add(row.key);
    return row;
  });
}

function parseRuntimeRow(
  value: unknown,
  index: number,
): Omit<NpcRuntimeRosterRow, "npcPlayerUuids"> {
  const row = asRecord(value, `NPC roster row ${index}`);
  const key = boundedString(row.key, `NPC roster row ${index} key`, 100);
  if (!RUNTIME_KEY.test(key)) throw new Error(`NPC roster row ${index} has an invalid key.`);
  const state = boundedString(row.state, `NPC roster row ${index} state`, 20) as NpcRuntimeState;
  if (!STATES.has(state)) throw new Error(`NPC roster row ${index} has an invalid state.`);
  if (
    typeof row.playerIsNpc !== "boolean" ||
    typeof row.requireAudience !== "boolean" ||
    typeof row.enabled !== "boolean" ||
    typeof row.possessed !== "boolean"
  ) {
    throw new Error(`NPC roster row ${index} has invalid boolean fields.`);
  }
  if (
    typeof row.restartCount !== "number" ||
    !Number.isSafeInteger(row.restartCount) ||
    row.restartCount < 0 ||
    row.restartCount > 1_000
  ) {
    throw new Error(`NPC roster row ${index} has an invalid restart count.`);
  }
  const configurationUpdatedAt = parseIsoTimestamp(
    row.configurationUpdatedAt,
    `NPC roster row ${index} configuration timestamp`,
  );
  if (row.lastHeartbeatAt !== null) {
    parseIsoTimestamp(row.lastHeartbeatAt, `NPC roster row ${index} heartbeat timestamp`);
  }
  if (
    row.lastError !== null &&
    (typeof row.lastError !== "string" || row.lastError.length > 2_000)
  ) {
    throw new Error(`NPC roster row ${index} has an invalid last error.`);
  }
  const stationX = nullableStationCoordinate(row.stationX, `NPC roster row ${index} station X`);
  const stationY = nullableStationCoordinate(row.stationY, `NPC roster row ${index} station Y`);
  const stationFacing = nullableStationFacing(row.stationFacing, index);
  const summonedByPlayerId = nullableBoundedString(
    row.summonedByPlayerId,
    `NPC roster row ${index} summoning player ID`,
    200,
  );
  // The overlay is all-or-none on the wire exactly as it is in the database: a
  // station with no window, or a window with nowhere to stand, is not a summon.
  const hasStation = stationX !== null && stationY !== null && stationFacing !== null;
  const hasSummon = row.summonWindow !== null && row.summonWindow !== undefined;
  if (
    hasStation !== hasSummon ||
    (summonedByPlayerId !== null) !== hasSummon ||
    (hasSummon
      ? typeof row.summonRestoresEnabled !== "boolean"
      : (row.summonRestoresEnabled ?? null) !== null) ||
    (!hasStation && (stationX !== null || stationY !== null || stationFacing !== null))
  ) {
    throw new Error(`NPC roster row ${index} has an invalid summon shape.`);
  }
  return {
    key,
    displayName: boundedString(row.displayName, `NPC roster row ${index} display name`, 200),
    playerId: boundedString(row.playerId, `NPC roster row ${index} player ID`, 200),
    characterId: boundedString(row.characterId, `NPC roster row ${index} character ID`, 200),
    characterName: boundedString(row.characterName, `NPC roster row ${index} character name`, 200),
    playerIsNpc: row.playerIsNpc,
    roomPath: boundedString(row.roomPath, `NPC roster row ${index} room path`, 2_000),
    scenarioKey: boundedString(row.scenarioKey, `NPC roster row ${index} scenario key`, 200),
    // Schedule validation belongs to the shared evaluator. Preserve an absent
    // or malformed per-row value so one bad configuration fails that runtime
    // closed without making the supervisor discard the entire roster.
    scheduleWindow: row.scheduleWindow,
    summonWindow: row.summonWindow ?? null,
    summonRestoresEnabled: hasSummon ? (row.summonRestoresEnabled as boolean) : null,
    stationX,
    stationY,
    stationFacing,
    summonedByPlayerId,
    requireAudience: row.requireAudience,
    speechGapSeconds: nullableIntervalSeconds(
      row.speechGapSeconds,
      `NPC roster row ${index} speech gap`,
    ),
    startOffsetSeconds: nullableIntervalSeconds(
      row.startOffsetSeconds,
      `NPC roster row ${index} start offset`,
    ),
    enabled: row.enabled,
    possessed: row.possessed,
    state,
    configurationUpdatedAt,
    lastHeartbeatAt: row.lastHeartbeatAt as string | null,
    lastError: row.lastError as string | null,
    restartCount: row.restartCount,
  };
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function boundedString(value: unknown, label: string, maximum: number): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maximum) {
    throw new Error(`${label} must be a non-empty bounded string.`);
  }
  return value;
}

function exactPrintableString(value: unknown, label: string, maximum: number): string {
  const parsed = boundedString(value, label, maximum);
  if (parsed.trim() !== parsed || /[\u0000-\u001f\u007f]/u.test(parsed)) {
    throw new Error(`${label} must be an exact printable string.`);
  }
  return parsed;
}

function assertExactKeys(
  record: Record<string, unknown>,
  label: string,
  expected: readonly string[],
): void {
  const actual = Object.keys(record).sort();
  const canonicalExpected = [...expected].sort();
  if (
    actual.length !== canonicalExpected.length ||
    actual.some((entry, index) => entry !== canonicalExpected[index])
  ) {
    throw new Error(`${label} contained unsupported fields.`);
  }
}

function nullableIntervalSeconds(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > Math.floor(Number.MAX_SAFE_INTEGER / 1_000)
  ) {
    throw new Error(`${label} must be null or a non-negative safe interval in seconds.`);
  }
  return value;
}

function nullableStationCoordinate(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be null or a non-negative safe integer.`);
  }
  return value;
}

function nullableStationFacing(value: unknown, index: number): NpcStationFacing | null {
  if (value === null) return null;
  if (typeof value !== "string" || !STATION_FACINGS.has(value as NpcStationFacing)) {
    throw new Error(`NPC roster row ${index} has an invalid station facing.`);
  }
  return value as NpcStationFacing;
}

function nullableBoundedString(value: unknown, label: string, maximum: number): string | null {
  return value === null ? null : boundedString(value, label, maximum);
}

function canonicalStringSet(
  value: unknown,
  label: string,
  maximumEntries: number,
  maximumLength: number,
): readonly string[] {
  if (!Array.isArray(value) || value.length > maximumEntries) {
    throw new Error(`${label} must be a bounded array.`);
  }
  const entries = value.map((entry, index) => {
    const parsed = boundedString(entry, `${label} entry ${index}`, maximumLength);
    if (parsed.trim() !== parsed || /[\u0000-\u001f\u007f]/u.test(parsed)) {
      throw new Error(`${label} entry ${index} must be an exact printable string.`);
    }
    return parsed;
  });
  return Object.freeze([...new Set(entries)].sort());
}

function parseIsoTimestamp(value: unknown, label: string): string {
  if (typeof value !== "string") {
    throw new Error(`${label} is invalid.`);
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString() !== value) {
    throw new Error(`${label} is invalid.`);
  }
  return value;
}
