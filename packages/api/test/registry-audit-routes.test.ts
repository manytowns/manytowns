import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiConfig } from "../src/config.ts";
import type {
  RegistryAuditFeedResult,
  RegistryAuditFeedService,
} from "../src/asset-registry/audit-feed.ts";
import { registerAvatarAssetAdminRoutes } from "../src/routes/manager/avatar-assets-routes.ts";
import type {
  AvatarAssetAdminService,
  AvatarAssetListResult,
} from "../src/routes/manager/avatar-assets.ts";

const ACTOR_ID = "11111111-1111-4111-8111-111111111111";
const config = {
  brandName: "Manytowns",
  appExternalUrl: "https://app.example.test",
  playUrl: "http://play.manytowns.localhost",
  avatarDeriveUrl: "http://avatar.internal:8080",
  avatarInternalToken: "avatar-internal-secret",
} as ApiConfig;

const emptyAvatarList: AvatarAssetListResult = {
  items: [],
  total: 0,
  page: 1,
  pageSize: 60,
  drift: { missingRegistry: [], orphaned: [], immutableSpine: [] },
};

function avatarService(registryAuditFeed: RegistryAuditFeedService): AvatarAssetAdminService {
  return {
    registryAuditFeed,
    listAvatars: async () => emptyAvatarList,
    getAvatarsForBulk: async () => [],
    getAvatarDetail: async () => null,
    updateAvatarMetadata: async () => ({ ok: true }),
    addAvatarLicense: async () => ({ ok: true }),
    transitionAvatar: async () => ({ ok: true }),
    deleteAvatarDraft: async () => ({ ok: true }),
  };
}

const apps: ReturnType<typeof Fastify>[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe("registry audit manager route", () => {
  it("mounts through the avatar feature and preserves actor/action/date filters while paging", async () => {
    const result: RegistryAuditFeedResult = {
      items: [
        {
          id: "91",
          assetId: "22222222-2222-4222-8222-222222222222",
          assetType: "avatar_layer",
          assetDisplayName: "Dust <coat>",
          assetManifestKey: "torso_dust_coat",
          actorKind: "staff",
          actor: "Ada & Ops",
          actorPlayerId: ACTOR_ID,
          action: "metadata_update",
          field: "displayName",
          oldValue: "Dust Coat",
          newValue: "Dust <coat>",
          fromState: null,
          toState: null,
          reason: null,
          at: new Date("2026-08-02T15:30:00.000Z"),
        },
      ],
      total: 101,
      page: 2,
      pageSize: 50,
      snapshotMaxId: "90",
      actors: [{ id: ACTOR_ID, displayName: "Ada & Ops" }],
      actions: ["metadata_update"],
    };
    const listRegistryAudit = vi.fn(async () => result);
    const app = Fastify();
    // The avatar routes assert the authenticated manager scope — stamp the
    // standard test staff principal (the buildings-routes harness idiom).
    app.addHook("preHandler", async (request) => {
      (
        request as typeof request & {
          staffPlayer: { id: string; authentikSub: string; isStaff: boolean; isGm: boolean };
        }
      ).staffPlayer = { id: "staff-player", authentikSub: "staff-sub", isStaff: true, isGm: true };
    });
    registerAvatarAssetAdminRoutes(app, config, avatarService({ listRegistryAudit }));
    await app.ready();
    apps.push(app);

    const response = await app.inject({
      method: "GET",
      url:
        `/assets/registry-changes?actor=${ACTOR_ID}` +
        "&action=metadata_update&from=2026-08-01&to=2026-08-02&snapshot=90&page=2",
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(listRegistryAudit).toHaveBeenCalledWith({
      actorPlayerId: ACTOR_ID,
      action: "metadata_update",
      createdFrom: new Date("2026-08-01T00:00:00.000Z"),
      createdBefore: new Date("2026-08-03T00:00:00.000Z"),
      maxAuditId: 90n,
      page: 2,
      pageSize: 50,
    });
    expect(response.body).toContain("Recent registry changes");
    expect(response.body).toContain("Ada &amp; Ops");
    expect(response.body).toContain("Dust &lt;coat&gt;");
    expect(response.body).not.toContain("Dust <coat>");
    expect(response.body).toContain(`value="${ACTOR_ID}" selected`);
    expect(response.body).toContain('value="metadata_update" selected');
    expect(response.body).toContain('name="from" type="date" value="2026-08-01"');
    expect(response.body).toContain('name="to" type="date" value="2026-08-02"');
    expect(response.body).toContain("page 2 of 3");
    expect(response.body).toContain(
      `/manager/assets/registry-changes?actor=${ACTOR_ID}&amp;action=metadata_update&amp;from=2026-08-01&amp;to=2026-08-02`,
    );
    expect(response.body).toContain("snapshot=90");
    expect(response.body).toContain("page=3");
  });

  it("normalizes malformed filters before they reach the read-only service", async () => {
    const listRegistryAudit = vi.fn(async () => ({
      items: [],
      total: 0,
      page: 1,
      pageSize: 50,
      snapshotMaxId: "0",
      actors: [],
      actions: [],
    }));
    const app = Fastify();
    // The avatar routes assert the authenticated manager scope — stamp the
    // standard test staff principal (the buildings-routes harness idiom).
    app.addHook("preHandler", async (request) => {
      (
        request as typeof request & {
          staffPlayer: { id: string; authentikSub: string; isStaff: boolean; isGm: boolean };
        }
      ).staffPlayer = { id: "staff-player", authentikSub: "staff-sub", isStaff: true, isGm: true };
    });
    registerAvatarAssetAdminRoutes(app, config, avatarService({ listRegistryAudit }));
    await app.ready();
    apps.push(app);

    const response = await app.inject({
      method: "GET",
      url: "/assets/registry-changes?actor=not-a-uuid&action=%00bad&from=2026-02-31&snapshot=not-an-id&page=-9",
    });

    expect(response.statusCode).toBe(200);
    expect(listRegistryAudit).toHaveBeenCalledWith({ page: 1, pageSize: 50 });
  });

  it("links the owned avatar catalog surface to the cross-asset feed", async () => {
    const listRegistryAudit = vi.fn(async () => ({
      items: [],
      total: 0,
      page: 1,
      pageSize: 50,
      snapshotMaxId: "0",
      actors: [],
      actions: [],
    }));
    const app = Fastify();
    // The avatar routes assert the authenticated manager scope — stamp the
    // standard test staff principal (the buildings-routes harness idiom).
    app.addHook("preHandler", async (request) => {
      (
        request as typeof request & {
          staffPlayer: { id: string; authentikSub: string; isStaff: boolean; isGm: boolean };
        }
      ).staffPlayer = { id: "staff-player", authentikSub: "staff-sub", isStaff: true, isGm: true };
    });
    registerAvatarAssetAdminRoutes(app, config, avatarService({ listRegistryAudit }));
    await app.ready();
    apps.push(app);

    const response = await app.inject({ method: "GET", url: "/assets/avatars" });

    if (response.statusCode !== 200) console.error("PROBE:", response.body.slice(0, 500));
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain(
      '<p class="page-tools"><a class="mini-link" href="/manager/assets/registry-changes">Recent registry changes →</a></p>',
    );
    expect(listRegistryAudit).not.toHaveBeenCalled();
  });
});
