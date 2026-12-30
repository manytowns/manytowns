import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiConfig } from "../../config.ts";
import type { PeopleRules } from "../../game/people.ts";
import type { ModerationAuditService } from "../../moderation-audit.ts";
import {
  normalizePlayerRosterQuery,
  type PlayerManagementService,
  type PlayerMutationResult,
  type PlayerRosterQuery,
} from "../../player-management/types.ts";
import type { PlotClaimLifecycleService } from "../../plot-claim-lifecycle.ts";
import { managerLayout, managerPageMessage } from "./pages.ts";
import {
  renderPlayerDetail,
  renderPlayerLint,
  renderPlayerReports,
  renderPlayerRoster,
  renderPlayerRosterRow,
  type PlayerCreateFormValues,
  type PlayerRosterRenderOptions,
} from "./players-page.ts";

/** Row-swap contract: matches the Accept header the manager shell sends. */
const ROW_FRAGMENT_CONTENT_TYPE = "text/vnd.mt.row-fragment+html";

function wantsRowFragment(request: FastifyRequest): boolean {
  const accept = request.headers.accept;
  return typeof accept === "string" && accept.includes(ROW_FRAGMENT_CONTENT_TYPE);
}

interface ManagerActor {
  id: string;
  isStaff: boolean;
  isGm: boolean;
}

function actor(request: FastifyRequest): ManagerActor {
  const value = request.staffPlayer;
  if (!value?.id) {
    throw new Error("player routes must be registered inside the authenticated manager scope");
  }
  return value;
}

function text(value: unknown): string {
  if (Array.isArray(value)) {
    const last = value[value.length - 1];
    return typeof last === "string" ? last : "";
  }
  return typeof value === "string" ? value : "";
}

const UNSAFE_FORM_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

function safeFormText(value: unknown, maxLength: number): string {
  const candidate = text(value).slice(0, maxLength);
  return UNSAFE_FORM_CONTROLS.test(candidate) ? "" : candidate;
}

function createFormValues(body: Record<string, unknown>): PlayerCreateFormValues {
  return {
    username: safeFormText(body.username, 80),
    email: safeFormText(body.email, 254),
    displayName: safeFormText(body.displayName, 150),
    reason: safeFormText(body.reason, 2_000),
  };
}

function formBoolean(value: unknown): boolean | null {
  const normalized = text(value);
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return null;
}

function noStore(reply: FastifyReply): FastifyReply {
  return reply.header("Cache-Control", "no-store");
}

function playerPath(key: string): string {
  return `/manager/players/${encodeURIComponent(key)}`;
}

function noticeRedirect(reply: FastifyReply, key: string, notice: string): FastifyReply {
  return noStore(reply)
    .code(303)
    .redirect(`${playerPath(key)}?notice=${encodeURIComponent(notice)}`);
}

function rosterNoticeRedirect(
  reply: FastifyReply,
  body: Record<string, unknown>,
  notice: string,
): FastifyReply {
  const state = normalizePlayerRosterQuery({
    flagged: text(body.flagged),
    isNpc: text(body.isNpc),
    page: text(body.page),
  });
  const query = new URLSearchParams({ notice });
  if (state.flagged) query.set("flagged", "1");
  if (state.isNpc !== null) query.set("isNpc", state.isNpc ? "1" : "0");
  if (state.page > 1) query.set("page", String(state.page));
  return noStore(reply).code(303).redirect(`/manager/players?${query}`);
}

