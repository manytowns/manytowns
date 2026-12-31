import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { OurMap } from "@manytowns/wa-maps/src/game-maps.ts";
import type { WayFromMap } from "@manytowns/wa-maps/studio/page.ts";
import { builtMapPath, isBuiltRoomOf, wayOutTo } from "@manytowns/wa-maps/src/plan/bundle.ts";
import { blankPlan, MAP_SIZE } from "@manytowns/wa-maps/src/plan/edit.ts";
import { slugFor, townSlug, type MapPlan } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import { readMapPlan } from "@manytowns/wa-maps/src/plan/read-plan.ts";
import { PROPS } from "@manytowns/wa-maps/packs/prop-prefabs.ts";
import { IRONWORK, ROOFTOP } from "@manytowns/wa-maps/packs/city-fronts.ts";
import { ROOF_FITTINGS, WALL_FITTINGS } from "@manytowns/wa-maps/packs/fittings.ts";
import { RUINED_SHOPS } from "@manytowns/wa-maps/packs/ruined-shops.ts";
import { CLEAN_CARS, WRECKS } from "@manytowns/wa-maps/packs/wrecks.ts";
import type { PropPresentationTaxonomy } from "../../asset-registry/prop-taxonomy.ts";
import type { ApiConfig } from "../../config.ts";
import type { MapAnswers } from "../../game/maps.ts";
import {
  BuildMapError,
  type BuildMapJob,
  type BuildTarget,
  type BuiltMap,
} from "../../map-builder/build-map.ts";
import { pageFiles } from "../../map-builder/page-files.ts";
import { createSheetReader } from "../../map-builder/released-art.ts";
import { buildMapInWorker } from "../../map-builder/run-build.ts";
import { starterStreetPlan, withWayOut } from "../../map-templates/starter-street.ts";
import { STARTER_TOWN_SLUG, starterTownPlan } from "../../map-templates/starter-town.ts";
import { withReleaseStaffMutation } from "../../release-freeze.ts";
import {
  renderMapBuilder,
  renderMapsPage,
  startOf,
  type MapsPageOptions,
  type NewMapPrefill,
} from "./map-plans-page.ts";
import type { MapMakerChoices } from "./map-maker-choices.ts";
import { loadMapPlan, type MapPlansService, type StoredMapPlan } from "./map-plans.ts";
import { MapAccessError, openingAsks } from "./map-rooms.ts";
import { managerLayout, managerPageMessage } from "./pages.ts";
import { formValue } from "./registry.ts";
import { isUniqueViolation, releaseFreezeWriteError } from "./write-errors.ts";
import { parseSoundRecordings } from "@manytowns/wa-maps/src/plan/sounds.ts";
import type { SoundscapeRules } from "../../game/soundscape.ts";
import { mapSoundProblem, soundBindings } from "../../map-sounds.ts";

/** Offered after the game's own. Nothing of anybody's is in it: a town to change into one's own. */
const STARTER_TOWN: OurMap = {
  slug: STARTER_TOWN_SLUG,
  label: "Open the starter town as a map",
  plan: starterTownPlan,
};
/** Where the starter town's road meets the edge, for a copy that joins another map. */
const STARTER_TOWN_EXIT = { x: 1, y: 17, w: 1, h: 2 };
const MAX_PLAN_BYTES = 4 * 1024 * 1024;
const NOTICES: Record<string, string> = {
  deleted: "The map was thrown away.",
  back: "The map is back to what is in the game.",
  previous:
    "The version before is back on the page. Open the map to look it over, then put it in the game.",
  opened: "Players can go there now. It is on their Travel list.",
  shut: "It is shut to players.",
};

function staffActorId(request: FastifyRequest): string {
  const id = request.staffPlayer?.id;
  if (!id) throw new Error("map routes must be registered inside the authenticated manager scope");
  return id;
}

const prefabOf = (manifestKey: string): string => manifestKey.split(":").at(-1)!;

/** Everything the game can place, by the shelf the map editor shows it on, and the
 * wrecks, ruined shops, clean cars and city pieces, which only a whole map can have.
 * What staff turned off on the Props page is left out, and what they moved is where they put it. */
