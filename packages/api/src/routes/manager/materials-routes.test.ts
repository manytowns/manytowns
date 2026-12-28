import { parseManagerForm } from "../manager.ts";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiConfig } from "../../config.ts";
import {
  buildingMaterialCatalog,
  type MaterialToggleRow,
  type MaterialsAdminService,
} from "./materials.ts";
import { registerMaterialsRoutes } from "./materials-routes.ts";
import type { ManagerWorld } from "./registry.ts";

const config = {
  brandName: "Manytowns",
  appExternalUrl: "http://app.manytowns.localhost",
  playUrl: "http://play.manytowns.localhost",
} as ApiConfig;

const worlds: ManagerWorld[] = [
  { id: "world-a", slug: "ashfall", name: "Ashfall" },
  { id: "world-b", slug: "oldtown", name: "Oldtown" },
];

function service(overrides: Partial<MaterialsAdminService> = {}): MaterialsAdminService {
  return {
    loadWorlds: async () => worlds,
    loadToggles: async () => [],
    setFamilies: async () => {},
    ...overrides,
  };
}

const apps: FastifyInstance[] = [];

async function managerApp(materialsService: MaterialsAdminService): Promise<FastifyInstance> {
  const app = Fastify();
  // Register the REAL manager-scope form parser so urlencoded tests exercise
  // the same repeated-key handling production requests hit.
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_req, body, done) => done(null, parseManagerForm(body as string)),
  );
  app.addHook("preHandler", async (request) => {
    (
      request as FastifyRequest & {
        staffPlayer: { id: string; authentikSub: string; isStaff: boolean; isGm: boolean };
      }
    ).staffPlayer = { id: "staff-player", authentikSub: "staff-sub", isStaff: true, isGm: true };
  });
  registerMaterialsRoutes(app, config, materialsService);
  await app.ready();
  apps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

/** Real browser wire format: repeated keys, urlencoded — never a pre-parsed object. */
function urlencoded(body: string) {
  return {
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: body,
  };
}

