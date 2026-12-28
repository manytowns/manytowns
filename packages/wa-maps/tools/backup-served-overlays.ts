/**
 * WAM backup/snapshot (Map Manager). map-storage writes in place with no
 * versioning, so a bad merge or a grief-delete pass is otherwise unrecoverable. This
 * archives every currently-served `.wam` to a timestamped snapshot BEFORE the deploy
 * overwrites them, with simple retention. In tools/ (out of the compiler-fingerprint
 * closure); fetch is injectable for tests.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { servedMapListHeaders } from "../src/env.ts";

interface ServedMaps {
  version?: string;
  maps?: Record<string, unknown>;
}

export interface BackupOptions {
  mapStorageUrl: string;
  /**
   * When set, restrict the snapshot to this served namespace (e.g. "maps").
   * map-storage's inventory lists every namespace it holds, including debris
   * from retired smoke tests; a release governs exactly one namespace and
   * neither ships nor prunes the others, so widening the snapshot past it only
   * imports foreign paths into the release's predecessor set.
   */
  namespace?: string;
  /** Host directory that holds `<timestamp>/` snapshot dirs. */
  backupRoot: string;
  /** Filesystem-safe snapshot id (e.g. an ISO timestamp with ':'/'.' replaced). */
  timestamp: string;
  /** Keep the newest N snapshots (default 20); older ones are pruned. */
  keep?: number;
  fetchImpl?: typeof fetch;
}

export interface BackupResult {
  snapshotDir: string;
  /** Exact inventory keys captured before any per-WAM fetch. */
  inventoryPaths: string[];
  /** Immutable in-memory copies used by merge and release freezing in this process. */
  snapshotBytes: Map<string, Buffer>;
  backedUp: number;
  /** "path (reason)" for each WAM that could not be archived. */
  failed: string[];
  /** Snapshot ids pruned by retention. */
  pruned: string[];
}

