import { parseManagerForm } from "../manager.ts";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiConfig } from "../../config.ts";
import type { PropPresentationCategory } from "../../asset-registry/prop-taxonomy.ts";
import type { PropAssetAdminService, PropAssetDetail, PropAssetListResult } from "./prop-assets.ts";
import { registerPropAssetAdminRoutes } from "./prop-assets-routes.ts";

const config = {
  brandName: "Manytowns",
  appExternalUrl: "http://app.manytowns.localhost",
  playUrl: "http://play.manytowns.localhost",
} as ApiConfig;

const asset: PropAssetDetail = {
  id: "asset-1",
  manifestKey: "mt:reviewed-camp:BRAZIER_BOWL_UNLIT",
  sourceName: "BRAZIER_BOWL_UNLIT",
  displayName: "Brazier Bowl Unlit",
  presentationCategory: "mt-camp-fixture",
  tags: ["fire"],
  availabilityState: "live",
  moderationState: "live",
  tier: "public",
  source: "compiler",
  healthStatus: "healthy",
  healthReasons: [],
  imagePath: "props/reviewed-camp/BRAZIER_BOWL_UNLIT.png",
  imageUrl:
    "https://maps.example.test/maps/collections/props/props/reviewed-camp/BRAZIER_BOWL_UNLIT.png",
  className: "prop",
  widthTiles: 2,
  heightTiles: 2,
  currentSourceSpineSha256: "a".repeat(64),
  reviewedSourceSpineSha256: "a".repeat(64),
  version: "row-v1",
  updatedAt: "2026-07-18T12:00:00.000Z",
  aliases: [],
  packName: "props-reviewed-camp",
  footprintRows: 1,
  footprint: null,
  collisionGrid: null,
  sourceTags: ["campfire"],
  licenseShareAlike: true,
  electedLicense: "CC-BY-SA-3.0",
  licenseAddl: [],
  publishedAt: "2026-07-18T11:00:00.000Z",
  auditHistory: [],
};

const listResult: PropAssetListResult = {
  items: [asset],
  categories: ["mt-camp-fixture"],
  total: 1,
  page: 1,
  pageSize: 60,
  drift: {
    missingRegistry: [],
    orphaned: [],
    sourceSpine: [],
    servedCatalog: {
      state: "current",
      expectedItemCount: 1,
      itemCount: 1,
      differenceCount: 0,
      drift: [],
    },
  },
};

const categories: PropPresentationCategory[] = [
  {
    id: "mt-camp-fixture",
    label: "Camp & Fire",
    order: 10,
    description: "Camp fixtures and controlled flame sources.",
  },
  {
    id: "mt-light-sources",
    label: "Lighting",
    order: 20,
    description: "Portable and installed light sources.",
  },
];

function service(overrides: Partial<PropAssetAdminService> = {}): PropAssetAdminService {
  return {
    listProps: async () => listResult,
    getPropDetail: async () => asset,
    updatePropMetadata: async () => ({ ok: true }),
    addPropLicense: async () => ({ ok: true }),
    transitionProp: async () => ({ ok: true }),
    reviewPropSpine: async () => ({ ok: true }),
    publishNewProps: async () => ({ ok: true, published: 0 }),
    ...overrides,
  };
}

const apps: FastifyInstance[] = [];

function expectPropManagerChrome(body: string): void {
  expect(body).toContain('<body class="page-admin">');
  expect(body).toContain('href="/manager/" aria-current="page">Manage</a>');
  expect(body).toContain('href="/manager/rooms">Rooms</a>');
  expect(body).toContain('href="/manager/assets/avatars">Avatars</a>');
  expect(body).toContain('href="/manager/assets/props" aria-current="page">Props</a>');
  expect(body).toContain('href="/manager/reports">Reports</a>');
}

