/**
 * What a new site needs before anybody can walk in: the map pictures, its first town, and somebody
 * there to talk to. Each step is left out when it was done before, so it can run on every start.
 */
import { eq, schema, type Db } from "@manytowns/db";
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
  /** Its address, such as "starter-town". */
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
  const { config, db, town, say = console.log } = asked;
  // Everything here is done in the name of the first member of staff. Their row waits for them:
  // they get it when they sign in with this address.
  const [email] = config.platformAdminEmails;
  if (!email) throw new Error("PLATFORM_ADMIN_EMAILS has to name the first member of staff.");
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
  await buildTown(asked, staff.id, say);
  if (town.greeter) await addGreeter(asked, town.greeter, staff.id, say);
}

async function buildTown(
  { config, db, town: { slug, plan }, inEveryRoom = NO_GAME_ROOMS, build }: FirstStart,
  staffId: string,
  say: (line: string) => void,
): Promise<void> {
  const maps = createMapPlansService(db, config.startRoomUrl, {});
  const before = (await maps.list()).find((map) => map.slug === slug);
  if (before?.builtVersion) return say(`${before.name} is built.`);
  say(`Building ${plan.name}. This takes a minute.`);
  const id = before?.id ?? (await maps.create(slug, plan, staffId));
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
  await maps.recordBuilt(map, built, staffId);
  await maps.open(slug, staffId);
  say(`Built ${plan.name} and opened it to players.`);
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
