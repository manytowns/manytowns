/**
 * Deploy fetch-merge-reship (Map Manager). Runs BETWEEN gen and upload: for
 * each room whose registry `overlay_policy` is `merge`/`frozen`, fetch the currently-
 * served `.wam`, splice its staff-owned parts back into the freshly-built `dist/` WAM
 * (mergeOverlay), validate, and overwrite the dist file. Rooms on `regenerate`
 * (the default) are untouched — the compiler WAM ships as-is.
 *
 * FAIL-CLOSED: if a merge/frozen room's served WAM can't be fetched, the whole deploy
 * ABORTS rather than silently regenerate-and-wipe staff edits. A 404 (never deployed)
 * is the one benign case → merge against null → ship the compiler WAM.
 *
 * In tools/ (out of the compiler-fingerprint closure). The DB + fetch are injectable
 * so the pipeline is unit-testable without a live DB or map-storage.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { and, createDb, eq, isNull, schema } from "@manytowns/db";
import { REPO_ROOT, servedMapListHeaders } from "../src/env.ts";
import { gameProps, propLayers, type GameProps } from "../src/game-props.ts";
import { gamePropFile } from "../src/read-game-props.ts";
import { validateWam } from "../src/validate.ts";
import type { WamFile } from "../src/wam.ts";
import { plotTypeFromWam } from "../src/plot-classification-contract.ts";
import type { GameMaps } from "../src/game-maps.ts";
import type { WorldSpecV1 } from "../src/spec/world-spec.ts";
import {
  mergeOverlay,
  sameAreaGeometry,
  type OverlayPolicy,
  type OverlayWam,
} from "./merge-overlays.ts";
import {
  findOverlayClashes,
  formatOverlayClashes,
  type ClashEntity,
  type ClashPropInfo,
  type ClashTmj,
} from "./overlay-clashes.ts";
import {
  assertServedInventory,
  backupServedOverlays,
  type BackupResult,
} from "./backup-served-overlays.ts";

let propInfoByKey: Map<string, ClashPropInfo> | undefined;
let propInfoFor: GameProps | undefined;

/** Size and class of every prop, from the generated prop manifests: the engine's, the setting's and the game's. */
function mtPropInfo(prefabId: string): ClashPropInfo | undefined {
  const game = gameProps();
  if (!propInfoByKey || propInfoFor !== game) {
    propInfoFor = game;
    const files = [
      "packages/wa-maps/generated/prop-asset-manifest.json",
      ...propLayers(game)
        .filter(({ sheets }) => sheets.length > 0)
        .map((layer) => gamePropFile(layer.game, "manifest.json")),
    ];
    const items = files.flatMap(
      (file) =>
        (
          JSON.parse(readFileSync(join(REPO_ROOT, file), "utf8")) as {
            items: {
              manifestKey: string;
              class: string;
              geometry: { width: number; height: number };
            }[];
          }
        ).items,
    );
    propInfoByKey = new Map(
      items.map((item) => [
        item.manifestKey,
        {
          width: item.geometry.width,
          height: item.geometry.height,
          wallMount: item.class === "wall-mount",
        },
      ]),
    );
  }
  return propInfoByKey.get(prefabId);
}

/**
 * Warn about kept staff props that sit on compiled standing art. Read-only: a
 * room with no TMJ beside its WAM, or a prop the manifest does not know, is
 * simply not checked.
 */
function overlayClashWarnings(distFile: string, registryPath: string, wam: OverlayWam): string[] {
  const tmjFile = distFile.replace(/\.wam$/, ".tmj");
  if (!existsSync(tmjFile)) return [];
  const tmj = JSON.parse(readFileSync(tmjFile, "utf8")) as ClashTmj;
  const entities = (wam.entities ?? {}) as Record<string, ClashEntity>;
  return formatOverlayClashes(registryPath, findOverlayClashes(tmj, entities, mtPropInfo));
}

