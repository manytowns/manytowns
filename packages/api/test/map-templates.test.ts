import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NO_GAME_ROOMS } from "@manytowns/wa-maps/src/game-rooms.ts";
import { blankPlan } from "@manytowns/wa-maps/src/plan/edit.ts";
import { blankRoom } from "@manytowns/wa-maps/src/plan/edit-room.ts";
import { readMapPlan } from "@manytowns/wa-maps/src/plan/read-plan.ts";
import { wayOutTo } from "@manytowns/wa-maps/src/plan/bundle.ts";
import type { MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import { loadConfig } from "../src/config.ts";
import { mapAnswers, type MapAnswers, type MapTemplate } from "../src/game/maps.ts";
import { withWayOut } from "../src/map-templates/with-way-out.ts";
import { registerMapPlansRoutes } from "../src/routes/manager/map-plans-routes.ts";
import type { MapPlansService } from "../src/routes/manager/map-plans.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";

const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
} as NodeJS.ProcessEnv);
const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function editor(maps = mapAnswers(), rooms: string[] = []) {
  const app = Fastify();
  apps.push(app);
  app.decorateRequest("staffPlayer");
  app.addHook("onRequest", async (request) => {
    Object.assign(request, { staffPlayer: { id: randomUUID() } });
  });
  const created: { slug: string; plan: MapPlan }[] = [];
  const create = vi.fn(async (slug: string, plan: MapPlan) => {
    created.push({ slug, plan });
    return randomUUID();
  });
  const service = {
    list: async () => [],
    rooms: async () => rooms.map((path) => ({ path, name: "Town" })),
    buildingsIn: async () => [],
    create,
  } as unknown as MapPlansService;
  registerMapPlansRoutes(
    app,
    config,
    service,
    {
      schemaVersion: "prop-presentation-taxonomy@1",
      taxonomyRevision: 1,
      manifestSourceDigest: "0".repeat(64),
      classificationInputDigest: "0".repeat(64),
      assignmentDigest: "0".repeat(64),
      itemCount: 0,
      categories: [],
      items: [],
    },
    maps,
  );
  const start = (payload: Record<string, string>) =>
    app.inject({ method: "POST", url: "/maps", payload });
  return { app, created, create, start };
}

const answers = (templates: readonly MapTemplate[]): MapAnswers =>
  mapAnswers({ offered: [], inEveryRoom: NO_GAME_ROOMS, templates });

