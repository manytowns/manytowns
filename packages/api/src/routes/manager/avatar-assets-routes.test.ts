import { parseManagerForm } from "../manager.ts";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiConfig } from "../../config.ts";
import {
  type AvatarAssetAdminService,
  type AvatarAssetDetail,
  type AvatarAssetListResult,
} from "./avatar-assets.ts";
import { registerAvatarAssetAdminRoutes } from "./avatar-assets-routes.ts";

const config = {
  brandName: "Manytowns",
  appExternalUrl: "http://app.manytowns.localhost",
  playUrl: "http://play.manytowns.localhost",
  avatarDeriveUrl: "http://avatar.internal:8080/",
  avatarInternalToken: "avatar-internal-secret",
} as ApiConfig;

const asset: AvatarAssetDetail = {
  id: "asset-1",
  manifestKey: "torso_coat_dust",
  displayName: "Dust coat",
  presentationCategory: "outerwear",
  tags: ["winter"],
  availabilityState: "live",
  moderationState: "live",
  tier: "public",
  source: "compiler",
  typeName: "clothes",
  wearerCount: 7,
  healthStatus: "healthy",
  version: "row-v1",
  updatedAt: "2026-07-18T12:00:00.000Z",
  aliases: [],
  region: "torso",
  publishedAt: "2026-07-18T11:00:00.000Z",
  sourceTags: ["coat"],
  requiredTags: [],
  supportedBodyTypes: ["male", "female"],
  zPositions: [50],
  variants: ["brown"],
  licenseShareAlike: false,
  licenseAddl: [],
  auditHistory: [],
  canDeleteDraft: false,
};

const listResult: AvatarAssetListResult = {
  items: [asset],
  total: 1,
  page: 1,
  pageSize: 60,
  drift: { missingRegistry: [], orphaned: [], immutableSpine: [] },
};

const ROW_FRAGMENT_CONTENT_TYPE = "text/vnd.mt.row-fragment+html";

function service(overrides: Partial<AvatarAssetAdminService> = {}): AvatarAssetAdminService {
  return {
    listAvatars: async () => listResult,
    getAvatarsForBulk: async (ids) => ids.map((id) => ({ ...asset, id })),
    getAvatarDetail: async () => asset,
    updateAvatarMetadata: async () => ({ ok: true }),
    addAvatarLicense: async () => ({ ok: true }),
    transitionAvatar: async () => ({ ok: true }),
    deleteAvatarDraft: async () => ({ ok: true }),
    ...overrides,
  };
}

const apps: FastifyInstance[] = [];

function expectAvatarManagerChrome(body: string): void {
  expect(body).toContain('<body class="page-admin">');
  expect(body).toContain('href="/manager/" aria-current="page">Manage</a>');
  expect(body).toContain('href="/manager/rooms">Rooms</a>');
  expect(body).toContain('href="/manager/assets/avatars" aria-current="page">Avatars</a>');
  expect(body).toContain('href="/manager/assets/props">Props</a>');
  expect(body).toContain('href="/manager/reports">Reports</a>');
}

async function managerApp(
  assetService: AvatarAssetAdminService,
  onPolicyChanged: () => Promise<boolean> = async () => true,
  staffPlayerId = "staff-player",
): Promise<FastifyInstance> {
  const app = Fastify();
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => done(null, parseManagerForm(body as string)),
  );
  app.addHook("preHandler", async (request) => {
    (
      request as FastifyRequest & {
        staffPlayer: { id: string; authentikSub: string; isStaff: boolean; isGm: boolean };
      }
    ).staffPlayer = { id: staffPlayerId, authentikSub: "staff-sub", isStaff: true, isGm: true };
  });
  registerAvatarAssetAdminRoutes(app, config, assetService, onPolicyChanged);
  await app.ready();
  apps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  vi.unstubAllGlobals();
});

