import { readFileSync } from "node:fs";
import { posix as posixPath } from "node:path";
import { Ajv } from "ajv";
import type { TmjLayer, TmjMap, TmjTileLayer } from "./tmj.ts";
import { GID_MASK, INTENTIONAL_COLLISION } from "./tmj.ts";
import { readCrossings, waysAcross } from "./crossings.ts";
import { levelsOf } from "./roofs.ts";
import { WORLD_TILE_PX } from "./tile-size.ts";
import type { WamArea, WamFile } from "./wam.ts";

/**
 * Validation ladder, cheap -> strong:
 * TS types (compile) -> these lints -> map storage's own check on upload ->
 * browser smoke test. A room file is checked against schemas/wam.schema.json.
 */

function tileLayersRecursively(layers: readonly TmjLayer[]): TmjTileLayer[] {
  return layers.flatMap((layer) =>
    layer.type === "tilelayer"
      ? [layer]
      : layer.type === "group"
        ? tileLayersRecursively(layer.layers)
        : [],
  );
}

export function lintTmj(map: TmjMap): string[] {
  const errors: string[] = [];
  const push = (msg: string) => errors.push(msg);

  if (map.orientation !== "orthogonal") push("orientation must be orthogonal");
  if (map.tilewidth !== WORLD_TILE_PX || map.tileheight !== WORLD_TILE_PX)
    push(`tiles must be ${WORLD_TILE_PX}x${WORLD_TILE_PX}`);
  if (map.width <= 0 || map.height <= 0) push("map dimensions must be positive");

  // Tileset bookkeeping
  let expectedFirstgid = 1;
  const ranges: { first: number; last: number }[] = [];
  for (const ts of map.tilesets) {
    if (ts.firstgid !== expectedFirstgid) {
      push(`tileset "${ts.name}" firstgid ${ts.firstgid}, expected ${expectedFirstgid}`);
    }
    const columns = Math.floor(
      (ts.imagewidth - 2 * ts.margin + ts.spacing) / (ts.tilewidth + ts.spacing),
    );
    if (columns !== ts.columns) {
      push(`tileset "${ts.name}" columns ${ts.columns} inconsistent with image math (${columns})`);
    }
    // L12: rows from image math must agree with tilecount too (the columns-only
    // check misses a wrong imageheight — e.g. extrusion metadata drift).
    const rows = Math.floor(
      (ts.imageheight - 2 * ts.margin + ts.spacing) / (ts.tileheight + ts.spacing),
    );
    if (rows * columns !== ts.tilecount) {
      push(
        `tileset "${ts.name}" rows*columns (${rows}x${columns}) != tilecount ${ts.tilecount} — check imageheight`,
      );
    }
    ranges.push({ first: ts.firstgid, last: ts.firstgid + ts.tilecount - 1 });
    expectedFirstgid = ts.firstgid + ts.tilecount;
  }

  const layerIds = new Set<number>();
  let hasFloorLayer = false;
  let hasStart = false;
  let maxLayerId = 0;
  let maxObjectId = 0;

  // Flatten groups (Tiled renders groups' children in place, in order)
  const flat: (TmjMap["layers"][number] & {
    type: "tilelayer" | "objectgroup";
  })[] = [];
  for (const layer of map.layers) {
    if (layer.type === "group") {
      if (layerIds.has(layer.id)) push(`duplicate layer id ${layer.id}`);
      layerIds.add(layer.id);
      maxLayerId = Math.max(maxLayerId, layer.id);
      flat.push(...layer.layers);
    } else {
      flat.push(layer);
    }
  }

  const collisionLayers = tileLayersRecursively(map.layers).filter(
    (layer) => layer.name === "collisions",
  );
  if (collisionLayers.length > 1) {
    push(
      `found ${collisionLayers.length} tile layers named "collisions"; ` +
        `expected at most one across the full layer tree`,
    );
  }

  // L10: the 'above' group must be the LAST top-level layer — the game has no
  // Y-sort, so overhead paint order IS z-order; nothing may sort after it.
  const aboveIdx = map.layers.findIndex((l) => l.type === "group" && l.name === "above");
  if (aboveIdx >= 0 && aboveIdx !== map.layers.length - 1) {
    push("'above' group is not the last layer — overhead would sort below later layers");
  }

  for (const layer of flat) {
    if (layerIds.has(layer.id)) push(`duplicate layer id ${layer.id}`);
    layerIds.add(layer.id);
    maxLayerId = Math.max(maxLayerId, layer.id);

    if (layer.type === "objectgroup") {
      if (layer.name === "floorLayer") hasFloorLayer = true;
      for (const object of layer.objects) maxObjectId = Math.max(maxObjectId, object.id);
      continue;
    }

    if (layer.name === "start") hasStart = true;
    if (layer.properties?.some((p) => p.name === "startLayer" && p.value === true)) {
      hasStart = true;
    }
    if (layer.width !== map.width || layer.height !== map.height) {
      push(`layer "${layer.name}" dims ${layer.width}x${layer.height} != map dims`);
    }
    if (layer.data.length !== map.width * map.height) {
      push(`layer "${layer.name}" data length ${layer.data.length} != ${map.width * map.height}`);
    }
    for (let i = 0; i < layer.data.length; i++) {
      const raw = layer.data[i]!;
      if (raw < 0) {
        push(`layer "${layer.name}" cell ${i}: negative GID (emit unsigned with >>> 0)`);
        break;
      }
      const gid = raw & GID_MASK;
      if (gid === 0) continue;
      if (!ranges.some((r) => gid >= r.first && gid <= r.last)) {
        push(`layer "${layer.name}" cell ${i}: GID ${gid} resolves to no tileset`);
        break;
      }
    }
  }

  if (!hasFloorLayer) push('missing required objectgroup layer "floorLayer"');
  if (!hasStart) push('no start position: add a "start" tile layer (or a WAM start area)');
  if (map.nextlayerid <= maxLayerId)
    push(`nextlayerid ${map.nextlayerid} <= max layer id ${maxLayerId}`);
  if (map.nextobjectid <= maxObjectId)
    push(`nextobjectid ${map.nextobjectid} <= max object id ${maxObjectId}`);

  return errors;
}

