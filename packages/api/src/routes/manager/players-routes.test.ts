import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiConfig } from "../../config.ts";
import type { ModerationAuditService } from "../../moderation-audit.ts";
import type {
  PlayerDetail,
  PlayerManagementService,
  PlayerRosterResult,
} from "../../player-management/types.ts";
import type { PlotClaimLifecycleService } from "../../plot-claim-lifecycle.ts";
import { parseManagerForm } from "../manager.ts";
import { registerPlayerManagementRoutes } from "./players-routes.ts";
import { setOutsideIdentity } from "../../outside-identity.ts";
import { guildIdentity } from "../../../test/support/outside-identity.ts";

setOutsideIdentity(guildIdentity);

const config = {
  brandName: "Manytowns",
  appExternalUrl: "http://app.manytowns.localhost",
  playUrl: "http://play.manytowns.localhost",
  authentikPublicUrl: "https://auth.example.test",
} as ApiConfig;

const detail = {
  key: "ak-17",
  authentik: {
    pk: 17,
    username: "player@example.com",
    name: "Player <One>",
    isActive: true,
    lastLogin: null,
    dateJoined: "2026-07-20T12:00:00.000Z",
    isSuperuser: false,
    email: "player@example.com",
    sourceEmail: "guild-player@example.com",
    uid: "uid-17",
    path: "users",
    type: "internal",
    uuid: "00000000-0000-4000-8000-000000000017",
    lastUpdated: null,
  },
  platform: {
    id: "10000000-0000-4000-8000-000000000017",
    authentikSub: "uid-17",
    gameUserUuid: "20000000-0000-4000-8000-000000000017",
    email: "player@example.com",
    displayName: "Player <One>",
    isStaff: false,
    isGm: false,
    outsideId: "42",
    createdAt: "2026-07-20T12:00:00.000Z",
    updatedAt: "2026-07-21T12:00:00.000Z",
  },
  displayName: "Player <One>",
  email: "player@example.com",
  isNpc: false,
  loginProvenance: "game",
  sourceConnections: [
    {
      pk: 31,
      userPk: 17,
      sourcePk: "source-1",
      sourceSlug: "guild-accounts",
      sourceName: "Guild accounts",
      sourceComponent: "ak-source-oauth-form",
      sourceModel: "authentik_sources_oauth.oauthsource",
      identifier: "guild:42",
      created: "2026-07-20T12:00:00.000Z",
      lastUpdated: "2026-07-21T12:00:00.000Z",
    },
  ],
  characterCount: 1,
  presence: {
    state: "recent",
    roomUrl: "https://play.example.test/_/global/main.wam",
    observedAt: "2026-07-22T12:00:00.000Z",
    source: "room-access",
  },
  createdAt: "2026-07-20T12:00:00.000Z",
  lint: [],
  protectedIdentity: false,
  activeBanCount: 0,
  sessions: [],
  sessionsAvailability: "available",
  sessionsError: null,
  characters: [
    { id: "char-1", name: "Player One", status: "active", outsideId: "4", selected: true },
  ],
  bans: [],
  audit: [],
  chatSilence: null,
  conductReportSubjectCount: 0,
  latestConductReportSubjectAt: null,
  environmentPinnedAdmin: false,
  canDeleteIdentity: false,
  canDeleteAccount: false,
} as PlayerDetail;

const roster: PlayerRosterResult = {
  items: [detail],
  total: 1,
  page: 1,
  pageSize: 50,
  lintCount: 0,
  identityAvailability: "available",
  identityError: null,
};

function service(overrides: Partial<PlayerManagementService> = {}): PlayerManagementService {
  const ok = async () => ({ ok: true, notice: "Changed." }) as const;
  return {
    listPlayers: async () => roster,
    listReports: async () => ({ items: [], truncated: false }),
    listLint: async () => ({
      findings: [],
      identityAvailability: "available",
      identityError: null,
    }),
    getPlayerDetail: async (key) => (key === detail.key ? detail : null),
    createIdentity: ok,
    updatePermissions: ok,
    refreshAccount: ok,
    unlinkAccount: ok,
    updateIdentity: ok,
    setIdentityActive: ok,
    revokeSessions: ok,
    unlinkSource: ok,
    deleteIdentity: ok,
    deleteAccount: ok,
    mergeDuplicate: ok,
    resetCharacterAppearance: ok,
    banPlayer: ok,
    unbanPlayer: ok,
    kickPlayer: ok,
    silenceChat: ok,
    liftChatSilence: ok,
    ...overrides,
  };
}

const apps: FastifyInstance[] = [];

