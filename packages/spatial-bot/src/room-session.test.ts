import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { BotConfigurationError } from "./bot-errors.js";
import { buildRoomMap, type Lamp } from "./room-map.js";
import { bubbleParts, RoomBotRuntime, type RoomRuntimeOptions } from "./room-runtime.js";
import { createRoomSessionLauncher } from "./room-session.js";
import { drawnRoom, FakeGame, until, type FakeConnection } from "./room-test-support.js";
import type { NpcRuntimeRosterRow, NpcRuntimeSpeech, TownNews } from "./runtime-repository.js";
import { parseNpcScenario } from "./scenario.js";

const row: NpcRuntimeRosterRow = {
  key: "wick",
  displayName: "Wick",
  playerId: "player-wick",
  characterId: "11111111-1111-4111-8111-111111111111",
  characterName: "Wick",
  playerIsNpc: true,
  roomPath: "/~/maps/test/npc.wam",
  scenarioKey: "test-walk",
  scheduleWindow: null,
  summonWindow: null,
  summonRestoresEnabled: null,
  stationX: null,
  stationY: null,
  stationFacing: null,
  summonedByPlayerId: null,
  requireAudience: false,
  speechGapSeconds: null,
  startOffsetSeconds: null,
  npcPlayerUuids: ["wick-uuid"],
  enabled: true,
  possessed: false,
  state: "stopped",
  configurationUpdatedAt: "2026-08-14T11:59:00.000Z",
  lastHeartbeatAt: null,
  lastError: null,
  restartCount: 0,
};

const scenario = parseNpcScenario({
  version: 1,
  name: "test-walk",
  actor: "Wick",
  loop: false,
  steps: [
    { type: "move", name: "post", x: 2, y: 0, unit: "tile" },
    { type: "say", message: "Mind the step." },
    { type: "hold" },
  ],
});

async function theatre(
  t: TestContext,
  overrides: Partial<NpcRuntimeRosterRow> = {},
  played = scenario,
  lamps: Lamp[] = [],
  news: Array<TownNews | null> = [],
) {
  const game = new FakeGame();
  const address = await game.start();
  const spoken: NpcRuntimeSpeech[] = [];
  let mapsRead = 0;
  const launcher = createRoomSessionLauncher({
    game: address,
    env: {},
    logger: { info() {}, error() {} },
    loadMap: async () => {
      mapsRead += 1;
      return { ...buildRoomMap(...drawnRoom(["S..", "..."])), lamps };
    },
    stage: {
      getPresence: async (key) => ({
        name: key,
        userUuid: `${key}-uuid`,
        textures: [],
        roomUrl: "http://play.example.test/~/maps/test/npc.wam",
        playUrl: "http://play.example.test",
        wamUrl: "http://map-storage:3000/maps/test/npc.wam",
        publicMapStorageUrl: "http://maps.example.test",
        internalMapStorageUrl: "http://map-storage:3000",
      }),
      getNews: async () => news.shift() ?? null,
      speak: async (_key, speech) => {
        spoken.push(speech);
        return { body: speech.message };
      },
    },
  });
  const launch = (key: string) => {
    const session = launcher.launch({ ...row, ...overrides, key }, played, `l-${key}`);
    session.done.catch(() => undefined);
    t.after(() => session.stop());
    return session;
  };
  t.after(() => game.stop());
  return { game, spoken, launcher, launch, mapsRead: () => mapsRead };
}

const bubbles = ({ received }: FakeConnection): string[] =>
  received.filter((word) => word.do === "say").map(({ text }) => text);
const lastMove = ({ received }: FakeConnection) => received.findLast((word) => word.do === "move");

test("an NPC says what the town should hear in place of its own line", async (t) => {
  const calls = { news: ["Word's come in. The mill stands."], usual: ["Mind the step."] };
  const { spoken, launch } = await theatre(t, {}, scenario, [], [calls]);
  await launch("wick").ready;
  await until(() => spoken.length > 0, "the first line");
  assert.equal(spoken[0]!.message, "Word's come in. The mill stands.");
});

test("an NPC walks to its post and says its line aloud", async (t) => {
  const { game, spoken, launch } = await theatre(t);
  const session = launch("wick");
  await session.ready;
  await session.heartbeat();
  const [connection] = game.connections;
  await until(() => bubbles(connection!).length > 0, "the first line");

  assert.deepEqual(bubbles(connection!), ["Mind the step."]);
  assert.deepEqual(spoken, [{ launchId: "l-wick", message: "Mind the step.", x: 80, y: 0 }]);
  const move = lastMove(connection!);
  assert.deepEqual(move, { do: "move", x: 80, y: 0, facing: "RIGHT" });
  const event = connection!.received.find((word) => word.do === "tell");
  assert.equal(event?.name, "dystopia:rp:msg:v1");
  // Said to the room before it shows overhead, as a player's panel does it.
  assert.ok(
    connection!.received.indexOf(event!) <
      connection!.received.findIndex((word) => word.do === "say"),
  );
});

test("dismissing an NPC walks it back to where it came in", async (t) => {
  const { game, launch } = await theatre(t);
  const session = launch("wick");
  await session.ready;
  const [connection] = game.connections;
  await until(() => bubbles(connection!).length > 0, "the first line");
  await session.walkOff();
  await until(() => lastMove(connection!)?.x === 16, "the last step");
  await session.stop();
  await until(() => !connection!.open, "the NPC leaving");
});

test("stopping an NPC takes it out of the room at once, even mid-line", async (t) => {
  const { game, launch } = await theatre(t);
  const session = launch("wick");
  await session.ready;
  await session.stop();
  await until(() => !game.connections[0]!.open, "the NPC leaving");
  await assert.rejects(session.heartbeat(), /ended/u);
});

