/** What the map maker opens with. */
import { randomUUID } from "node:crypto";
import { eq, schema, type Db } from "@manytowns/db";
import type { MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import { blankPlan } from "@manytowns/wa-maps/src/plan/edit.ts";
import { blankRoom } from "@manytowns/wa-maps/src/plan/edit-room.ts";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadWorldPropManifest } from "../../src/asset-registry/prop-manifest.ts";
import { loadPropPresentationTaxonomy } from "../../src/asset-registry/prop-taxonomy.ts";
import { READY_SHAPES, readyBuilding } from "@manytowns/wa-maps/src/plan/ready-shapes.ts";
import { builtMapPath } from "@manytowns/wa-maps/src/plan/bundle.ts";
import { withWayOut } from "../../src/map-templates/with-way-out.ts";
import { mapAnswers } from "../../src/game/maps.ts";
import { loadMapMakerChoices } from "../../src/routes/manager/map-maker-choices.ts";
import type { MapPageConfig } from "../../src/routes/manager/map-plans-page.ts";
import { registerBuildingShapesRoutes } from "../../src/routes/manager/building-shapes.ts";
import { registerMapPlansRoutes } from "../../src/routes/manager/map-plans-routes.ts";
import type { MapPlansService, StoredMapPlan } from "../../src/routes/manager/map-plans.ts";
import { config, db } from "../support/api-harness.ts";
import type { SoundscapeRules } from "../../src/game/soundscape.ts";
import type { PlanSound } from "@manytowns/wa-maps/src/plan/sounds.ts";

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
      ...mapAnswers(undefined, { town: builtMapPath("town") }),
      templates: [
        {
          id: "small",
          name: "Small ground",
          about: "A small test plan",
          plan: ({ name, road }: { name: string; road?: string }) =>
            withWayOut(blankPlan(name, 24, 20), road),
        },
        {
          id: "wide",
          name: "Wide ground",
          about: "A wider test plan",
          plan: async ({ name }: { name: string }) => blankPlan(name, 32, 20),
        },
      ],
      offered: [
        { slug: "town", label: "Open town", plan: () => blankPlan("Town", 30, 20) },
        { slug: "mill", label: "Open the mill as a map", plan: () => blankPlan("Mill", 30, 20) },
      ],
    };
    const stored = new Map<string, StoredMapPlan>();
    let site: FastifyInstance;
    let choicesIn: Db;
    let staffPlayer = { id: randomUUID() as string };
    const soundscape: NonNullable<SoundscapeRules["soundscape"]> = {
      recordings: [
        {
          id: "air",
          label: "Room air",
          description: "Quiet room tone",
          credits: "CC0",
          url: "/chat/audio/air.123.mp3",
          channel: "ambience",
          volume: 0.06,
          modes: ["loop", "occasional", "event"],
        },
      ],
      bindings: [{ id: "notice", label: "A notice", forRoom: async () => null }],
    };

    const service = {
      list: async () => [...stored.values()],
      load: async (id: string) => stored.get(id),
      rooms: async () => [{ path: maps.town, name: "The town" }],
      openers: async () => [],
      access: async () => ({ shut: [] }),
      save: async (id: string, plan: MapPlan, version: number) => {
        const map = stored.get(id)!;
        if (map.version !== version) return null;
        map.plan = plan;
        return ++map.version;
      },
      isRetired: async () => false,
      doorProblem: async () => undefined,
      recordBuilt: async (map: StoredMapPlan) => {
        map.builtPlan = map.plan;
        map.builtVersion = map.version;
      },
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
          async () => ({ buildId: "test", rooms: [], doors: [] }),
          soundscape,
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

    it("starts maps from game templates or empty ground", async () => {
      const small = await open((await start({ name: "Field", base: "small" })).at);
      expect(small.plan).toMatchObject({ name: "Field", width: 24 });
      expect(small.plan.areas.at(-1)?.exit?.url).toContain(maps.town);

      const wide = await open((await start({ name: "Wide field", base: "wide" })).at);
      expect(wide.plan).toMatchObject({ name: "Wide field", width: 32, areas: [] });

      const size = { width: "30", height: "20" };
      const empty = await open((await start({ name: "Ground", base: "empty", ...size })).at);
      expect(empty.plan).toMatchObject({ width: 30, buildings: [] });
      // As a form from before there was a choice.
      const before = await open((await start({ name: "Meadow", ...size })).at);
      expect(before.plan).toMatchObject({ width: 30, buildings: [] });

      const none = await start({ name: "Nowhere", base: "empty" });
      expect(none.answer.statusCode).toBe(400);
      expect(none.answer.body).toContain('value="empty" checked');
    });

    it("keeps room beds, localized loops and occasional cues through save, reopen and publication", async () => {
      const fetchBefore = globalThis.fetch;
      const leases = new Map<string, string>();
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const authority = new URL(config.releaseFreeze.statusUrl);
        if (
          url.origin !== authority.origin ||
          !["/internal/mutations/begin", "/internal/mutations/end"].includes(url.pathname)
        )
          return fetchBefore(input, init);
        const { requestId } = JSON.parse(String(init?.body)) as { requestId: string };
        if (!leases.has(requestId)) leases.set(requestId, randomUUID());
        const begin = url.pathname.endsWith("/begin");
        const response = Response.json(
          {
            schemaVersion: "release-staff-mutation-result@2",
            environment: "preview",
            scope: "world-state",
            holder: "api",
            holderEpoch: config.releaseFreeze.holderEpoch,
            requestId,
            leaseId: leases.get(requestId),
            disposition: begin ? "created" : "released",
            acquiredAt: "2026-08-01T12:00:00.000Z",
            releasedAt: begin ? null : "2026-08-01T12:00:01.000Z",
          },
          { status: begin ? 201 : 200 },
        );
        Object.defineProperty(response, "url", { value: url.href });
        return response;
      });
      const { at } = await start({ name: "Sound room", base: "empty", width: "30", height: "20" });
      const opened = await open(at);
      expect(opened.soundRecordings).toEqual(soundscape.recordings);
      expect(opened.soundBindings).toEqual([{ id: "notice", label: "A notice" }]);
      const common = { recordingId: "air", enabled: true, trim: 0.5 };
      const sounds: PlanSound[] = [
        { ...common, id: "bed", placement: "room", mode: "loop" },
        {
          ...common,
          id: "source",
          placement: "point",
          mode: "loop",
          x: 4,
          y: 5,
          nearRadius: 1,
          farRadius: 10,
        },
        {
          ...common,
          id: "cue",
          placement: "area",
          mode: "occasional",
          x: 2,
          y: 3,
          w: 4,
          h: 3,
          nearRadius: 0,
          farRadius: 8,
          interval: { min: 50, max: 130 },
        },
      ];
      const save = (plan: MapPlan, version: number) =>
        site.inject({ method: "POST", url: `${at}/save`, payload: { plan, version } });
      const bad = await save(
        { ...opened.plan, sounds: [{ ...sounds[0]!, recordingId: "unapproved" }] },
        opened.version,
      );
      expect(bad.statusCode).toBe(400);
      const saved = await save({ ...opened.plan, sounds }, opened.version);
      expect(saved.statusCode).toBe(200);
      const reopened = await open(at);
      expect(reopened.plan.sounds).toEqual(sounds);
      expect(stored.get(reopened.id)?.builtPlan).toBeNull();
      const published = await site.inject({
        method: "POST",
        url: `${at}/publish`,
        payload: { version: reopened.version },
      });
      expect(published.statusCode, published.body).toBe(200);
      expect(stored.get(reopened.id)?.builtPlan?.sounds).toEqual(sounds);
      expect((await open(at)).inGame).toBe(true);
      const removed = await save({ ...reopened.plan, sounds: [] }, reopened.version);
      expect(removed.statusCode).toBe(200);
      expect(stored.get(reopened.id)?.builtPlan?.sounds).toEqual(sounds);
      const changed = await open(at);
      expect(
        (
          await site.inject({
            method: "POST",
            url: `${at}/publish`,
            payload: { version: changed.version },
          })
        ).statusCode,
      ).toBe(200);
      expect(stored.get(reopened.id)?.builtPlan?.sounds).toEqual([]);
    });

    it("leads from the town to a new map, and knows when it does", async () => {
      const { at } = await start({ name: "Pier", base: "small" });
      const pier = await open(at);
      expect(pier.firstSteps).toBeTruthy();
      const way = pier.fromMaps!.find((source) => "start" in source && source.start === "town") as {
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
      const destination = await open((await start({ name: "Garden", base: "small" })).at);
      const source = await open((await start({ name: "Market", base: "small" })).at);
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
      const target = await open((await start({ name: "Orchard", base: "small" })).at);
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
      const [made] = player
        ? []
        : await db
            .insert(schema.players)
            .values({
              authentikSub: "map-maker-staff",
              email: "map-maker@example.com",
              displayName: "Staff",
              isStaff: true,
            })
            .returning({ id: schema.players.id });
      staffPlayer = (player ?? made)!;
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
      const { at } = await start({ name: "With a tower", base: "small" });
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
      const { at } = await start({ name: "Shelves", base: "small" });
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