describe("game-owned map templates", () => {
  it("offers empty ground without a game and accepts the older size-only form", async () => {
    const { app, start, created } = editor();
    const page = await app.inject("/maps");
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('name="base" value="empty" checked');
    expect(page.body).not.toContain('name="base" value="street"');
    expect(page.body).not.toContain('name="base" value="town"');
    expect(page.body).not.toContain('name="start"');
    expect((await start({ name: "Field", width: "30", height: "20" })).statusCode).toBe(302);
    expect(created[0]?.plan).toEqual(blankPlan("Field", 30, 20));
    expect(mapAnswers()).toMatchObject({ offered: [], templates: [] });
  });

  it("refuses stale or unknown choices without creating a replacement map", async () => {
    const { start, create } = editor();
    const payloads: Record<string, string>[] = [
      { name: "Field", base: "street", width: "30", height: "20" },
      { name: "Field", base: "town", width: "30", height: "20" },
      { start: "removed-map" },
      { name: "Field", base: "empty" },
    ];
    for (const payload of payloads) {
      expect((await start(payload)).statusCode).toBe(400);
    }
    expect(create).not.toHaveBeenCalled();
  });

  it("awaits a supplied template and preserves its rooms and exit placement", async () => {
    const factory = vi.fn(async ({ name, road }: { name: string; road?: string }) => ({
      ...withWayOut(blankPlan(name, 24, 20), road, { x: 2, y: 3, w: 1, h: 2 }),
      rooms: [
        blankRoom({
          key: "room",
          name: "Room",
          width: 10,
          height: 10,
          walls: "wall.lpc.cabin",
          floor: "Boards",
          doorWidth: 1,
        }),
      ],
    }));
    const maps = answers([{ id: "plot", name: "A <plot>", about: 'A "copy"', plan: factory }]);
    const { app, start, created } = editor(maps, [maps.town]);
    const page = await app.inject("/maps");
    expect(page.body).toContain("A &lt;plot&gt;");
    expect(page.body).toContain("A &quot;copy&quot;");
    expect(page.body).toContain('value="plot" data-template checked');
    for (const name of ["First field", "Second field"]) {
      expect((await start({ name, base: "plot" })).statusCode).toBe(302);
      expect(factory).toHaveBeenLastCalledWith({ name, road: wayOutTo(maps.town) });
    }
    expect(created.map(({ plan }) => plan.name)).toEqual(["First field", "Second field"]);
    expect(created[0]?.plan).not.toBe(created[1]?.plan);
    expect(created[0]?.plan.areas).toMatchObject([
      { x: 2, y: 3, w: 1, h: 2, exit: { url: wayOutTo(maps.town) } },
    ]);
    expect(created[0]?.plan.rooms).toHaveLength(1);
    expect(readMapPlan(created[0]?.plan)).toEqual({ plan: created[0]?.plan });
  });

  it("supplies no destination until a town exists and adds no exit to a game plan", async () => {
    const plan = vi.fn(({ name }: { name: string; road?: string }) => blankPlan(name, 24, 20));
    const { start, created } = editor(
      answers([{ id: "field", name: "Field", about: "Open ground", plan }]),
    );
    expect((await start({ name: "Field", base: "field" })).statusCode).toBe(302);
    expect(plan).toHaveBeenCalledWith({ name: "Field", road: undefined });
    expect(created[0]?.plan.areas).toEqual([]);
  });

  it("keeps one-time game offers and the empty-ground connection to an existing town", async () => {
    const maps = mapAnswers();
    const plan = vi.fn(() => blankPlan("Mill", 24, 20));
    const { start, created } = editor(
      { ...maps, offered: [{ slug: "mill", label: "Open mill", plan }] },
      [maps.town],
    );
    expect((await start({ start: "mill" })).statusCode).toBe(302);
    expect(created[0]).toMatchObject({ slug: "mill", plan: { name: "Mill" } });
    expect(plan).toHaveBeenCalledWith({
      road: wayOutTo(maps.town),
      townBuildings: expect.any(Function),
    });
    expect(
      (await start({ name: "Ground", base: "empty", width: "30", height: "20" })).statusCode,
    ).toBe(302);
    expect(created[1]?.plan.areas).toMatchObject([{ exit: { url: wayOutTo(maps.town) } }]);
  });

  it("rejects duplicate, reserved or malformed template ids at startup", () => {
    const template: MapTemplate = {
      id: "field",
      name: "Field",
      about: "Ground",
      plan: () => blankPlan("Field", 20, 20),
    };
    for (const id of ["empty", "", "Field", "has space", "<field>"]) {
      expect(() => answers([{ ...template, id }])).toThrow("map template id");
    }
    expect(() => answers([template, template])).toThrow("map template id");
  });

  it("keeps a game's adapter for saved plans that predate embedded rooms", () => {
    const room = blankRoom({
      key: "room",
      name: "Room",
      width: 10,
      height: 10,
      walls: "wall.lpc.cabin",
      floor: "Boards",
      doorWidth: 1,
    });
    const maps = mapAnswers({
      offered: [],
      inEveryRoom: NO_GAME_ROOMS,
      withRooms: (plan) => ({ ...plan, rooms: plan.rooms ?? [room] }),
    });
    const old: Omit<MapPlan, "rooms"> & { rooms?: MapPlan["rooms"] } = blankPlan("Old map", 24, 20);
    delete old.rooms;
    expect(readMapPlan(old, maps.withRooms)).toEqual({ plan: { ...old, rooms: [room] } });
    expect(maps.withRooms({ ...old, rooms: [] }).rooms).toEqual([]);
    expect(mapAnswers().withRooms(old).rooms).toEqual([]);
  });
});