/**
 * L11 — non-fatal: a collider on a cell with no art in any other tile
 * layer, not on the map border, and not marked intentional (pocket seals /
 * terrain cores, via sealRect/collideTerrain) is likely a misaligned
 * collideRect. Warns (not build-fail) — surfaces genuine strays for review
 * without the deliberate seals drowning them out.
 */
export function collisionWarnings(map: TmjMap): string[] {
  const intentional = (map as { [INTENTIONAL_COLLISION]?: Set<number> })[INTENTIONAL_COLLISION];
  const flat: TmjTileLayer[] = [];
  for (const l of map.layers)
    if (l.type === "group")
      flat.push(...(l.layers.filter((c) => c.type === "tilelayer") as TmjTileLayer[]));
    else if (l.type === "tilelayer") flat.push(l);
  const collisions = flat.find((l) => l.name === "collisions");
  if (!collisions) return [];
  // A collider should sit under a solid OBJECT, not just ground. Exclude the
  // walkable terrain/marker layers (which typically fill the whole map) so the
  // check catches prop collision that missed its sprite (and flags intentional
  // empty-area seals for a sanity look).
  const TERRAIN = new Set(["ground", "paths", "deco", "start", "collisions"]);
  // Match by BASE name: depth sub-banding emits `<base>@<row>` layers, so
  // a walkable layer like a sub-banded floor is `paths@12`, not `paths`. Strip
  // the `@row` suffix before the terrain test, else such a layer counts as
  // "art" and orphan colliders over it slip through (bites interiors).
  const art = flat.filter(
    (l) => !TERRAIN.has(l.name.split("@")[0]!) && !l.name.startsWith("ground-pictures"),
  );
  const { width: W, height: H } = map;
  const orphans: string[] = [];
  for (let i = 0; i < collisions.data.length; i++) {
    if ((collisions.data[i]! & GID_MASK) === 0) continue;
    const x = i % W;
    const y = Math.floor(i / W);
    if (x === 0 || y === 0 || x === W - 1 || y === H - 1) continue; // border seal
    if (intentional?.has(i)) continue; // deliberate seal / terrain core
    if (!art.some((l) => (l.data[i]! & GID_MASK) !== 0)) {
      orphans.push(`(${x},${y})`);
      if (orphans.length >= 8) break;
    }
  }
  return orphans.length
    ? [
        `${orphans.length}+ orphan collider(s) over bare ground: ${orphans.join(" ")} — misaligned collideRect, or an intentional pocket seal?`,
      ]
    : [];
}

