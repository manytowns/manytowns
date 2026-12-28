import { schema } from "@manytowns/db";
import { afterAll, beforeAll, expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import type { Contest } from "../src/game/town.ts";
import {
  app,
  config,
  db,
  PLAY,
  startApiHarness,
  stopApiHarness,
  TOKEN,
} from "./support/api-harness.ts";

let contests: Contest[] = [];
const asked: string[] = [];
let town: typeof app;
const get = (server: typeof app, playUri: string, authorization = TOKEN) =>
  server.inject({
    url: `/api/busy?playUri=${encodeURIComponent(playUri)}`,
    headers: { authorization },
  });
const SQUARE = `${PLAY}/~/maps/square.wam`;

beforeAll(async () => {
  await startApiHarness();
  town = buildApp({
    config,
    db,
    game: {
      name: "mill",
      open: () => ({
        contests: {
          in: async (roomPath) => {
            asked.push(roomPath);
            return contests;
          },
        },
      }),
    },
  });
  await town.ready();
}, 120_000);
afterAll(async () => {
  await town?.close();
  await stopApiHarness();
});

it("says who is in something that isn't settled, by the id the room knows them by", async () => {
  const made = await db
    .insert(schema.players)
    .values(
      ["ada", "bo", "cy"].map((one) => ({
        authentikSub: `busy-${one}`,
        email: "",
        displayName: one,
        // As it was once kept for whoever was first known by their address.
        ...(one === "cy" && { gameUserUuid: "cy@example.com" }),
      })),
    )
    .returning();
  const [ada, bo, cy] = made.map(({ id }) => id) as [string, string, string];
  const page = "race";
  contests = [
    { id: "1", players: [ada, bo], isSettled: false, page, says: "In a race" },
    { id: "2", players: [bo, cy], isSettled: false, page },
    { id: "3", players: [ada], isSettled: true, page },
  ];
  const { busy } = (await get(town, `${SQUARE}#gate`)).json();
  expect(asked).toEqual(["maps/square.wam"]);
  expect(new Map(busy.map((one: { uuid: string; says: string }) => [one.uuid, one.says]))).toEqual(
    new Map([
      ["busy-ada", "In a race"],
      ["busy-bo", "In a race"],
      [cy, "Busy"],
    ]),
  );
  contests = [];
  expect((await get(town, SQUARE)).json()).toEqual({ busy: [] });
});

it("is for the game's server only, and nobody is busy in a game without contests", async () => {
  expect((await get(town, SQUARE, "no")).statusCode).toBe(403);
  expect((await get(town, "not an address")).statusCode).toBe(400);
  expect((await get(town, `${PLAY}/_/global/example.org/map.tmj`)).json()).toEqual({ busy: [] });
  expect((await get(app, SQUARE)).json()).toEqual({ busy: [] });
});