export function shelvesOf(
  taxonomy: PropPresentationTaxonomy,
  choices: MapMakerChoices["props"] = [],
): { name: string; pieces: string[] }[] {
  const chosen = new Map(choices.map((choice) => [choice.manifestKey, choice]));
  const known = new Set(taxonomy.categories.map(({ id }) => id));
  const shelfOf = ({ manifestKey, presentationCategory }: (typeof taxonomy.items)[number]) => {
    const category = chosen.get(manifestKey)?.category;
    return category !== undefined && known.has(category) ? category : presentationCategory;
  };
  const shelves = [...taxonomy.categories]
    .sort((a, b) => a.order - b.order)
    .map(({ id, label }) => ({
      name: label,
      pieces: taxonomy.items
        .filter((item) => shelfOf(item) === id && !chosen.get(item.manifestKey)?.isOff)
        .map((item) => prefabOf(item.manifestKey))
        .filter((prefab) => Object.hasOwn(PROPS, prefab)),
    }))
    .filter(({ pieces }) => pieces.length > 0);
  return [
    ...shelves,
    { name: "Wrecks", pieces: Object.keys(WRECKS) },
    { name: "Ruined shops", pieces: Object.keys(RUINED_SHOPS) },
    { name: "Cars", pieces: Object.keys(CLEAN_CARS) },
    { name: "On a wall", pieces: Object.keys(WALL_FITTINGS) },
    { name: "Ironwork", pieces: Object.keys(IRONWORK) },
    { name: "On a flat roof", pieces: [...Object.keys(ROOFTOP), ...Object.keys(ROOF_FITTINGS)] },
  ];
}

