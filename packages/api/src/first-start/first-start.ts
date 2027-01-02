/**
 * What a new site needs before anybody can walk in: the map pictures, its first town, and somebody
 * there to talk to. Each step is left out when it was done before, so it can run on every start.
 */
import { and, eq, schema, type Db } from "@manytowns/db";
import { drizzle } from "drizzle-orm/node-postgres";
import { NO_GAME_ROOMS, type GameRooms } from "@manytowns/wa-maps/src/game-rooms.ts";
import { builtMapPath } from "@manytowns/wa-maps/src/plan/built-paths.ts";
import type { MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import { npcAccounts } from "../authentik/npc-accounts.ts";
import type { ApiConfig } from "../config.ts";
import { findOrCreatePlayerByIdentifier } from "../identity.ts";
import type { BuildTarget } from "../map-builder/build-map.ts";
import { installPropCollection } from "../map-builder/prop-collection.ts";
import { hasRelease } from "../map-builder/released-art.ts";
import { buildMapInWorker } from "../map-builder/run-build.ts";
import { installEngineSheets, installGameSheets } from "../map-builder/shared-sheets.ts";
import { createMapPlansService } from "../routes/manager/map-plans.ts";
import {
  createNpcRuntimeAdminService,
  type NpcOwnLook,
  type NpcRuntimeIdentityAdmin,
} from "../routes/manager/npc-runtimes.ts";
import { createNpcScenarioAdminService } from "../routes/manager/npc-scenarios.ts";

export interface FirstTown {
  /** Its address, such as "town". */
  slug: string;
  plan: MapPlan;
  greeter?: Greeter;
}

/** Somebody who stands in the town and says these lines to whoever comes near. */
export interface Greeter {
  name: string;
  /** Tiles. */
  x: number;
  y: number;
  lines: readonly string[];
  /** Missing: somebody by chance. A part this site doesn't have puts chance in its place too. */
  look?: NpcOwnLook;
}

const HEARS_WITHIN = 3;
const SECONDS_BETWEEN_LINES = 8;
const SETUP_ACTION = "engine.first-start";
type FirstStaff = Pick<typeof schema.players.$inferSelect, "id" | "authentikSub">;

export interface FirstStart {
  config: ApiConfig;
  db: Db;
  town: FirstTown;
  /** The folder with the shared map pictures (assets/map-sheets). */
  pictures: string;
  inEveryRoom?: GameRooms;
  say?: (line: string) => void;
  /** Test seams. */
  build?: typeof buildMapInWorker;
  authentik?: NpcRuntimeIdentityAdmin;
  fetchImpl?: typeof fetch;
}

export async function firstStart(asked: FirstStart): Promise<void> {
  const [email] = asked.config.platformAdminEmails;
  if (!email) throw new Error("PLATFORM_ADMIN_EMAILS has to name the first member of staff.");
  const client = await asked.db.$client.connect();
  const lock = [SETUP_ACTION, asked.town.slug];
  try {
    // A session lock serializes fresh retries without holding a database transaction across
    // uploads or sign-in calls. Use this same client for every query, even with a one-client pool.
    await client.query("select pg_advisory_lock(hashtext($1), hashtext($2))", lock);
    await initialize({ ...asked, db: drizzle(client, { schema }) as unknown as Db }, email);
  } finally {
    try {
      await client.query("select pg_advisory_unlock(hashtext($1), hashtext($2))", lock);
    } finally {
      client.release();
    }
  }
}

async function initialize(asked: FirstStart, email: string): Promise<void> {
  const { config, db, town, say = console.log } = asked;
  // Everything here is done in the name of the first member of staff. Their row waits for them:
  // they get it when they sign in with this address.
  const staff = await findOrCreatePlayerByIdentifier(db, email, config);

  const target: BuildTarget = config;
  // A world release brings its own.
  const isReleased = await hasRelease(config, asked.fetchImpl);
  const isThere =
    isReleased || !(await installEngineSheets(target, asked.pictures, asked.fetchImpl));
  say(isThere ? "The map pictures are there." : "Put the map pictures in place.");
  const { props } = asked.inEveryRoom ?? NO_GAME_ROOMS;
  if (props && (await installGameSheets(target, props, asked.fetchImpl))) {
    say("Put the pictures of the game's props in place.");
  }
  if (
    !isReleased &&
    (await installPropCollection(target, asked.pictures, props, asked.fetchImpl))
  ) {
    say("Put the props people can place in their homes in place.");
  }
  const mapId = await buildTown(asked, staff, say);
  const setup = await db
    .select({ outcome: schema.playerAdminAudit.outcome })
    .from(schema.playerAdminAudit)
    .where(
      and(
        eq(schema.playerAdminAudit.action, SETUP_ACTION),
        eq(schema.playerAdminAudit.correlationId, mapId),
      ),
    );
  if (
    !setup.some(({ outcome }) => outcome === "requested") ||
    setup.some(({ outcome }) => outcome === "succeeded")
  ) {
    // An existing town without a receipt is not a fresh install. Absence may be staff's choice.
    say("The town is already set up. Its people stay as they are.");
    return;
  }
  if (town.greeter) await addGreeter(asked, town.greeter, staff.id, say);
  await recordSetup(db, staff, mapId, town.slug, "succeeded");
}

async function recordSetup(
  db: Db,
  staff: FirstStaff,
  mapId: string,
  slug: string,
  outcome: "requested" | "succeeded",
) {
  await db.insert(schema.playerAdminAudit).values({
    correlationId: mapId,
    actorPlayerId: staff.id,
    targetAuthentikSub: staff.authentikSub,
    action: SETUP_ACTION,
    outcome,
    after: { mapId, slug },
    reason: "Set up a new town once.",
  });
}

async function buildTown(
  { config, db, town: { slug, plan }, inEveryRoom = NO_GAME_ROOMS, build }: FirstStart,
  staff: FirstStaff,
  say: (line: string) => void,
): Promise<string> {
  const maps = createMapPlansService(db, config.startRoomUrl, {});
  const before = (await maps.list()).find((map) => map.slug === slug);
  if (before?.builtVersion) {
    say(`${before.name} is built.`);
    return before.id;
  }
  say(`Building ${plan.name}. This takes a minute.`);
  const id =
    before?.id ??
    (await db.transaction(async (tx) => {
      const creating = tx as unknown as Db;
      const id = await createMapPlansService(creating, config.startRoomUrl, {}).create(
        slug,
        plan,
        staff.id,
      );
      // The pending receipt and first plan are atomic. A failed build/greeter can retry, while
      // an old town never gains a new setup claim merely because its greeter is absent.
      await recordSetup(creating, staff, id, slug, "requested");
      return id;
    }));
  const map = (await maps.load(id))!;
  const built = await (build ?? buildMapInWorker)({
    internalMapStorageUrl: config.internalMapStorageUrl,
    mapStorageAuthenticationToken: config.mapStorageAuthenticationToken,
    publicMapStorageUrl: config.publicMapStorageUrl,
    playUrl: config.playUrl,
    appExternalUrl: config.appExternalUrl,
    slug,
    plan: map.plan,
    game: inEveryRoom,
  });
  await maps.recordBuilt(map, built, staff.id);
  await maps.open(slug, staff.id);
  say(`Built ${plan.name} and opened it to players.`);
  return id;
}

async function addGreeter(
  { config, db, town: { slug }, authentik }: FirstStart,
  { name, x, y, lines, look }: Greeter,
  staffId: string,
  say: (line: string) => void,
): Promise<void> {
  // Somebody was here before. If staff sent them away, they stay away.
  const [anybody] = await db
    .select({ id: schema.npcRuntimes.id })
    .from(schema.npcRuntimes)
    .limit(1);
  if (anybody) return say("Somebody is in town to talk to.");

  const signIns = authentik ?? npcAccounts(config, db);
  const roomPath = `/~/${builtMapPath(slug)}`;
  const scenarios = createNpcScenarioAdminService(db);
  const scenario = await scenarios.createScenario({
    name,
    roomPath,
    loop: true,
    steps: [
      { type: "walk", x, y },
      {
        type: "wait-for-passerby",
        x: x - HEARS_WITHIN,
        y: y - HEARS_WITHIN,
        w: HEARS_WITHIN * 2 + 1,
        h: HEARS_WITHIN * 2 + 1,
      },
      ...lines.flatMap((message) => [
        { type: "say" as const, message, radius: "normal" as const },
        { type: "wait" as const, seconds: SECONDS_BETWEEN_LINES },
      ]),
    ],
    actorPlayerId: staffId,
    forOneNpc: true,
  });
  if (scenario.kind !== "saved") {
    throw new Error(`${name} has nothing to say: ${JSON.stringify(scenario)}`);
  }
  const npcs = createNpcRuntimeAdminService(db, signIns);
  const greeter = {
    displayName: name,
    roomPath,
    scenarioKey: scenario.key,
    scheduleWindow: null,
    requireAudience: true,
    speechGapSeconds: null,
    startOffsetSeconds: null,
  };
  let made = await npcs.createNpc({ ...greeter, ...(look && { look }) }, staffId);
  if (look && made.kind === "create-failed") made = await npcs.createNpc(greeter, staffId);
  if (made.kind !== "created") {
    await db.delete(schema.npcScenarios).where(eq(schema.npcScenarios.key, scenario.key));
    throw new Error(`${name} could not be made: ${made.kind}. Run this again in a minute.`);
  }
  await npcs.setEnabled(made.key, true);
  say(`${name} is in town to talk to.`);
}