async function managerApp(
  playerService: PlayerManagementService,
  isGm = true,
  plotClaims: PlotClaimLifecycleService = {
    listActiveClaims: async () => [],
    revokeClaim: async () => undefined,
  } as unknown as PlotClaimLifecycleService,
  moderationAudit: ModerationAuditService = {
    record: async () => undefined,
    list: async () => [],
  },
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
    ).staffPlayer = { id: "staff-player", authentikSub: "staff-sub", isStaff: true, isGm };
  });
  registerPlayerManagementRoutes(app, config, playerService, plotClaims, moderationAudit);
  await app.ready();
  apps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe("player manager routes", () => {
  it("renders roster, lint, and detail with the Players nav selected", async () => {
    const app = await managerApp(service());
    const list = await app.inject({ method: "GET", url: "/players" });
    const lint = await app.inject({ method: "GET", url: "/players/lint" });
    const player = await app.inject({ method: "GET", url: "/players/ak-17" });

    expect(list.statusCode).toBe(200);
    expect(list.body).toContain('href="/manager/players" aria-current="page">Players</a>');
    expect(list.body).toContain("Guild login");
    expect(list.body).toContain('<span class="dim">Authentik type</span> <code>internal</code>');
    expect(list.body).toContain("data-swap-row");
    expect(list.body).toContain('name="targetIsNpc" value="false"');
    expect(list.body).toContain('<input type="hidden" name="isStaff" value="false">');
    expect(list.body).toContain('<input type="checkbox" name="isStaff" value="true"');
    expect(list.body).toContain("Create staff identity");
    expect(list.body).toContain('href="/manager/players/reports"');
    // Roster layout (UX sweep): the section heading is "Roster" so it no longer
    // echoes the "Players" page H1 (P8); the create/reports/lint actions live in one
    // page-tools cluster; a statline summarises the set; the filter is honestly
    // labelled "Show"; and the row's name is the sole detail link (no redundant
    // "manage" column — P7).
    expect(list.body).toContain("<h2>Roster</h2>");
    expect(list.body).not.toContain("<h2>Players</h2>");
    expect(list.body).toContain('class="page-tools"');
    expect(list.body).toContain('class="statline"');
    expect(list.body).toContain(" in view");
    expect(list.body).toContain('<span class="flabel">Show</span>');
    expect(list.body).not.toContain(">manage</a>");
    expect(lint.statusCode).toBe(200);
    expect(player.statusCode).toBe(200);
    expect(player.body).toContain("Player &lt;One&gt;");
    expect(player.body).toContain("Latest Guild source email");
    expect(player.body).toContain("guild-player@example.com");
    expect(player.body).toContain("Kick unavailable");
    expect(player.body).not.toContain("System actor warning:");
    expect(player.body).toContain(
      "Conduct reports naming this account will be refused while the flag is set.",
    );
    expect(player.body).toContain("Set system actor flag");
    expect(player.body).toContain('<input type="hidden" name="targetIsNpc" value="true">');
    expect(player.body).toContain("Type SYSTEM ACTOR");
    expect(player.body).not.toContain("Prior conduct reports:");
    expect(player.body).toContain(
      '<a class="mini-link" href="/characters/char-1/appearance">Edit appearance</a>',
    );
    expect(player.body).toContain(
      'action="/manager/players/ak-17/characters/char-1/appearance/reset"',
    );
    expect(player.body).toContain("The reason is player-visible on this character's sheet.");
    expect(player.body).toContain('<span class="flabel">Player-visible reason</span>');
    const resetForm = player.body.match(
      /<form method="post" action="\/manager\/players\/ak-17\/characters\/char-1\/appearance\/reset"[\s\S]*?<\/form>/u,
    )?.[0];
    expect(resetForm).toBeDefined();
    expect(resetForm).not.toContain('name="confirm"');
    expect(player.body).toContain("https://auth.example.test/source/oauth/login/guild-accounts/");
    expect(player.body).not.toContain("mtAuthToken");
    // Detail layout (UX sweep): panels pack into two independent flex columns plus a
    // full-width stack instead of the single-rail auto-row .detail-grid, which stranded
    // the short side column with dead vertical space next to the tall Identity panel.
    expect(player.body).toContain('class="detail-cols"');
    expect(player.body).toContain('class="detail-stack"');
    expect(player.body).not.toContain('class="detail-grid"');
  });

  it("hides identity creation controls from non-GM staff", async () => {
    const app = await managerApp(service(), false);
    const response = await app.inject({ method: "GET", url: "/players" });
    const player = await app.inject({ method: "GET", url: "/players/ak-17" });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain("Create staff identity");
    expect(response.body).not.toContain('action="/manager/players/ak-17/permissions"');
    expect(player.statusCode).toBe(200);
    expect(player.body).toContain(
      "Conduct reports naming this account will be refused while the flag is set.",
    );
    expect(player.body).not.toContain("Set system actor flag");
    expect(player.body).not.toContain('action="/manager/players/ak-17/permissions"');
    expect(player.body).not.toContain('href="/characters/char-1/appearance"');
    expect(player.body).not.toContain(
      'action="/manager/players/ak-17/characters/char-1/appearance/reset"',
    );
    expect(player.body).not.toContain("Edit appearance");
    expect(player.body).not.toContain("Reset to default");
  });

  it("lets a GM delete an account for good, and only shows the form where it can work", async () => {
    const deleteAccount = vi
      .fn<PlayerManagementService["deleteAccount"]>()
      .mockResolvedValueOnce({
        ok: false,
        statusCode: 409,
        title: "They have a home",
        message: "Revoke it under Properties first.",
      })
      .mockResolvedValue({ ok: true, notice: "Account deleted." });
    // Somebody whose sign-in is already gone can still be deleted.
    const player = { ...detail, authentik: null, canDeleteAccount: true };
    const pages = service({ deleteAccount, getPlayerDetail: async () => player });
    const app = await managerApp(pages);
    const shown = await app.inject({ method: "GET", url: "/players/ak-17" });
    expect(shown.body).toContain('action="/manager/players/ak-17/account/delete"');
    expect(shown.body).not.toContain("Deactivate it instead");

    const send = () =>
      app.inject({
        method: "POST",
        url: "/players/ak-17/account/delete",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: "reason=They+wrote&confirm=player%40example.com",
      });
    const refused = await send();
    expect(refused.statusCode).toBe(409);
    expect(refused.body).toContain("Revoke it under Properties first.");
    const done = await send();
    expect(done.statusCode).toBe(303);
    expect(done.headers.location).toBe("/manager/players?notice=Account%20deleted.");
    expect(deleteAccount).toHaveBeenCalledWith({
      playerId: expect.any(String),
      targetKey: "ak-17",
      reason: "They wrote",
      confirm: "player@example.com",
    });

    const without = await managerApp(service());
    const plain = await without.inject({ method: "GET", url: "/players/ak-17" });
    expect(plain.body).not.toContain("account/delete");
  });

  it("routes appearance reset through the service and leaves blank reason governance there", async () => {
    const resetCharacterAppearance = vi
      .fn<PlayerManagementService["resetCharacterAppearance"]>()
      .mockResolvedValueOnce({ ok: true, notice: "Appearance reset to default." })
      .mockResolvedValueOnce({
        ok: false,
        statusCode: 400,
        title: "Reason required",
        message: "Explain the staff appearance change.",
      });
    const app = await managerApp(service({ resetCharacterAppearance }));

    const reset = await app.inject({
      method: "POST",
      url: "/players/ak-17/characters/char-1/appearance/reset",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ reason: "Remove abusive combination" }).toString(),
    });
    const blank = await app.inject({
      method: "POST",
      url: "/players/ak-17/characters/char-1/appearance/reset",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "reason=",
    });

    expect(reset.statusCode).toBe(303);
    const location = new URL(reset.headers.location!, "https://manager.example.test");
    expect(location.pathname).toBe("/manager/players/ak-17");
    expect(location.searchParams.get("notice")).toBe("Appearance reset to default.");
    expect(blank.statusCode).toBe(400);
    expect(blank.body).toContain("Reason required");
    expect(resetCharacterAppearance).toHaveBeenNthCalledWith(1, {
      playerId: "staff-player",
      targetKey: "ak-17",
      characterId: "char-1",
      reason: "Remove abusive combination",
    });
    expect(resetCharacterAppearance).toHaveBeenNthCalledWith(2, {
      playerId: "staff-player",
      targetKey: "ak-17",
      characterId: "char-1",
      reason: "",
    });
  });

  it("renders active typed properties with escaped details and an explicit retained-furniture revoke", async () => {
    const plotClaims = {
      listActiveClaims: vi.fn(async () => [
        {
          id: "30000000-0000-4000-8000-000000000017",
          roomPath: 'maps/interiors/<home>&"one".wam',
          areaId: "40000000-0000-4000-8000-000000000017",
          areaName: 'Plot <North> & "One"',
          playerId: detail.platform!.id,
          plotType: "market" as const,
          claimedAt: new Date("2026-07-23T12:30:00.000Z"),
        },
      ]),
      revokeClaim: vi.fn(async () => undefined),
    } as unknown as PlotClaimLifecycleService;
    const app = await managerApp(service(), true, plotClaims);

    const response = await app.inject({ method: "GET", url: "/players/ak-17" });

    expect(response.statusCode).toBe(200);
    expect(plotClaims.listActiveClaims).toHaveBeenCalledWith(detail.platform!.id);
    expect(response.body).toContain("<h2>Properties</h2>");
    expect(response.body).toContain("Plot &lt;North&gt; &amp; &quot;One&quot;");
    expect(response.body).toContain('<span class="dim">market</span>');
    expect(response.body).toContain("maps/interiors/&lt;home&gt;&amp;&quot;one&quot;.wam");
    expect(response.body).toContain("7/23/2026, 12:30:00 PM UTC");
    expect(response.body).toContain(
      'action="/manager/players/ak-17/plot-claims/30000000-0000-4000-8000-000000000017/revoke"',
    );
    expect(response.body).toContain("Existing furniture remains in place for recovery.");
    expect(response.body).toContain("Type REVOKE");
    expect(response.body).not.toContain('Plot <North> & "One"');
  });

  it("records the staff revoke intent before releasing the active claim", async () => {
    const order: string[] = [];
    const plotClaims = {
      listActiveClaims: async () => [],
      revokeClaim: vi.fn(async () => {
        order.push("release");
      }),
    } as unknown as PlotClaimLifecycleService;
    const moderationAudit = {
      record: vi.fn(async () => {
        order.push("audit");
      }),
      list: async () => [],
    } satisfies ModerationAuditService;
    const app = await managerApp(service(), true, plotClaims, moderationAudit);

    const response = await app.inject({
      method: "POST",
      url: "/players/ak-17/plot-claims/30000000-0000-4000-8000-000000000017/revoke",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        reason: "  Owner-approved housing reset  ",
        confirm: "REVOKE",
      }).toString(),
    });

    expect(response.statusCode).toBe(303);
    expect(order).toEqual(["audit", "release"]);
    expect(moderationAudit.record).toHaveBeenCalledWith({
      actorPlayerId: "staff-player",
      action: "plot_claim_revoke_requested",
      subjectKind: "plot_claim",
      subjectId: "30000000-0000-4000-8000-000000000017",
      reason: "Owner-approved housing reset",
      details: { targetPlayerId: detail.platform!.id },
    });
    expect(plotClaims.revokeClaim).toHaveBeenCalledWith({
      actorPlayerId: "staff-player",
      targetPlayerId: detail.platform!.id,
      claimId: "30000000-0000-4000-8000-000000000017",
      reason: "Owner-approved housing reset",
    });
    expect(response.headers.location).toContain("/manager/players/ak-17?notice=");
  });

  it("refuses malformed staff revokes before either audit or map mutation", async () => {
    const plotClaims = {
      listActiveClaims: async () => [],
      revokeClaim: vi.fn(async () => undefined),
    } as unknown as PlotClaimLifecycleService;
    const moderationAudit = {
      record: vi.fn(async () => undefined),
      list: async () => [],
    } satisfies ModerationAuditService;
    const app = await managerApp(service(), true, plotClaims, moderationAudit);

    const response = await app.inject({
      method: "POST",
      url: "/players/ak-17/plot-claims/not-a-claim/revoke",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ reason: "", confirm: "revoke" }).toString(),
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("Invalid plot revoke");
    expect(moderationAudit.record).not.toHaveBeenCalled();
    expect(plotClaims.revokeClaim).not.toHaveBeenCalled();
  });

  it("keeps an audited failed revoke visible and does not claim success", async () => {
    const plotClaims = {
      listActiveClaims: async () => [],
      revokeClaim: vi.fn(async () => {
        throw Object.assign(new Error("private map response"), {
          code: "claim_owner_changed",
          statusCode: 409,
        });
      }),
    } as unknown as PlotClaimLifecycleService;
    const moderationAudit = {
      record: vi.fn(async () => undefined),
      list: async () => [],
    } satisfies ModerationAuditService;
    const app = await managerApp(service(), true, plotClaims, moderationAudit);

    const response = await app.inject({
      method: "POST",
      url: "/players/ak-17/plot-claims/30000000-0000-4000-8000-000000000017/revoke",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        reason: "Resolve duplicate claim",
        confirm: "REVOKE",
      }).toString(),
    });

    expect(response.statusCode).toBe(409);
    expect(moderationAudit.record).toHaveBeenCalledOnce();
    expect(plotClaims.revokeClaim).toHaveBeenCalledOnce();
    expect(response.body).toContain("Plot revoke did not complete");
    expect(response.body).toContain(
      "Served plot ownership changed; reload the player before retrying.",
    );
    expect(response.body).not.toContain("private map response");
    expect(response.body).not.toContain("Plot claim revoked.");
  });

  it("does not start a revoke when the audit-first write fails", async () => {
    const plotClaims = {
      listActiveClaims: async () => [],
      revokeClaim: vi.fn(async () => undefined),
    } as unknown as PlotClaimLifecycleService;
    const moderationAudit = {
      record: vi.fn(async () => {
        throw new Error("audit database unavailable");
      }),
      list: async () => [],
    } satisfies ModerationAuditService;
    const app = await managerApp(service(), true, plotClaims, moderationAudit);

    const response = await app.inject({
      method: "POST",
      url: "/players/ak-17/plot-claims/30000000-0000-4000-8000-000000000017/revoke",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        reason: "Resolve duplicate claim",
        confirm: "REVOKE",
      }).toString(),
    });

    expect(response.statusCode).toBe(503);
    expect(response.body).toContain("the plot revoke was not started");
    expect(plotClaims.revokeClaim).not.toHaveBeenCalled();
  });

  it("marks and filters NPCs, warns before moderation, and still permits a confirmed ban", async () => {
    const npcDetail = { ...detail, isNpc: true } satisfies PlayerDetail;
    const banPlayer = vi.fn<PlayerManagementService["banPlayer"]>(async () => ({
      ok: true,
      notice: "Ban applied.",
    }));
    const app = await managerApp(
      service({
        listPlayers: async () => ({ ...roster, items: [npcDetail] }),
        getPlayerDetail: async (key) => (key === npcDetail.key ? npcDetail : null),
        banPlayer,
      }),
    );

    const list = await app.inject({ method: "GET", url: "/players?isNpc=1" });
    const player = await app.inject({ method: "GET", url: "/players/ak-17" });
    const banned = await app.inject({
      method: "POST",
      url: "/players/ak-17/bans",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "scope=world&reason=Emergency+stop&confirm=BAN",
    });

    expect(list.statusCode).toBe(200);
    expect(list.body).toContain('<span class="status status-warn">NPC</span>');
    expect(list.body).toContain('<option value="1" selected>NPCs only</option>');
    expect(player.body).toContain("System actor warning:");
    expect(player.body).toContain("Clear system actor flag");
    expect(player.body).toContain('<input type="hidden" name="targetIsNpc" value="false">');
    expect(player.body.indexOf("System actor warning:")).toBeLessThan(
      player.body.indexOf("Type BAN"),
    );
    expect(player.body).toContain('action="/manager/players/ak-17/bans"');
    expect(banned.statusCode).toBe(303);
    expect(banPlayer).toHaveBeenCalledWith({
      playerId: "staff-player",
      targetKey: "ak-17",
      scope: "world",
      roomUrl: null,
      expiresAt: null,
      reason: "Emergency stop",
      confirm: "BAN",
    });
  });

  it("warns about prior conduct reports only when reports name the account", async () => {
    const reported = {
      ...detail,
      conductReportSubjectCount: 2,
      latestConductReportSubjectAt: "2026-07-22T15:00:00.000Z",
    } satisfies PlayerDetail;
    const app = await managerApp(
      service({ getPlayerDetail: async (key) => (key === reported.key ? reported : null) }),
    );

    const response = await app.inject({ method: "GET", url: "/players/ak-17" });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Prior conduct reports:");
    expect(response.body).toContain("2 reports named this account");
    expect(response.body).toContain("Latest report: 7/22/2026, 3:00:00 PM UTC.");
  });

  it("hides Authentik identity creation while its optional authority is unavailable", async () => {
    const app = await managerApp(
      service({
        listPlayers: async () => ({
          ...roster,
          identityAvailability: "disabled",
          identityError: null,
        }),
      }),
    );
    const response = await app.inject({ method: "GET", url: "/players" });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("The sign-in server isn't connected to this page");
    expect(response.body).not.toContain("Create staff identity");
    expect(response.body).toContain('action="/manager/players/ak-17/permissions"');
  });

  it("routes source lint repairs to source-connection controls when a target exists", async () => {
    const app = await managerApp(
      service({
        listLint: async () => ({
          findings: [
            {
              id: "outside-connection-mismatch:17",
              code: "outside-connection-mismatch",
              severity: "danger",
              title: "Guild connection mismatch",
              detail: "The source identifier differs.",
              playerKeys: ["ak-17"],
              repairKey: "ak-17",
            },
            {
              id: "orphan-source-connection:31",
              code: "orphan-source-connection",
              severity: "danger",
              title: "Orphan connection with target",
              detail: "A related identity can be inspected.",
              playerKeys: ["ak-18"],
              repairKey: null,
            },
            {
              id: "orphan-source-connection:32",
              code: "orphan-source-connection",
              severity: "danger",
              title: "Orphan connection without target",
              detail: "No related identity exists.",
              playerKeys: [],
              repairKey: null,
            },
          ],
          identityAvailability: "available",
          identityError: null,
        }),
      }),
    );

    const response = await app.inject({ method: "GET", url: "/players/lint" });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('href="/manager/players/ak-17#source-connections"');
    expect(response.body).toContain('href="/manager/players/ak-18#source-connections"');
    expect(response.body).not.toContain('href="/manager/players/ak-17#mt-sync"');
    expect(response.body).toContain("manual Authentik review");
  });

  it("keeps PII search terms out of GET URLs and accepts them only in a POST body", async () => {
    const listPlayers = vi.fn<PlayerManagementService["listPlayers"]>(async () => roster);
    const app = await managerApp(service({ listPlayers }));

    await app.inject({ method: "GET", url: "/players?q=private%40example.test&isNpc=1&page=2" });
    await app.inject({
      method: "POST",
      url: "/players/search",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "q=private%40example.test&isNpc=0&page=2",
    });

    expect(listPlayers.mock.calls[0]?.[0]).toEqual({
      flagged: undefined,
      isNpc: "1",
      page: "2",
      notice: undefined,
    });
    expect(listPlayers.mock.calls[1]?.[0]).toEqual({
      q: "private@example.test",
      flagged: "",
      isNpc: "0",
      page: "2",
    });
  });

  it("prefills a lint-directed merge using only safe identity keys", async () => {
    const app = await managerApp(service());
    const response = await app.inject({
      method: "GET",
      url: "/players/ak-17?survivorKey=ak-17&duplicateKey=ak-18",
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('<details id="merge-duplicate" open>');
    expect(response.body).toContain('name="survivorKey" value="ak-17"');
    expect(response.body).toContain('name="duplicateKey" value="ak-18"');
  });

  it("renders a global report queue with durable target fallbacks and escaped fields", async () => {
    const listReports = vi.fn<PlayerManagementService["listReports"]>(async () => ({
      items: [
        {
          id: "71",
          correlationId: "00000000-0000-4000-8000-000000000071",
          reporterPlayerId: "10000000-0000-4000-8000-000000000017",
          reporterDisplayName: "Reporter <One>",
          targetPlayerId: null,
          targetAuthentikSub: "deleted-duplicate-sub",
          targetDisplayName: null,
          targetKey: null,
          roomUrl: "https://play.example.test/_/global/main.wam?a=<unsafe>",
          reason: "Harassment <script>alert(1)</script>",
          createdAt: "2026-07-22T13:00:00.000Z",
        },
      ],
      truncated: false,
    }));
    const app = await managerApp(service({ listReports }));

    const response = await app.inject({ method: "GET", url: "/players/reports" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(listReports).toHaveBeenCalledOnce();
    expect(response.body).toContain("In-game report queue");
    expect(response.body).toContain("Reporter &lt;One&gt;");
    expect(response.body).toContain("deleted-duplicate-sub");
    expect(response.body).toContain("identity no longer present");
    expect(response.body).toContain("Harassment &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(response.body).not.toContain("<script>alert(1)</script>");
  });

  it("renders enriched audit provenance and selected partial-merge steps only", async () => {
    const audited = {
      ...detail,
      audit: [
        {
          id: "72",
          correlationId: "00000000-0000-4000-8000-000000000072",
          actorPlayerId: "10000000-0000-4000-8000-000000000099",
          actorDisplayName: "GM Operator",
          action: "authentik.user.merge_duplicate",
          outcome: "failed",
          reason: "Repair split identity",
          beforeSummary: ["Duplicate: user 12 · duplicate-sub"],
          afterSummary: [
            "Error code: partial_external_write",
            "Applied steps: source-connection-31-deleted, duplicate-user-deleted",
          ],
          createdAt: "2026-07-22T13:05:00.000Z",
        },
      ],
    } satisfies PlayerDetail;
    const app = await managerApp(
      service({ getPlayerDetail: async (key) => (key === detail.key ? audited : null) }),
    );

    const response = await app.inject({ method: "GET", url: "/players/ak-17" });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("GM Operator");
    expect(response.body).toContain("00000000-0000-4000-8000-000000000072");
    expect(response.body).toContain("source-connection-31-deleted");
    expect(response.body).toContain("duplicate-user-deleted");
    expect(response.body).not.toContain("mtAuthToken");
  });

  it("passes repeated permission controls and the deliberate system actor fields", async () => {
    const updatePermissions = vi.fn<PlayerManagementService["updatePermissions"]>(async () => ({
      ok: true,
      notice: "Permissions updated.",
    }));
    const app = await managerApp(service({ updatePermissions }));
    const body = new URLSearchParams();
    body.append("isStaff", "false");
    body.append("isStaff", "true");
    body.append("isGm", "false");
    body.append("targetIsNpc", "true");
    body.append("expectedUpdatedAt", detail.platform!.updatedAt);
    body.append("reason", "Approved by owner");
    body.append("confirm", "SYSTEM ACTOR");

    const response = await app.inject({
      method: "POST",
      url: "/players/ak-17/permissions",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: body.toString(),
    });

    expect(response.statusCode).toBe(303);
    expect(updatePermissions).toHaveBeenCalledWith({
      playerId: "staff-player",
      targetKey: "ak-17",
      isStaff: true,
      isGm: false,
      isNpc: true,
      expectedUpdatedAt: detail.platform!.updatedAt,
      reason: "Approved by owner",
      confirm: "SYSTEM ACTOR",
    });
  });

  it("rejects a malformed targetIsNpc before calling the permission service", async () => {
    const updatePermissions = vi.fn<PlayerManagementService["updatePermissions"]>();
    const app = await managerApp(service({ updatePermissions }));
    const response = await app.inject({
      method: "POST",
      url: "/players/ak-17/permissions",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        isStaff: "false",
        isGm: "false",
        targetIsNpc: "1",
        expectedUpdatedAt: detail.platform!.updatedAt,
        reason: "Malformed request",
      }).toString(),
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("Invalid permissions");
    expect(updatePermissions).not.toHaveBeenCalled();
  });

  it("keeps the inline NPC filter separate from the permission mutation target", async () => {
    const updated = {
      ...detail,
      platform: {
        ...detail.platform!,
        isStaff: true,
        updatedAt: "2026-07-22T14:00:00.000Z",
      },
    } satisfies PlayerDetail;
    const updatePermissions = vi.fn<PlayerManagementService["updatePermissions"]>(async () => ({
      ok: true,
      notice: "Permissions updated.",
    }));
    const getPlayerDetail = vi.fn<PlayerManagementService["getPlayerDetail"]>(async (key) =>
      key === updated.key ? updated : null,
    );
    const app = await managerApp(service({ updatePermissions, getPlayerDetail }));
    const body = new URLSearchParams();
    body.append("returnTo", "roster");
    body.append("flagged", "1");
    body.append("isNpc", "1");
    body.append("page", "3");
    body.append("expectedUpdatedAt", detail.platform!.updatedAt);
    body.append("isStaff", "false");
    body.append("isStaff", "true");
    body.append("isGm", "false");
    body.append("targetIsNpc", "false");
    body.append("reason", "Approved inline change");

    const response = await app.inject({
      method: "POST",
      url: "/players/ak-17/permissions",
      headers: {
        accept: "text/vnd.mt.row-fragment+html",
        "content-type": "application/x-www-form-urlencoded",
      },
      payload: body.toString(),
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/vnd.mt.row-fragment+html");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body.trim().startsWith("<tr")).toBe(true);
    expect(response.body.trim().endsWith("</tr>")).toBe(true);
    expect(response.body).not.toContain("<html");
    expect(response.body).toContain('name="expectedUpdatedAt" value="2026-07-22T14:00:00.000Z"');
    expect(response.body).toContain('<input type="checkbox" name="isStaff" value="true" checked>');
    expect(response.body).toContain('name="flagged" value="1"');
    expect(response.body).toContain('name="isNpc" value="1"');
    expect(response.body).toContain('name="targetIsNpc" value="false"');
    expect(response.body).toContain('name="page" value="3"');
    expect(getPlayerDetail).toHaveBeenCalledWith("ak-17");
    expect(updatePermissions).toHaveBeenCalledWith({
      playerId: "staff-player",
      targetKey: "ak-17",
      isStaff: true,
      isGm: false,
      isNpc: false,
      expectedUpdatedAt: detail.platform!.updatedAt,
      reason: "Approved inline change",
      confirm: "",
    });
  });

  it("keeps inline permission failures visible in the replacement row", async () => {
    const updatePermissions = vi.fn<PlayerManagementService["updatePermissions"]>(async () => ({
      ok: false,
      statusCode: 409,
      title: "Player changed",
      message: "Reload <before> retrying.",
    }));
    const app = await managerApp(service({ updatePermissions }));
    const response = await app.inject({
      method: "POST",
      url: "/players/ak-17/permissions",
      headers: {
        accept: "text/vnd.mt.row-fragment+html",
        "content-type": "application/x-www-form-urlencoded",
      },
      payload: new URLSearchParams({
        returnTo: "roster",
        expectedUpdatedAt: detail.platform!.updatedAt,
        isStaff: "false",
        isGm: "false",
        targetIsNpc: "false",
        reason: "Approved inline change",
      }).toString(),
    });

    expect(response.statusCode).toBe(409);
    expect(response.headers["content-type"]).toContain("text/vnd.mt.row-fragment+html");
    expect(response.body.trim().startsWith("<tr")).toBe(true);
    expect(response.body).toContain('role="alert"');
    expect(response.body).toContain("Player changed");
    expect(response.body).toContain("Reload &lt;before&gt; retrying.");
    expect(response.body).not.toContain("Reload <before> retrying.");
  });

  it("keeps the inline permission fallback on PRG without a fragment Accept header", async () => {
    const getPlayerDetail = vi.fn<PlayerManagementService["getPlayerDetail"]>();
    const app = await managerApp(service({ getPlayerDetail }));
    const response = await app.inject({
      method: "POST",
      url: "/players/ak-17/permissions",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        returnTo: "roster",
        flagged: "1",
        isNpc: "1",
        page: "3",
        expectedUpdatedAt: detail.platform!.updatedAt,
        isStaff: "false",
        isGm: "false",
        targetIsNpc: "false",
        reason: "Approved inline change",
      }).toString(),
    });

    expect(response.statusCode).toBe(303);
    const location = new URL(response.headers.location!, "https://manager.example.test");
    expect(location.pathname).toBe("/manager/players");
    expect(location.searchParams.get("notice")).toBe("Changed.");
    expect(location.searchParams.get("flagged")).toBe("1");
    expect(location.searchParams.get("isNpc")).toBe("1");
    expect(location.searchParams.get("page")).toBe("3");
    expect(getPlayerDetail).not.toHaveBeenCalled();
  });

  it("passes password-free identity creation only to the GM-gated service", async () => {
    const createIdentity = vi.fn<PlayerManagementService["createIdentity"]>(async () => ({
      ok: true,
      notice: "Identity created.",
      redirectKey: "ak-18",
    }));
    const app = await managerApp(service({ createIdentity }));
    const response = await app.inject({
      method: "POST",
      url: "/players/create",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        username: "new.staff",
        email: "new.staff@example.test",
        displayName: "New Staff",
        reason: "Approved support account",
        confirm: "CREATE",
      }).toString(),
    });

    expect(response.statusCode).toBe(303);
    expect(createIdentity).toHaveBeenCalledWith({
      playerId: "staff-player",
      username: "new.staff",
      email: "new.staff@example.test",
      displayName: "New Staff",
      reason: "Approved support account",
      confirm: "CREATE",
    });
    expect(response.headers.location).toContain("/manager/players/ak-18");
  });

  it("re-renders a failed create on the roster with safe submitted fields preserved", async () => {
    const createIdentity = vi.fn<PlayerManagementService["createIdentity"]>(async () => ({
      ok: false,
      statusCode: 409,
      title: "Identity already exists",
      message: "Reconcile the existing identity first.",
    }));
    const app = await managerApp(service({ createIdentity }));
    const response = await app.inject({
      method: "POST",
      url: "/players/create",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        username: "new.staff",
        email: "new.staff@example.test",
        displayName: "New <Staff>",
        reason: "Owner <approved> & scheduled",
        confirm: "CREATE",
      }).toString(),
    });

    expect(response.statusCode).toBe(409);
    expect(response.body).toContain('href="/manager/players" aria-current="page">Players</a>');
    expect(response.body).toContain("Identity already exists");
    expect(response.body).toContain("<details open>");
    expect(response.body).toContain('name="username" value="new.staff"');
    expect(response.body).toContain('name="email" value="new.staff@example.test"');
    expect(response.body).toContain('name="displayName" value="New &lt;Staff&gt;"');
    expect(response.body).toContain("Owner &lt;approved&gt; &amp; scheduled</textarea>");
    expect(response.body).toContain('<input name="confirm" autocomplete="off" required>');
    expect(response.body).not.toContain('name="confirm" value="CREATE"');
  });

  it("keeps an unknown delete outcome visible on the stable roster after the target vanishes", async () => {
    const deleteIdentity = vi.fn<PlayerManagementService["deleteIdentity"]>(async () => ({
      ok: false,
      statusCode: 503,
      title: "Change applied; audit incomplete",
      message: "The external identity may be gone, but its success audit could not be recorded.",
      partial: true,
    }));
    const app = await managerApp(
      service({
        deleteIdentity,
        getPlayerDetail: async () => null,
      }),
    );
    const response = await app.inject({
      method: "POST",
      url: "/players/ak-17/delete",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "reason=Remove+duplicate&confirm=DELETE",
    });

    expect(response.statusCode).toBe(503);
    expect(response.body).toContain("Change applied; audit incomplete");
    expect(response.body).toContain("The external identity may be gone");
    expect(response.body).toContain("Stop and reconcile before retrying.");
    expect(response.body).toContain("Player &lt;One&gt;");
    expect(response.body).not.toContain("No such player identity.");
  });

  it("re-renders a failed mutation and does not lose the manager chrome", async () => {
    const unlinkSource = vi.fn<PlayerManagementService["unlinkSource"]>(async () => ({
      ok: false,
      statusCode: 502,
      title: "Authentik change failed",
      message: "Upstream refused the unlink.",
    }));
    const app = await managerApp(service({ unlinkSource }));
    const response = await app.inject({
      method: "POST",
      url: "/players/ak-17/sources/31/unlink",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "reason=incident+repair",
    });

    expect(response.statusCode).toBe(502);
    expect(response.body).toContain("Authentik change failed");
    expect(response.body).toContain('href="/manager/players" aria-current="page">Players</a>');
    expect(unlinkSource).toHaveBeenCalledWith(
      expect.objectContaining({ playerId: "staff-player", targetKey: "ak-17", connectionPk: 31 }),
    );
  });

  it("rejects malformed ban expiry before calling the service", async () => {
    const banPlayer = vi.fn<PlayerManagementService["banPlayer"]>();
    const app = await managerApp(service({ banPlayer }));
    const response = await app.inject({
      method: "POST",
      url: "/players/ak-17/bans",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "scope=world&expiresAt=not-a-date&reason=test&confirm=BAN",
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("Invalid ban");
    expect(banPlayer).not.toHaveBeenCalled();
  });

  it("enables a live kick only for a player who is online", async () => {
    const liveDetail = {
      ...detail,
      presence: {
        state: "online",
        roomUrl: "https://play.example.test/_/global/main.wam",
        observedAt: "2026-07-22T12:01:00.000Z",
        source: "game-live",
      },
    } as PlayerDetail;
    const app = await managerApp(
      service({ getPlayerDetail: async (key) => (key === liveDetail.key ? liveDetail : null) }),
    );
    const response = await app.inject({ method: "GET", url: "/players/ak-17" });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("online now");
    expect(response.body).toContain('action="/manager/players/ak-17/kick"');
    expect(response.body).toContain("Type KICK");
    expect(response.body).not.toContain("Kick unavailable");
  });

  it("stops and restores out-of-character chat, and says which holds", async () => {
    const silenceChat = vi.fn<PlayerManagementService["silenceChat"]>(async () => ({
      ok: true,
      notice: "Stopped.",
    }));
    const liftChatSilence = vi.fn<PlayerManagementService["liftChatSilence"]>(async () => ({
      ok: true,
      notice: "Lifted.",
    }));
    const app = await managerApp(service({ silenceChat, liftChatSilence }));
    const post = (length: string) =>
      app.inject({
        method: "POST",
        url: "/players/ak-17/chat/silence",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: `length=${length}&reason=Spam`,
      });
    await post("day");
    await post("none");
    const change = { targetKey: "ak-17", reason: "Spam" };
    expect(silenceChat).toHaveBeenCalledWith(expect.objectContaining({ ...change, length: "day" }));
    expect(liftChatSilence).toHaveBeenCalledWith(expect.objectContaining(change));
    expect((await app.inject({ method: "GET", url: "/players/ak-17" })).body).toContain(
      "Stop them writing",
    );

    const silenced = await managerApp(
      service({
        getPlayerDetail: async () => ({
          ...detail,
          chatSilence: { until: null, reason: "Spam <b>" },
        }),
      }),
    );
    const page = (await silenced.inject({ method: "GET", url: "/players/ak-17" })).body;
    expect(page).toContain("until lifted");
    expect(page).toContain("Spam &lt;b&gt;");
    expect(page).toContain("Let them write again");
  });

  it("passes a kick through with the authenticated actor", async () => {
    const kickPlayer = vi.fn<PlayerManagementService["kickPlayer"]>(async () => ({
      ok: true,
      notice: "Kicked.",
    }));
    const app = await managerApp(service({ kickPlayer }));

    const response = await app.inject({
      method: "POST",
      url: "/players/ak-17/kick",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload:
        "roomUrl=https%3A%2F%2Fplay.example.test%2F_%2Fglobal%2Fmain.wam&reason=incident&confirm=KICK",
    });

    expect(response.statusCode).toBe(303);
    expect(kickPlayer).toHaveBeenCalledWith({
      playerId: "staff-player",
      targetKey: "ak-17",
      roomUrl: "https://play.example.test/_/global/main.wam",
      reason: "incident",
      confirm: "KICK",
    });
  });
});
