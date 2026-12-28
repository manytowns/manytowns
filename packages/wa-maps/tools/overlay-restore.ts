/**
 * Overlay snapshot/restore CLI (audit 3A) — the missing recovery half of the
 * backup machinery. Release preparation already banks every served WAM into
 * `.wam-backups/<timestamp>/`; until now a bad staff edit between releases
 * meant operator hand-surgery. This tool makes it a command:
 *
 *   pnpm --filter @manytowns/wa-maps overlay:restore snapshot
 *   pnpm --filter @manytowns/wa-maps overlay:restore list [<timestamp>]
 *   pnpm --filter @manytowns/wa-maps overlay:restore restore \
 *     --room maps/millbrook.wam --snapshot <timestamp> [--execute]
 *
 * Env: MAP_STORAGE_URL (public root), MAP_STORAGE_AUTHENTICATION_TOKEN
 * (restore only; never printed), WAM_BACKUP_DIR (defaults to the package's
 * .wam-backups).
 *
 * `restore` is DRY-RUN by default: it prints the byte and entity/area deltas
 * between the snapshot and the currently-served document and exits. With
 * --execute it writes via the mutation-lease-wrapped JSON-Patch channel as a
 * single root-path replace — the same authenticated write path the live
 * dressing passes use, so MapValidator and the central lease both apply.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { servedMapListHeaders } from "../src/env.ts";
import { backupServedOverlays } from "./backup-served-overlays.ts";

const PKG_ROOT = fileURLToPath(new URL("..", import.meta.url));

interface WamDoc {
  entities?: Record<string, unknown>;
  areas?: { id?: unknown }[];
}

export interface OverlaySummary {
  bytes: number;
  entities: number;
  editorEntities: number;
  areas: number;
  editorAreas: number;
}

function isEditorId(id: string): boolean {
  return id.length === 36 && id.charAt(14) === "4";
}

/** Pure: byte + authorship counts for a serialized WAM document. */
export function summarizeOverlay(bytes: Buffer): OverlaySummary | null {
  let doc: WamDoc;
  try {
    doc = JSON.parse(bytes.toString("utf8")) as WamDoc;
  } catch {
    return null;
  }
  const entityIds = Object.keys(doc.entities ?? {});
  const areaIds = (doc.areas ?? [])
    .map((area) => area?.id)
    .filter((id): id is string => typeof id === "string");
  return {
    bytes: bytes.length,
    entities: entityIds.length,
    editorEntities: entityIds.filter(isEditorId).length,
    areas: areaIds.length,
    editorAreas: areaIds.filter(isEditorId).length,
  };
}

export function formatSummaryDelta(
  snapshot: OverlaySummary,
  served: OverlaySummary | null,
): string {
  const line = (label: string, a: number, b: number | undefined) =>
    `  ${label}: snapshot ${a}${b === undefined ? "" : ` / served ${b} (${a - b >= 0 ? "+" : ""}${a - b} on restore)`}`;
  return [
    line("bytes", snapshot.bytes, served?.bytes),
    line("entities", snapshot.entities, served?.entities),
    line("editor entities (v4)", snapshot.editorEntities, served?.editorEntities),
    line("areas", snapshot.areas, served?.areas),
    line("editor areas (v4)", snapshot.editorAreas, served?.editorAreas),
  ].join("\n");
}