/**
 * Area property `type`s that a player must be able to REACH on foot: exits (to
 * leave) and the interactive zones (A/V, embeds, broadcast) they trigger by
 * walking in. Ambient overlays — start (the seed), silent, focusable (camera) —
 * are not walk-to targets and are excluded so a large decorative focus zone
 * can't false-fail the lint.
 */
const REACH_TARGET_TYPES = new Set([
  "exit",
  "jitsiRoomProperty",
  "openWebsite",
  "speakerMegaphone",
  "listenerMegaphone",
]);

/**
 * Reachability lint — the "is it PLAYABLE" gate (the crux of robust programmatic
 * gen). Flood-fill from every spawn over walkable cells and fail if any exit or
 * interactive area can't be reached. This is exactly what a manual walk
 * catches: a fence ring, a prop-collision line, or a mis-cut
 * door that seals the spawn ships as structurally-valid but unplayable.
 *
 * Two boundaries make or break this lint:
 *  - COORDINATE SPACE. WAM areas are WORLD PIXELS (buildWam multiplies tiles by
 *    WORLD_TILE_PX, wam.ts); the collision grid is TILES. We divide areas back
 *    to tiles — miss this and every area "overlaps" a walkable cell (the numbers
 *    are ~16x too big) and the lint passes everything.
 *  - COLLISION SOURCE. Collision is single-source: every collide / seal /
 *    collideTerrain call funnels into the one `collisions` tile layer
 *    (core.ts collisionsLayer()), and art tiles never collide (grammar). So
 *    walkable == that layer's cell is 0 — no per-layer union needed.
 *
 * Movement is foot-cell granular (the game gates on the avatar's foot tile), so each
 * flood is 4-connected over the collision grid. Every logical spawn gets its
 * own flood: a start marker seeds both the marker AND its south foot cell, while
 * one WAM start area seeds all of its covered cells. Keeping those floods
 * separate proves every spawn can reach every target; merging them would let a
 * reachable spawn hide another spawn trapped in a disconnected region.
 *
 * A roof people walk on is a floor of its own over the ground, joined to it by ladders. Through a door
 * people get up there from another map, so with one, who can leave the map can come back on any roof.
 */
