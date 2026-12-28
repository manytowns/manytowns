import {
  assertNpcRuntime,
  buildNpcScenarioRunPolicy,
  NPC_WALK_OFF_TIMEOUT_MS,
  selectNpcScenario,
  walkOffToEntrySpawn,
  type NpcSession,
  type NpcSessionLauncher,
  type NpcSessionLogger,
} from "./npc-session.js";
import { RuntimeBotContext, type WorldPoint } from "./bot-context.js";
import { BotConfigurationError } from "./bot-errors.js";
import { RoomPresence, RoomWatcher, type GameAddress } from "./room-client.js";
import { FEET_OFFSET_PX, loadRoomMap, type RoomMap, type RoomMapSource } from "./room-map.js";
import { RoomBotRuntime } from "./room-runtime.js";
import { LIGHT_KEEPER_TAG } from "./town-lights.js";
import type { NpcRuntimeRosterRow, NpcRuntimeStage } from "./runtime-repository.js";
import { callTheNews } from "./town-news.js";
import { runNpcScenario, type NpcScenario } from "./scenario.js";

/** Fifty took 110 MB and a twentieth of a core between them. */
export const ROOM_CONCURRENCY_CEILING = 50;
/** How stale a map may be when an NPC sets off on a walk. */
const MAP_MAX_AGE_MS = 60_000;

export interface RoomSessionLauncherOptions {
  game: GameAddress;
  stage: NpcRuntimeStage;
  logger: NpcSessionLogger;
  env?: NodeJS.ProcessEnv;
  loadMap?: (source: RoomMapSource) => Promise<RoomMap>;
}

/** Stands NPCs in their rooms over the game's own line for them. */
export function createRoomSessionLauncher(options: RoomSessionLauncherOptions): NpcSessionLauncher {
  const env = options.env ?? process.env;
  const shared = new SharedRooms(
    options.game,
    options.loadMap ??
      ((source) => loadRoomMap(source, { onWarning: (message) => options.logger.error(message) })),
    options.logger,
  );
  return {
    concurrencyCeiling: ROOM_CONCURRENCY_CEILING,
    launch(runtime, registryScenario, launchId) {
      assertNpcRuntime(runtime);
      if (!isTestRoom(runtime.roomPath) && env.SPATIAL_BOT_ALLOW_NON_TEST_NPC !== "true") {
        throw new BotConfigurationError(
          `Refusing to run an NPC scenario in non-test room "${runtime.roomPath}". ` +
            "Set SPATIAL_BOT_ALLOW_NON_TEST_NPC=true only for a deliberate production-map run.",
        );
      }
      const scenario = selectNpcScenario(runtime, registryScenario);
      return startRoomSession(runtime, scenario, launchId, options, shared);
    },
  };
}

function startRoomSession(
  runtime: NpcRuntimeRosterRow,
  scenario: NpcScenario,
  launchId: string,
  { game, stage, logger }: RoomSessionLauncherOptions,
  shared: SharedRooms,
): NpcSession {
  const scenarioStop = new AbortController();
  const ready = Promise.withResolvers<void>();
  const stopSignal = new AbortController();
  const stopped = Promise.withResolvers<void>();
  let standing:
    { presence: RoomPresence; context: RuntimeBotContext; entry: WorldPoint } | undefined;
  let scenarioRun: Promise<void> | undefined;
  let walkOff: Promise<void> | undefined;
  let stopping = false;

  const run = async (): Promise<void> => {
    const who = await stage.getPresence(runtime.key, launchId);
    if (stopping) return;
    const room = await shared.enter(who.roomUrl, who);
    let presence: RoomPresence | undefined;
    let body: RoomBotRuntime | undefined;
    let deaf: (() => void) | undefined;
    try {
      const { entryPoints } = await room.map();
      const entry = entryPoints[Math.floor(Math.random() * entryPoints.length)]!;
      presence = new RoomPresence(game, who.roomUrl, who, entry, {
        tags: scenario.steps.some(({ type }) => type === "tend-lamps") ? [LIGHT_KEEPER_TAG] : [],
        onReconnect: (reason) => logger.info(`NPC ${runtime.key} is rejoining its room: ${reason}`),
      });
      const { hearVariable } = presence;
      deaf = room.onVariable(hearVariable);
      await presence.join();
      if (stopping) return;
      body = new RoomBotRuntime({
        presence,
        map: room.map,
        players: room.players,
        ownUuid: who.userUuid,
        npcUuids: runtime.npcPlayerUuids,
        speak: (message, { x, y }) => stage.speak(runtime.key, { launchId, message, x, y }),
      });
      const context = new RuntimeBotContext(body, {
        speechTransport: "panel",
        checkpointSink: ({ name, details }) => {
          // Every step of every loop is too much for a cast that never sleeps.
          if (name.startsWith("navigation:recovery")) {
            logger.info(`[${runtime.key}] ${name} ${JSON.stringify(details)}`);
          }
        },
      });
      standing = { presence, context, entry };
      ready.resolve();

      scenarioRun = runNpcScenario(context, scenario, scenarioStop.signal, {
        ...buildNpcScenarioRunPolicy(runtime),
        nextLine: callTheNews(
          () => stage.getNews(runtime.key, launchId),
          (error) => logger.error(`NPC ${runtime.key} could not read the news: ${String(error)}`),
        ),
      });
      const lost = presence.lost.then((error) => Promise.reject(error));
      await Promise.race([scenarioRun, lost, stopped.promise]);
      // A dismissed NPC ends its scenario first and then walks off.
      if (walkOff) await Promise.race([walkOff.catch(() => undefined), stopped.promise]);
    } finally {
      scenarioStop.abort();
      body?.dispose();
      deaf?.();
      presence?.leave();
      room.leave();
      await scenarioRun?.catch(() => undefined);
    }
  };

  const done = run().finally(() => {
    stopping = true;
    ready.reject(new Error("NPC session stopped before it became ready."));
  });
  done.catch((error: unknown) => ready.reject(error));
  ready.promise.catch(() => undefined);

  return {
    ready: ready.promise,
    done,
    async heartbeat() {
      await ready.promise;
      if (stopping) throw new Error("The NPC session has ended.");
    },
    walkOff() {
      walkOff ??= (async () => {
        await ready.promise;
        if (!standing || stopping) {
          throw new Error("NPC session is not available for a graceful walk-off.");
        }
        scenarioStop.abort();
        await scenarioRun;
        await walkOffToEntrySpawn(
          standing.context,
          { x: standing.entry.x, y: standing.entry.y + FEET_OFFSET_PX },
          AbortSignal.any([AbortSignal.timeout(NPC_WALK_OFF_TIMEOUT_MS), stopSignal.signal]),
        );
      })();
      return walkOff;
    },
    async stop() {
      stopping = true;
      stopSignal.abort();
      scenarioStop.abort();
      stopped.resolve();
      await done.catch(() => undefined);
    },
  };
}

