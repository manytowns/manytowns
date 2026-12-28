/** GET /chat/places.json: what the list of places holds, and above all what it leaves out. */
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { databaseUrl, eq, schema } from "@manytowns/db";
import { loadConfig } from "../src/config.ts";
import { createServedMaps } from "../src/served-wam.ts";
import { createPlaces, nameWithin } from "../src/registry/places.ts";
import { numbered, setGameZones } from "@manytowns/wa-maps/src/plan/zones.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";
import { fillTestWorld } from "./support/test-world.ts";

/** A zone of a game's rules, as a game names its own. */
setGameZones([
  {
    names: numbered("Artisan Zone"),
    label: "Artisan",
    about: "Players craft here.",
    forPlayers: "Craft here, and mend armor",
    group: "rules",
  },
]);

const DB = "platform_test_places";
const TOWN = "maps/town.wam";
const inside = (name: string) => `maps/interiors/town/${name}.wam`;
const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
  PLAY_URL: "http://play.manytowns.localhost",
  PUBLIC_MAP_STORAGE_URL: "http://play.manytowns.localhost/map-storage",
} as NodeJS.ProcessEnv);

const MY_HOME = randomUUID();
const THEIR_HOME = randomUUID();
const THEIR_SHOP = randomUUID();
const SHUT_SHOP = randomUUID();
const area = (name: string, x: number, properties: object[] = [], id: string = randomUUID()) => ({
  ...{ id, name, x, y: 0, width: 32, height: 32 },
  properties,
});
const exit = (url: string) => [{ type: "exit", url }];
const plot = [{ type: "personalAreaPropertyData", ownerId: null }];
const maps: Record<string, object> = {
  [TOWN]: {
    areas: [
      area("gate-out", 0, exit("./lobby.wam")),
      area("door-shop", 32, exit("./interiors/town/shop.wam")),
      area("door-flats", 64, exit("./interiors/town/flats.wam")),
      area("door-staff", 96, exit("./interiors/town/staff.wam")),
      area("door-unknown", 128, exit("./interiors/town/unknown.wam")),
      // Another world's room is none of ours, also when it goes by the same name.
      area("gate-farm", 144, exit("https://play.farm.example/~/maps/elsewhere.wam")),
      area("door-locked", 160),
      area("door-hidden", 192),
      area("post-office", 224),
      area("post-office-2", 960),
      area("stage-crowd", 256),
      area("town-gate-guide", 288),
      area("shop-1", 320, plot, THEIR_SHOP),
      area("shop-2", 352, plot, SHUT_SHOP),
    ],
    vendor: { manytowns: { plotType: "shop" } },
  },
  [inside("shop")]: {
    areas: [area("door-out", 0, exit("../../town.wam")), area("Artisan Zone", 64)],
  },
  [inside("flats")]: {
    areas: [
      area("door-out", 0, exit("../../town.wam")),
      area("unit-1", 32, plot, MY_HOME),
      area("unit-2", 64, plot, THEIR_HOME),
    ],
    vendor: { manytowns: { plotType: "home" } },
  },
};
const SECRET = {
  ...{ lights: [], panels: ["door-hidden"], panelText: "Stone.", leaveLit: [] },
  opening: { x: 6, y: 0, w: 1, h: 1 },
};
let reads: string[] = [];
const fetchImpl = (async (url: URL) => {
  reads.push(url.pathname);
  const map = maps[url.pathname.slice(1)];
  return map ? Response.json(map) : new Response("no", { status: 404 });
}) as unknown as typeof fetch;

let admin: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let me = "";
let mine = "";
const waysBack = async (room: string) =>
  room === TOWN
    ? [{ id: "parish", name: "The Iron Parish", about: "Where people come back", x: 500, y: 500 }]
    : [];
const list = async (room = TOWN, staffView = false) =>
  createPlaces(db, config, createServedMaps(config, fetchImpl), { waysBack })(
    { id: me, staffView },
    `${config.playUrl}/~/${room}`,
  );