export async function backupServedOverlays(opts: BackupOptions): Promise<BackupResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  const base = opts.mapStorageUrl.replace(/\/+$/, "");

  // FAIL-CLOSED on total unreachability: if we can't even list the served maps, we
  // cannot snapshot — the caller must not proceed to overwrite them.
  const inventoryUrl = `${base}/maps`;
  const invRes = await doFetch(inventoryUrl, {
    headers: servedMapListHeaders(),
    redirect: "error",
  });
  if (invRes.redirected || (invRes.url !== "" && invRes.url !== inventoryUrl)) {
    throw new Error("WAM backup ABORTED: map-storage GET /maps redirected");
  }
  if (!invRes.ok) {
    throw new Error(`WAM backup ABORTED: map-storage GET /maps → HTTP ${invRes.status}`);
  }
  const inventory: unknown = await invRes.json();
  assertServedInventory(inventory, "WAM backup");
  const served = Object.keys(inventory.maps).sort((left, right) =>
    Buffer.compare(Buffer.from(left), Buffer.from(right)),
  );
  const paths = opts.namespace
    ? served.filter((path) => path.startsWith(`${opts.namespace}/`))
    : served;

  const backupRoot = resolve(opts.backupRoot);
  const snapshotDir = resolve(backupRoot, opts.timestamp);
  const snapshotRoot = resolve(snapshotDir);
  if (
    snapshotDir === backupRoot ||
    !snapshotDir.startsWith(`${backupRoot}${sep}`) ||
    opts.timestamp.includes("/") ||
    opts.timestamp.includes("\\")
  ) {
    throw new Error(`WAM backup ABORTED: unsafe snapshot id: ${opts.timestamp}`);
  }
  mkdirSync(backupRoot, { recursive: true });
  try {
    // Atomic creation closes the exists-check race between concurrent preparations.
    mkdirSync(snapshotDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new Error(`WAM backup ABORTED: snapshot id already exists: ${opts.timestamp}`);
  }
  const incompleteMarker = join(snapshotDir, "INCOMPLETE");
  // A killed process must leave a marker behind rather than a partial directory
  // that later retention mistakes for a complete rollback point.
  writeFileSync(incompleteMarker, "snapshot in progress\n", { flag: "wx" });
  const failed: string[] = [];
  const snapshotBytes = new Map<string, Buffer>();
  let backedUp = 0;
  for (const path of paths) {
    // Defense-in-depth: the inventory keys come from map-storage; a compromised or
    // buggy one could return a key like "../../etc/x". Never write outside the snapshot.
    const file = resolve(snapshotDir, path);
    if (file !== snapshotRoot && !file.startsWith(snapshotRoot + sep)) {
      failed.push(`${path} (unsafe path, skipped)`);
      continue;
    }
    try {
      const servedUrl = `${base}/${path}`;
      const res = await doFetch(servedUrl, {
        headers: servedMapListHeaders(),
        redirect: "error",
      });
      if (res.redirected || (res.url !== "" && res.url !== servedUrl)) {
        failed.push(`${path} (redirected)`);
        continue;
      }
      if (!res.ok) {
        failed.push(`${path} (HTTP ${res.status})`);
        continue;
      }
      const body = Buffer.from(await res.arrayBuffer());
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, body);
      snapshotBytes.set(path, body);
      backedUp++;
    } catch (err) {
      failed.push(`${path} (${(err as Error).message})`);
    }
  }

  // A partial directory is forensic evidence, not a rollback point. Mark it so
  // later retention never counts it as a good snapshot, and do not prune any
  // complete recovery point during a degraded run.
  if (failed.length > 0) {
    writeFileSync(incompleteMarker, `${failed.length} unreadable WAM(s)\n`);
  } else if (backedUp === 0) {
    writeFileSync(incompleteMarker, "empty inventory; not a rollback point\n");
  } else {
    rmSync(incompleteMarker);
  }

  // Never let an empty or partial run erode the recovery window. A legitimately
  // empty inventory backs up 0, so its directory also must not push a real older
  // snapshot out.
  const pruned = backedUp > 0 && failed.length === 0 ? pruneOldSnapshots(opts) : [];
  return {
    snapshotDir,
    inventoryPaths: paths,
    snapshotBytes,
    backedUp,
    failed,
    pruned,
  };
}

/**
 * Fail-closed shape guard shared by the backup AND the merge runner. A 200 with valid
 * JSON of the WRONG shape (missing/non-object `maps` — e.g. `{success:false}`, `[]`,
 * `{data:{maps}}`) must NOT be read as "zero served maps": in the destructive deploy
 * path that would snapshot nothing and then wipe every opted-in room as a false first
 * deploy. A genuinely-empty `{maps:{}}` stays benign (0 keys). Mirrors manager.ts:37.
 */
export function assertServedInventory(
  inv: unknown,
  who: string,
): asserts inv is { maps: Record<string, unknown> } {
  const maps = (inv as { maps?: unknown } | null)?.maps;
  if (
    !inv ||
    typeof inv !== "object" ||
    typeof maps !== "object" ||
    maps === null ||
    Array.isArray(maps)
  ) {
    throw new Error(
      `${who} ABORTED: map-storage GET /maps returned an unexpected shape (missing/non-object 'maps'). ` +
        `Refusing to proceed — treating it as "no served maps" would wipe staff edits.`,
    );
  }
}

/** Keep the newest `keep` snapshots (ISO timestamps sort lexically); never prune the
 *  one just written. */
function pruneOldSnapshots(opts: BackupOptions): string[] {
  const keep = opts.keep ?? 20;
  let dirs: string[];
  try {
    dirs = readdirSync(opts.backupRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .filter((name) => !existsSync(join(opts.backupRoot, name, "INCOMPLETE")))
      .sort();
  } catch {
    return [];
  }
  const toPrune = dirs
    .slice(0, Math.max(0, dirs.length - keep))
    .filter((n) => n !== opts.timestamp);
  for (const name of toPrune) rmSync(join(opts.backupRoot, name), { recursive: true, force: true });
  return toPrune;
}