describe("building-materials manager routes", () => {
  it("renders the full code catalog with fail-open enabled defaults and manager chrome", async () => {
    const loadToggles = vi.fn(async (): Promise<MaterialToggleRow[]> => []);
    const app = await managerApp(service({ loadToggles }));
    const response = await app.inject({ method: "GET", url: "/materials" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain('<body class="page-admin">');
    expect(response.body).toContain('href="/manager/materials" aria-current="page">Materials</a>');
    // No world query → the first registered world is selected.
    expect(loadToggles).toHaveBeenCalledWith("world-a");
    // Every catalog family renders, grouped by namespace kind.
    for (const family of buildingMaterialCatalog()) {
      expect(response.body).toContain(`<code>${family.id}</code>`);
    }
    expect(response.body).toContain("<h2>Roofs</h2>");
    expect(response.body).toContain("<h2>Walls</h2>");
    expect(response.body).toContain("<h2>Storefronts</h2>");
    const catalogSize = buildingMaterialCatalog().length;
    // Canary: 10 pyramid roofs + 6 mansards + 3 walls + 6 storefronts + 4 cabin
    // roofs + 8 cabin walls. Bump when the family tables change.
    expect(catalogSize).toBe(44);
    // Fail-open: no rows means every family is enabled.
    expect(response.body).toContain(
      `<b>${catalogSize}</b> of <b>${catalogSize}</b> families enabled`,
    );
    expect(response.body).not.toContain(">disabled</span>");
  });

  it("selects the queried world and renders its disabled overrides", async () => {
    const loadToggles = vi.fn(async (): Promise<MaterialToggleRow[]> => [
      { familyId: "wall:brick-red", enabled: false },
    ]);
    const app = await managerApp(service({ loadToggles }));
    const response = await app.inject({ method: "GET", url: "/materials?world=world-b" });

    expect(response.statusCode).toBe(200);
    expect(loadToggles).toHaveBeenCalledWith("world-b");
    expect(response.body).toContain("<b>43</b> of <b>44</b> families enabled");
    // The disabled row flips to a danger-free enable action with target=true.
    expect(response.body).toContain('aria-label="enable Red Brick"');
    expect(response.body).toContain('<option value="world-b" selected>');
  });

  it("applies a wire-format single toggle and PRG-redirects to the world view", async () => {
    const setFamilies = vi.fn(async () => {});
    const app = await managerApp(service({ setFamilies }));
    const response = await app.inject({
      method: "POST",
      url: "/materials/toggle?world=world-a",
      ...urlencoded("worldId=world-a&familyId=roof%3Aslate-mauve&enabled=false"),
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("/manager/materials?world=world-a&saved=1");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(setFamilies).toHaveBeenCalledExactlyOnceWith("world-a", ["roof:slate-mauve"], false);
  });

  it("answers the row-swap Accept header with a single post-mutation <tr> fragment", async () => {
    const toggles: MaterialToggleRow[] = [];
    const setFamilies = vi.fn(async (_world: string, ids: readonly string[], enabled: boolean) => {
      for (const familyId of ids) toggles.push({ familyId, enabled });
    });
    const app = await managerApp(service({ setFamilies, loadToggles: async () => toggles }));
    const response = await app.inject({
      method: "POST",
      url: "/materials/toggle?world=world-a",
      headers: {
        accept: "text/vnd.mt.row-fragment+html",
        "content-type": "application/x-www-form-urlencoded",
      },
      payload: "worldId=world-a&familyId=roof%3Aslate-mauve&enabled=false",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/vnd.mt.row-fragment+html");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body.trim().startsWith("<tr")).toBe(true);
    expect(response.body.trim().endsWith("</tr>")).toBe(true);
    expect(response.body).not.toContain("<html");
    // The fragment reflects post-mutation state: now disabled, offering enable.
    expect(response.body).toContain(">disabled</span>");
    expect(response.body).toContain('name="enabled" value="true"');
    expect(setFamilies).toHaveBeenCalledExactlyOnceWith("world-a", ["roof:slate-mauve"], false);
  });

  it("rejects family ids outside the code catalog with a 400 form error", async () => {
    const setFamilies = vi.fn(async () => {});
    const app = await managerApp(service({ setFamilies }));
    const response = await app.inject({
      method: "POST",
      url: "/materials/toggle",
      ...urlencoded("worldId=world-a&familyId=roof%3Anot-a-family&enabled=false"),
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("That family is not in the building-material catalog.");
    expect(setFamilies).not.toHaveBeenCalled();
  });

  it("rejects a toggle for an unregistered world without writing", async () => {
    const setFamilies = vi.fn(async () => {});
    const app = await managerApp(service({ setFamilies }));
    const response = await app.inject({
      method: "POST",
      url: "/materials/toggle",
      ...urlencoded("worldId=world-x&familyId=roof%3Aslate-mauve&enabled=false"),
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("That world no longer exists.");
    expect(setFamilies).not.toHaveBeenCalled();
  });

  it("applies a browser-urlencoded bulk POST to EVERY checked id (repeated-key regression)", async () => {
    // Regression class: an Object.fromEntries-style parser collapses repeated
    // `ids` checkboxes to the last one. This posts the exact wire format a
    // browser form sends and expects every id to reach the service.
    const setFamilies = vi.fn(async () => {});
    const app = await managerApp(service({ setFamilies }));
    const response = await app.inject({
      method: "POST",
      url: "/materials/bulk?world=world-a",
      ...urlencoded(
        "worldId=world-a&ids=roof%3Aslate-mauve&ids=wall%3Abrick-red&ids=storefront%3Astorefront-cream&enabled=false",
      ),
    });

    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe(
      "/manager/materials?world=world-a&bulkUpdated=3&bulkState=disabled",
    );
    expect(setFamilies).toHaveBeenCalledExactlyOnceWith(
      "world-a",
      ["roof:slate-mauve", "wall:brick-red", "storefront:storefront-cream"],
      false,
    );
  });

  it("keeps a single checked bulk id working when the parser hands back a scalar", async () => {
    const setFamilies = vi.fn(async () => {});
    const app = await managerApp(service({ setFamilies }));
    const response = await app.inject({
      method: "POST",
      url: "/materials/bulk",
      ...urlencoded("worldId=world-b&ids=roof%3Ashingle-rust&enabled=true"),
    });

    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe(
      "/manager/materials?world=world-b&bulkUpdated=1&bulkState=enabled",
    );
    expect(setFamilies).toHaveBeenCalledExactlyOnceWith("world-b", ["roof:shingle-rust"], true);
  });

  it("rejects bulk submissions containing unknown catalog ids without any write", async () => {
    const setFamilies = vi.fn(async () => {});
    const app = await managerApp(service({ setFamilies }));
    const response = await app.inject({
      method: "POST",
      url: "/materials/bulk",
      ...urlencoded("worldId=world-a&ids=roof%3Aslate-mauve&ids=roof%3Abogus&enabled=false"),
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("Not in the building-material catalog: roof:bogus.");
    expect(setFamilies).not.toHaveBeenCalled();
  });

  it("requires at least one selected family for a bulk change", async () => {
    const setFamilies = vi.fn(async () => {});
    const app = await managerApp(service({ setFamilies }));
    const response = await app.inject({
      method: "POST",
      url: "/materials/bulk",
      ...urlencoded("worldId=world-a&enabled=true"),
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("Select at least one family.");
    expect(setFamilies).not.toHaveBeenCalled();
  });
});