const names = async (...asked: Parameters<typeof list>) =>
  (await list(...asked)).places.map(({ name }) => name);

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: databaseUrl() });
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
  await admin.query(`CREATE DATABASE ${DB}`);
  const url = new URL(databaseUrl());
  url.pathname = `/${DB}`;
  pool = new pg.Pool({ connectionString: url.toString() });
  db = drizzle(pool, { schema });
  await migrate(db, {
    migrationsFolder: fileURLToPath(new URL("../../db/migrations/engine", import.meta.url)),
  });
  await fillTestWorld(db);

  const world = (await db.query.worlds.findFirst({ where: eq(schema.worlds.isDefault, true) }))!;
  const room = (path: string, name: string, visibility: "public" | "staff" = "public") => ({
    ...{ path, name, visibility, worldId: world.id },
    ...{ description: "Notes of whoever drew it.", source: "staff" as const },
  });
  await db
    .insert(schema.rooms)
    .values([
      room(TOWN, "Town"),
      room("maps/lobby.wam", "The lobby"),
      room(inside("shop"), "Town \u2014 outfitter"),
      room(inside("flats"), "Second Street"),
      room(inside("staff"), "The staff room", "staff"),
      room(inside("locked"), "The locked cellar"),
      room(inside("hidden"), "The cult's cellar"),
    ]);
  const people = await db
    .insert(schema.players)
    .values(
      ["me", "them"].map((name) => ({
        authentikSub: name,
        email: `${name}@x.test`,
        displayName: name,
      })),
    )
    .returning();
  const characters = await db
    .insert(schema.characters)
    .values(people.map(({ id, displayName }) => ({ playerId: id, name: displayName })))
    .returning();
  me = people[0]!.id;
  mine = characters[0]!.id;
  await db
    .insert(schema.playerCharacterSelections)
    .values(people.map(({ id }, i) => ({ playerId: id, characterId: characters[i]!.id })));

  const [locked, hidden] = await db
    .insert(schema.doors)
    .values([
      {
        ...{ name: "The den", roomPath: TOWN, areaName: "door-locked" },
        targetPath: inside("locked"),
      },
      {
        ...{ name: "The cellar", roomPath: TOWN, areaName: "door-hidden" },
        targetPath: inside("hidden"),
      },
    ])
    .returning();
  expect(locked).toBeDefined();
  await db.insert(schema.doorSecrets).values({ doorId: hidden!.id, ...SECRET });

  const homes = [
    {
      who: 0,
      area: MY_HOME,
      room: inside("flats"),
      kind: "home",
      name: "My own room",
      isOpen: false,
    },
    {
      who: 1,
      area: THEIR_HOME,
      room: inside("flats"),
      kind: "home",
      name: "Their room",
      isOpen: false,
    },
    { who: 1, area: THEIR_SHOP, room: TOWN, kind: "shop", name: "Mara's boots", isOpen: true },
    { who: 1, area: SHUT_SHOP, room: TOWN, kind: "shop", name: "Shut for good", isOpen: false },
  ] as const;
  for (const home of homes) {
    const [claim] = await db
      .insert(schema.plotClaims)
      .values({
        ...{ playerId: people[home.who]!.id, roomPath: home.room, areaId: home.area },
        ...{ areaName: "plot", plotType: home.kind, claimedAt: new Date() },
      })
      .returning();
    await db.insert(schema.homes).values({
      ...{ claimId: claim!.id, characterId: characters[home.who]!.id },
      ...{ name: home.name, isOpen: home.isOpen, offers: home.isOpen ? "Boots, mended" : "" },
    });
  }
}, 60_000);

afterAll(async () => {
  await pool?.end();
  await admin?.query(`DROP DATABASE IF EXISTS ${DB}`);
  await admin?.end();
});

it("lists what a player finds by walking about, their own home first and the gate last", async () => {
  const { town, places } = await list();
  expect(town).toBe("Town");
  expect(places.map(({ name, about }) => [name, about])).toEqual([
    ["Your home", "In Second Street"],
    ["Artisan Zone", "Craft here, and mend armor. In Outfitter"],
    ["Post Office", "Letters and mailboxes"],
    ["The Iron Parish", "Where people come back"],
    ["Mara's boots", "Boots, mended"],
    ["Outfitter", ""],
    ["Second Street", "Homes"],
    ["Town gate", "Leads to the lobby"],
  ]);
});

it("says nothing of hidden and locked doors, staff rooms, rooms without a name or homes of others", async () => {
  const said = JSON.stringify(await list());
  for (const secret of [
    "den",
    "cellar",
    "staff",
    "unknown",
    "Their room",
    "Shut for good",
    "Notes",
  ])
    expect(said).not.toContain(secret);
});

it("names a locked door to whoever was let in, and never a hidden one", async () => {
  await db.insert(schema.doorPasses).values(
    ["locked", "hidden"].map((name) => ({
      ...{ characterId: mine, targetPath: inside(name) },
      expiresAt: new Date(Date.now() + 60_000),
    })),
  );
  expect(await names()).toContain("The den");
  expect(await names()).not.toContain("The cellar");
  await db.delete(schema.doorPasses);
  expect(await names()).not.toContain("The den");
});