export interface MergeStaffOverlaysOptions {
  distDir: string;
  mapStorageUrl: string;
  /** Upload directory ("maps") — prepended to a dist-relative path to form the
   *  registry path AND the served URL suffix. */
  directory: string;
  /** The game's rules for what staff placed in one room (GameMaps). */
  overlayOptions?: GameMaps["overlayOptions"];
  /** Injectable for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
  /** Injectable for tests; defaults to reading the default world's rooms from the DB. */
  loadPolicies?: () => Promise<Map<string, OverlayPolicy>>;
  /** A single pre-merge inventory/byte snapshot captured by the release orchestrator. */
  servedSnapshot?: {
    inventoryPaths: readonly string[];
    snapshotBytes: ReadonlyMap<string, Buffer>;
  };
  /** Injectable for tests; defaults to the WAM-schema validator. Returns errors ([] = ok). */
  validateImpl?: (wam: WamFile) => string[];
}

export interface MergeStaffOverlaysResult {
  /** Registry paths whose served overlay was merged into dist. */
  merged: string[];
  /** merge/frozen rooms with nothing served yet (compiler WAM shipped as-is). */
  firstDeploy: string[];
  /** Count of rooms left on `regenerate` (untouched). */
  regenerated: number;
  /** Warnings: placed props that overlap compiled standing art (overlay-clashes.ts). */
  clashes?: string[];
}

/** Per-room overlay policy keyed by registry path ("maps/*.wam"), default world. */
export interface ReleasePolicySnapshot {
  worldId: string;
  worldSlug: string;
  policies: Map<string, OverlayPolicy>;
}

export async function loadReleasePolicySnapshotFromDb(
  databaseUrl?: string,
): Promise<ReleasePolicySnapshot> {
  const { db, pool } = createDb(databaseUrl);
  try {
    const defaultWorlds = await db
      .select({ id: schema.worlds.id, slug: schema.worlds.slug })
      .from(schema.worlds)
      .where(and(eq(schema.worlds.isDefault, true), isNull(schema.worlds.retiredAt)));
    if (defaultWorlds.length !== 1) {
      throw new Error(
        `world release requires exactly one active default world; found ${defaultWorlds.length}`,
      );
    }
    const rows = await db
      .select({ path: schema.rooms.path, overlayPolicy: schema.rooms.overlayPolicy })
      .from(schema.rooms)
      .where(and(eq(schema.rooms.worldId, defaultWorlds[0]!.id), isNull(schema.rooms.retiredAt)));
    const finalDefaultWorlds = await db
      .select({ id: schema.worlds.id })
      .from(schema.worlds)
      .where(and(eq(schema.worlds.isDefault, true), isNull(schema.worlds.retiredAt)));
    if (finalDefaultWorlds.length !== 1 || finalDefaultWorlds[0]!.id !== defaultWorlds[0]!.id) {
      throw new Error("world release default world changed while its policies were being read");
    }
    return {
      worldId: defaultWorlds[0]!.id,
      worldSlug: defaultWorlds[0]!.slug,
      policies: new Map(rows.map((r) => [r.path, r.overlayPolicy])),
    };
  } finally {
    await pool.end();
  }
}

export async function loadPoliciesFromDb(
  databaseUrl?: string,
): Promise<Map<string, OverlayPolicy>> {
  return (await loadReleasePolicySnapshotFromDb(databaseUrl)).policies;
}

/** dist-relative paths of every .wam under distDir (POSIX-normalized). */
function walkWam(distDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.endsWith(".wam")) out.push(relative(distDir, p).replaceAll("\\", "/"));
    }
  };
  walk(distDir);
  return out;
}