export function reachabilityErrors(map: TmjMap, wam: WamFile): string[] {
  const { width: W, height: H } = map;
  const flat: TmjTileLayer[] = [];
  for (const l of map.layers)
    if (l.type === "group")
      flat.push(...(l.layers.filter((c) => c.type === "tilelayer") as TmjTileLayer[]));
    else if (l.type === "tilelayer") flat.push(l);
  const collisions = flat.find((l) => l.name === "collisions");
  const startLayer = flat.find((l) => l.name === "start");
  const T = WORLD_TILE_PX;

  const { levels, ladders, standingAt } = levelsOf(map);
  type Cell = [x: number, y: number, level: number];
  const across = waysAcross(readCrossings(map), (x, y) => standingAt(x, y)[2]);
  const walkable = ([x, y, level]: Cell): boolean => {
    if (x < 0 || y < 0 || x >= W || y >= H) return false;
    const roof = levels.get(level);
    if (roof) return roof.floor.has(`${x},${y}`) && !roof.solid.has(`${x},${y}`);
    if (!collisions) return true; // no collider layer => open map
    return (collisions.data[y * W + x]! & GID_MASK) === 0;
  };
  const keyOf = ([x, y, level]: Cell): number => (level * H + y) * W + x;
  // Integer tile cells a pixel-space area rect covers (areas are tile-aligned).
  const areaCells = (a: WamArea): Cell[] => {
    const cells: Cell[] = [];
    const x1 = Math.ceil((a.x + a.width) / T);
    const y1 = Math.ceil((a.y + a.height) / T);
    for (let y = Math.floor(a.y / T); y < y1; y++)
      for (let x = Math.floor(a.x / T); x < x1; x++)
        if (x >= 0 && y >= 0 && x < W && y < H) cells.push(standingAt(x, y));
    return cells;
  };

  // Logical spawns: every start-layer marker (marker + south foot cell) and
  // every WAM start area. lintTmj already fails a room with no start at all, so
  // an empty list here simply leaves that diagnostic to lintTmj.
  const starts: { label: string; cells: Cell[] }[] = [];
  if (startLayer)
    for (let i = 0; i < startLayer.data.length; i++) {
      if (!(startLayer.data[i]! & GID_MASK)) continue;
      const x = i % W;
      const y = Math.floor(i / W);
      starts.push({
        label: `start marker (${x},${y})`,
        cells: [standingAt(x, y), standingAt(x, y + 1)],
      });
    }
  for (const a of wam.areas)
    if (a.properties.some((p) => p.type === "start"))
      starts.push({ label: `start area "${a.name}"`, cells: areaCells(a) });
  if (!starts.length) return [];

  const viableStarts = starts
    .map((start) => ({
      label: start.label,
      cells: start.cells.filter(walkable),
    }))
    .filter((start) => start.cells.length > 0);
  if (!viableStarts.length)
    return ["every spawn cell sits inside collision — the player spawns trapped in a wall"];

  // One 4-connected BFS per logical spawn. A marker's marker/foot candidates,
  // or a WAM start area's cells, stay grouped as alternative cells for that
  // single spawn; distinct markers/areas must independently reach each target.
  const traversals = viableStarts.map((start) => {
    const reached = new Set<number>();
    const queue: Cell[] = [];
    const step = (cell: Cell) => {
      const k = keyOf(cell);
      if (reached.has(k) || !walkable(cell)) return;
      reached.add(k);
      queue.push(cell);
    };
    start.cells.forEach(step);
    // It grows as it is walked.
    for (const [x, y, level] of queue) {
      for (const { x: at, foot, low, top, height } of ladders) {
        if (at !== x) continue;
        if (y === foot && level === low) step([x, top, height]);
        if (y === top && level === height) step([x, foot, low]);
      }
      for (const to of across({ x, y, level })) step([to.x, to.y, to.level]);
      for (const [dx, dy] of [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ] as const) {
        step([x + dx, y + dy, level]);
      }
    }
    return { label: start.label, reached, isUp: start.cells.some(([, , level]) => level > 0) };
  });
  const exits = wam.areas
    .filter((a) => a.properties.some((p) => p.type === "exit"))
    .flatMap((a) => areaCells(a).map(keyOf));
  /** From where people come back once they have left the map through a door. */
  const around = traversals.some(({ isUp }) => isUp)
    ? traversals.filter(({ isUp, reached }) => isUp || exits.some((k) => reached.has(k)))
    : [];

  const errors = starts
    .filter((start) => !start.cells.some(walkable))
    .map(
      (start) =>
        `${start.label} sits entirely inside collision — a player using it ` +
        `spawns trapped in a wall`,
    );
  for (const a of wam.areas) {
    if (!a.properties.some((p) => REACH_TARGET_TYPES.has(p.type))) continue;
    const kind = a.properties.some((p) => p.type === "exit") ? "exit" : "interactive";
    const walkableCells = areaCells(a).filter(walkable).map(keyOf);
    if (!walkableCells.length) {
      errors.push(
        `${kind} area "${a.name}" sits entirely on collision — the player ` +
          `can never stand in it to trigger it`,
      );
      continue;
    }
    const unreachableStarts = traversals
      .filter((one) => {
        const canLeave = exits.some((k) => one.reached.has(k));
        return ![one, ...(canLeave ? around : [])].some(({ reached }) =>
          walkableCells.some((k) => reached.has(k)),
        );
      })
      .map(({ label }) => label);
    if (unreachableStarts.length)
      errors.push(
        `${kind} area "${a.name}" is unreachable from ${unreachableStarts.join(
          ", ",
        )} — no walkable path connects them (a collision ring, prop line, or ` +
          `mis-cut door seals it off)`,
      );
  }
  return errors;
}

/**
 * Spawn-on-exit guard: the 2-tall avatar's FEET land one tile SOUTH of the
 * spawn cell, so a spawn cell (or its feet) sitting inside an exit area fires
 * the exit the instant the player spawns and bounces them straight out
 * (recurring bug: zoo halls, zoo lobby, the demo rooms). Covers BOTH spawn
 * forms — the `start` tile layer AND WAM start areas. The area form otherwise
 * slips the check (lintTmj/validateWam bless an area-only spawn), a latent
 * regression the first WAM-start room would reintroduce. Deduped per exit so a
 * multi-cell start area over one exit reports once.
 */