async function managerApp(
  propService: PropAssetAdminService,
  categoryDefinitions: readonly PropPresentationCategory[] = categories,
): Promise<FastifyInstance> {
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
  registerPropAssetAdminRoutes(app, config, propService, categoryDefinitions);
  await app.ready();
  apps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe("world-prop manager routes", () => {
  it("forwards collection filters and stable selection without inventing a world override", async () => {
    const listProps = vi.fn(async () => listResult);
    const app = await managerApp(service({ listProps }));
    const response = await app.inject({
      method: "GET",
      url: "/assets/props?origin=theme&collection=theme%3Aoffices&pack=theme%3Aoffices%3Aprops-cups&inclusion=available&view=groups&selected=asset-1&worldId=other-world",
    });
    expect(response.statusCode).toBe(200);
    expect(listProps).toHaveBeenCalledWith(
      expect.objectContaining({
        origin: "theme",
        collection: "theme:offices",
        pack: "theme:offices:props-cups",
        inclusion: "available",
        view: "groups",
        selectedId: "asset-1",
      }),
    );
    expect(listProps).toHaveBeenCalledWith(
      expect.not.objectContaining({ worldId: expect.anything() }),
    );
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("shows a useful no-store error without exposing service details", async () => {
    const app = await managerApp(
      service({
        listProps: async () => {
          throw new Error("/private/source-library/unavailable");
        },
      }),
    );
    const response = await app.inject({ method: "GET", url: "/assets/props?q=chair&view=groups" });
    expect(response.statusCode).toBe(503);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain("Props unavailable");
    expect(response.body).toContain("Reload this page");
    expect(response.body).not.toContain("/private/");
    expectPropManagerChrome(response.body);
  });

  it("loads a no-store filtered inventory", async () => {
    const listProps = vi.fn(async () => listResult);
    const app = await managerApp(service({ listProps }));
    const response = await app.inject({
      method: "GET",
      url: "/assets/props?q=fire&category=mt-camp-fixture&tier=gm&status=live&health=healthy&source=compiler&page=2",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(listProps).toHaveBeenCalledWith({
      q: "fire",
      presentationCategory: "mt-camp-fixture",
      status: "live",
      tier: "gm",
      health: "healthy",
      source: "compiler",
      page: 2,
      pageSize: 60,
    });
    expectPropManagerChrome(response.body);

    const detail = await app.inject({ method: "GET", url: "/assets/props/asset-1" });
    expect(detail.statusCode).toBe(200);
    expect(detail.body).toContain("<h1>Manage Brazier Bowl Unlit</h1>");
    expectPropManagerChrome(detail.body);
  });

  it("loads detail categories without invoking the reconciled list path", async () => {
    const listProps = vi.fn(async () => listResult);
    const app = await managerApp(service({ listProps }));
    const response = await app.inject({ method: "GET", url: "/assets/props/asset-1" });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('<option value="mt-light-sources">Lighting</option>');
    expect(listProps).not.toHaveBeenCalled();
  });

  it("passes only normalized picker metadata, actor, and version", async () => {
    const updatePropMetadata = vi.fn(async () => ({ ok: true }) as const);
    const app = await managerApp(service({ updatePropMetadata }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/props/asset-1/metadata",
      payload: {
        expectedVersion: "row-v1",
        displayName: "  Camp brazier  ",
        presentationCategory: "mt-light-sources",
        tags: "camp, Fire, camp",
        tier: "staff",
        collisionGrid: "smuggled",
      },
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("/manager/assets/props/asset-1?saved=1");
    expect(updatePropMetadata).toHaveBeenCalledWith({
      id: "asset-1",
      actorPlayerId: "staff-player",
      expectedVersion: "row-v1",
      displayName: "Camp brazier",
      presentationCategory: "mt-light-sources",
      tags: ["camp", "Fire"],
      tier: "staff",
    });
  });

  it("preserves submitted picker metadata and returns a fresh version after a conflict", async () => {
    const freshAsset = { ...asset, displayName: "Concurrent prop name", version: "row-v2" };
    const getPropDetail = vi.fn(async () => freshAsset);
    const updatePropMetadata = vi.fn(async () => ({
      ok: false as const,
      statusCode: 409 as const,
      title: "Asset changed",
      message: "Review the latest prop state.",
    }));
    const app = await managerApp(service({ getPropDetail, updatePropMetadata }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/props/asset-1/metadata",
      payload: {
        expectedVersion: "row-v1",
        displayName: "Staff <typed> prop",
        presentationCategory: "mt-light-sources",
        tags: "camp & fire, custom",
        tier: "staff",
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.body).toContain("Asset changed");
    expect(response.body).toContain('value="Staff &lt;typed&gt; prop"');
    expect(response.body).not.toContain('name="newPresentationCategory"');
    expect(response.body).toContain("camp &amp; fire, custom");
    expect(response.body).toContain('name="expectedVersion" value="row-v2"');
    expect(response.body).not.toContain('name="expectedVersion" value="row-v1"');
    expect(getPropDetail).toHaveBeenCalledOnce();
    expect(updatePropMetadata).toHaveBeenCalledWith(
      expect.objectContaining({ presentationCategory: "mt-light-sources" }),
    );
  });

  it("rejects category ids outside the generated taxonomy", async () => {
    const updatePropMetadata = vi.fn(async () => ({ ok: true }) as const);
    const app = await managerApp(service({ updatePropMetadata }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/props/asset-1/metadata",
      payload: {
        expectedVersion: "row-v1",
        displayName: "Camp brazier",
        presentationCategory: "mt-unregistered",
        tags: "camp, fire",
        tier: "public",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("Choose a category from the registered prop taxonomy.");
    expect(updatePropMetadata).not.toHaveBeenCalled();
  });

  it("requires an explicit reason before reviewing a changed compiler spine", async () => {
    const reviewPropSpine = vi.fn(async () => ({ ok: true }) as const);
    const app = await managerApp(service({ reviewPropSpine }));
    const missing = await app.inject({
      method: "POST",
      url: "/assets/props/asset-1/review-spine",
      payload: { expectedVersion: "row-v1", reason: "" },
    });
    expect(missing.statusCode).toBe(400);
    expect(reviewPropSpine).not.toHaveBeenCalled();

    const reviewed = await app.inject({
      method: "POST",
      url: "/assets/props/asset-1/review-spine",
      payload: { expectedVersion: "row-v1", reason: "Compared footprint and collision" },
    });
    expect(reviewed.statusCode).toBe(302);
    expect(reviewPropSpine).toHaveBeenCalledWith({
      id: "asset-1",
      actorPlayerId: "staff-player",
      expectedVersion: "row-v1",
      reason: "Compared footprint and collision",
    });
  });

  it("preserves service authorization and concurrency failures", async () => {
    const getPropDetail = vi.fn(async () => ({ ...asset, version: "row-v2" }));
    const transitionProp = vi.fn(async () => ({
      ok: false as const,
      statusCode: 409 as const,
      title: "Prop changed",
      message: "Reload the current observation.",
    }));
    const app = await managerApp(service({ getPropDetail, transitionProp }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/props/asset-1/disable",
      payload: { expectedVersion: "row-v1" },
    });

    expect(response.statusCode).toBe(409);
    expect(response.body).toContain("Prop changed");
    expect(response.body).toContain('name="expectedVersion" value="row-v2"');
    expect(response.body).not.toContain('name="expectedVersion" value="row-v1"');
    expectPropManagerChrome(response.body);
    expect(transitionProp).toHaveBeenCalledWith({
      id: "asset-1",
      actorPlayerId: "staff-player",
      expectedVersion: "row-v1",
      action: "disable",
    });
  });

  it("returns a quick toggle to the normalized filtered list", async () => {
    const transitionProp = vi.fn(async () => ({ ok: true }) as const);
    const app = await managerApp(service({ transitionProp }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/props/asset-1/disable?returnTo=list&q=camp%20fire&category=mt-camp-fixture&status=live&tier=staff&health=healthy&page=4",
      payload: { expectedVersion: "row-v1" },
    });

    expect(response.statusCode).toBe(302);
    const location = new URL(response.headers.location!, "http://manager.test");
    expect(location.pathname).toBe("/manager/assets/props");
    expect(Object.fromEntries(location.searchParams)).toEqual({
      q: "camp fire",
      category: "mt-camp-fixture",
      status: "live",
      tier: "staff",
      health: "healthy",
      page: "4",
    });
    expect(transitionProp).toHaveBeenCalledWith({
      id: "asset-1",
      actorPlayerId: "staff-player",
      expectedVersion: "row-v1",
      action: "disable",
    });
  });

  it("keeps a failed quick toggle on the filtered list with a fresh version", async () => {
    const freshAsset = { ...asset, version: "row-v2" };
    const listProps = vi.fn(async () => ({ ...listResult, items: [freshAsset] }));
    const getPropDetail = vi.fn(async () => freshAsset);
    const transitionProp = vi.fn(async () => ({
      ok: false as const,
      statusCode: 409 as const,
      title: "Prop changed",
      message: "Retry from the refreshed row.",
    }));
    const app = await managerApp(service({ listProps, getPropDetail, transitionProp }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/props/asset-1/disable?returnTo=list&q=camp%20fire&category=mt-camp-fixture&status=live&tier=staff&health=healthy&page=4",
      payload: { expectedVersion: "row-v1" },
    });

    expect(response.statusCode).toBe(303);
    const location = new URL(response.headers.location!, "http://manager.test");
    expect(location.pathname).toBe("/manager/assets/props");
    expect(Object.fromEntries(location.searchParams)).toEqual({
      q: "camp fire",
      category: "mt-camp-fixture",
      status: "live",
      tier: "staff",
      health: "healthy",
      page: "4",
      changeError: "conflict",
    });
    expect(listProps).not.toHaveBeenCalled();

    const refreshed = await app.inject({
      method: "GET",
      url: `${location.pathname.replace(/^\/manager/u, "")}${location.search}`,
    });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.body).toContain(
      "<b>Someone else had just changed that prop.</b> Nothing was changed. The list below is current; check it and try again.",
    );
    expect(refreshed.body).toContain('name="expectedVersion" value="row-v2"');
    expect(listProps).toHaveBeenCalledWith({
      q: "camp fire",
      presentationCategory: "mt-camp-fixture",
      status: "live",
      tier: "staff",
      health: "healthy",
      page: 4,
      pageSize: 60,
    });
    expect(getPropDetail).not.toHaveBeenCalled();
  });

  it("threads a sanitized back context through detail views and post-save redirects", async () => {
    const updatePropMetadata = vi.fn(async () => ({ ok: true }) as const);
    const app = await managerApp(service({ updatePropMetadata }));

    const detailPage = await app.inject({
      method: "GET",
      url: "/assets/props/asset-1?back=status%3Ddraft%26page%3D2",
    });
    expect(detailPage.statusCode).toBe(200);
    expect(detailPage.body).toContain(
      'href="/manager/assets/props?status=draft&amp;page=2">&larr; Props</a>',
    );

    const saved = await app.inject({
      method: "POST",
      url: "/assets/props/asset-1/metadata?back=status%3Ddraft%26page%3D2",
      payload: {
        expectedVersion: "row-v1",
        displayName: "Camp brazier",
        presentationCategory: "mt-camp-fixture",
        tags: "camp",
        tier: "public",
      },
    });
    expect(saved.statusCode).toBe(302);
    expect(saved.headers.location).toBe(
      "/manager/assets/props/asset-1?saved=1&back=status%3Ddraft%26page%3D2",
    );

    const transitioned = await app.inject({
      method: "POST",
      url: "/assets/props/asset-1/disable?back=status%3Ddraft%26page%3D2",
      payload: { expectedVersion: "row-v1" },
    });
    expect(transitioned.statusCode).toBe(302);
    expect(transitioned.headers.location).toBe(
      "/manager/assets/props/asset-1?transition=disable&back=status%3Ddraft%26page%3D2",
    );
  });

  it("whitelists the back context so it cannot smuggle foreign params or URLs", async () => {
    const app = await managerApp(service());

    const smuggled = await app.inject({
      method: "POST",
      url: `/assets/props/asset-1/metadata?back=${encodeURIComponent("status=draft&evil=1&redirect=https://evil.example&page=2")}`,
      payload: {
        expectedVersion: "row-v1",
        displayName: "Camp brazier",
        presentationCategory: "mt-camp-fixture",
        tags: "camp",
        tier: "public",
      },
    });
    expect(smuggled.headers.location).toBe(
      "/manager/assets/props/asset-1?saved=1&back=status%3Ddraft%26page%3D2",
    );

    const hostile = await app.inject({
      method: "POST",
      url: `/assets/props/asset-1/metadata?back=${encodeURIComponent("https://evil.example/phish")}`,
      payload: {
        expectedVersion: "row-v1",
        displayName: "Camp brazier",
        presentationCategory: "mt-camp-fixture",
        tags: "camp",
        tier: "public",
      },
    });
    expect(hostile.headers.location).toBe("/manager/assets/props/asset-1?saved=1");
  });

  it("answers the row-swap Accept header with a single refreshed <tr> fragment", async () => {
    const fresh = { ...asset, availabilityState: "disabled" as const, version: "row-v2" };
    const getPropDetail = vi.fn(async () => fresh);
    const transitionProp = vi.fn(async () => ({ ok: true }) as const);
    const app = await managerApp(service({ getPropDetail, transitionProp }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/props/asset-1/disable?returnTo=list&q=camp%20fire&status=live&page=4",
      headers: { accept: "text/vnd.mt.row-fragment+html" },
      payload: { expectedVersion: "row-v1" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/vnd.mt.row-fragment+html");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body.trim().startsWith("<tr")).toBe(true);
    expect(response.body.trim().endsWith("</tr>")).toBe(true);
    expect(response.body).not.toContain("<html");
    // The fragment reflects post-mutation state and keeps the list context threaded.
    expect(response.body).toContain('name="expectedVersion" value="row-v2"');
    expect(response.body).toContain("/manager/assets/props/asset-1/enable?q=camp+fire");
    expect(response.body).toContain("back=q%3Dcamp%2Bfire%26status%3Dlive%26page%3D4");
    expect(getPropDetail).toHaveBeenCalledOnce();
    expect(transitionProp).toHaveBeenCalledWith({
      id: "asset-1",
      actorPlayerId: "staff-player",
      expectedVersion: "row-v1",
      action: "disable",
    });
  });

  it("keeps the non-fragment PRG redirect byte-identical without the Accept header", async () => {
    const getPropDetail = vi.fn(async () => asset);
    const app = await managerApp(service({ getPropDetail }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/props/asset-1/disable?returnTo=list&q=camp%20fire&status=live&page=4",
      payload: { expectedVersion: "row-v1" },
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("/manager/assets/props?q=camp+fire&status=live&page=4");
    expect(getPropDetail).not.toHaveBeenCalled();
  });

  it("answers fragment-requesting failures with a non-fragment redirect so the client reloads", async () => {
    const transitionProp = vi.fn(async () => ({
      ok: false as const,
      statusCode: 409 as const,
      title: "Prop changed",
      message: "Retry from the refreshed row.",
    }));
    const app = await managerApp(service({ transitionProp }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/props/asset-1/disable?returnTo=list&status=live",
      headers: { accept: "text/vnd.mt.row-fragment+html" },
      payload: { expectedVersion: "row-v1" },
    });

    expect(response.statusCode).toBe(303);
    expect(response.headers["content-type"] ?? "").not.toContain("row-fragment");
    const location = new URL(response.headers.location!, "http://manager.test");
    expect(location.searchParams.get("changeError")).toBe("conflict");
  });

  it("refuses a bulk submission by naming what was missing, without touching the service", async () => {
    const getPropDetail = vi.fn(async () => asset);
    const transitionProp = vi.fn(async () => ({ ok: true }) as const);
    const updatePropMetadata = vi.fn(async () => ({ ok: true }) as const);
    const app = await managerApp(service({ getPropDetail, transitionProp, updatePropMetadata }));
    const refusal = async (url: string, payload: Record<string, unknown>) => {
      const response = await app.inject({ method: "POST", url, payload });
      expect(response.statusCode).toBe(303);
      return new URL(response.headers.location!, "http://x");
    };

    const badAction = await refusal("/assets/props/bulk?status=live", {
      ids: ["asset-1"],
      action: "delete-everything",
    });
    // The list context survives, and the reason rides as a code, never as free text.
    expect(Object.fromEntries(badAction.searchParams)).toEqual({
      status: "live",
      bulkError: "no-action",
    });

    const overCap = await refusal("/assets/props/bulk", {
      ids: Array.from({ length: 201 }, (_, index) => `asset-${index}`),
      action: "publish",
    });
    expect(overCap.searchParams.get("bulkError")).toBe("too-many");

    const noneTicked = await refusal("/assets/props/bulk", { action: "publish" });
    expect(noneTicked.searchParams.get("bulkError")).toBe("none-selected");

    const unregistered = await refusal("/assets/props/bulk", {
      ids: ["asset-1"],
      action: "set-category",
      category: "mt-unregistered",
    });
    expect(unregistered.searchParams.get("bulkError")).toBe("no-category");

    expect(getPropDetail).not.toHaveBeenCalled();
    expect(transitionProp).not.toHaveBeenCalled();
    expect(updatePropMetadata).not.toHaveBeenCalled();

    // The list then says, in a sentence, what to do about it.
    const page = await app.inject({
      method: "GET",
      url: `/assets/props${noneTicked.search}`,
    });
    expect(page.body).toContain(
      '<p class="err-note" role="alert"><b>Nothing was changed.</b> Tick at least one prop first.</p>',
    );
    // An unknown code shows nothing: the query string cannot put words on the page.
    const forged = await app.inject({ method: "GET", url: "/assets/props?bulkError=%3Cb%3Ehi" });
    expect(forged.body).not.toContain("Nothing was changed.");
    // The same holds for the result notice: only our own reasons are shown again.
    const forgedResult = await app.inject({
      method: "GET",
      url:
        "/assets/props?bulkAction=publish&bulkUpdated=2&bulkSkipped=3" +
        `&bulkReason=${encodeURIComponent("2 already published; 1 call this number now; 0 retired")}`,
    });
    expect(forgedResult.body).toContain(
      '<p class="ok-note" role="status"><b>2</b> props published. 3 skipped: 2 already published.</p>',
    );
    expect(forgedResult.body).not.toContain("call this number");
  });

  it("applies bulk transitions to current state and reports mixed outcomes in the PRG notice", async () => {
    const draftAsset = {
      ...asset,
      id: "asset-d",
      availabilityState: "draft" as const,
      moderationState: "draft" as const,
      version: "row-v5",
    };
    const liveAsset = { ...asset, id: "asset-l" };
    const getPropDetail = vi.fn(async (id: string) =>
      id === "asset-d" ? draftAsset : id === "asset-l" ? liveAsset : null,
    );
    const transitionProp = vi.fn(async () => ({ ok: true }) as const);
    const app = await managerApp(service({ getPropDetail, transitionProp }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/props/bulk?status=draft&page=2",
      payload: { ids: ["asset-d", "asset-l", "asset-x"], action: "publish" },
    });

    expect(response.statusCode).toBe(303);
    const location = new URL(response.headers.location!, "http://manager.test");
    expect(location.pathname).toBe("/manager/assets/props");
    expect(Object.fromEntries(location.searchParams)).toEqual({
      status: "draft",
      page: "2",
      bulkAction: "publish",
      bulkUpdated: "1",
      bulkSkipped: "2",
      // Every reason with its count, not only the commonest one.
      bulkReason: "1 already published; 1 no longer in the catalog",
    });
    // The stale-form version check is skipped: the CURRENT version is read and used.
    expect(transitionProp).toHaveBeenCalledExactlyOnceWith({
      id: "asset-d",
      actorPlayerId: "staff-player",
      expectedVersion: "row-v5",
      action: "publish",
    });

    const refreshed = await app.inject({
      method: "GET",
      url: `${location.pathname.replace(/^\/manager/u, "")}${location.search}`,
    });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.body).toContain(
      '<p class="ok-note" role="status"><b>1</b> prop published. 2 skipped: 1 already published; 1 no longer in the catalog.</p>',
    );
  });

  it("publishes everything new at once, and says how many", async () => {
    const publishNewProps = vi.fn(async () => ({ ok: true as const, published: 12 }));
    const app = await managerApp(service({ publishNewProps }));
    const answer = await app.inject({ method: "POST", url: "/assets/props/publish-new" });
    expect(answer.statusCode).toBe(303);
    expect(publishNewProps).toHaveBeenCalledWith({ actorPlayerId: "staff-player" });
    const url = answer.headers.location!.replace(/^\/manager/u, "");
    expect((await app.inject({ method: "GET", url })).body).toContain("<b>12</b> props published.");
  });

  it("applies a browser-urlencoded bulk POST to EVERY checked id (repeated-key regression)", async () => {
    // Regression: the scope parser used Object.fromEntries, which collapsed the
    // repeated `ids` checkboxes to the last one — bulk actions silently applied
    // to a single row. This posts the exact wire format a browser form sends.
    const seen: string[] = [];
    const getPropDetail = vi.fn(async (id: string) => ({ ...asset, id }));
    const transitionProp = vi.fn(async ({ id }: { id: string }) => {
      seen.push(id);
      return { ok: true } as const;
    });
    const app = await managerApp(service({ getPropDetail, transitionProp }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/props/bulk",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "ids=asset-1&ids=asset-2&ids=asset-3&action=disable",
    });

    expect(response.statusCode).toBe(303);
    expect(seen.sort()).toEqual(["asset-1", "asset-2", "asset-3"]);
    const location = new URL(response.headers.location!, "http://manager.test");
    expect(location.searchParams.get("bulkUpdated")).toBe("3");
    expect(location.searchParams.get("bulkSkipped")).toBe("0");
  });

  it("refuses a bulk source review without a note and leaves the service alone", async () => {
    const getPropDetail = vi.fn(async () => asset);
    const reviewPropSpine = vi.fn(async () => ({ ok: true }) as const);
    const app = await managerApp(service({ getPropDetail, reviewPropSpine }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/props/bulk?health=pending",
      payload: { ids: ["asset-1"], action: "review-spine", reason: "  " },
    });

    expect(response.statusCode).toBe(303);
    expect(new URL(response.headers.location!, "http://x").searchParams.get("bulkError")).toBe(
      "no-note",
    );
    expect(getPropDetail).not.toHaveBeenCalled();
    expect(reviewPropSpine).not.toHaveBeenCalled();
  });

  it("accepts changed sources in bulk through the audited single-asset review", async () => {
    const pending = {
      ...asset,
      id: "asset-p",
      healthStatus: "pending" as const,
      healthReasons: ["immutable source spine changed; explicit staff review is required"],
      currentSourceSpineSha256: "b".repeat(64),
      version: "row-v7",
    };
    const raced = { ...pending, id: "asset-r", version: "row-v2" };
    const invalid = { ...asset, id: "asset-i", healthStatus: "invalid" as const };
    const details: Record<string, typeof asset> = {
      "asset-p": pending,
      "asset-r": raced,
      "asset-i": invalid,
      "asset-h": { ...asset, id: "asset-h" },
    };
    const getPropDetail = vi.fn(async (id: string) => details[id] ?? null);
    const reviewPropSpine = vi.fn(async ({ id }: { id: string }) =>
      id === "asset-r"
        ? ({ ok: false, statusCode: 409, title: "Changed", message: "Reload." } as const)
        : ({ ok: true } as const),
    );
    const app = await managerApp(service({ getPropDetail, reviewPropSpine }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/props/bulk?health=pending",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload:
        "action=review-spine&ids=asset-p&ids=asset-h&ids=asset-i&ids=asset-r&ids=asset-x" +
        "&reason=Restyled+to+the+LPC+guides",
    });

    expect(response.statusCode).toBe(303);
    const location = new URL(response.headers.location!, "http://manager.test");
    expect(Object.fromEntries(location.searchParams)).toEqual({
      health: "pending",
      bulkAction: "review-spine",
      bulkUpdated: "1",
      bulkSkipped: "4",
      bulkReason:
        "1 art failed a check; 1 changed by someone else just now; 1 no longer in the catalog; 1 nothing to approve",
    });
    // Healthy, invalid and missing props never reach the review call.
    expect(reviewPropSpine.mock.calls.map(([input]) => input)).toEqual([
      {
        id: "asset-p",
        actorPlayerId: "staff-player",
        expectedVersion: "row-v7",
        reason: "Restyled to the LPC guides",
      },
      {
        id: "asset-r",
        actorPlayerId: "staff-player",
        expectedVersion: "row-v2",
        reason: "Restyled to the LPC guides",
      },
    ]);
  });

  it("routes bulk metadata changes through the audited single-asset service call", async () => {
    const tagged = { ...asset, id: "asset-t", tags: ["fire", "scrap"] };
    const getPropDetail = vi.fn(async (id: string) => (id === "asset-t" ? tagged : asset));
    const updatePropMetadata = vi.fn(async () => ({ ok: true }) as const);
    const app = await managerApp(service({ getPropDetail, updatePropMetadata }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/props/bulk",
      payload: { ids: ["asset-1", "asset-t"], action: "add-search-tag", tag: "scrap" },
    });

    expect(response.statusCode).toBe(303);
    const location = new URL(response.headers.location!, "http://manager.test");
    expect(Object.fromEntries(location.searchParams)).toEqual({
      bulkAction: "add-search-tag",
      bulkUpdated: "1",
      bulkSkipped: "1",
      bulkReason: "1 already has that tag",
    });
    expect(updatePropMetadata).toHaveBeenCalledExactlyOnceWith({
      id: "asset-1",
      actorPlayerId: "staff-player",
      expectedVersion: "row-v1",
      displayName: "Brazier Bowl Unlit",
      presentationCategory: "mt-camp-fixture",
      tags: ["fire", "scrap"],
      tier: "public",
    });
  });

  it("says why a prop under an old category cannot be tagged, and still lets it be moved", async () => {
    const legacy = { ...asset, id: "asset-old", presentationCategory: "mt-legacy" };
    const getPropDetail = vi.fn(async () => legacy);
    const updatePropMetadata = vi.fn(async () => ({ ok: true }) as const);
    const app = await managerApp(service({ getPropDetail, updatePropMetadata }));

    const tagged = await app.inject({
      method: "POST",
      url: "/assets/props/bulk",
      payload: { ids: ["asset-old"], action: "set-audience-tier", tier: "gm" },
    });
    // The save would be refused (it restates the old category), so it is not tried,
    // and the reason says what to do instead of "update failed".
    expect(new URL(tagged.headers.location!, "http://x").searchParams.get("bulkReason")).toBe(
      "1 needs moving to a listed category first",
    );
    expect(updatePropMetadata).not.toHaveBeenCalled();

    const moved = await app.inject({
      method: "POST",
      url: "/assets/props/bulk",
      payload: { ids: ["asset-old"], action: "set-category", category: "mt-camp-fixture" },
    });
    expect(new URL(moved.headers.location!, "http://x").searchParams.get("bulkUpdated")).toBe("1");
    expect(updatePropMetadata).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: "asset-old", presentationCategory: "mt-camp-fixture" }),
    );
  });

  it("reports each reason a bulk action skipped a prop, in plain words", async () => {
    const details: Record<string, typeof asset> = {
      "asset-live": { ...asset, id: "asset-live" },
      "asset-off": { ...asset, id: "asset-off", availabilityState: "disabled" },
      "asset-gone": { ...asset, id: "asset-gone", availabilityState: "retired" },
      "asset-new": {
        ...asset,
        id: "asset-new",
        availabilityState: "draft",
        moderationState: "draft",
      },
      "asset-changed": {
        ...asset,
        id: "asset-changed",
        availabilityState: "disabled",
        healthStatus: "pending",
      },
    };
    const getPropDetail = vi.fn(async (id: string) => details[id] ?? null);
    const transitionProp = vi.fn(async () => ({ ok: true }) as const);
    const app = await managerApp(service({ getPropDetail, transitionProp }));
    const run = async (action: string) => {
      const response = await app.inject({
        method: "POST",
        url: "/assets/props/bulk",
        payload: { ids: Object.keys(details), action },
      });
      const location = new URL(response.headers.location!, "http://x");
      return [location.searchParams.get("bulkUpdated"), location.searchParams.get("bulkReason")];
    };

    expect(await run("enable")).toEqual([
      "1",
      "1 already live; 1 changed picture needs approval first; 1 not published yet; 1 retired",
    ]);
    expect(await run("disable")).toEqual([
      "1",
      "2 already disabled; 1 not published yet; 1 retired",
    ]);
    expect(await run("publish")).toEqual([
      "1",
      "2 already published; 1 changed picture needs approval first; 1 retired",
    ]);
  });
});
