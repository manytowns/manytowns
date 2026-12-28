/**
 * "What version is live right now?" for player- and staff-facing surfaces.
 *
 * The authority is a deploy-written projection file: the deploy pipeline
 * writes `version.json` (schema `world-release-public-version@1`) into the
 * flags directory it bind-mounts read-only into this container, stamping the
 * exact version, git SHA, and build id it activated. This module is therefore
 * a bounded, best-effort file read: it never blocks a player surface, and a
 * missing or malformed projection degrades to "unknown" rather than to a
 * wrong answer.
 */

import { readFile, stat } from "node:fs/promises";

const RELEASE_VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/u;
const BUILD_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const GIT_SHA = /^[0-9a-f]{40}$/u;
const MAX_VERSION_BYTES = 8_192;

export const VERSION_PROJECTION_SCHEMA = "world-release-public-version@1";

export interface LiveReleaseVersion {
  releaseVersion: string;
  buildId: string;
}

/**
 * The full public projection served at /version.json, exactly as the deploy
 * pipeline wrote it. `LiveReleaseVersion` is the subset in-process consumers
 * need; external consumers (browsers, curl) get this whole shape.
 */
export interface VersionProjection {
  schemaVersion: typeof VERSION_PROJECTION_SCHEMA;
  releaseVersion: string;
  gitSha: string;
  buildId: string;
}

/** Parse the deploy-written projection, rejecting anything malformed. */
export function parseVersionProjection(value: unknown): VersionProjection | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== VERSION_PROJECTION_SCHEMA) return null;
  const { releaseVersion, gitSha, buildId } = record;
  if (typeof releaseVersion !== "string" || !RELEASE_VERSION.test(releaseVersion)) return null;
  if (typeof gitSha !== "string" || !GIT_SHA.test(gitSha)) return null;
  if (typeof buildId !== "string" || !BUILD_ID.test(buildId)) return null;
  return { schemaVersion: VERSION_PROJECTION_SCHEMA, releaseVersion, gitSha, buildId };
}

/** Parse the in-process subset; tolerant of the extra projection fields. */
export function parseLiveReleaseVersion(value: unknown): LiveReleaseVersion | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const releaseVersion = record.releaseVersion;
  const buildId = record.buildId;
  if (typeof releaseVersion !== "string" || !RELEASE_VERSION.test(releaseVersion)) return null;
  if (typeof buildId !== "string" || !BUILD_ID.test(buildId)) return null;
  return { releaseVersion, buildId };
}

/**
 * Read and validate the projection file, bounded and fail-soft.
 *
 * The size cap is checked on the file's metadata BEFORE reading, so an
 * unexpectedly large file is never buffered into this process, which shares a
 * host with the game API.
 */
export async function readVersionProjection(path: string): Promise<VersionProjection | null> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size <= 0 || info.size > MAX_VERSION_BYTES) return null;
    const text = await readFile(path, "utf8");
    return parseVersionProjection(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

export interface LiveReleaseVersionOptions {
  versionFilePath: string;
  ttlMs?: number;
  now?: () => number;
}

export type LiveReleaseVersionResolver = () => Promise<LiveReleaseVersion | null>;

/**
 * Build a resolver with its own cache.
 *
 * The cache is closure-held rather than module-global so tests get a fresh one
 * per construction. Failures are cached for the same TTL as successes: a
 * missing projection must not turn every panel open into another file read.
 */
export function createLiveReleaseVersionResolver(
  options: LiveReleaseVersionOptions,
): LiveReleaseVersionResolver {
  const ttlMs = options.ttlMs ?? 60_000;
  const now = options.now ?? Date.now;
  let cached: { at: number; value: LiveReleaseVersion | null } | null = null;
  let inFlight: Promise<LiveReleaseVersion | null> | null = null;

  async function read(): Promise<LiveReleaseVersion | null> {
    const projection = await readVersionProjection(options.versionFilePath);
    return projection ? parseLiveReleaseVersion(projection) : null;
  }

  return async function resolve(): Promise<LiveReleaseVersion | null> {
    const at = now();
    if (cached && at - cached.at < ttlMs) return cached.value;
    // Collapse concurrent misses onto one read so a burst of panel opens
    // after a deploy cannot fan out into a burst of file reads.
    //
    // The `finally` is load-bearing: without it, a throw from the settle
    // callback would latch a REJECTED promise in `inFlight` forever, and every
    // later caller — including /chat/news.json, which does not catch — would
    // inherit that rejection for the life of the process.
    inFlight ??= read()
      .then(
        (value) => {
          cached = { at: now(), value };
          return value;
        },
        () => {
          cached = { at: now(), value: null };
          return null;
        },
      )
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  };
}