export function spawnOnExitErrors(map: TmjMap, wam: WamFile): string[] {
  const T = WORLD_TILE_PX;
  const exitAreas = wam.areas.filter((a) => a.properties.some((p) => p.type === "exit"));
  if (!exitAreas.length) return [];
  const spawnCells: [number, number][] = [];
  const startLayer = map.layers.find(
    (l): l is TmjTileLayer => l.type === "tilelayer" && l.name === "start",
  );
  if (startLayer)
    for (let i = 0; i < startLayer.data.length; i++)
      if (startLayer.data[i]) spawnCells.push([i % map.width, Math.floor(i / map.width)]);
  for (const a of wam.areas)
    if (a.properties.some((p) => p.type === "start"))
      for (let y = Math.floor(a.y / T); y < Math.ceil((a.y + a.height) / T); y++)
        for (let x = Math.floor(a.x / T); x < Math.ceil((a.x + a.width) / T); x++)
          spawnCells.push([x, y]);
  const hit = (tx: number, ty: number) =>
    exitAreas.find(
      (a) =>
        tx >= a.x / T && tx < (a.x + a.width) / T && ty >= a.y / T && ty < (a.y + a.height) / T,
    );
  const seen = new Set<string>();
  const errors: string[] = [];
  for (const [sx, sy] of spawnCells) {
    const a = hit(sx, sy) ?? hit(sx, sy + 1);
    if (a && !seen.has(a.name)) {
      seen.add(a.name);
      errors.push(
        `spawn at (${sx},${sy}): the avatar's feet (${sx},${sy + 1}) land ` +
          `on exit area "${a.name}" — the exit triggers on spawn and bounces ` +
          `the player straight out. Move the spawn 2+ tiles clear of exits.`,
      );
    }
  }
  return errors;
}

let wamValidator: ((data: unknown) => boolean) & { errors?: unknown } = null!;

export function validateWam(wam: unknown): string[] {
  if (!wamValidator) {
    const schema = JSON.parse(
      readFileSync(new URL("../schemas/wam.schema.json", import.meta.url), "utf8"),
    );
    const ajv = new Ajv({ allowUnionTypes: true, discriminator: true });
    wamValidator = ajv.compile(schema);
  }
  if (wamValidator(wam)) return [];
  return ((wamValidator.errors ?? []) as { instancePath: string; message?: string }[]).map(
    (e) => `${e.instancePath || "/"}: ${e.message}`,
  );
}

/**
 * Cross-room exit resolution: after ALL rooms are built, assert
 * every exit-area URL resolves to a room the build actually emits. A relative
 * `url` is resolved against the room's own path (its .wam location), then
 * checked against the emitted `<path>.wam` set. Catches the recurring dangling
 * exit — e.g. a back-exit to `../hub/settlement.wam` when hub is LEGACY-gated
 * off. External (scheme://) URLs are skipped. Call once from build.ts with the
 * complete rooms array; per-room assertRoomValid can't see the full set.
 */