interface PersonalAreaRectangle {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const PERSONAL_AREA_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function personalAreaRectangles(wam: OverlayWam, registryPath: string): PersonalAreaRectangle[] {
  const rectangles: PersonalAreaRectangle[] = [];
  const areaIds = new Set<string>();
  for (const [index, area] of (wam.areas ?? []).entries()) {
    if (!(area.properties ?? []).some((property) => property.type === "personalAreaPropertyData")) {
      continue;
    }
    if (typeof area.id !== "string" || !PERSONAL_AREA_ID.test(area.id)) {
      throw new Error(
        `overlay merge ABORTED for ${registryPath}: final personal area at index ${index} has a malformed plot id`,
      );
    }
    if (areaIds.has(area.id)) {
      throw new Error(
        `overlay merge ABORTED for ${registryPath}: final plot WAM contains duplicate personal-area plot id ${area.id}`,
      );
    }
    areaIds.add(area.id);
    const { x, y, width, height } = area;
    if (
      typeof x !== "number" ||
      !Number.isFinite(x) ||
      typeof y !== "number" ||
      !Number.isFinite(y) ||
      typeof width !== "number" ||
      !Number.isFinite(width) ||
      width <= 0 ||
      typeof height !== "number" ||
      !Number.isFinite(height) ||
      height <= 0 ||
      !Number.isFinite(x + width) ||
      !Number.isFinite(y + height)
    ) {
      throw new Error(
        `overlay merge ABORTED for ${registryPath}: final personal area ${area.id} has invalid rectangle geometry`,
      );
    }
    rectangles.push({ id: area.id, x, y, width, height });
  }
  return rectangles;
}

function rectanglesOverlap(left: PersonalAreaRectangle, right: PersonalAreaRectangle): boolean {
  return (
    left.x < right.x + right.width &&
    left.x + left.width > right.x &&
    left.y < right.y + right.height &&
    left.y + left.height > right.y
  );
}

/**
 * Staff-authored plots are merged after the compiler has validated its own room
 * view, so only the exact final WAM can prove that a retained editor plot does
 * not collide with a newly compiled plot. Edge contact is allowed; only a
 * positive-area intersection is an overlap, matching the live authoring guard.
 */
function assertFinalPlotPersonalAreasDoNotOverlap(
  compiled: OverlayWam,
  merged: OverlayWam,
  registryPath: string,
): void {
  const plotType = plotTypeFromWam(compiled, `${registryPath} (compiled)`);
  if (plotType === null) return;
  const plots = personalAreaRectangles(merged, registryPath);
  for (let index = 0; index < plots.length; index += 1) {
    for (let otherIndex = index + 1; otherIndex < plots.length; otherIndex += 1) {
      const left = plots[index]!;
      const right = plots[otherIndex]!;
      if (rectanglesOverlap(left, right)) {
        throw new Error(
          `overlay merge ABORTED for ${registryPath}: final ${plotType} WAM personal areas ${left.id} and ${right.id} overlap; refusing to write a release with colliding plots`,
        );
      }
    }
  }
}

export async function mergeStaffOverlays(
  opts: MergeStaffOverlaysOptions,
): Promise<MergeStaffOverlaysResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  const policies = await (opts.loadPolicies ?? loadPoliciesFromDb)();
  const result: MergeStaffOverlaysResult = {
    merged: [],
    firstDeploy: [],
    regenerated: 0,
    clashes: [],
  };

  // Nothing opted in → skip all fetches (the common case; deploy is unchanged).
  if (![...policies.values()].some((p) => p !== "regenerate")) {
    result.regenerated = walkWam(opts.distDir).length;
    return result;
  }

  const base = opts.mapStorageUrl.replace(/\/+$/, "");

  // Fetch the served-map inventory ONCE — the authoritative "what exists" oracle.
  // A room ABSENT here is a genuine first deploy (ship the compiler WAM); a room
  // PRESENT here whose individual WAM then fails to fetch is a contradiction, so a
  // transient 404/error can never be misread as "never deployed" and wipe edits.
  let servedPaths: Set<string>;
  if (opts.servedSnapshot) {
    servedPaths = new Set(opts.servedSnapshot.inventoryPaths);
  } else {
    try {
      const invRes = await doFetch(`${base}/maps`, { headers: servedMapListHeaders() });
      if (!invRes.ok) throw new Error(`GET /maps → HTTP ${invRes.status}`);
      const inventory: unknown = await invRes.json();
      assertServedInventory(inventory, "overlay merge");
      // Scope to this release's namespace: map-storage serves every namespace it
      // holds, and a foreign one is neither shipped nor pruned here.
      servedPaths = new Set(
        Object.keys(inventory.maps).filter((path) => path.startsWith(`${opts.directory}/`)),
      );
    } catch (err) {
      throw new Error(
        `overlay merge ABORTED: cannot read the served-map inventory (${(err as Error).message}). ` +
          `Refusing to deploy — without it a merge/frozen room could be wrongly wiped.`,
      );
    }
  }