it("shows a home behind a door that locks to whoever may go in, and its owner's as theirs", async () => {
  const [room, area] = [inside("locked"), randomUUID()];
  maps[room] = {
    areas: [{ ...{ id: area, name: "hut", x: 64, y: 0, width: 32, height: 32 }, properties: plot }],
    vendor: { manytowns: { plotType: "home" } },
  };
  const { doors, homes, plotClaims } = schema;
  const me = (await db.query.characters.findFirst({ where: eq(schema.characters.id, mine) }))!;
  const them = (await db.query.characters.findFirst({
    where: eq(schema.characters.name, "them"),
  }))!;
  const den = (await db.query.doors.findFirst({ where: eq(doors.areaName, "door-locked") }))!;
  const live = async (who: typeof me, unlocked: boolean) => {
    await db.update(doors).set({ name: "The hut", unlocked }).where(eq(doors.id, den.id));
    const claimed = { roomPath: room, areaId: area, areaName: "hut", plotType: "home" as const };
    const [claim] = await db
      .insert(plotClaims)
      .values({ ...claimed, playerId: who.playerId })
      .returning();
    const home = { claimId: claim!.id, characterId: who.id, name: "The hut", doorId: den.id };
    await db.insert(homes).values(home);
    await db
      .insert(schema.doorPeople)
      .values({ ...{ doorId: den.id, characterId: who.id }, role: "owner" });
    return async () => {
      await db.delete(schema.doorPeople);
      await db.delete(homes).where(eq(homes.claimId, claim!.id));
      const releasedAt = new Date(Date.now() + 1000);
      await db.update(plotClaims).set({ releasedAt }).where(eq(plotClaims.id, claim!.id));
    };
  };
  let leave = await live(them, true);
  expect(await names()).toContain("The hut");
  await db.update(doors).set({ unlocked: false }).where(eq(doors.id, den.id));
  expect(await names()).not.toContain("The hut");
  await leave();

  leave = await live(me, false);
  const { places } = await list();
  const mineHere = places.find(({ room: at }) => at === room)!;
  expect(mineHere).toMatchObject({ name: "Your home", about: "In the hut" });
  expect(mineHere.spots.map(({ box }) => box?.x)).toEqual([160, 64]);
  expect(places.map(({ name }) => name)).not.toContain("The hut");
  await leave();
  await db.update(doors).set({ name: "The den", unlocked: false }).where(eq(doors.id, den.id));
});

it("shows staff the rooms of theirs and what is locked", async () => {
  expect(await names(TOWN, true)).toEqual(expect.arrayContaining(["The den", "The staff room"]));
});

it("is the town's list inside its buildings too", async () => {
  expect(await list(inside("shop"))).toEqual(await list());
});

it("leads through the door to a room in a building, and to the nearest of several", async () => {
  const { places } = await list();
  const spotsOf = (name: string) => places.find((one) => one.name === name)!.spots;
  expect(spotsOf("Your home").map(({ room, box }) => [room, box?.x])).toEqual([
    [TOWN, 64],
    [inside("flats"), 32],
  ]);
  expect(spotsOf("Post Office").map(({ box }) => box?.x)).toEqual([224, 960]);
  expect(spotsOf("Second Street")).toEqual([
    { room: TOWN, box: { x: 64, y: 0, width: 32, height: 32 } },
    { room: inside("flats") },
  ]);
});

it("has nothing to say of a room that isn't ours, and reads a map once a minute", async () => {
  const places = createPlaces(db, config, createServedMaps(config, fetchImpl));
  reads = [];
  const at = (room: string) => places({ id: me, staffView: false }, room);
  expect(await at("/_/global/example.com/map.tmj")).toEqual({ town: null, places: [] });
  expect(await at("/~/maps/gone.wam")).toEqual({ town: null, places: [] });
  await at(`/~/${TOWN}`);
  await at(`/~/${TOWN}`);
  expect(reads.filter((path) => path === `/${TOWN}`)).toHaveLength(1);
});

it("leaves the town's name out of what is in it", () => {
  expect(nameWithin("Millbrook", "Millbrook \u2014 the Hall")).toBe("The Hall");
  expect(nameWithin("Millbrook", "Millbrook: chandler")).toBe("Chandler");
  expect(nameWithin("Millbrook", "Millbrook Hall")).toBe("Millbrook Hall");
  expect(nameWithin("Millbrook", "The Lounge")).toBe("The Lounge");
});