function parseExpiry(value: unknown): Date | null | "invalid" {
  const raw = text(value).trim();
  if (!raw) return null;
  const parsed = new Date(/(?:Z|[+-]\d\d:\d\d)$/u.test(raw) ? raw : `${raw}Z`);
  return Number.isFinite(parsed.getTime()) ? parsed : "invalid";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function plotClaimError(
  statusCode: 400 | 403 | 404 | 409 | 503,
  message: string,
): Exclude<PlayerMutationResult, { ok: true }> {
  return {
    ok: false,
    statusCode,
    title:
      statusCode === 400
        ? "Invalid plot revoke"
        : statusCode === 403
          ? "Plot revoke not authorized"
          : "Plot revoke did not complete",
    message,
  };
}

function plotClaimFailure(error: unknown): Exclude<PlayerMutationResult, { ok: true }> {
  const candidate =
    typeof error === "object" && error !== null
      ? (error as { statusCode?: unknown; publicMessage?: unknown })
      : null;
  const statusCode =
    candidate?.statusCode === 400 ||
    candidate?.statusCode === 403 ||
    candidate?.statusCode === 404 ||
    candidate?.statusCode === 409 ||
    candidate?.statusCode === 503
      ? candidate.statusCode
      : 503;
  const serviceMessage =
    typeof candidate?.publicMessage === "string" && candidate.publicMessage.length <= 500
      ? candidate.publicMessage
      : null;
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : null;
  const codeMessage =
    code === "plot_claim_not_found"
      ? "The active plot claim no longer belongs to this player. Reload the player before retrying."
      : code === "moderator_permission_required"
        ? "Current staff authority does not permit this plot revoke."
        : code === "self_revoke_not_allowed"
          ? "Use the in-game Properties panel to release your own plot."
          : code === "claim_authority_conflict" ||
              code === "claim_owner_changed" ||
              code === "claim_projection_changed"
            ? "Served plot ownership changed; reload the player before retrying."
            : code === "plot_release_unavailable" || code === "claim_projection_invalid"
              ? "Served plot ownership could not be safely updated. Review map-storage health before retrying."
              : null;
  return plotClaimError(
    statusCode,
    serviceMessage ??
      codeMessage ??
      "The plot was not revoked. The attempted action remains in the moderation ledger; review served ownership before retrying.",
  );
}

export function registerPlayerManagementRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  service: PlayerManagementService,
  plotClaims: PlotClaimLifecycleService,
  moderationAudit: ModerationAuditService,
  outsideAccount?: PeopleRules["outsideAccount"],
): void {
  const sendRoster = async (
    reply: FastifyReply,
    query: PlayerRosterQuery,
    staff: ManagerActor,
    options: Omit<PlayerRosterRenderOptions, "isGm"> = {},
    statusCode = 200,
  ): Promise<FastifyReply> => {
    const result = await service.listPlayers(query);
    return noStore(reply)
      .code(statusCode)
      .type("text/html")
      .send(
        managerLayout(
          config,
          "Players",
          renderPlayerRoster(result, query, {
            ...options,
            isGm: staff.isGm,
            onlyHost: config.hasOnlyHost,
          }),
          {
            current: "players",
          },
        ),
      );
  };

  const sendDetail = async (
    reply: FastifyReply,
    key: string,
    staff: ManagerActor,
    notice?: string,
    error?: Exclude<PlayerMutationResult, { ok: true }>,
    mergePrefill?: { survivorKey: string; duplicateKey: string },
  ): Promise<FastifyReply> => {
    const player = await service.getPlayerDetail(key);
    if (!player) {
      if (error) {
        // External delete/merge outcomes can remove the detail target before a
        // critical warning is rendered. Keep that warning on the stable roster
        // instead of replacing it with a generic "not found" page.
        return sendRoster(reply, {}, staff, { error }, error.statusCode);
      }
      return noStore(reply)
        .code(404)
        .type("text/html")
        .send(
          managerPageMessage(config, "Player not found", "No such player identity.", "players"),
        );
    }
    const activePlotClaims = player.platform
      ? await plotClaims.listActiveClaims(player.platform.id)
      : [];
    return noStore(reply)
      .code(error?.statusCode ?? 200)
      .type("text/html")
      .send(
        managerLayout(
          config,
          `Manage ${player.displayName || "player"}`,
          renderPlayerDetail(player, {
            actor: { id: staff.id, isGm: staff.isGm },
            authentikPublicUrl: config.authentikPublicUrl,
            onlyHost: config.hasOnlyHost,
            activePlotClaims,
            mergePrefill,
            accountPanel: await outsideAccount?.panel(player, staff.isGm),
            ...(notice ? { notice } : {}),
            ...(error ? { error } : {}),
          }),
          { current: "players" },
        ),
      );
  };

  const mutationResult = async (
    reply: FastifyReply,
    key: string,
    staff: ManagerActor,
    result: PlayerMutationResult,
  ): Promise<FastifyReply> => {
    if (result.ok) return noticeRedirect(reply, result.redirectKey ?? key, result.notice);
    return sendDetail(reply, key, staff, undefined, result);
  };

  app.get<{ Querystring: PlayerRosterQuery }>("/players", async (request, reply) => {
    // Search terms can be email addresses and therefore must never be reflected
    // from a URL query into application/reverse-proxy logs. GET supports only
    // non-PII view state; searchable roster requests use the POST route below.
    return sendRoster(
      reply,
      {
        flagged: request.query.flagged,
        isNpc: request.query.isNpc,
        page: request.query.page,
        notice: request.query.notice,
      },
      actor(request),
    );
  });

  app.post<{ Body: Record<string, unknown> }>("/players/search", async (request, reply) =>
    sendRoster(
      reply,
      {
        q: text(request.body.q),
        flagged: text(request.body.flagged),
        isNpc: text(request.body.isNpc),
        page: text(request.body.page),
      },
      actor(request),
    ),
  );

  app.post<{ Body: Record<string, unknown> }>("/players/create", async (request, reply) => {
    const staff = actor(request);
    const prefill = createFormValues(request.body);
    const result = await service.createIdentity({
      playerId: staff.id,
      username: text(request.body.username),
      email: text(request.body.email),
      displayName: text(request.body.displayName),
      reason: text(request.body.reason),
      confirm: text(request.body.confirm),
    });
    if (result.ok) return noticeRedirect(reply, result.redirectKey ?? "", result.notice);
    return sendRoster(
      reply,
      {},
      staff,
      { error: result, createOpen: true, createPrefill: prefill },
      result.statusCode,
    );
  });

  app.get("/players/reports", async (_request, reply) => {
    const result = await service.listReports();
    return noStore(reply)
      .type("text/html")
      .send(
        managerLayout(config, "In-game reports", renderPlayerReports(result), {
          current: "players",
        }),
      );
  });

  app.get("/players/lint", async (_request, reply) => {
    const result = await service.listLint();
    return noStore(reply)
      .type("text/html")
      .send(
        managerLayout(config, "Account problems", renderPlayerLint(result), {
          current: "players",
        }),
      );
  });

  app.post<{ Body: Record<string, unknown> }>("/players/merge", async (request, reply) => {
    const staff = actor(request);
    const survivorKey = text(request.body.survivorKey);
    const result = await service.mergeDuplicate({
      playerId: staff.id,
      survivorKey,
      duplicateKey: text(request.body.duplicateKey),
      email: text(request.body.email),
      reason: text(request.body.reason),
      confirm: text(request.body.confirm),
    });
    if (result.ok) return noticeRedirect(reply, result.redirectKey ?? survivorKey, result.notice);
    return sendDetail(reply, survivorKey, staff, undefined, result);
  });

  app.get<{
    Params: { key: string };
    Querystring: { notice?: string; survivorKey?: string; duplicateKey?: string };
  }>("/players/:key", async (request, reply) =>
    sendDetail(
      reply,
      request.params.key,
      actor(request),
      typeof request.query.notice === "string" ? request.query.notice.slice(0, 500) : undefined,
      undefined,
      typeof request.query.survivorKey === "string" &&
        typeof request.query.duplicateKey === "string" &&
        /^(?:ak-[1-9]\d*|db-[0-9a-f-]{36})$/u.test(request.query.survivorKey) &&
        /^(?:ak-[1-9]\d*|db-[0-9a-f-]{36})$/u.test(request.query.duplicateKey) &&
        request.query.survivorKey !== request.query.duplicateKey
        ? {
            survivorKey: request.query.survivorKey,
            duplicateKey: request.query.duplicateKey,
          }
        : undefined,
    ),
  );

  app.post<{ Params: { key: string; claimId: string }; Body: Record<string, unknown> }>(
    "/players/:key/plot-claims/:claimId/revoke",
    async (request, reply) => {
      const staff = actor(request);
      const claimId = request.params.claimId;
      const rawReason = text(request.body.reason);
      const reason = rawReason.trim();
      if (
        !UUID.test(claimId) ||
        !reason ||
        rawReason.length > 2_000 ||
        UNSAFE_FORM_CONTROLS.test(rawReason) ||
        text(request.body.confirm) !== "REVOKE"
      ) {
        return sendDetail(
          reply,
          request.params.key,
          staff,
          undefined,
          plotClaimError(
            400,
            "Enter a reason of at most 2,000 characters and type REVOKE exactly.",
          ),
        );
      }

      const target = await service.getPlayerDetail(request.params.key);
      if (!target?.platform) {
        return sendDetail(
          reply,
          request.params.key,
          staff,
          undefined,
          plotClaimError(404, "The target player or platform identity no longer exists."),
        );
      }

      try {
        await moderationAudit.record({
          actorPlayerId: staff.id,
          action: "plot_claim_revoke_requested",
          subjectKind: "plot_claim",
          subjectId: claimId,
          reason,
          details: { targetPlayerId: target.platform.id },
        });
      } catch {
        return sendDetail(
          reply,
          request.params.key,
          staff,
          undefined,
          plotClaimError(
            503,
            "The moderation audit could not be recorded, so the plot revoke was not started.",
          ),
        );
      }

      try {
        await plotClaims.revokeClaim({
          actorPlayerId: staff.id,
          targetPlayerId: target.platform.id,
          claimId,
          reason,
        });
      } catch (error) {
        return sendDetail(reply, request.params.key, staff, undefined, plotClaimFailure(error));
      }

      return noticeRedirect(
        reply,
        request.params.key,
        "Plot claim revoked. Existing furniture remains in place for recovery.",
      );
    },
  );

  app.post<{
    Params: { key: string; characterId: string };
    Body: Record<string, unknown>;
  }>("/players/:key/characters/:characterId/appearance/reset", async (request, reply) => {
    const staff = actor(request);
    return mutationResult(
      reply,
      request.params.key,
      staff,
      await service.resetCharacterAppearance({
        playerId: staff.id,
        targetKey: request.params.key,
        characterId: request.params.characterId,
        reason: text(request.body.reason),
      }),
    );
  });

  app.post<{ Params: { key: string }; Body: Record<string, unknown> }>(
    "/players/:key/permissions",
    async (request, reply) => {
      const staff = actor(request);
      const sendPermissionRow = async (
        result: PlayerMutationResult,
      ): Promise<FastifyReply | null> => {
        if (!wantsRowFragment(request)) return null;
        const fresh = await service.getPlayerDetail(request.params.key);
        if (!fresh) return null;
        return noStore(reply)
          .code(result.ok ? 200 : result.statusCode)
          .type(ROW_FRAGMENT_CONTENT_TYPE)
          .send(
            renderPlayerRosterRow(
              fresh,
              {
                flagged: text(request.body.flagged),
                isNpc: text(request.body.isNpc),
                page: text(request.body.page),
              },
              {
                isGm: staff.isGm,
                onlyHost: config.hasOnlyHost,
                ...(result.ok ? {} : { error: result }),
              },
            ),
          );
      };
      const isStaff = formBoolean(request.body.isStaff);
      const isGm = formBoolean(request.body.isGm);
      const targetIsNpc = formBoolean(request.body.targetIsNpc);
      if (isStaff === null || isGm === null || targetIsNpc === null) {
        const result = {
          ok: false,
          statusCode: 400,
          title: "Invalid permissions",
          message: "Staff, GM, and system actor states are required.",
        } as const;
        const rowReply = await sendPermissionRow(result);
        return rowReply ?? sendDetail(reply, request.params.key, staff, undefined, result);
      }
      const result = await service.updatePermissions({
        playerId: staff.id,
        targetKey: request.params.key,
        isStaff,
        isGm,
        isNpc: targetIsNpc,
        expectedUpdatedAt: text(request.body.expectedUpdatedAt),
        reason: text(request.body.reason),
        confirm: text(request.body.confirm),
      });
      const rowReply = await sendPermissionRow(result);
      if (rowReply) return rowReply;
      if (result.ok && text(request.body.returnTo) === "roster") {
        return rosterNoticeRedirect(reply, request.body, result.notice);
      }
      return mutationResult(reply, request.params.key, staff, result);
    },
  );

  app.post<{ Params: { key: string }; Body: Record<string, unknown> }>(
    "/players/:key/account/refresh",
    async (request, reply) => {
      const staff = actor(request);
      return mutationResult(
        reply,
        request.params.key,
        staff,
        await service.refreshAccount({
          playerId: staff.id,
          targetKey: request.params.key,
          reason: text(request.body.reason),
        }),
      );
    },
  );

  app.post<{ Params: { key: string }; Body: Record<string, unknown> }>(
    "/players/:key/account/unlink",
    async (request, reply) => {
      const staff = actor(request);
      return mutationResult(
        reply,
        request.params.key,
        staff,
        await service.unlinkAccount({
          playerId: staff.id,
          targetKey: request.params.key,
          reason: text(request.body.reason),
          confirm: text(request.body.confirm),
        }),
      );
    },
  );

  app.post<{ Params: { key: string }; Body: Record<string, unknown> }>(
    "/players/:key/identity",
    async (request, reply) => {
      const staff = actor(request);
      return mutationResult(
        reply,
        request.params.key,
        staff,
        await service.updateIdentity({
          playerId: staff.id,
          targetKey: request.params.key,
          email: text(request.body.email),
          displayName: text(request.body.displayName),
          reason: text(request.body.reason),
        }),
      );
    },
  );

  app.post<{ Params: { key: string }; Body: Record<string, unknown> }>(
    "/players/:key/active",
    async (request, reply) => {
      const staff = actor(request);
      const active = formBoolean(request.body.active);
      if (active === null) {
        return sendDetail(reply, request.params.key, staff, undefined, {
          ok: false,
          statusCode: 400,
          title: "Invalid active state",
          message: "Choose activate or deactivate.",
        });
      }
      return mutationResult(
        reply,
        request.params.key,
        staff,
        await service.setIdentityActive({
          playerId: staff.id,
          targetKey: request.params.key,
          active,
          reason: text(request.body.reason),
          confirm: text(request.body.confirm),
        }),
      );
    },
  );

  app.post<{ Params: { key: string }; Body: Record<string, unknown> }>(
    "/players/:key/sessions/revoke",
    async (request, reply) => {
      const staff = actor(request);
      return mutationResult(
        reply,
        request.params.key,
        staff,
        await service.revokeSessions({
          playerId: staff.id,
          targetKey: request.params.key,
          reason: text(request.body.reason),
          confirm: text(request.body.confirm),
        }),
      );
    },
  );

  app.post<{
    Params: { key: string; connectionPk: string };
    Body: Record<string, unknown>;
  }>("/players/:key/sources/:connectionPk/unlink", async (request, reply) => {
    const staff = actor(request);
    return mutationResult(
      reply,
      request.params.key,
      staff,
      await service.unlinkSource({
        playerId: staff.id,
        targetKey: request.params.key,
        connectionPk: Number(request.params.connectionPk),
        reason: text(request.body.reason),
        confirm: text(request.body.confirm),
      }),
    );
  });

  app.post<{ Params: { key: string }; Body: Record<string, unknown> }>(
    "/players/:key/delete",
    async (request, reply) => {
      const staff = actor(request);
      const result = await service.deleteIdentity({
        playerId: staff.id,
        targetKey: request.params.key,
        reason: text(request.body.reason),
        confirm: text(request.body.confirm),
      });
      if (result.ok) {
        return noStore(reply)
          .code(303)
          .redirect(`/manager/players?notice=${encodeURIComponent(result.notice)}`);
      }
      return sendDetail(reply, request.params.key, staff, undefined, result);
    },
  );

  app.post<{ Params: { key: string }; Body: Record<string, unknown> }>(
    "/players/:key/account/delete",
    async (request, reply) => {
      const staff = actor(request);
      const result = await service.deleteAccount({
        playerId: staff.id,
        targetKey: request.params.key,
        reason: text(request.body.reason),
        confirm: text(request.body.confirm),
      });
      if (result.ok) {
        return noStore(reply)
          .code(303)
          .redirect(`/manager/players?notice=${encodeURIComponent(result.notice)}`);
      }
      return sendDetail(reply, request.params.key, staff, undefined, result);
    },
  );

  app.post<{ Params: { key: string }; Body: Record<string, unknown> }>(
    "/players/:key/bans",
    async (request, reply) => {
      const staff = actor(request);
      const scope = text(request.body.scope);
      const expiry = parseExpiry(request.body.expiresAt);
      if ((scope !== "world" && scope !== "room") || expiry === "invalid") {
        return sendDetail(reply, request.params.key, staff, undefined, {
          ok: false,
          statusCode: 400,
          title: "Invalid ban",
          message: "Choose a valid scope and expiry.",
        });
      }
      return mutationResult(
        reply,
        request.params.key,
        staff,
        await service.banPlayer({
          playerId: staff.id,
          targetKey: request.params.key,
          scope,
          roomUrl: text(request.body.roomUrl) || null,
          expiresAt: expiry,
          reason: text(request.body.reason),
          confirm: text(request.body.confirm),
        }),
      );
    },
  );

  app.post<{ Params: { key: string }; Body: Record<string, unknown> }>(
    "/players/:key/kick",
    async (request, reply) => {
      const staff = actor(request);
      return mutationResult(
        reply,
        request.params.key,
        staff,
        await service.kickPlayer({
          playerId: staff.id,
          targetKey: request.params.key,
          roomUrl: text(request.body.roomUrl),
          reason: text(request.body.reason),
          confirm: text(request.body.confirm),
        }),
      );
    },
  );

  app.post<{ Params: { key: string }; Body: Record<string, unknown> }>(
    "/players/:key/chat/silence",
    async (request, reply) => {
      const staff = actor(request);
      const change = {
        playerId: staff.id,
        targetKey: request.params.key,
        reason: text(request.body.reason),
      };
      const length = text(request.body.length);
      return mutationResult(
        reply,
        request.params.key,
        staff,
        length === "none"
          ? await service.liftChatSilence(change)
          : await service.silenceChat({ ...change, length }),
      );
    },
  );

  app.post<{ Params: { key: string; banId: string }; Body: Record<string, unknown> }>(
    "/players/:key/bans/:banId/lift",
    async (request, reply) => {
      const staff = actor(request);
      return mutationResult(
        reply,
        request.params.key,
        staff,
        await service.unbanPlayer({
          playerId: staff.id,
          targetKey: request.params.key,
          banId: request.params.banId,
          reason: text(request.body.reason),
          confirm: text(request.body.confirm),
        }),
      );
    },
  );
}