  for (const rel of walkWam(opts.distDir)) {
    const registryPath = `${opts.directory}/${rel}`; // "maps/demo/mainstreet.wam"
    const policy = policies.get(registryPath) ?? "regenerate";
    if (policy === "regenerate") {
      result.regenerated++;
      continue;
    }

    const distFile = join(opts.distDir, rel);
    const compiled = JSON.parse(readFileSync(distFile, "utf8")) as OverlayWam;

    // Not in the inventory → genuinely never deployed → ship the compiler WAM.
    if (!servedPaths.has(registryPath)) {
      result.firstDeploy.push(registryPath);
      continue;
    }

    // In the inventory → the served WAM MUST be fetchable. Any failure (incl. a 404
    // now) is a contradiction → FAIL-CLOSED (never wipe a room that demonstrably exists).
    let served: OverlayWam;
    try {
      if (opts.servedSnapshot) {
        const bytes = opts.servedSnapshot.snapshotBytes.get(registryPath);
        if (!bytes) throw new Error("snapshot bytes are missing");
        served = JSON.parse(bytes.toString("utf8")) as OverlayWam;
      } else {
        const res = await doFetch(`${base}/${registryPath}`, {
          headers: servedMapListHeaders(),
        });
        if (!res.ok) throw new Error(`served WAM responded HTTP ${res.status}`);
        served = (await res.json()) as OverlayWam;
      }
    } catch (err) {
      throw new Error(
        `overlay merge ABORTED for ${registryPath} (policy=${policy}): the room is in the served ` +
          `inventory but its WAM could not be fetched (${(err as Error).message}). ` +
          `Refusing to deploy — a compiler-only WAM would wipe staff edits.`,
      );
    }

    const mergedWam = mergeOverlay(compiled, served, policy, opts.overlayOptions?.(registryPath));
    const validate = opts.validateImpl ?? validateWam;
    const errors = validate(mergedWam as unknown as WamFile);
    if (errors.length > 0) {
      throw new Error(
        `overlay merge ABORTED for ${registryPath}: merged WAM failed WAM-schema validation:\n` +
          errors.join("\n"),
      );
    }
    assertFinalPlotPersonalAreasDoNotOverlap(compiled, mergedWam, registryPath);
    writeFileSync(distFile, `${JSON.stringify(mergedWam, null, 1)}\n`);
    result.merged.push(registryPath);
    (result.clashes ??= []).push(...overlayClashWarnings(distFile, registryPath, mergedWam));
  }
  return result;
}

export interface StaffWipeRoom {
  path: string;
  entities: number;
  areas: number;
  /** Runtime claims this release would discard. Omitted when there are none. */
  claims?: StaffWipeClaim[];
}

export interface StaffWipeClaim {
  areaId: string;
  areaName: string;
  ownerId: string;
  reason:
    | "regenerate"
    | "area-removed-or-renamed"
    | "area-moved"
    | "room-removed"
    | "plot-classification-changed";
}

/** UUID version nibble: editor-created ids are v4; the compiler mints v5
 * (deterministicUuid). The same authorship rule the merge itself applies. */
function isEditorId(id: string): boolean {
  return id.length === 36 && id.charAt(14) === "4";
}

