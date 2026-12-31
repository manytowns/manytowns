/** What the map maker opens with. */
import { randomUUID } from "node:crypto";
import { eq, schema, type Db } from "@manytowns/db";
import type { MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import { blankPlan } from "@manytowns/wa-maps/src/plan/edit.ts";
import { blankRoom } from "@manytowns/wa-maps/src/plan/edit-room.ts";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadWorldPropManifest } from "../../src/asset-registry/prop-manifest.ts";
import { loadPropPresentationTaxonomy } from "../../src/asset-registry/prop-taxonomy.ts";
import { READY_SHAPES, readyBuilding } from "@manytowns/wa-maps/src/plan/ready-shapes.ts";
import { builtMapPath } from "@manytowns/wa-maps/src/plan/bundle.ts";
import { STARTER_TOWN_SLUG } from "../../src/map-templates/starter-town.ts";
import { mapAnswers } from "../../src/game/maps.ts";
import { loadMapMakerChoices } from "../../src/routes/manager/map-maker-choices.ts";
import type { MapPageConfig } from "../../src/routes/manager/map-plans-page.ts";
import { registerBuildingShapesRoutes } from "../../src/routes/manager/building-shapes.ts";
import { registerMapPlansRoutes } from "../../src/routes/manager/map-plans-routes.ts";
import type { MapPlansService, StoredMapPlan } from "../../src/routes/manager/map-plans.ts";
import { config, db } from "../support/api-harness.ts";

