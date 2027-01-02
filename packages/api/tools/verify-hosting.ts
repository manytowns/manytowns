/** Real loopback HTTP processes and fresh databases. See docs/coordinator.md. */
import assert from "node:assert/strict";
import { fork, spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request, type Server } from "node:http";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { createDb, schema, startEngineDatabase } from "@manytowns/db";
import { configureRuntimeRole } from "../../db/src/configure-runtime-roles.ts";
import { loadConfig } from "../src/config.ts";
import { hideWords, readWords } from "../src/paper-words.ts";
import { startCoordinatorDatabase } from "../src/coordinator/start-database.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url)).replace(/\/$/u, "");
const upgradeRoot = resolve(process.env.HOSTING_UPGRADE_ENGINE_ROOT ?? root);
const initialRoot = resolve(process.env.HOSTING_INITIAL_ENGINE_ROOT ?? root);
const runtime = process.env.HOSTING_PLAY_RUNTIME;
assert(runtime, "HOSTING_PLAY_RUNTIME must name the locally built RPG server node.js");
const scratch = await mkdtemp(join(tmpdir(), "manytowns-hosting-"));
const children = new Set<ChildProcess>();
const servers: Server[] = [];
const databases: { admin: pg.Pool; owner: ReturnType<typeof createDb>; url: string }[] = [];
const secret = () => randomBytes(32).toString("hex");
const keys = [
  "ADMIN_API_TOKEN",
  "AVATAR_INTERNAL_TOKEN",
  "REGISTRY_ACTIVATION_TOKEN",
  "ASSET_POLICY_INTERNAL_TOKEN",
  "MAP_STORAGE_AUTHENTICATION_TOKEN",
  "PROXY_ASSERTION_TOKEN",
  "ROOM_TOKEN_SECRET",
  "NPC_SUPERVISOR_TOKEN",
  "RELEASE_APPROVAL_STATUS_TOKEN",
  "RELEASE_APPROVAL_MUTATION_TOKEN",
];
const authorities = () => ({
  ...Object.fromEntries(keys.map((key) => [key, secret()])),
  RELEASE_APPROVAL_API_HOLDER_EPOCH: randomUUID(),
  PLATFORM_ADMIN_EMAILS: "staff@example.com",
});
type Environment = Record<string, string>;
const coordinatorEnv: Environment = authorities();
const towns = [
  { name: "one", file: process.env.HOSTING_GAME_A },
  { name: "two", file: process.env.HOSTING_GAME_B },
].map((town) => ({ ...town, env: authorities() as Environment }));
assert(
  towns.every((town) => town.file),
  "HOSTING_GAME_A and HOSTING_GAME_B must name separate local game.ts copies",
);
assert(towns[0]!.file !== towns[1]!.file, "Use independently configured game folders");