type VariableListener = RoomPresence["hearVariable"];

interface SharedRoom {
  map: () => Promise<RoomMap>;
  players: RoomWatcher["list"];
  /** Hear the room's shared variables change; returns the way to stop. */
  onVariable: (listener: VariableListener) => () => void;
  leave: () => void;
}

/** One map and one movement feed per room, however many NPCs stand in it. */
class SharedRooms {
  private readonly rooms = new Map<
    string,
    {
      visitors: number;
      map: () => Promise<RoomMap>;
      listeners: Set<VariableListener>;
      watcher?: RoomWatcher;
    }
  >();

  public constructor(
    private readonly game: GameAddress,
    private readonly loadMap: (source: RoomMapSource) => Promise<RoomMap>,
    private readonly logger: NpcSessionLogger,
  ) {}

  public async enter(roomUrl: string, source: RoomMapSource): Promise<SharedRoom> {
    const room = this.rooms.get(roomUrl) ?? {
      visitors: 0,
      map: this.cachedMap(source),
      listeners: new Set(),
    };
    this.rooms.set(roomUrl, room);
    room.visitors += 1;
    const leave = (): void => {
      room.visitors -= 1;
      if (room.visitors > 0) return;
      room.watcher?.close();
      this.rooms.delete(roomUrl);
    };
    try {
      // A room whose map can't be read is no place for an NPC.
      await room.map();
      const watcher = (room.watcher ??= new RoomWatcher(
        this.game,
        roomUrl,
        (reason) => this.logger.info(`NPC view of ${roomUrl} is reconnecting: ${reason}`),
        (variable) => room.listeners.forEach((listener) => listener(variable)),
      ));
      const onVariable = (listener: VariableListener): (() => void) => {
        room.listeners.add(listener);
        return () => room.listeners.delete(listener);
      };
      return { map: room.map, players: () => watcher.list(), onVariable, leave };
    } catch (error) {
      leave();
      throw error;
    }
  }

  /** Re-read once a minute at most; if that fails, the last good map still stands. */
  private cachedMap(source: RoomMapSource): () => Promise<RoomMap> {
    let last: RoomMap | undefined;
    let loadedAt = 0;
    let loading: Promise<RoomMap> | undefined;
    return () => {
      if (last && Date.now() - loadedAt < MAP_MAX_AGE_MS) return Promise.resolve(last);
      loading ??= this.loadMap(source)
        .then(
          (map) => (last = map),
          (error: unknown) => {
            if (!last) throw error;
            this.logger.error(`NPC map refresh failed, using the last one: ${String(error)}`);
            return last;
          },
        )
        .finally(() => {
          loadedAt = Date.now();
          loading = undefined;
        });
      return loading;
    };
  }
}

/** The rooms under maps/test are for trying NPCs out. */
function isTestRoom(roomPath: string): boolean {
  const { pathname } = new URL(roomPath, "https://game.invalid");
  return /^\/~\/maps\/test\/[^%]*\.wam$/u.test(pathname);
}