export function registerMapMakerCases() {
  describe("the map maker", () => {
    // The engine's own lists, not the short ones that other tests load.
    const made = new URL("../../../wa-maps/generated/", import.meta.url);
    const manifest = loadWorldPropManifest(new URL("prop-asset-manifest.json", made));
    const taxonomy = loadPropPresentationTaxonomy(
      manifest,
      new URL("prop-presentation-taxonomy.json", made),
    );
    const maps = {
      ...mapAnswers(undefined, { town: builtMapPath(STARTER_TOWN_SLUG) }),
      offered: [
        { slug: "mill", label: "Open the mill as a map", plan: () => blankPlan("Mill", 30, 20) },
      ],
    };
    const stored = new Map<string, StoredMapPlan>();
    let site: FastifyInstance;
    let choicesIn: Db;
    let staffPlayer = { id: randomUUID() as string };

    const service = {
      list: async () => [...stored.values()],
      load: async (id: string) => stored.get(id),
      rooms: async () => [{ path: maps.town, name: "The town" }],
      openers: async () => [],
      access: async () => ({ shut: [] }),
      create: async (slug: string, plan: MapPlan) => {
        const id = randomUUID();
        stored.set(id, {
          ...{ id, slug, name: plan.name, plan, version: 1 },
          ...{ builtVersion: null, builtPlan: null, builtAt: null, updatedAt: new Date() },
          ...{ updatedBy: null, room: null, hasPrevious: false },
          access: { shut: [], keyless: [] },
        } as unknown as StoredMapPlan);
        return id;
      },
    } as unknown as MapPlansService;

    beforeAll(async () => {
      choicesIn = db;
      site = Fastify();
      site.decorateRequest("staffPlayer");
      site.addHook("onRequest", async (request) => {
        Object.assign(request, { staffPlayer });
      });
      site.addContentTypeParser(
        "application/x-www-form-urlencoded",
        { parseAs: "string" },
        (_request, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))),
      );
      await site.register(async (scope) =>
        registerMapPlansRoutes(
          scope,
          config,
          service,
          taxonomy,
          maps,
          async () => [],
          () => loadMapMakerChoices(choicesIn, manifest),
        ),
      );
      await site.register(async (scope) => registerBuildingShapesRoutes(scope, db));
    });
    afterAll(() => site.close());

    async function start(fields: Record<string, string>) {
      const answer = await site.inject({
        method: "POST",
        url: "/maps",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams(fields).toString(),
      });
      return { answer, at: String(answer.headers.location ?? "").replace("/manager", "") };
    }
    async function open(at: string): Promise<MapPageConfig> {
      const { body } = await site.inject({ url: at });
      return JSON.parse(/id="map-config">(.*?)<\/script>/su.exec(body)![1]!) as MapPageConfig;
    }

    it("starts a map as a street, a copy of the starter town, or empty ground", async () => {
      const street = await open((await start({ name: "Harbor", base: "street" })).at);
      expect(street.plan).toMatchObject({ name: "Harbor", width: 40 });
      expect(street.plan.areas.at(-1)?.exit?.url).toContain(maps.town);

      const copy = await open((await start({ name: "Second town", base: "town" })).at);
      expect(copy.plan).toMatchObject({ name: "Second town", width: 54 });

      const size = { width: "30", height: "20" };
      const empty = await open((await start({ name: "Field", base: "empty", ...size })).at);
      expect(empty.plan).toMatchObject({ width: 30, buildings: [] });
      // As a form from before there was a choice.
      const before = await open((await start({ name: "Meadow", ...size })).at);
      expect(before.plan).toMatchObject({ width: 30, buildings: [] });

      const none = await start({ name: "Nowhere", base: "empty" });
      expect(none.answer.statusCode).toBe(400);
      expect(none.answer.body).toContain('value="empty" checked');
    });

    it("leads from the town to a new map, and knows when it does", async () => {
      const { at } = await start({ name: "Pier", base: "street" });
      const pier = await open(at);
      expect(pier.firstSteps).toBeTruthy();
      const way = pier.fromMaps!.find(
        (source) => "start" in source && source.start === STARTER_TOWN_SLUG,
      ) as {
        leads: boolean;
        start: string;
        leadTo: string;
      };
      expect(way).toMatchObject({ leads: false, leadTo: pier.id });

      // The town was never opened here, so it's opened with the way that is wanted.
      const town = await start({ start: way.start, leadTo: way.leadTo });
      const opened = await open(town.at);
      expect(opened.leadTo).toEqual({ name: "Pier", url: expect.stringContaining("pier") });
      expect(opened.firstSteps).toBeUndefined();
      expect(opened.fromMaps).toContainEqual({
        name: "Pier",
        leads: true,
        open: `/manager/maps/${pier.id}?leadTo=${opened.id}`,
      });
      const wayFromTown = (page: MapPageConfig) =>
        page.fromMaps!.find((source) => "open" in source && source.open.includes(opened.id));
      expect(wayFromTown(await open(at))).toMatchObject({ leads: false, open: expect.any(String) });

      const row = [...stored.values()].find(({ slug }) => builtMapPath(slug) === maps.town)!;
      const exit = { url: opened.leadTo!.url };
      const area = { name: "way-out", x: 3, y: 3, w: 1, h: 1, exit };
      Object.assign(row.plan, { areas: [...row.plan.areas, area] });
      expect(wayFromTown(await open(at))).toMatchObject({ leads: true });
    });

    it("draws a way from any other map and recognizes ways outdoors or inside rooms", async () => {
      const destination = await open((await start({ name: "Garden", base: "street" })).at);
      const source = await open((await start({ name: "Market", base: "street" })).at);
      const page = await open(`/maps/${destination.id}`);
      const way = page.fromMaps!.find((other) => other.name === "Market")!;
      expect(way).toEqual({
        name: "Market",
        leads: false,
        open: `/manager/maps/${source.id}?leadTo=${destination.id}`,
      });
      expect(page.fromMaps!.some((other) => other.name === "Garden")).toBe(false);
      if (!("open" in way)) throw new Error("Expected a saved source map");
      const opened = await open(way.open.replace("/manager", ""));
      expect(opened.leadTo).toEqual({ name: "Garden", url: expect.stringContaining("garden") });
      const row = stored.get(source.id)!;
      const area = { name: "way-out", x: 3, y: 3, w: 1, h: 1, exit: { url: opened.leadTo!.url } };
      const fromMarket = async () =>
        (await open(`/maps/${destination.id}`)).fromMaps!.find((other) => other.name === "Market");
      row.plan = { ...row.plan, areas: [...row.plan.areas, area] };
      expect(await fromMarket()).toMatchObject({ leads: true });
      const room = blankRoom({
        key: "store",
        name: "Store",
        width: 12,
        height: 10,
        walls: "wall.lpc.cabin",
        floor: "Boards",
        doorWidth: 2,
      });
      row.plan = { ...row.plan, areas: [], rooms: [{ ...room, areas: [area] }] };
      expect(await fromMarket()).toMatchObject({ leads: true });
      row.plan = { ...row.plan, rooms: [{ ...room, areas: [] }] };
      expect(await fromMarket()).toMatchObject({ leads: false });
    });

    it("offers an unopened game map once, then offers its saved copy", async () => {
      const target = await open((await start({ name: "Orchard", base: "street" })).at);
      const way = target.fromMaps!.find((source) => source.name === "Mill")!;
      expect(way).toEqual({ name: "Mill", leads: false, start: "mill", leadTo: target.id });
      if (!("start" in way)) throw new Error("Expected an unopened source map");
      const source = await open((await start({ start: way.start, leadTo: way.leadTo })).at);
      expect(source.leadTo).toEqual({ name: "Orchard", url: expect.stringContaining("orchard") });
      const after = await open(`/maps/${target.id}`);
      expect(after.fromMaps!.filter((other) => other.name === "Mill")).toEqual([
        { name: "Mill", leads: false, open: `/manager/maps/${source.id}?leadTo=${target.id}` },
      ]);
      expect(source.fromMaps!.some((other) => other.name === "Mill")).toBe(false);
    });

    it("keeps a building for every map until somebody takes it away", async () => {
      const [player] = await db.select({ id: schema.players.id }).from(schema.players).limit(1);
      staffPlayer = player!;
      const [tower] = READY_SHAPES;
      const building = readyBuilding(tower!, {
        ...{ wall: "brick-red", base: "brick-slate", roofFamily: "flat-tar" },
      });
      const post = async (url: string, payload: object = {}) => {
        const answer = await site.inject({ method: "POST", url, payload });
        return { status: answer.statusCode, ...answer.json<{ id?: string; error?: string }>() };
      };
      const kept = await post("/maps/shapes", { name: " Watchtower ", building, pieces: [] });
      expect(kept).toMatchObject({ status: 200, name: "Watchtower", pieces: [] });
      const { at } = await start({ name: "With a tower", base: "street" });
      expect((await open(at)).shapes).toMatchObject([
        { id: kept.id, name: "Watchtower", building: { width: building.width } },
      ]);

      const again = await post("/maps/shapes", { name: "watchtower", building, pieces: [] });
      expect(again).toMatchObject({ status: 409, error: expect.stringContaining("name") });
      for (const wrong of [
        { name: "", building, pieces: [] },
        { name: "x".repeat(41), building, pieces: [] },
        { name: "Broken", building: { ...building, wallRows: 99 }, pieces: [] },
        { name: "Nothing" },
      ]) {
        expect(await post("/maps/shapes", wrong)).toMatchObject({
          status: 400,
          error: expect.any(String),
        });
      }
      expect(await post("/maps/shapes/none/remove")).toMatchObject({ status: 200 });
      expect(await post(`/maps/shapes/${kept.id}/remove`)).toMatchObject({ status: 200 });
      expect((await open(at)).shapes).toEqual([]);
    });

    it("leaves out what staff turned off, and calls things what they call them", async () => {
      const { at } = await start({ name: "Shelves", base: "street" });
      const before = await open(at);
      const [off, renamed, retired] = taxonomy.items.filter(({ manifestKey }) =>
        before.shelves.some(({ pieces }) => pieces.includes(manifestKey.split(":").at(-1)!)),
      );
      const { assetRegistry, worldMaterialFamilies, worlds } = schema;
      const [world] = await db.select().from(worlds).where(eq(worlds.isDefault, true));
      // What was once published is never deleted, so none of this is kept.
      const undone = new Error("undone");
      const trying = db.transaction(async (tx) => {
        await tx.insert(assetRegistry).values(
          (
            [
              [off!, "disabled", "Off"],
              [renamed!, "draft", "Grandmother's own"],
              [retired!, "retired", "Gone"],
            ] as const
          ).map(([item, availabilityState, displayName]) => ({
            ...{
              assetType: "world_prop" as const,
              source: "staff" as const,
              moderationState: "live" as const,
              licenseShareAlike: false,
              publishedAt: new Date(),
              currentSourceSpineSha256: "a".repeat(64),
              reviewedSourceSpineSha256: "a".repeat(64),
              manifestKey: item.manifestKey,
            },
            ...(availabilityState === "retired"
              ? { retiredAt: new Date(), retiredReason: "Test" }
              : {}),
            ...{ displayName, availabilityState, presentationCategory: item.presentationCategory },
          })) as (typeof assetRegistry.$inferInsert)[],
        );
        await tx
          .insert(worldMaterialFamilies)
          .values({ worldId: world!.id, familyId: "roof:slate-mauve", enabled: false });
        choicesIn = tx as unknown as Db;
        const after = await open(at);
        const pieces = after.shelves.flatMap((shelf) => shelf.pieces);
        const nameOf = (item: { manifestKey: string }) => item.manifestKey.split(":").at(-1)!;
        expect(pieces).not.toContain(nameOf(off!));
        expect(pieces).not.toContain(nameOf(retired!));
        expect(pieces).toContain(nameOf(renamed!));
        expect(after.names?.[nameOf(renamed!)]).toBe("Grandmother's own");
        expect(after.offMaterials).toEqual(["roof:slate-mauve"]);
        throw undone;
      });
      await expect(trying.finally(() => (choicesIn = db))).rejects.toBe(undone);
    });
  });
}