/** Register inside the manager's authenticated, origin-checked scope. */
export function registerMapPlansRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  service: MapPlansService,
  taxonomy: PropPresentationTaxonomy,
  { offered, inEveryRoom, placedProps, withRooms, town }: MapAnswers,
  /** Doors may lead to these too. */
  otherWorlds: () => Promise<readonly { address: string; name: string }[]> = async () => [],
  /** What staff turned off, renamed or moved on the pages for props and materials. */
  loadChoices: () => Promise<MapMakerChoices> = async () => ({
    props: [],
    offMaterials: [],
    shapes: [],
  }),
  build: (job: BuildMapJob) => Promise<BuiltMap> = buildMapInWorker,
  soundscape?: SoundscapeRules["soundscape"],
): void {
  /** Each is offered until it has been opened once. */
  const ours: readonly OurMap[] = [...offered, STARTER_TOWN];
  const readSheet = createSheetReader(config);
  const building = new Set<string>();
  const buildTarget: BuildTarget = {
    internalMapStorageUrl: config.internalMapStorageUrl,
    mapStorageAuthenticationToken: config.mapStorageAuthenticationToken,
    publicMapStorageUrl: config.publicMapStorageUrl,
    playUrl: config.playUrl,
    appExternalUrl: config.appExternalUrl,
  };

  const sendList = async (reply: FastifyReply, options: Omit<MapsPageOptions, "ours"> = {}) => {
    const rows = await service.list();
    return reply.type("text/html").send(
      managerLayout(
        config,
        "Maps",
        renderMapsPage(rows, {
          ...options,
          ours: ours.filter((map) => !rows.some(({ slug }) => slug === map.slug)),
        }),
        { current: "maps" },
      ),
    );
  };
  const load = (id: string) => loadMapPlan(service, id);
  const toOpen = async ({ slug, name }: StoredMapPlan): Promise<string | null> => {
    const { shut } = await service.access(slug);
    return shut.length ? openingAsks(name, shut) : null;
  };

  app.get<{ Querystring: { done?: string } }>("/maps", (request, reply) => {
    const notice = NOTICES[request.query.done ?? ""];
    return sendList(reply, notice ? { notice } : {});
  });

  app.post<{ Body: Record<string, unknown> }>("/maps", async (request, reply) => {
    const body = request.body ?? {};
    let plan: MapPlan;
    let slug: string;
    let prefill: NewMapPrefill = {};
    // Where a new way is wanted, once the map it starts from is open.
    const leadTo = formValue(body["leadTo"]);
    const picked = ours.find((map) => map.slug === formValue(body["start"]));
    if (picked) {
      plan = await picked.plan({
        road: wayOutTo(town),
        townBuildings: () => service.buildingsIn(town),
      });
      slug = picked.slug;
    } else {
      const name = (formValue(body["name"]) ?? "").trim();
      const [width, height] = [formValue(body["width"]) ?? "", formValue(body["height"]) ?? ""];
      const start = startOf(formValue(body["base"]));
      prefill = { name, width, height, start };
      const fits = (value: string) => {
        const tiles = Number(value);
        return Number.isInteger(tiles) && tiles >= MAP_SIZE.min && tiles <= MAP_SIZE.max;
      };
      if (!name || name.length > 60) {
        return sendList(reply.code(400), { prefill, error: "Give the map a name." });
      }
      if (start === "empty" && (!fits(width) || !fits(height))) {
        return sendList(reply.code(400), {
          prefill,
          error: `A map is ${MAP_SIZE.min} to ${MAP_SIZE.max} tiles each way.`,
        });
      }
      const hasTown = (await service.rooms()).some(({ path }) => path === town);
      const road = hasTown ? wayOutTo(town) : undefined;
      plan =
        start === "street"
          ? starterStreetPlan(name, road)
          : start === "town"
            ? { ...withWayOut(starterTownPlan(), road, STARTER_TOWN_EXIT), name }
            : withWayOut(blankPlan(name, Number(width), Number(height)), road);
      slug = slugFor(name);
      if (slug === townSlug()) {
        return sendList(reply.code(409), {
          prefill,
          error: "There is already a map with that name.",
        });
      }
    }
    try {
      const id = await service.create(slug, plan, staffActorId(request));
      return reply.redirect(
        `/manager/maps/${id}${leadTo ? `?leadTo=${encodeURIComponent(leadTo)}` : ""}`,
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return sendList(reply.code(409), {
        prefill,
        error: "There is already a map with that name.",
      });
    }
  });

  app.get("/maps/page.js", async (_request, reply) =>
    reply
      .header("Cache-Control", "private, max-age=86400")
      .type("text/javascript; charset=utf-8")
      .send((await pageFiles()).script),
  );
  app.get("/maps/page.css", async (_request, reply) =>
    reply
      .header("Cache-Control", "private, max-age=86400")
      .type("text/css; charset=utf-8")
      .send((await pageFiles()).style),
  );

  // The page draws with the art the game is serving, which only the server knows
  // the address of.
  app.get<{ Params: { name: string } }>("/maps/sheets/:name", async (request, reply) => {
    const { name } = request.params;
    try {
      const bytes = await readSheet(name);
      if (!bytes) return reply.code(404).send({ error: "unknown_sheet" });
      return reply.header("Cache-Control", "private, max-age=300").type("image/png").send(bytes);
    } catch (error) {
      request.log.warn({ err: error, sheet: name }, "map page art unavailable");
      return reply.code(404).send({ error: "sheet_unavailable" });
    }
  });

  /** Other maps staff can draw a way here from, including ones not opened in the editor yet. */
  const fromMaps = async ({ id, slug }: StoredMapPlan): Promise<WayFromMap[]> => {
    const rows = await service.list();
    const destination = wayOutTo(builtMapPath(slug));
    const opened = await Promise.all(
      rows
        .filter((row) => row.id !== id && row.slug !== slug)
        .map(async (row): Promise<WayFromMap[]> => {
          const source = await load(row.id);
          if (!source) return [];
          const leads = [source.plan, ...source.plan.rooms].some(({ areas }) =>
            areas.some(({ exit }) => exit?.url === destination),
          );
          return [{ name: row.name, leads, open: `/manager/maps/${row.id}?leadTo=${id}` }];
        }),
    );
    const unopened = await Promise.all(
      ours
        .filter((source) => source.slug !== slug && !rows.some((row) => row.slug === source.slug))
        .map(async (source): Promise<WayFromMap> => {
          const plan = await source.plan({
            road: wayOutTo(town),
            townBuildings: () => service.buildingsIn(town),
          });
          return { name: plan.name, leads: false, start: source.slug, leadTo: id };
        }),
    );
    return [...opened.flat(), ...unopened];
  };

  app.get<{
    Params: { id: string };
    Querystring: { leadTo?: string };
  }>("/maps/:id", async (request, reply) => {
    const map = await load(request.params.id);
    if (!map) {
      return reply
        .code(404)
        .type("text/html")
        .send(
          managerPageMessage(config, "Maps", "That map no longer exists.", "maps", {
            href: "/manager/maps",
            label: "Maps",
          }),
        );
    }
    const rooms = (await service.rooms()).filter(({ path }) => !isBuiltRoomOf(map.slug, path));
    const { scriptMark, styleMark } = await pageFiles();
    const choices = await loadChoices();
    const asked = formValue(request.query.leadTo);
    const target = asked && asked !== map.id ? await load(asked) : undefined;
    const isTown = builtMapPath(map.slug) === town;
    const sources = await fromMaps(map);
    // Going back to it must not show the map as it was before the last saves.
    reply.header("Cache-Control", "no-store");
    return reply.type("text/html").send(
      renderMapBuilder(
        config,
        {
          id: map.id,
          version: map.version,
          plan: map.plan,
          inGame: map.builtVersion === map.version,
          toOpen: map.builtVersion === null ? null : await toOpen(map),
          sheets: "/manager/maps/sheets/{name}.png",
          gutter: 1,
          rooms: [
            ...rooms.map(({ path, name }) => ({ url: wayOutTo(path), name })),
            ...(await otherWorlds()).map(({ address, name }) => ({
              url: `${address}/`,
              name: `${name} (another world)`,
            })),
          ],
          shelves: shelvesOf(taxonomy, choices.props),
          names: Object.fromEntries(
            choices.props.flatMap(({ manifestKey, name }) =>
              name ? [[prefabOf(manifestKey), name]] : [],
            ),
          ),
          offMaterials: choices.offMaterials,
          shapes: choices.shapes,
          ...(isTown ? {} : { firstSteps: `map-steps-${map.id}` }),
          wasBuilt: map.builtVersion !== null,
          walk: `${config.playUrl.replace(/\/+$/u, "")}/~/${builtMapPath(map.slug)}`,
          fromMaps: sources,
          ...(target
            ? { leadTo: { url: wayOutTo(builtMapPath(target.slug)), name: target.name } }
            : {}),
          openers: await service.openers(),
          zones: inEveryRoom.zones,
          soundRecordings: parseSoundRecordings(soundscape?.recordings),
          soundBindings: soundBindings(soundscape),
          pieces: inEveryRoom.pieces,
          props: inEveryRoom.props,
          roomsInGame: map.builtPlan?.rooms.map(({ key }) => key) ?? [],
          doorsPage: "/manager/doors",
          npcs: `/manager/maps/${map.id}/npcs.json`,
          back: { url: "/manager/maps", name: "Maps" },
        },
        {
          script: `/manager/maps/page.js?v=${scriptMark}`,
          style: `/manager/maps/page.css?v=${styleMark}`,
        },
      ),
    );
  });

  app.post<{ Params: { id: string }; Body: { plan?: unknown; version?: unknown } | null }>(
    "/maps/:id/save",
    { bodyLimit: MAX_PLAN_BYTES },
    async (request, reply) => {
      const map = await load(request.params.id);
      if (!map) return reply.code(404).send({ error: "This map no longer exists." });
      const version = request.body?.version;
      const read = readMapPlan(request.body?.plan, withRooms);
      if ("error" in read) return reply.code(400).send({ error: read.error });
      const soundProblem = mapSoundProblem(read.plan, soundscape);
      if (soundProblem) return reply.code(400).send({ error: soundProblem });
      const saved =
        typeof version === "number" && Number.isInteger(version)
          ? await service.save(map.id, read.plan, version, staffActorId(request))
          : null;
      if (saved === null) {
        return reply.code(409).send({
          error:
            "This map was saved from somewhere else after you opened it here. Press Save a file to keep yours, then open the page again.",
        });
      }
      return reply.send({ version: saved });
    },
  );

  app.post<{ Params: { id: string }; Body: { version?: unknown } | null }>(
    "/maps/:id/publish",
    async (request, reply) => {
      const map = await load(request.params.id);
      if (!map) return reply.code(404).send({ error: "This map no longer exists." });
      if (request.body?.version !== map.version) {
        return reply.code(409).send({
          error: "Someone else saved this map after you did. Open the page again to see theirs.",
        });
      }
      const soundProblem = mapSoundProblem(map.plan, soundscape);
      if (soundProblem) return reply.code(400).send({ error: soundProblem });
      const path = builtMapPath(map.slug);
      if (await service.isRetired(path)) {
        return reply.code(409).send({
          error: "Its room is retired. Bring the room back on the Rooms page first.",
        });
      }
      const problem = await service.doorProblem(map);
      if (problem) return reply.code(409).send({ error: problem });
      if (building.has(map.id)) {
        return reply.code(409).send({ error: "It is already on its way into the game." });
      }
      building.add(map.id);
      try {
        await withReleaseStaffMutation(config.releaseFreeze, async () => {
          const built = await build({
            ...buildTarget,
            slug: map.slug,
            plan: map.plan,
            placedProps,
            game: inEveryRoom,
          });
          await service.recordBuilt(map, built, staffActorId(request));
        });
      } catch (error) {
        if (error instanceof BuildMapError) {
          request.log.warn({ err: error, map: map.slug }, "map not built");
          return reply.code(502).send({ error: error.message });
        }
        const blocked = releaseFreezeWriteError(error);
        return reply.code(blocked.statusCode).send({ error: blocked.message });
      } finally {
        building.delete(map.id);
      }
      return reply.send({
        message: (await service.access(map.slug)).open
          ? "The new version is in the game. Anyone standing in it sees it when they come back in."
          : "It is in the game, for staff only. Walk it, then open it to players.",
        toOpen: await toOpen(map),
      });
    },
  );

  app.post<{ Params: { id: string } }>("/maps/:id/back", async (request, reply) => {
    const map = await load(request.params.id);
    if (!map || !(await service.goBack(map.id, staffActorId(request)))) {
      return sendList(reply.code(404), { error: "That map is not in the game." });
    }
    return reply.redirect("/manager/maps?done=back");
  });

  app.post<{ Params: { id: string } }>("/maps/:id/previous", async (request, reply) => {
    const map = await load(request.params.id);
    if (!map || !(await service.bringBackPrevious(map.id, staffActorId(request)))) {
      return sendList(reply.code(409), {
        error: "There is no version before, or the map has changes that are not in the game yet.",
      });
    }
    return reply.redirect("/manager/maps?done=previous");
  });

  /** Opens or shuts a map. Answers with what is in the way, if anything is. */
  const setAccess = async (
    request: FastifyRequest<{ Params: { id: string } }>,
    to: "open" | "shut",
  ): Promise<{ code: number; error: string } | undefined> => {
    const map = await load(request.params.id);
    if (!map) return { code: 404, error: "That map no longer exists." };
    try {
      await withReleaseStaffMutation(config.releaseFreeze, () =>
        service[to](map.slug, staffActorId(request)),
      );
      return undefined;
    } catch (error) {
      if (error instanceof MapAccessError) return { code: 409, error: error.message };
      const blocked = releaseFreezeWriteError(error);
      return { code: blocked.statusCode, error: blocked.message };
    }
  };

  // The list's buttons post a form; the map page asks for JSON.
  app.post<{ Params: { id: string } }>("/maps/:id/open", async (request, reply) => {
    const problem = await setAccess(request, "open");
    if (request.headers["content-type"]?.startsWith("application/json")) {
      return problem
        ? reply.code(problem.code).send({ error: problem.error })
        : reply.send({ message: NOTICES["opened"] });
    }
    return problem
      ? sendList(reply.code(problem.code), { error: problem.error })
      : reply.redirect("/manager/maps?done=opened");
  });

  app.post<{ Params: { id: string } }>("/maps/:id/shut", async (request, reply) => {
    const problem = await setAccess(request, "shut");
    return problem
      ? sendList(reply.code(problem.code), { error: problem.error })
      : reply.redirect("/manager/maps?done=shut");
  });

  app.post<{ Params: { id: string } }>("/maps/:id/delete", async (request, reply) => {
    const map = await load(request.params.id);
    if (!map || !(await service.remove(map.id))) {
      return sendList(reply.code(409), {
        error: "Only a map that was never put in the game can be thrown away.",
      });
    }
    return reply.redirect("/manager/maps?done=deleted");
  });
}