export function assertExitsResolve(rooms: { path: string; wam: WamFile }[]): void {
  const emitted = new Set(rooms.map((r) => `${r.path}.wam`));
  const errors: string[] = [];
  for (const room of rooms) {
    const dir = posixPath.dirname(room.path);
    for (const area of room.wam.areas) {
      for (const p of area.properties as { type?: string; url?: string }[]) {
        if (p.type !== "exit" || !p.url || /^[a-z]+:\/\//i.test(p.url)) continue;
        const target = posixPath.normalize(posixPath.join(dir, p.url));
        // A map made on the Maps page is not in a release. That page checked the way
        // there when the town was put in the game.
        if (target.startsWith("../built/")) continue;
        if (!emitted.has(target))
          errors.push(
            `"${room.path}" exit "${area.name}" -> "${p.url}" targets ` +
              `"${target}", which is not an emitted room`,
          );
      }
    }
  }
  if (errors.length)
    throw new Error(
      `dangling exits (target maps not emitted by this build):\n  - ${errors.join("\n  - ")}`,
    );
}

/**
 * Round-trip / no-one-way-trap check (audit must-have). assertExitsResolve
 * proves a forward exit TARGETS an emitted room; reachabilityErrors proves a
 * room's exits are reachable WITHIN that room. Neither proves you can get BACK:
 * a room reachable from the start with a stale/missing return exit is a one-way
 * trap that strands the player (directly on the platform's lobby↔module loop).
 *
 * Builds the room exit graph (relative exits resolved to room paths; external
 * scheme:// exits skipped) and asserts every room forward-reachable from
 * `rootPath` can also reach `rootPath` back. Rooms NOT forward-reachable from
 * root (dev/showcase rooms the player flow never enters) are not checked; a
 * dangling target is left to assertExitsResolve. Returns errors; the caller
 * throws.
 */
export function roundTripErrors(
  rooms: { path: string; wam: WamFile }[],
  rootPath: string,
): string[] {
  const emitted = new Set(rooms.map((r) => r.path));
  const fwd = new Map<string, Set<string>>();
  for (const room of rooms) {
    const dir = posixPath.dirname(room.path);
    const targets = new Set<string>();
    for (const area of room.wam.areas)
      for (const p of area.properties as { type?: string; url?: string }[]) {
        if (p.type !== "exit" || !p.url || /^[a-z]+:\/\//i.test(p.url)) continue;
        const target = posixPath.normalize(posixPath.join(dir, p.url)).replace(/\.wam$/, "");
        if (emitted.has(target)) targets.add(target);
      }
    fwd.set(room.path, targets);
  }
  const reach = (graph: Map<string, Set<string>>, start: string): Set<string> => {
    const seen = new Set<string>([start]);
    const q = [start];
    for (let i = 0; i < q.length; i++)
      for (const n of graph.get(q[i]!) ?? [])
        if (!seen.has(n)) {
          seen.add(n);
          q.push(n);
        }
    return seen;
  };
  const rev = new Map<string, Set<string>>();
  for (const [from, tos] of fwd)
    for (const to of tos) (rev.get(to) ?? rev.set(to, new Set()).get(to)!).add(from);

  const forwardReachable = reach(fwd, rootPath);
  const canReturn = reach(rev, rootPath); // rooms from which rootPath is reachable
  const errors: string[] = [];
  for (const room of forwardReachable)
    if (room !== rootPath && !canReturn.has(room))
      errors.push(
        `"${room}" is reachable from "${rootPath}" but has no exit path back ` +
          `— a one-way trap (add or fix its return exit)`,
      );
  return errors.sort();
}

/** Lint TMJ + validate WAM + cross-checks; throws with all errors on failure. */
export function assertRoomValid(name: string, map: TmjMap, wam: WamFile): void {
  const errors = [
    ...lintTmj(map).map((e) => `tmj: ${e}`),
    ...validateWam(wam).map((e) => `wam: ${e}`),
  ];
  const hasStartArea = wam.areas.some((a) => a.properties.some((p) => p.type === "start"));
  const hasStartLayer = map.layers.some((l) => l.type === "tilelayer" && l.name === "start");
  if (!hasStartArea && !hasStartLayer) errors.push("room: no start layer and no WAM start area");
  // Spawn-on-exit: an exit under the spawn (or its feet) fires on spawn and
  // bounces the player out. Covers both the start tile layer and WAM start
  // areas (see spawnOnExitErrors).
  for (const e of spawnOnExitErrors(map, wam)) errors.push(e);
  // Playability: every exit + interactive zone must be reachable on foot from
  // spawn. This is the gate that lets maps ship without a manual walk.
  for (const e of reachabilityErrors(map, wam)) errors.push(`room: ${e}`);
  // The WAM's mapUrl must resolve to the tmj we actually emit for this room
  // (build.ts writes `${roomPath}.tmj`). A basename mismatch is a NETWORK_ERROR
  // at load time (zoo shipped ./zoo.tmj but the file is composition.tmj).
  const mapPath = wam.mapUrl.split(/[?#]/, 1)[0]!;
  const wamBase = (mapPath.split("/").pop() ?? "").replace(/\.tmj$/, "");
  const roomBase = name.split("/").pop() ?? name;
  if (wamBase !== roomBase)
    errors.push(
      `wam mapUrl "${wam.mapUrl}" basename "${wamBase}" != room file ` +
        `"${roomBase}.tmj" — the client would 404 the map`,
    );
  for (const w of collisionWarnings(map)) console.warn(`WARN ${name}: ${w}`);
  if (errors.length) {
    throw new Error(`room "${name}" failed validation:\n  - ${errors.join("\n  - ")}`);
  }
}