function backupRoot(): string {
  return process.env.WAM_BACKUP_DIR ?? join(PKG_ROOT, ".wam-backups");
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function argValue(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
}

/** Registry path → file path inside a snapshot dir (snapshots mirror paths). */
function snapshotFile(root: string, timestamp: string, room: string): string {
  return join(root, timestamp, room);
}

export async function runOverlayRestore(
  argv: string[],
  deps: { fetchImpl?: typeof fetch; log?: (line: string) => void } = {},
): Promise<number> {
  const log = deps.log ?? console.log;
  const doFetch = deps.fetchImpl ?? fetch;
  const command = argv[0];

  if (command === "snapshot") {
    const timestamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
    const result = await backupServedOverlays({
      mapStorageUrl: requireEnv("MAP_STORAGE_URL"),
      backupRoot: backupRoot(),
      timestamp,
      fetchImpl: deps.fetchImpl,
    });
    log(
      `snapshot ${timestamp}: ${result.backedUp} WAM(s) → ${result.snapshotDir}` +
        (result.failed.length ? ` (${result.failed.length} unreadable)` : ""),
    );
    return 0;
  }

  if (command === "list") {
    const root = backupRoot();
    const timestamp = argv[1];
    if (!timestamp) {
      const snapshots = readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
      for (const name of snapshots) log(name);
      if (!snapshots.length) log("(no snapshots)");
      return 0;
    }
    const dir = join(root, timestamp);
    const walk = (rel: string): string[] => {
      const out: string[] = [];
      for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
        const child = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) out.push(...walk(child));
        else if (entry.name.endsWith(".wam")) out.push(child);
      }
      return out;
    };
    for (const room of walk("").sort()) {
      const size = statSync(join(dir, room)).size;
      log(`${room} (${size} bytes)`);
    }
    return 0;
  }

  if (command === "restore") {
    const room = argValue(argv, "--room");
    const timestamp = argValue(argv, "--snapshot");
    const execute = argv.includes("--execute");
    if (!room || !timestamp) {
      log("usage: restore --room <registry path> --snapshot <timestamp> [--execute]");
      return 2;
    }
    const file = snapshotFile(backupRoot(), timestamp, room);
    const bytes = readFileSync(file);
    const snapshotSummary = summarizeOverlay(bytes);
    if (!snapshotSummary) throw new Error(`snapshot ${file} is not parseable JSON`);

    const mapStorageUrl = requireEnv("MAP_STORAGE_URL");
    const servedRes = await doFetch(`${mapStorageUrl}/${room}`, {
      headers: servedMapListHeaders(),
    });
    const servedBytes = servedRes.ok ? Buffer.from(await servedRes.arrayBuffer()) : null;
    const servedSummary = servedBytes ? summarizeOverlay(servedBytes) : null;

    log(`restore ${room} from snapshot ${timestamp}${execute ? "" : " (DRY RUN)"}`);
    log(formatSummaryDelta(snapshotSummary, servedSummary));
    if (!servedBytes) {
      log(
        `  served: HTTP ${servedRes.status} — a pruned room cannot be restored over PATCH; ` +
          `recreate it through the release pipeline first, then restore its overlay.`,
      );
      return 1;
    }
    if (!execute) {
      log("dry run — pass --execute to write via the authenticated JSON-Patch channel.");
      return 0;
    }

    const token = requireEnv("MAP_STORAGE_AUTHENTICATION_TOKEN");
    // Per-top-level-key replaces (+ removes for keys the snapshot lacks): the
    // storage's patch validator rejects the root path "" (live-verified
    // MissingError), so a whole-document restore is expressed as one patch
    // array over every top-level key — still one mutation-lease-wrapped,
    // MapValidator-checked write on the same channel the dressing passes use.
    const snapshotDoc = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
    const servedDoc = JSON.parse(servedBytes.toString("utf8")) as Record<string, unknown>;
    const patch: { op: string; path: string; value?: unknown }[] = [];
    for (const key of Object.keys(snapshotDoc)) {
      patch.push({
        op: key in servedDoc ? "replace" : "add",
        path: `/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`,
        value: snapshotDoc[key],
      });
    }
    for (const key of Object.keys(servedDoc)) {
      if (!(key in snapshotDoc)) {
        patch.push({ op: "remove", path: `/${key.replaceAll("~", "~0").replaceAll("/", "~1")}` });
      }
    }
    const res = await doFetch(`${mapStorageUrl}/${room}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json-patch+json",
      },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`restore write failed: HTTP ${res.status}\n${body.slice(0, 500)}`);
    }
    log(`restored ${room} (HTTP ${res.status}).`);
    return 0;
  }

  log(
    "usage: overlay:restore <snapshot | list [timestamp] | restore --room X --snapshot T [--execute]>",
  );
  return 2;
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === (await import("node:path")).resolve(process.argv[1]);
if (invokedDirectly) {
  runOverlayRestore(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error((error as Error).message);
      process.exit(1);
    });
}