async function port(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert(address && typeof address === "object");
  await new Promise<void>((done) => server.close(() => done()));
  return address.port;
}
async function freshDatabase(key: string, coordinator = false) {
  const connection = process.env[key];
  assert(connection, `${key} is required`);
  const url = new URL(connection);
  assert(
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname),
    "Only a disposable loopback Postgres cluster is allowed",
  );
  const admin = new pg.Pool({ connectionString: connection });
  // Never overwrite a pre-existing database, even on a disposable cluster.
  try {
    await admin.query("create database manytowns_hosting_probe");
  } catch (error) {
    await admin.end();
    throw error;
  }
  url.pathname = "/manytowns_hosting_probe";
  const owner = createDb(url.href);
  const record = { admin, owner, url: url.href };
  databases.push(record);
  if (coordinator) await startCoordinatorDatabase(url.href);
  else await startEngineDatabase({ url: url.href, worldName: "Town" });
  const password = secret();
  const client = await owner.pool.connect();
  try {
    await configureRuntimeRole(
      client,
      { login: "manytowns_api_login", group: "manytowns_api_runtime" },
      password,
    );
  } finally {
    client.release();
  }
  url.username = "manytowns_api_login";
  url.password = password;
  return { ...record, runtimeUrl: url.href };
}
function message(child: ChildProcess, key: string) {
  return new Promise<void>((done, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${key}`));
    }, 45_000);
    const receive = (value: unknown) => {
      if ((value as Record<string, unknown>)?.[key]) {
        cleanup();
        done();
      }
    };
    const exited = (code: number | null) => {
      cleanup();
      reject(new Error(`Instance exited ${code} before ${key}`));
    };
    function cleanup() {
      clearTimeout(timer);
      child.off("message", receive);
      child.off("exit", exited);
    }
    child.on("message", receive);
    child.once("exit", exited);
  });
}
async function api(env: Environment, engine = root) {
  const child = fork(fileURLToPath(new URL("hosting-instance.ts", import.meta.url)), [], {
    execArgv: ["--import", import.meta.resolve("tsx")],
    env: { ...process.env, ...env, HOSTING_ENGINE_ROOT: engine },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  children.add(child);
  let output = "";
  child.stdout?.on("data", (chunk) => {
    output = (output + String(chunk)).slice(-12000);
  });
  child.stderr?.on("data", (chunk) => {
    output = (output + String(chunk)).slice(-12000);
  });
  try {
    await message(child, "ready");
  } catch (error) {
    process.stderr.write(output);
    throw error;
  }
  return child;
}
async function stop(child: ChildProcess) {
  if (child.exitCode !== null) {
    children.delete(child);
    return;
  }
  const exited = once(child, "exit");
  if (child.connected) child.send("close");
  else child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
  await exited;
  clearTimeout(timer);
  children.delete(child);
}
async function get(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  assert(response.ok, `${url}: ${response.status}`);
  return response.json();
}
const headers = (env: Environment) => ({
  "x-authentik-uid": "local-test-staff",
  "x-authentik-email": "staff@example.com",
  "x-authentik-username": "Staff",
  "x-manytowns-proxy-assertion": env.PROXY_ASSERTION_TOKEN!,
});
async function listed(env: Environment, value: boolean) {
  const response = await fetch(`${env.APP_EXTERNAL_URL}/manager/other-worlds/listed`, {
    method: "POST",
    redirect: "manual",
    headers: { ...headers(env), origin: env.APP_EXTERNAL_URL!, "content-type": "application/json" },
    body: JSON.stringify({ isListed: String(value) }),
  });
  assert.equal(response.status, 303);
}
async function look(child: ChildProcess) {
  const done = message(child, "looked");
  child.send("look");
  await done;
}
async function serveGame(env: Environment) {
  const playPort = await port();
  const npcPort = await port();
  const child = spawn(process.execPath, [runtime!], {
    cwd: join(root, "rpgjs"),
    env: {
      ...process.env,
      ...env,
      PORT: String(playPort),
      API_URL: env.APP_EXTERNAL_URL,
      SESSION_SECRET: secret(),
      ADMIN_SOCKETS_TOKEN: secret(),
      HOST_EMAIL: "staff@example.com",
      HOST_PASSWORD: secret(),
      OPEN_PAGES_FILE: join(root, "infra/authentik/blueprints/app-forward-auth.yaml"),
      NPC_ADDRESS: `127.0.0.1:${npcPort}`,
      STATE_FILE: join(scratch, `rooms-${playPort}.json`),
      THEME_BASE: join(root, "packages/theme/manytowns"),
      DIRECT_CALLS: "off",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  let output = "";
  child.stderr?.on("data", (chunk) => {
    output += String(chunk);
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`Play server exited: ${output}`);
    try {
      if ((await fetch(`http://localhost:${playPort}/ping`)).ok) return { child, port: playPort };
    } catch {
      /* wait for its own known port */
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Play server did not start: ${output}`);
}
try {
  const directory = await freshDatabase("HOSTING_DIRECTORY_DATABASE_URL", true);
  const directoryPort = process.env.HOSTING_DIRECTORY_PORT
    ? Number(process.env.HOSTING_DIRECTORY_PORT)
    : await port();
  Object.assign(coordinatorEnv, {
    DATABASE_URL: directory.runtimeUrl,
    COORDINATOR_PUBLIC_URL: `http://localhost:${directoryPort}`,
    PORT: String(directoryPort),
    HOSTING_ROLE: "coordinator",
  });
  let coordinator = await api(coordinatorEnv);
  assert.equal(
    (await get(`${coordinatorEnv.COORDINATOR_PUBLIC_URL}/worlds.json`)).worlds.length,
    0,
  );
  assert.equal((await fetch(`${coordinatorEnv.COORDINATOR_PUBLIC_URL}/world.json`)).status, 404);
  assert.equal(await directory.owner.db.$count(schema.worlds), 0);
  const instances = [];
  for (const [index, town] of towns.entries()) {
    const database = await freshDatabase(
      index === 0 ? "HOSTING_TOWN_A_DATABASE_URL" : "HOSTING_TOWN_B_DATABASE_URL",
    );
    const apiPort = await port();
    const publicPort = await port();
    const origin = `http://localhost:${publicPort}`;
    // The paired game's own settings contract supplies the discovery origin.
    const settingsFile = resolve(town.file!, "../../settings.json");
    const settings = JSON.parse(await readFile(settingsFile, "utf8"));
    assert.equal(
      settings.coordinator,
      `http://directory.localhost:${directoryPort}`,
      `Set ${settingsFile} coordinator to http://directory.localhost:${directoryPort} (or use HOSTING_DIRECTORY_PORT)`,
    );
    Object.assign(town.env, {
      DATABASE_URL: database.runtimeUrl,
      PLAY_URL: origin,
      APP_EXTERNAL_URL: `http://localhost:${apiPort}`,
      PUBLIC_MAP_STORAGE_URL: origin,
      INTERNAL_MAP_STORAGE_URL: `http://localhost:${apiPort}`,
      AVATAR_DERIVE_URL: `http://localhost:${apiPort}`,
      START_ROOM_URL: "/~/built/town/town.wam",
      HOSTING_GAME_FILE: town.file!,
      PORT: String(apiPort),
      HOSTING_ROLE: "town",
      MANYTOWNS_TEST_LPC_MANIFEST_PATH: join(
        root,
        "packages/api/test/fixtures/lpc-collection.json",
      ),
      MANYTOWNS_TEST_PROP_MANIFEST_PATH: join(
        root,
        "packages/api/test/fixtures/prop-asset-manifest.json",
      ),
      MANYTOWNS_TEST_PROP_TAXONOMY_PATH: join(
        root,
        "packages/api/test/fixtures/prop-presentation-taxonomy.json",
      ),
    });
    let child = await api(town.env, initialRoot);
    const play = await serveGame(town.env);
    const ingress = createServer((incoming, outgoing) => {
      const target = /^\/(world(?:s)?(?:\.json)?|settings(?:\.json)?)(?:\/|$|\?)/u.test(
        incoming.url ?? "",
      )
        ? apiPort
        : play.port;
      const forwarded = request(
        {
          hostname: "127.0.0.1",
          port: target,
          path: incoming.url,
          method: incoming.method,
          headers: incoming.headers,
        },
        (response) => {
          outgoing.writeHead(response.statusCode ?? 502, response.headers);
          response.pipe(outgoing);
        },
      );
      forwarded.on("error", () => {
        outgoing.writeHead(502);
        outgoing.end();
      });
      incoming.pipe(forwarded);
    });
    await new Promise<void>((done) => ingress.listen(publicPort, "127.0.0.1", done));
    servers.push(ingress);
    assert.equal(await (await fetch(`${origin}/ping`)).text(), "pong");
    await listed(town.env, true);
    const config = loadConfig(town.env);
    const [player] = await database.owner.db
      .insert(schema.players)
      .values({
        authentikSub: `synthetic-${town.name}`,
        email: `${town.name}@example.com`,
        displayName: "Cook",
      })
      .returning();
    const [character] = await database.owner.db
      .insert(schema.characters)
      .values({ playerId: player!.id, name: `Cook ${town.name}` })
      .returning();
    const [world] = await database.owner.db.select().from(schema.worlds);
    await database.owner.db
      .insert(schema.rooms)
      .values({ worldId: world!.id, path: `maps/${town.name}.wam`, name: `Room ${town.name}` });
    const sealed = hideWords(config.whisperKeyring, { text: `Saved in ${town.name}` });
    const [paper] = await database.owner.db
      .insert(schema.papers)
      .values({
        kind: "letter",
        outside: `Letter ${town.name}`,
        ...sealed,
        paper: "plain",
        hand: "kalam",
        place: "bag",
        holderId: character!.id,
      })
      .returning();
    instances.push({ ...town, database, child, play, config, player, character, paper });
  }
  const [a, b] = instances;
  assert(a && b);
  for (const instance of instances) await look(instance.child);
  const addresses = instances.map((one) => one.env.PLAY_URL).sort();
  const invalid = await fetch(`${coordinatorEnv.COORDINATOR_PUBLIC_URL}/worlds.json`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address: "http://127.0.0.1:9", name: "Forged", isOfficial: true }),
  });
  assert.equal(invalid.status, 200);
  assert.equal((await invalid.json()).worlds.length, 2);
  assert.deepEqual(
    (await get(`${coordinatorEnv.COORDINATOR_PUBLIC_URL}/worlds.json`)).worlds
      .map((one: { address: string }) => one.address)
      .sort(),
    addresses,
  );
  for (const instance of instances) {
    const finds = await instance.database.owner.db.query.worldFinds.findFirst();
    assert.deepEqual(
      (finds!.worlds as { address: string }[]).map((one) => one.address).sort(),
      addresses,
    );
    assert.equal(await instance.database.owner.db.$count(schema.characters), 1);
    assert.equal(await instance.database.owner.db.$count(schema.papers), 1);
    assert.equal(
      (await instance.database.owner.db.select().from(schema.rooms))[0]!.name,
      `Room ${instance.name}`,
    );
  }
  assert.notEqual(
    (await get(`${a.env.PLAY_URL}/world.json`)).key,
    (await get(`${b.env.PLAY_URL}/world.json`)).key,
  );
  const foreign = await fetch(
    `${b.env.APP_EXTERNAL_URL}/api/map?playUri=${encodeURIComponent(b.env.PLAY_URL!)}`,
    { headers: { authorization: a.env.ADMIN_API_TOKEN! } },
  );
  assert.equal(foreign.status, 403);
  const own = await fetch(
    `${b.env.APP_EXTERNAL_URL}/api/map?playUri=${encodeURIComponent(b.env.PLAY_URL!)}`,
    { headers: { authorization: b.env.ADMIN_API_TOKEN! } },
  );
  assert.equal(own.status, 200);
  assert.equal(
    (await fetch(`${b.env.APP_EXTERNAL_URL}/manager/`, { headers: headers(a.env) })).status,
    401,
  );
  assert.equal(await a.database.owner.db.$count(schema.otherWorlds), 0);
  assert.equal(await b.database.owner.db.$count(schema.otherWorlds), 0);
  assert.equal(readWords(b.config.whisperKeyring, a.paper!), null);
  // Restart and upgrade each process independently, keeping its original DB and authorities.
  for (const instance of instances) {
    const key = (await get(`${instance.env.PLAY_URL}/world.json`)).key;
    await stop(instance.child);
    instance.child = await api(instance.env, upgradeRoot);
    assert.equal((await get(`${instance.env.PLAY_URL}/world.json`)).key, key);
    assert.equal(await instance.database.owner.db.$count(schema.characters), 1);
    assert.equal(await instance.database.owner.db.$count(schema.papers), 1);
    assert.deepEqual(readWords(instance.config.whisperKeyring, instance.paper!), {
      text: `Saved in ${instance.name}`,
    });
  }
  await stop(coordinator);
  coordinator = await api(coordinatorEnv, upgradeRoot);
  assert.equal(
    (await get(`${coordinatorEnv.COORDINATOR_PUBLIC_URL}/worlds.json`)).worlds.length,
    2,
  );
  assert.equal(await directory.owner.db.$count(schema.worlds), 0);
  await stop(coordinator);
  const before = (await a.database.owner.db.query.worldFinds.findFirst())!.worlds;
  await look(a.child);
  assert.deepEqual((await a.database.owner.db.query.worldFinds.findFirst())!.worlds, before);
  assert.equal((await get(`${a.env.APP_EXTERNAL_URL}/healthz`)).ok, true);
  console.log(
    JSON.stringify(
      {
        ok: true,
        engine: root,
        initialEngine: initialRoot,
        upgradeEngine: upgradeRoot,
        games: towns.map((town) => town.file),
        checks: [
          "coordinator alone has no town",
          "two independent API and play server processes",
          "real HTTP discovery",
          "separate database state",
          "distinct signing keys and credentials",
          "cross-town authority rejected",
          "restart and upgrade retain state",
          "directory outage retains cached discovery",
        ],
      },
      null,
      2,
    ),
  );
} finally {
  for (const child of [...children]) await stop(child);
  for (const server of servers) await new Promise<void>((done) => server.close(() => done()));
  for (const { admin, owner } of databases) {
    await owner.pool.end();
    await admin.query("drop database manytowns_hosting_probe");
    await admin.end();
  }
  await rm(scratch, { recursive: true, force: true });
}