test("a cast in one room shares one map and one view of the players", async (t) => {
  const { game, launch, mapsRead } = await theatre(t);
  await Promise.all(["wick", "brill", "tam"].map((key) => launch(key).ready));
  assert.equal(game.connections.length, 3);
  assert.equal(game.watchers.length, 1);
  assert.equal(mapsRead(), 1);
});

test("an NPC removed by staff ends its session with the reason", async (t) => {
  const { game, launch } = await theatre(t);
  const session = launch("wick");
  await session.ready;
  game.connections[0]!.send({ is: "removed" });
  await assert.rejects(session.done, /Staff removed the NPC/u);
});

test("the live town still needs the owner's switch", async (t) => {
  const { launcher } = await theatre(t);
  assert.throws(
    () => launcher.launch({ ...row, roomPath: "/~/maps/millbrook.wam" }, scenario, "launch"),
    BotConfigurationError,
  );
});

test("a keeper of the lights reads and changes the room's switches", async (t) => {
  const keeper = parseNpcScenario({
    version: 1,
    name: "keeper",
    steps: [
      {
        type: "tend-lamps",
        pauseMs: 0,
      },
    ],
  });
  const { game, launch } = await theatre(t, {}, keeper, [
    { light: "2,0", ground: { x: 80, y: 16 } },
  ]);
  const written = () =>
    game.connections[0]!.received.filter((word) => word.do === "remember").map(
      ({ name, value }) => [name, value],
    );
  game.remembered = [
    { name: "townClock", value: "12:00" },
    { name: "lightSwitches", value: { fire: "off" } },
  ];
  const session = launch("wick");
  await session.ready;
  assert.deepEqual(game.connections[0]!.join.tags, ["npc", "lightkeeper"]);
  await until(() => written().length === 1, "the lamp put out");
  assert.deepEqual(written()[0], ["lightSwitches", { fire: "off", "2,0": "off" }]);

  // Staff move the town to the evening; the room's own feed tells the keeper.
  game.watchers[0]!.send({ is: "remembered", name: "townClock", value: "22:00" });
  await until(() => written().length === 2, "the lamp lit");
  assert.deepEqual(written()[1], ["lightSwitches", { fire: "off" }]);
});

test("a long line shows over the head in parts, none of it lost", () => {
  const crier =
    "You there — if you're claiming a bunk, claim it before nightfall. " +
    "Empty beds draw the wrong kind of attention, and nobody here will sit up to watch yours.";
  assert.deepEqual(bubbleParts(crier), [
    "You there — if you're claiming a bunk, claim it before nightfall.",
    "Empty beds draw the wrong kind of attention, and nobody here will sit up to watch yours.",
  ]);
  assert.deepEqual(bubbleParts("Mind the step."), ["Mind the step."]);

  const unbroken = Array.from({ length: 60 }, (_, index) => `word${index}`).join(" ");
  const parts = bubbleParts(unbroken);
  assert.ok(parts.every((part) => part.length > 0 && part.length <= 100));
  assert.equal(parts.join(" "), unbroken);
  assert.deepEqual(
    bubbleParts("x".repeat(250)).map((part) => part.length),
    [100, 100, 50],
  );
});

test("an NPC turns to the nearest player it speaks to", async () => {
  const looks: string[] = [];
  const at = (uuid: string, x: number, y: number) => ({
    playerId: 1,
    uuid,
    name: uuid,
    position: { x, y },
  });
  let there = [at("wick-uuid", 0, 0), at("other-npc", 32, 0), at("far", 0, -400)];
  const runtime = new RoomBotRuntime({
    presence: {
      getPosition: () => ({ x: 0, y: 0 }),
      place: (_: unknown, facing: string) => void looks.push(facing),
      showBubble() {},
      broadcast: async () => undefined,
    } as unknown as RoomRuntimeOptions["presence"],
    map: () => Promise.reject(new Error("no map needed")),
    players: () => there,
    ownUuid: "wick-uuid",
    npcUuids: ["wick-uuid", "other-npc"],
    speak: async () => ({}),
  });
  await runtime.sayViaPanel("Nobody near.");
  assert.deepEqual(looks, []);
  there = [...there, at("near", 0, -64), at("further", 90, 0)];
  await runtime.sayViaPanel("Welcome.");
  await runtime.sayViaPanel("Mind the step.");
  assert.deepEqual(looks, ["UP"]);
  runtime.dispose();
});

test("an NPC waits for its long line to be read before the next step", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shown: string[] = [];
  const runtime = new RoomBotRuntime({
    presence: {
      getPosition: () => ({ x: 0, y: 0 }),
      showBubble: (text: string) => void shown.push(text),
      broadcast: async () => undefined,
    } as unknown as RoomRuntimeOptions["presence"],
    map: () => Promise.reject(new Error("no map needed")),
    players: () => [],
    ownUuid: "wick-uuid",
    npcUuids: ["wick-uuid"],
    speak: async () => ({}),
  });
  const first = `${"a".repeat(70)}.`;
  const second = `${"b".repeat(70)}.`;
  let said = false;
  const saying = runtime.sayViaPanel(`${first} ${second}`).then(() => (said = true));
  await new Promise(setImmediate);
  assert.deepEqual([shown, said], [[first], false]);
  t.mock.timers.tick(12_000);
  await saying;
  assert.deepEqual(shown, [first, second]);
  t.mock.timers.tick(12_000);
  assert.deepEqual(shown, [first, second, ""]);

  const cutOff = runtime.sayViaPanel(`${first} ${second}`);
  await new Promise(setImmediate);
  runtime.dispose();
  await cutOff;
  assert.deepEqual(shown.slice(3), [first]);
});