describe("avatar asset manager routes", () => {
  it("proxies a catalog-validated staff preview without exposing the internal token", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(Buffer.from("preview-png"), {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const app = await managerApp(service());
    const response = await app.inject({
      method: "GET",
      url: "/assets/avatars/preview/belt_other_female",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["content-type"]).toContain("image/png");
    expect(response.body).toBe("preview-png");
    expect(fetchMock).toHaveBeenCalledOnce();
    const [forwardedUrl, forwardedInit] = fetchMock.mock.calls[0]!;
    const forwarded = new URL(String(forwardedUrl));
    expect(forwarded.origin).toBe("http://avatar.internal:8080");
    expect(forwarded.pathname).toBe("/item-preview");
    expect(Object.fromEntries(forwarded.searchParams)).toEqual({
      stem: "belt_other_female",
      bodyType: "female",
      color: "black",
      skinTint: "light",
      size: "96",
    });
    expect(forwardedInit?.headers).toEqual({ authorization: "avatar-internal-secret" });
    expect(response.body).not.toContain("avatar-internal-secret");
  });

  it("queues a preview burst at the avatar service's two-render limit", async () => {
    let active = 0;
    let maximumActive = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return new Response(Buffer.from("preview-png"), {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const app = await managerApp(service());

    const responses = await Promise.all(
      Array.from({ length: 6 }, () =>
        app.inject({
          method: "GET",
          url: "/assets/avatars/preview/belt_other_female",
        }),
      ),
    );

    expect(responses.map((response) => response.statusCode)).toEqual([
      200, 200, 200, 200, 200, 200,
    ]);
    expect(responses.every((response) => response.body === "preview-png")).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(maximumActive).toBe(2);
  });

  it("rejects unknown preview identities before forwarding and maps upstream failures", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const app = await managerApp(service());

    const unknown = await app.inject({
      method: "GET",
      url: "/assets/avatars/preview/toString",
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.headers["cache-control"]).toBe("no-store");
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(new Response("renderer busy", { status: 503 }));
    const failed = await app.inject({
      method: "GET",
      url: "/assets/avatars/preview/belt_other_female",
    });
    expect(failed.statusCode).toBe(502);
    expect(failed.body).toBe("preview failed");

    fetchMock.mockRejectedValueOnce(new Error("avatar unavailable"));
    const timedOut = await app.inject({
      method: "GET",
      url: "/assets/avatars/preview/belt_other_female",
    });
    expect(timedOut.statusCode).toBe(504);
    expect(timedOut.body).toBe("preview timeout");
  });

  it("loads a no-store filtered SSR index through the injected service", async () => {
    const listAvatars = vi.fn(async () => listResult);
    const app = await managerApp(service({ listAvatars }));
    const response = await app.inject({
      method: "GET",
      url: "/assets/avatars?q=dust&category=outerwear&tier=gm&status=live&health=invalid&page=2",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["content-type"]).toContain("text/html");
    expect(listAvatars).toHaveBeenCalledWith({
      q: "dust",
      presentationCategory: "outerwear",
      status: "live",
      tier: "gm",
      source: undefined,
      health: "invalid",
      page: 2,
      pageSize: 60,
    });
    expect(response.body).toContain("Catalog drift");
    expect(response.body).toContain('class="toolbar"');
    expectAvatarManagerChrome(response.body);

    const detail = await app.inject({ method: "GET", url: "/assets/avatars/asset-1" });
    expect(detail.statusCode).toBe(200);
    expect(detail.body).toContain("<h1>Manage Dust coat</h1>");
    expectAvatarManagerChrome(detail.body);
  });

  it("applies a browser-urlencoded bulk POST to every repeated avatar id", async () => {
    const seen: string[] = [];
    const getAvatarsForBulk = vi.fn(async (ids: readonly string[]) =>
      ids.map((id) => ({ ...asset, id, manifestKey: `manifest-${id}` })),
    );
    const transitionAvatar = vi.fn(async ({ id }: { id: string }) => {
      seen.push(id);
      return { ok: true } as const;
    });
    const onPolicyChanged = vi.fn(async () => true);
    const app = await managerApp(service({ getAvatarsForBulk, transitionAvatar }), onPolicyChanged);
    const response = await app.inject({
      method: "POST",
      url: "/assets/avatars/bulk",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "ids=asset-1&ids=asset-2&ids=asset-3&action=disable&confirm=1",
    });

    expect(response.statusCode).toBe(303);
    expect(seen).toEqual(["asset-1", "asset-2", "asset-3"]);
    const location = new URL(response.headers.location!, "http://manager.test");
    expect(location.searchParams.get("bulkReport")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    const report = await app.inject({
      method: "GET",
      url: `${location.pathname.replace(/^\/manager/u, "")}${location.search}`,
    });
    expect(report.body).toContain("Bulk action: 3 updated · 0 skipped.");
    expect(onPolicyChanged).toHaveBeenCalledOnce();
    expect(getAvatarsForBulk).toHaveBeenCalledExactlyOnceWith(["asset-1", "asset-2", "asset-3"]);
  });

  it("confirms a bulk disable with each current wearer count before mutating", async () => {
    const getAvatarsForBulk = vi.fn(async (ids: readonly string[]) =>
      ids.map((id, index) => ({
        ...asset,
        id,
        displayName: index === 0 ? "Dust <coat>" : "Field jacket",
        manifestKey: `manifest-${id}`,
        wearerCount: index === 0 ? 1 : 12,
      })),
    );
    const transitionAvatar = vi.fn(async () => ({ ok: true }) as const);
    const onPolicyChanged = vi.fn(async () => true);
    const app = await managerApp(service({ getAvatarsForBulk, transitionAvatar }), onPolicyChanged);
    const response = await app.inject({
      method: "POST",
      url: "/assets/avatars/bulk?status=live&page=2",
      payload: { ids: ["asset-1", "asset-2"], action: "disable" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain("Confirm bulk avatar disable");
    expect(response.body).toContain("1 player currently wears this.");
    expect(response.body).toContain("12 players currently wear this.");
    expect(response.body).toContain("Dust &lt;coat&gt;");
    expect(response.body).not.toContain("Dust <coat>");
    expect(response.body).toContain('<input type="hidden" name="ids" value="asset-1">');
    expect(response.body).toContain('<input type="hidden" name="ids" value="asset-2">');
    expect(response.body).toContain('<input type="hidden" name="confirm" value="1">');
    expect(transitionAvatar).not.toHaveBeenCalled();
    expect(onPolicyChanged).not.toHaveBeenCalled();
  });

  it("keeps the fallback guard per asset and surfaces its clear bulk-disable reason", async () => {
    const transitionAvatar = vi.fn(async ({ id }: { id: string }) =>
      id === "protected"
        ? ({
            ok: false as const,
            statusCode: 422 as const,
            title: "Fallback required",
            message:
              "This is the last compatible public fallback in slot clothes. Publish another fallback first.",
          } as const)
        : ({ ok: true } as const),
    );
    const getAvatarsForBulk = vi.fn(async (ids: readonly string[]) =>
      ids.map((id) => ({ ...asset, id, displayName: id === "protected" ? "Dust coat" : id })),
    );
    const onPolicyChanged = vi.fn(async () => true);
    const app = await managerApp(service({ getAvatarsForBulk, transitionAvatar }), onPolicyChanged);
    const response = await app.inject({
      method: "POST",
      url: "/assets/avatars/bulk?status=live&page=2",
      payload: { ids: ["protected", "ordinary"], action: "disable", confirm: "1" },
    });

    expect(response.statusCode).toBe(303);
    expect(transitionAvatar).toHaveBeenCalledTimes(2);
    expect(transitionAvatar).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        id: "protected",
        actorPlayerId: "staff-player",
        action: "disable",
      }),
    );
    const location = new URL(response.headers.location!, "http://manager.test");
    expect(location.searchParams.get("status")).toBe("live");
    expect(location.searchParams.get("page")).toBe("2");
    expect(location.searchParams.get("bulkReport")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    const report = await app.inject({
      method: "GET",
      url: `${location.pathname.replace(/^\/manager/u, "")}${location.search}`,
    });
    expect(report.body).toContain("Bulk action: 1 updated · 1 skipped");
    expect(report.body).toContain("Dust coat");
    expect(report.body).toContain("torso_coat_dust");
    expect(report.body).toContain("<code>protected</code>");
    expect(report.body).toContain(
      "This is the last compatible public fallback in slot clothes. Publish another fallback first.",
    );
    expect(onPolicyChanged).toHaveBeenCalledOnce();
  });

  it("retains every structured failure in an actor-bound bounded-url report", async () => {
    const ids = Array.from({ length: 12 }, (_, index) => `failed-${index + 1}`);
    const getAvatarsForBulk = vi.fn(async (selected: readonly string[]) =>
      selected.map((id) => ({
        ...asset,
        id,
        manifestKey: `manifest-${id}`,
        displayName: "Duplicate display name",
      })),
    );
    const transitionAvatar = vi.fn(async () => ({
      ok: false as const,
      statusCode: 422 as const,
      title: "Fallback required",
      message: "publish another compatible fallback first",
    }));
    const app = await managerApp(service({ getAvatarsForBulk, transitionAvatar }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/avatars/bulk",
      payload: { ids, action: "disable", confirm: "1" },
    });
    const location = new URL(response.headers.location!, "http://manager.test");
    expect(location.toString().length).toBeLessThan(200);

    const ownReport = await app.inject({
      method: "GET",
      url: `${location.pathname.replace(/^\/manager/u, "")}${location.search}`,
    });
    expect(ownReport.body).toContain("Bulk action: 0 updated · 12 skipped");
    for (const id of ids) {
      expect(ownReport.body).toContain(`<code>${id}</code>`);
      expect(ownReport.body).toContain(`<code>manifest-${id}</code>`);
    }

    const otherActorApp = await managerApp(service(), async () => true, "other-staff-player");
    const otherReport = await otherActorApp.inject({
      method: "GET",
      url: `${location.pathname.replace(/^\/manager/u, "")}${location.search}`,
    });
    expect(otherReport.body).not.toContain("Bulk action: 0 updated · 12 skipped");
    expect(otherReport.body).not.toContain("publish another compatible fallback first");
  });

  it("routes bulk tag changes through the audited single-avatar service call", async () => {
    const tagged = { ...asset, id: "tagged", tags: ["winter", "layered"] };
    const getAvatarsForBulk = vi.fn(async (ids: readonly string[]) =>
      ids.map((id) => (id === "tagged" ? tagged : { ...asset, id })),
    );
    const updateAvatarMetadata = vi.fn(async () => ({ ok: true }) as const);
    const onPolicyChanged = vi.fn(async () => true);
    const app = await managerApp(
      service({ getAvatarsForBulk, updateAvatarMetadata }),
      onPolicyChanged,
    );
    const response = await app.inject({
      method: "POST",
      url: "/assets/avatars/bulk",
      payload: { ids: ["asset-1", "tagged"], action: "add-search-tag", tag: "layered" },
    });

    expect(response.statusCode).toBe(303);
    expect(updateAvatarMetadata).toHaveBeenCalledExactlyOnceWith({
      id: "asset-1",
      actorPlayerId: "staff-player",
      expectedVersion: "row-v1",
      displayName: "Dust coat",
      presentationCategory: "outerwear",
      tags: ["winter", "layered"],
      tier: "public",
    });
    expect(onPolicyChanged).not.toHaveBeenCalled();
  });

  it("restores a whitelisted back context across detail views and mutation redirects", async () => {
    const app = await managerApp(service());
    const back = "back=q%3Ddust%26page%3D2";

    const detail = await app.inject({ method: "GET", url: `/assets/avatars/asset-1?${back}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.body).toContain('href="/manager/assets/avatars?q=dust&amp;page=2">← Avatars</a>');
    expect(detail.body).toContain(`/manager/assets/avatars/asset-1/metadata?${back}`);

    const saved = await app.inject({
      method: "POST",
      url: `/assets/avatars/asset-1/metadata?${back}`,
      payload: {
        expectedVersion: "row-v1",
        displayName: "Dust coat",
        presentationCategory: "outerwear",
        tags: "winter",
        tier: "public",
      },
    });
    expect(saved.statusCode).toBe(302);
    expect(saved.headers.location).toBe(`/manager/assets/avatars/asset-1?saved=1&${back}`);

    const transitioned = await app.inject({
      method: "POST",
      url: `/assets/avatars/asset-1/disable?${back}`,
      payload: { expectedVersion: "row-v1" },
    });
    expect(transitioned.statusCode).toBe(302);
    expect(transitioned.headers.location).toBe(
      `/manager/assets/avatars/asset-1?transition=disable&${back}`,
    );

    const hostile = await app.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/disable?back=evil%3D1%26q%3Ddust",
      payload: { expectedVersion: "row-v1" },
    });
    expect(hostile.headers.location).toBe(
      "/manager/assets/avatars/asset-1?transition=disable&back=q%3Ddust",
    );

    const deleted = await app.inject({
      method: "POST",
      url: `/assets/avatars/asset-1/delete?${back}`,
      payload: { expectedVersion: "row-v1", reason: "duplicate", confirm: "DELETE" },
    });
    expect(deleted.statusCode).toBe(302);
    expect(deleted.headers.location).toBe("/manager/assets/avatars?q=dust&page=2&deleted=1");
  });

  it("keeps the back context on a failed mutation's re-rendered detail forms", async () => {
    const updateAvatarMetadata = vi.fn(async () => ({
      ok: false as const,
      statusCode: 409 as const,
      title: "Asset changed",
      message: "Review the latest state.",
    }));
    const app = await managerApp(service({ updateAvatarMetadata }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/metadata?back=q%3Ddust%26page%3D2",
      payload: {
        expectedVersion: "row-v1",
        displayName: "Dust coat",
        presentationCategory: "outerwear",
        tags: "winter",
        tier: "public",
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.body).toContain(
      'href="/manager/assets/avatars?q=dust&amp;page=2">← Avatars</a>',
    );
    expect(response.body).toContain(
      "/manager/assets/avatars/asset-1/metadata?back=q%3Ddust%26page%3D2",
    );
  });

  it("keeps an authorized not-found response inside the avatar manager chrome", async () => {
    const app = await managerApp(service({ getAvatarDetail: async () => null }));
    const response = await app.inject({ method: "GET", url: "/assets/avatars/missing" });

    expect(response.statusCode).toBe(404);
    expect(response.body).toContain("No such avatar asset registry row.");
    expectAvatarManagerChrome(response.body);
  });

  it("passes only normalized editable metadata, actor, and version", async () => {
    const updateAvatarMetadata = vi.fn(async () => ({ ok: true }) as const);
    const onPolicyChanged = vi.fn(async () => true);
    const app = await managerApp(service({ updateAvatarMetadata }), onPolicyChanged);
    const response = await app.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/metadata",
      payload: {
        expectedVersion: "row-v1",
        displayName: "  Dust coat  ",
        presentationCategory: "outerwear",
        tags: "winter, Layered, winter",
        tier: "staff",
        slot: "smuggled-slot",
        sourceTags: "smuggled-source-tag",
      },
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe("/manager/assets/avatars/asset-1?saved=1");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(updateAvatarMetadata).toHaveBeenCalledWith({
      id: "asset-1",
      actorPlayerId: "staff-player",
      expectedVersion: "row-v1",
      displayName: "Dust coat",
      presentationCategory: "outerwear",
      tags: ["winter", "Layered"],
      tier: "staff",
    });
    expect(onPolicyChanged).toHaveBeenCalledOnce();
  });

  it("preserves submitted metadata and refetches a fresh version after a conflict", async () => {
    const freshAsset = { ...asset, displayName: "Concurrent name", version: "row-v2" };
    const getAvatarDetail = vi.fn().mockResolvedValueOnce(asset).mockResolvedValueOnce(freshAsset);
    const updateAvatarMetadata = vi.fn(async () => ({
      ok: false as const,
      statusCode: 409 as const,
      title: "Asset changed",
      message: "Review the latest state.",
    }));
    const onPolicyChanged = vi.fn(async () => true);
    const app = await managerApp(
      service({ getAvatarDetail, updateAvatarMetadata }),
      onPolicyChanged,
    );
    const response = await app.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/metadata",
      payload: {
        expectedVersion: "row-v1",
        displayName: "Staff <typed> name",
        presentationCategory: "outerwear",
        tags: "one & two, layered",
        tier: "staff",
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain("Asset changed");
    expect(response.body).toContain('value="Staff &lt;typed&gt; name"');
    expect(response.body).toContain("one &amp; two, layered");
    expect(response.body).toContain('<option value="staff" selected>staff</option>');
    expect(response.body).toContain('name="expectedVersion" value="row-v2"');
    expect(response.body).not.toContain('name="expectedVersion" value="row-v1"');
    expect(getAvatarDetail).toHaveBeenCalledTimes(2);
    expect(onPolicyChanged).not.toHaveBeenCalled();
  });

  it("surfaces a committed mutation whose global cache acceleration is pending", async () => {
    const onPolicyChanged = vi.fn(async () => false);
    const app = await managerApp(service(), onPolicyChanged);
    const response = await app.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/disable",
      payload: { expectedVersion: "row-v1" },
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe(
      "/manager/assets/avatars/asset-1?transition=disable&refreshPending=1",
    );
    expect(onPolicyChanged).toHaveBeenCalledOnce();
  });

  it("returns a quick toggle to the normalized filtered list", async () => {
    const transitionAvatar = vi.fn(async () => ({ ok: true }) as const);
    const onPolicyChanged = vi.fn(async () => true);
    const app = await managerApp(service({ transitionAvatar }), onPolicyChanged);
    const response = await app.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/disable?returnTo=list&q=dust%20coat&category=outerwear&status=live&tier=staff&source=compiler&page=3",
      payload: { expectedVersion: "row-v1" },
    });

    expect(response.statusCode).toBe(302);
    const location = new URL(response.headers.location!, "http://manager.test");
    expect(location.pathname).toBe("/manager/assets/avatars");
    expect(Object.fromEntries(location.searchParams)).toEqual({
      q: "dust coat",
      category: "outerwear",
      status: "live",
      tier: "staff",
      source: "compiler",
      page: "3",
    });
    expect(transitionAvatar).toHaveBeenCalledWith({
      id: "asset-1",
      actorPlayerId: "staff-player",
      expectedVersion: "row-v1",
      action: "disable",
    });
  });

  it("returns a fresh row fragment when a quick action accepts the swap content type", async () => {
    const freshAsset = { ...asset, availabilityState: "disabled" as const, version: "row-v2" };
    const getAvatarDetail = vi.fn(async () => freshAsset);
    const transitionAvatar = vi.fn(async () => ({ ok: true }) as const);
    const app = await managerApp(service({ getAvatarDetail, transitionAvatar }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/disable?returnTo=list&q=dust&page=3",
      headers: { accept: ROW_FRAGMENT_CONTENT_TYPE },
      payload: { expectedVersion: "row-v1" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["content-type"]).toContain(ROW_FRAGMENT_CONTENT_TYPE);
    expect(response.body.startsWith("<tr")).toBe(true);
    expect(response.body.trimEnd().endsWith("</tr>")).toBe(true);
    expect(response.body).not.toContain("<body");
    // The swapped row carries the fresh version and the same list threading.
    expect(response.body).toContain('name="expectedVersion" value="row-v2"');
    expect(response.body).toContain("data-swap-row");
    expect(response.body).toContain(
      "/manager/assets/avatars/asset-1/enable?q=dust&amp;page=3&amp;returnTo=list",
    );
    expect(response.body).toContain('back=q%3Ddust%26page%3D3"');
  });

  it("swaps a restored retired row back in place through the fragment contract", async () => {
    const restored = { ...asset, availabilityState: "disabled" as const, version: "row-v9" };
    const app = await managerApp(service({ getAvatarDetail: async () => restored }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/restore?returnTo=list",
      headers: { accept: ROW_FRAGMENT_CONTENT_TYPE },
      payload: { expectedVersion: "row-v1" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain(ROW_FRAGMENT_CONTENT_TYPE);
    expect(response.body).toContain('name="expectedVersion" value="row-v9"');
    // Restored-to-disabled rows immediately offer the enable quick action.
    expect(response.body).toContain("/manager/assets/avatars/asset-1/enable?returnTo=list");
  });

  it("keeps non-fragment failures and pending refreshes on the redirect path", async () => {
    const conflicted = vi.fn(async () => ({
      ok: false as const,
      statusCode: 409 as const,
      title: "Asset changed",
      message: "Retry from the refreshed row.",
    }));
    const app = await managerApp(service({ transitionAvatar: conflicted }));
    const failure = await app.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/disable?returnTo=list&q=dust",
      headers: { accept: ROW_FRAGMENT_CONTENT_TYPE },
      payload: { expectedVersion: "row-v1" },
    });
    expect(failure.statusCode).toBe(303);
    expect(failure.headers["content-type"] ?? "").not.toContain(ROW_FRAGMENT_CONTENT_TYPE);
    const failureLocation = new URL(failure.headers.location!, "http://manager.test");
    expect(failureLocation.searchParams.get("changeError")).toBe("conflict");

    const pendingRefresh = await managerApp(service(), async () => false);
    const pending = await pendingRefresh.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/disable?returnTo=list&q=dust",
      headers: { accept: ROW_FRAGMENT_CONTENT_TYPE },
      payload: { expectedVersion: "row-v1" },
    });
    expect(pending.statusCode).toBe(302);
    const pendingLocation = new URL(pending.headers.location!, "http://manager.test");
    expect(pendingLocation.searchParams.get("refreshPending")).toBe("1");
  });

  it("keeps a failed quick toggle on the filtered list with a fresh version", async () => {
    const freshAsset = { ...asset, version: "row-v2" };
    const listAvatars = vi.fn(async () => ({ ...listResult, items: [freshAsset] }));
    const getAvatarDetail = vi.fn(async () => freshAsset);
    const transitionAvatar = vi.fn(async () => ({
      ok: false as const,
      statusCode: 409 as const,
      title: "Asset changed",
      message: "Retry from the refreshed row.",
    }));
    const app = await managerApp(service({ listAvatars, getAvatarDetail, transitionAvatar }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/disable?returnTo=list&q=dust%20coat&category=outerwear&status=live&tier=staff&source=compiler&page=3",
      payload: { expectedVersion: "row-v1" },
    });

    expect(response.statusCode).toBe(303);
    const location = new URL(response.headers.location!, "http://manager.test");
    expect(location.pathname).toBe("/manager/assets/avatars");
    expect(Object.fromEntries(location.searchParams)).toEqual({
      q: "dust coat",
      category: "outerwear",
      status: "live",
      tier: "staff",
      source: "compiler",
      page: "3",
      changeError: "conflict",
    });
    expect(listAvatars).not.toHaveBeenCalled();

    const refreshed = await app.inject({
      method: "GET",
      url: `${location.pathname.replace(/^\/manager/u, "")}${location.search}`,
    });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.body).toContain("Asset changed");
    expect(refreshed.body).toContain('name="expectedVersion" value="row-v2"');
    expect(listAvatars).toHaveBeenCalledWith({
      q: "dust coat",
      presentationCategory: "outerwear",
      status: "live",
      tier: "staff",
      source: "compiler",
      health: undefined,
      page: 3,
      pageSize: 60,
    });
    expect(getAvatarDetail).not.toHaveBeenCalled();
  });

  it("rejects retirement without a reason before calling the service", async () => {
    const transitionAvatar = vi.fn(async () => ({ ok: true }) as const);
    const app = await managerApp(service({ transitionAvatar }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/retire",
      payload: { expectedVersion: "row-v1", reason: "" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain("reason is required");
    expect(transitionAvatar).not.toHaveBeenCalled();
  });

  it("keeps reasoned moderation revocation distinct from retirement", async () => {
    const transitionAvatar = vi.fn(async () => ({ ok: true }) as const);
    const app = await managerApp(service({ transitionAvatar }));
    const missingReason = await app.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/revoke",
      payload: { expectedVersion: "row-v1", reason: "" },
    });

    expect(missingReason.statusCode).toBe(400);
    expect(missingReason.body).toContain("reason is required to revoke approval");
    expect(missingReason.body).not.toContain("reason is required to retire");
    expect(transitionAvatar).not.toHaveBeenCalled();

    const revoked = await app.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/revoke",
      payload: { expectedVersion: "row-v1", reason: "moderation takedown" },
    });
    expect(revoked.statusCode).toBe(302);
    expect(revoked.headers.location).toBe("/manager/assets/avatars/asset-1?transition=revoke");
    expect(transitionAvatar).toHaveBeenCalledWith({
      id: "asset-1",
      actorPlayerId: "staff-player",
      expectedVersion: "row-v1",
      action: "revoke",
      reason: "moderation takedown",
    });
  });

  it("passes append-only license facts and never exposes an HTTP DELETE route", async () => {
    const addAvatarLicense = vi.fn(async () => ({ ok: true }) as const);
    const onPolicyChanged = vi.fn(async () => false);
    const app = await managerApp(service({ addAvatarLicense }), onPolicyChanged);
    const append = await app.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/license",
      payload: {
        expectedVersion: "row-v1",
        kind: "url",
        value: "https://opengameart.org/example",
      },
    });

    expect(append.statusCode).toBe(302);
    expect(addAvatarLicense).toHaveBeenCalledWith({
      id: "asset-1",
      actorPlayerId: "staff-player",
      expectedVersion: "row-v1",
      addition: { kind: "url", value: "https://opengameart.org/example" },
    });
    expect(append.headers.location).toBe("/manager/assets/avatars/asset-1?licenseAdded=1");
    expect(onPolicyChanged).not.toHaveBeenCalled();
    const hardDelete = await app.inject({ method: "DELETE", url: "/assets/avatars/asset-1" });
    expect(hardDelete.statusCode).toBe(404);
  });

  it("preserves service authorization and concurrency failures", async () => {
    const transitionAvatar = vi.fn(async () => ({
      ok: false as const,
      statusCode: 403 as const,
      title: "Staff authority changed",
      message: "Reload after your permissions are refreshed.",
    }));
    const app = await managerApp(service({ transitionAvatar }));
    const response = await app.inject({
      method: "POST",
      url: "/assets/avatars/asset-1/disable",
      payload: { expectedVersion: "row-v1" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain("Staff authority changed");
    expect(transitionAvatar).toHaveBeenCalledWith({
      id: "asset-1",
      actorPlayerId: "staff-player",
      expectedVersion: "row-v1",
      action: "disable",
    });
  });
});