function isCompilerId(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

function personalAreaClaims(wam: OverlayWam): Omit<StaffWipeClaim, "reason">[] {
  return (wam.areas ?? []).flatMap((area) =>
    (area.properties ?? []).flatMap((property) =>
      property.type === "personalAreaPropertyData" && typeof property.ownerId === "string"
        ? [
            {
              areaId: area.id,
              areaName: typeof area.name === "string" ? area.name : "(unnamed)",
              ownerId: property.ownerId,
            },
          ]
        : [],
    ),
  );
}

function compiledPersonalArea(wam: OverlayWam, areaId: string) {
  return (wam.areas ?? []).find(
    (area) =>
      area.id === areaId &&
      (area.properties ?? []).some((property) => property.type === "personalAreaPropertyData"),
  );
}

function orphanedClaims(
  registryPath: string,
  policy: OverlayPolicy,
  served: OverlayWam,
  compiledWams: ReadonlyMap<string, OverlayWam>,
): StaffWipeClaim[] {
  const compiled = compiledWams.get(registryPath);
  const orphaned: StaffWipeClaim[] = [];
  const servedPlotType = plotTypeFromWam(served, `${registryPath} (served)`);
  const compiledPlotType = compiled
    ? plotTypeFromWam(compiled, `${registryPath} (compiled)`)
    : null;
  const changesPlotClassification =
    compiled !== undefined && servedPlotType !== null && compiledPlotType !== servedPlotType;
  for (const claim of personalAreaClaims(served)) {
    if (!compiled) {
      orphaned.push({ ...claim, reason: "room-removed" });
      continue;
    }
    if (changesPlotClassification) {
      orphaned.push({ ...claim, reason: "plot-classification-changed" });
      continue;
    }
    if (policy === "frozen") continue;
    if (policy === "regenerate") {
      orphaned.push({ ...claim, reason: "regenerate" });
      continue;
    }
    // Merge retains editor-authored (non-v5) areas wholesale. Compiler-authored
    // personal areas survive only by exact id, with ownerId copied into that fresh
    // area; an old v5 id must not be mistaken for a staff area and resurrected.
    if (!isCompilerId(claim.areaId)) continue;
    const currentArea = compiledPersonalArea(compiled, claim.areaId);
    if (!currentArea) {
      orphaned.push({ ...claim, reason: "area-removed-or-renamed" });
      continue;
    }
    const servedArea = (served.areas ?? []).find((area) => area.id === claim.areaId)!;
    if (!sameAreaGeometry(currentArea, servedArea)) {
      orphaned.push({ ...claim, reason: "area-moved" });
    }
  }
  return orphaned;
}

export function loadCompiledWamView(distDir: string, directory: string): Map<string, OverlayWam> {
  const compiledWams = new Map<string, OverlayWam>();
  for (const rel of walkWam(distDir)) {
    const registryPath = `${directory}/${rel}`;
    try {
      compiledWams.set(
        registryPath,
        JSON.parse(readFileSync(join(distDir, rel), "utf8")) as OverlayWam,
      );
    } catch (error) {
      throw new Error(
        `staff-overlay wipe analysis ABORTED for ${registryPath}: current compiler WAM is unreadable (${(error as Error).message})`,
      );
    }
  }
  return compiledWams;
}

/**
 * Every room whose staff dressing THIS deploy would destroy: policy
 * `regenerate` (explicit or by the fail-safe default) with editor-authored
 * entities or areas in the served snapshot, plus personal-area claims the
 * current compiler view cannot preserve. Pure — reads only the snapshot bytes
 * the backup already holds and the caller's captured compiler view. Removed
 * rooms are included because the frozen-release upload prunes them.
 */
export function staffWipeManifest(
  policies: ReadonlyMap<string, OverlayPolicy>,
  snapshot: {
    inventoryPaths: readonly string[];
    snapshotBytes: ReadonlyMap<string, Buffer>;
  },
  compiledWams: ReadonlyMap<string, OverlayWam>,
): StaffWipeRoom[] {
  const rooms: StaffWipeRoom[] = [];
  for (const registryPath of snapshot.inventoryPaths) {
    const policy = policies.get(registryPath) ?? "regenerate";
    const bytes = snapshot.snapshotBytes.get(registryPath);
    if (!bytes) continue;
    let wam: OverlayWam;
    try {
      wam = JSON.parse(bytes.toString("utf8")) as OverlayWam;
    } catch {
      continue; // unreadable snapshots are the backup's failure list, not ours
    }
    const compilerRoomRemoved = !compiledWams.has(registryPath);
    const destroysStaffOverlay = policy === "regenerate" || compilerRoomRemoved;
    const entities = destroysStaffOverlay
      ? Object.keys(wam.entities ?? {}).filter(isEditorId).length
      : 0;
    const areas = destroysStaffOverlay
      ? (wam.areas ?? []).filter((area) => typeof area?.id === "string" && isEditorId(area.id))
          .length
      : 0;
    const claims = orphanedClaims(registryPath, policy, wam, compiledWams);
    if (entities || areas || claims.length) {
      rooms.push({
        path: registryPath,
        entities,
        areas,
        ...(claims.length ? { claims } : {}),
      });
    }
  }
  return rooms.sort((a, b) => a.path.localeCompare(b.path));
}

export interface PreserveStaffOverlaysOptions {
  distDir: string;
  mapStorageUrl: string;
  directory: string;
  /** The game whose world and hand-placed things these are. */
  game: Pick<GameMaps, "world" | "overlayOptions">;
  /** Acknowledge the staff/claim wipe manifest and proceed (WORLD_RELEASE_ALLOW_WIPE=1). */
  allowWipe?: boolean;
  /** Where WAM snapshots are archived; a filesystem-safe snapshot id. */
  backupRoot: string;
  timestamp: string;
  keep?: number;
  fetchImpl?: typeof fetch;
  loadPolicies?: () => Promise<Map<string, OverlayPolicy>>;
  validateImpl?: (wam: WamFile) => string[];
}

export interface PreserveStaffOverlaysResult {
  skipped: boolean;
  backup: BackupResult;
  merge: MergeStaffOverlaysResult;
  /** Rooms whose staff dressing or runtime claims this deploy destroys. */
  wipes: StaffWipeRoom[];
  /** The one policy snapshot used for both merge behavior and the release baseline. */
  policies: Map<string, OverlayPolicy>;
}

function hasClaimablePersonalArea(wam: OverlayWam): boolean {
  return (wam.areas ?? []).some((area) =>
    (area.properties ?? []).some((property) => property.type === "personalAreaPropertyData"),
  );
}

/**
 * The overlay policy the compiler DECLARES for each room, keyed by registry path.
 * Consulted only for rooms the registry does not know yet — see the guard below.
 */
export function declaredOverlayPolicies(world: WorldSpecV1): Map<string, OverlayPolicy> {
  const declared = new Map<string, OverlayPolicy>();
  for (const room of world.rooms) {
    const policy = room.registry?.overlayPolicy;
    if (policy) declared.set(room.path, policy);
  }
  return declared;
}

/**
 * A regenerate policy is structurally incompatible with a claimable room:
 * claiming and furnishing necessarily creates editor-authored state that the
 * next release would destroy. Fail before fetching or mutating served state.
 *
 * A room the registry does not know yet is judged on what the compiler DECLARES
 * rather than on the regenerate default. Defaulting it to regenerate made a new
 * claimable room unshippable: preparation demanded a registry row, but registry
 * rows are created by activation, which runs after upload. The default is safe to
 * relax here precisely because such a room cannot hold a claim — plot authoring
 * resolves the room through the registry and refuses anything whose policy is not
 * merge (`packages/api/src/plot-authoring.ts`), so an unregistered room has no
 * claimed or furnished state for this release to destroy. A room that IS
 * registered is still judged on its live policy, which is the case that matters.
 */
export function assertClaimableRoomsUseDurableOverlays(
  policies: ReadonlyMap<string, OverlayPolicy>,
  compiledWams: ReadonlyMap<string, OverlayWam>,
  declaredPolicies: ReadonlyMap<string, OverlayPolicy>,
): void {
  const invalid = [...compiledWams]
    .filter(([registryPath, wam]) => {
      if (!hasClaimablePersonalArea(wam)) return false;
      const live = policies.get(registryPath);
      if (live !== undefined) return live === "regenerate";
      return (declaredPolicies.get(registryPath) ?? "regenerate") === "regenerate";
    })
    .map(([registryPath]) => registryPath)
    .sort((left, right) => left.localeCompare(right));
  if (invalid.length > 0) {
    throw new Error(
      `claimable personal-area rooms must use merge or frozen overlay policy; regenerate would destroy claimed and furnished plots: ${invalid.join(", ")}`,
    );
  }
}

/**
 * The deploy-time orchestrator (called by deploy.ts between gen and upload). Loads
 * the per-room policies ONCE; if no room opted into merge/frozen, it's a no-op and
 * the merge is a no-op. It still snapshots the served WAMs because release review
 * is asynchronous: every WAM the archive can overwrite needs a durable prior-byte
 * baseline. Merge/frozen rooms are then merged from those exact snapshot bytes,
 * never from a second inventory/fetch view. Both steps fail-closed.
 */
export async function preserveStaffOverlays(
  opts: PreserveStaffOverlaysOptions,
): Promise<PreserveStaffOverlaysResult> {
  const policies = await (opts.loadPolicies ?? loadPoliciesFromDb)();
  const compiledWams = loadCompiledWamView(opts.distDir, opts.directory);
  assertClaimableRoomsUseDurableOverlays(
    policies,
    compiledWams,
    declaredOverlayPolicies(opts.game.world),
  );
  const skipped = ![...policies.values()].some((p) => p !== "regenerate");

  // Snapshot BEFORE the deploy overwrites anything, so a bad merge is recoverable.
  const backup = await backupServedOverlays({
    mapStorageUrl: opts.mapStorageUrl,
    namespace: opts.directory,
    backupRoot: opts.backupRoot,
    timestamp: opts.timestamp,
    keep: opts.keep,
    fetchImpl: opts.fetchImpl,
  });
  console.log(
    `backed up ${backup.backedUp} served WAM(s) → ${backup.snapshotDir}` +
      (backup.failed.length
        ? ` (${backup.failed.length} unreadable: ${backup.failed.join(", ")})`
        : "") +
      (backup.pruned.length ? `; pruned ${backup.pruned.length} old snapshot(s)` : ""),
  );

  // The wipe report (audit 1E): regenerate is the fail-safe default, which
  // makes destroying staff dressing SILENT — so the release preparation
  // refuses to proceed past an unacknowledged non-empty manifest.
  const wipes = staffWipeManifest(
    policies,
    {
      inventoryPaths: backup.inventoryPaths,
      snapshotBytes: backup.snapshotBytes,
    },
    compiledWams,
  );
  if (wipes.length) {
    for (const w of wipes) {
      const policy = policies.get(w.path) ?? "regenerate";
      console.log(
        `WIPE: ${w.path} — ${w.entities} staff entit${w.entities === 1 ? "y" : "ies"}, ${w.areas} staff area${w.areas === 1 ? "" : "s"} (policy: ${policy})`,
      );
      for (const claim of w.claims ?? []) {
        console.log(
          `  CLAIM: ${claim.areaName} (${claim.areaId}), owner ${claim.ownerId}, reason ${claim.reason}`,
        );
      }
    }
    if (!opts.allowWipe) {
      throw new Error(
        `staff-overlay wipe refused: ${wipes.length} room(s) carry staff edits or personal-area claims this release would destroy (listed above). ` +
          `Use merge with stable claimed area ids, or acknowledge with WORLD_RELEASE_ALLOW_WIPE=1.`,
      );
    }
    console.log(`WORLD_RELEASE_ALLOW_WIPE=1 acknowledged — proceeding.`);
  }

  const merge = await mergeStaffOverlays({
    distDir: opts.distDir,
    mapStorageUrl: opts.mapStorageUrl,
    directory: opts.directory,
    fetchImpl: opts.fetchImpl,
    validateImpl: opts.validateImpl,
    overlayOptions: opts.game.overlayOptions,
    loadPolicies: async () => policies,
    servedSnapshot: {
      inventoryPaths: backup.inventoryPaths,
      snapshotBytes: backup.snapshotBytes,
    },
  });
  for (const line of merge.clashes ?? []) console.warn(line);
  console.log(
    `overlay preserve: merged ${merge.merged.length}, first-deploy ${merge.firstDeploy.length}, ` +
      `regenerate ${merge.regenerated}.`,
  );
  return { skipped, backup, merge, wipes, policies };
}
