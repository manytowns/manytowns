import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiConfig } from "../../config.ts";
import { getCatalog } from "../../lpc-catalog.ts";
import { managerLayout, managerPageMessage } from "./pages.ts";
import {
  AVATAR_ASSET_ADMIN_BASE_PATH,
  normalizeAvatarAssetListQuery,
  parseAvatarAssetBulkForm,
  parseAvatarAssetDeleteDraftForm,
  parseAvatarAssetLicenseForm,
  parseAvatarAssetMetadataForm,
  parseAvatarAssetTransitionForm,
  type AvatarAssetAdminService,
  type AvatarAssetBulkRequest,
  type AvatarAssetDeleteDraftForm,
  type AvatarAssetListQuery,
  type AvatarAssetMutationResult,
  type AvatarAssetReasonedTransition,
  type AvatarAssetSummary,
  type AvatarAssetTransition,
  type AvatarAssetTransitionForm,
} from "./avatar-assets.ts";
import {
  avatarAssetBackQuery,
  avatarAssetListHref,
  renderAvatarBulkDisableConfirmation,
  renderAvatarAssetDetail,
  renderAvatarAssetList,
  renderAvatarAssetRow,
  type AvatarAssetBulkFailureNotice,
  type AvatarAssetBulkNotice,
  type AvatarAssetDetailNoticeQuery,
  type AvatarAssetSubmittedForm,
} from "./avatar-assets-page.ts";
import { registerRegistryAuditRoutes } from "./registry-audit-routes.ts";

/**
 * Content type of the SSR partial row-swap contract: forms marked
 * data-swap-row fetch with this Accept value and swap the returned <tr> in
 * place. Requests without the header keep the existing PRG redirects.
 */
const ROW_FRAGMENT_CONTENT_TYPE = "text/vnd.mt.row-fragment+html";

function wantsRowFragment(request: FastifyRequest): boolean {
  const accept = request.headers.accept;
  return typeof accept === "string" && accept.includes(ROW_FRAGMENT_CONTENT_TYPE);
}

interface ManagerStaffRequest extends FastifyRequest {
  staffPlayer: {
    id: string;
    authentikSub: string;
    isStaff: boolean;
    isGm: boolean;
  };
}

function actorPlayerId(request: FastifyRequest): string {
  const actor = (request as ManagerStaffRequest).staffPlayer;
  if (!actor?.id) {
    throw new Error(
      "avatar asset routes must be registered inside the authenticated manager scope",
    );
  }
  return actor.id;
}

function noStore(reply: FastifyReply): FastifyReply {
  return reply.header("Cache-Control", "no-store");
}

function createConcurrencyLimiter(limit: number) {
  let active = 0;
  const waiters: Array<() => void> = [];

  const enter = async (): Promise<void> => {
    if (active < limit) {
      active += 1;
      return;
    }
    await new Promise<void>((resolve) => waiters.push(resolve));
  };

  const leave = (): void => {
    const next = waiters.shift();
    if (next) {
      next();
      return;
    }
    active -= 1;
  };

  return async <T>(operation: () => Promise<T>): Promise<T> => {
    await enter();
    try {
      return await operation();
    } finally {
      leave();
    }
  };
}

function avatarPreviewInput(manifestKey: string): {
  stem: string;
  bodyType: string;
  color: string;
  skinTint: string;
  size: string;
} | null {
  const items = getCatalog().items;
  if (!Object.hasOwn(items, manifestKey)) return null;
  const item = items[manifestKey]!;
  const bodyType = item.supportedBodyTypes.includes("male") ? "male" : item.supportedBodyTypes[0];
  if (!bodyType) return null;
  const skinTint = "light";
  return {
    stem: manifestKey,
    bodyType,
    color: item.matchBodyColor ? skinTint : (item.variants[0] ?? ""),
    skinTint,
    size: "96",
  };
}

interface AvatarAssetTransitionQuery extends AvatarAssetListQuery {
  returnTo?: string;
  back?: string;
}

interface AvatarAssetBackQuery {
  back?: string;
}

interface AvatarAssetListRouteQuery extends AvatarAssetListQuery {
  changeError?: string;
  bulkReport?: string | string[];
}

function formText(value: unknown): string {
  // Repeated keys arrive as arrays from the scope's urlencoded parser; scalar
  // fields take the last value (the browser's final occurrence wins).
  if (Array.isArray(value)) {
    const last = value[value.length - 1];
    return typeof last === "string" ? last : "";
  }
  return typeof value === "string" ? value : "";
}

async function mutationFailure(
  reply: FastifyReply,
  config: ApiConfig,
  service: AvatarAssetAdminService,
  id: string,
  result: Exclude<AvatarAssetMutationResult, { ok: true }>,
  submitted: AvatarAssetSubmittedForm,
  back = "",
): Promise<FastifyReply> {
  if (result.statusCode === 403 || result.statusCode === 404) {
    return noStore(reply)
      .code(result.statusCode)
      .type("text/html")
      .send(managerPageMessage(config, result.title, result.message, "avatars"));
  }
  const asset = await service.getAvatarDetail(id);
  if (!asset) {
    return noStore(reply)
      .code(404)
      .type("text/html")
      .send(
        managerPageMessage(
          config,
          "Asset not found",
          "No such avatar asset registry row.",
          "avatars",
        ),
      );
  }
  return noStore(reply)
    .code(result.statusCode)
    .type("text/html")
    .send(
      managerLayout(
        config,
        `Manage ${asset.displayName}`,
        renderAvatarAssetDetail(asset, back ? { back } : {}, { error: result, submitted }),
        { current: "avatars" },
      ),
    );
}

function invalidForm(
  reply: FastifyReply,
  config: ApiConfig,
  service: AvatarAssetAdminService,
  id: string,
  message: string,
  submitted: AvatarAssetSubmittedForm,
  back = "",
): Promise<FastifyReply> {
  return mutationFailure(
    reply,
    config,
    service,
    id,
    { ok: false, statusCode: 400, title: "Invalid asset change", message },
    submitted,
    back,
  );
}

function detailRedirect(reply: FastifyReply, id: string, query: string, back = ""): FastifyReply {
  const backSuffix = back ? `&back=${encodeURIComponent(back)}` : "";
  return noStore(reply).redirect(
    `/manager${AVATAR_ASSET_ADMIN_BASE_PATH}/${encodeURIComponent(id)}?${query}${backSuffix}`,
  );
}

function listRedirect(
  reply: FastifyReply,
  query: AvatarAssetTransitionQuery,
  refreshed: boolean,
): FastifyReply {
  const filter = normalizeAvatarAssetListQuery(query);
  const target = new URL(avatarAssetListHref(filter, filter.page), "http://manager.local");
  if (!refreshed) target.searchParams.set("refreshPending", "1");
  return noStore(reply).redirect(`${target.pathname}${target.search}`);
}

type QuickActionError = "invalid" | "conflict" | "failed";

function quickActionError(
  value: string | undefined,
): { title: string; message: string } | undefined {
  if (value === "invalid") {
    return { title: "Invalid quick action", message: "The action was not applied." };
  }
  if (value === "conflict") {
    return { title: "Asset changed", message: "The action was not applied to the stale version." };
  }
  if (value === "failed") {
    return { title: "Quick action failed", message: "The action was not applied." };
  }
  return undefined;
}

function listFailureRedirect(
  reply: FastifyReply,
  query: AvatarAssetTransitionQuery,
  error: QuickActionError,
): FastifyReply {
  const filter = normalizeAvatarAssetListQuery(query);
  const target = new URL(avatarAssetListHref(filter, filter.page), "http://manager.local");
  target.searchParams.set("changeError", error);
  return noStore(reply).code(303).redirect(`${target.pathname}${target.search}`);
}

const AVATAR_BULK_REPORT_TTL_MS = 10 * 60 * 1_000;
const AVATAR_BULK_REPORT_MAX_ENTRIES = 256;
const avatarBulkReports = new Map<
  string,
  { actorPlayerId: string; notice: AvatarAssetBulkNotice; expiresAt: number }
>();

function sweepAvatarBulkReports(now = Date.now()): void {
  for (const [id, report] of avatarBulkReports) {
    if (report.expiresAt <= now) avatarBulkReports.delete(id);
  }
}

function storeAvatarBulkReport(actorPlayerId: string, notice: AvatarAssetBulkNotice): string {
  sweepAvatarBulkReports();
  while (avatarBulkReports.size >= AVATAR_BULK_REPORT_MAX_ENTRIES) {
    const oldest = avatarBulkReports.keys().next().value;
    if (typeof oldest !== "string") break;
    avatarBulkReports.delete(oldest);
  }
  const id = randomUUID();
  avatarBulkReports.set(id, {
    actorPlayerId,
    notice,
    expiresAt: Date.now() + AVATAR_BULK_REPORT_TTL_MS,
  });
  return id;
}

function bulkNoticeFromQuery(
  query: AvatarAssetListRouteQuery,
  actorPlayerId: string,
): AvatarAssetBulkNotice | undefined {
  sweepAvatarBulkReports();
  const id = formText(query.bulkReport);
  if (!id) return undefined;
  const report = avatarBulkReports.get(id);
  return report?.actorPlayerId === actorPlayerId ? report.notice : undefined;
}

/** Mirrors the row quick-action gating before delegating to the guarded service. */
function bulkTransitionSkipReason(
  asset: AvatarAssetSummary,
  action: "publish" | "enable" | "disable",
): string | null {
  const status =
    asset.availabilityState === "retired"
      ? "retired"
      : asset.moderationState === "draft" || asset.availabilityState === "draft"
        ? "draft"
        : asset.availabilityState === "disabled"
          ? "disabled"
          : "live";
  if (action === "disable") return status === "live" ? null : `not live (${status})`;
  if (asset.healthStatus !== "healthy") return `blocked by ${asset.healthStatus} health`;
  if (action === "publish") {
    return status === "draft"
      ? null
      : status === "live"
        ? "already published"
        : `not a draft (${status})`;
  }
  return status === "disabled"
    ? null
    : status === "live"
      ? "already enabled"
      : `not disabled (${status})`;
}

/** Applies against current state through the audited single-asset service methods. */
async function applyAvatarBulkAction(
  service: AvatarAssetAdminService,
  asset: AvatarAssetSummary,
  request: AvatarAssetBulkRequest,
  actorId: string,
): Promise<string | null> {
  if (request.action === "publish" || request.action === "enable" || request.action === "disable") {
    const skip = bulkTransitionSkipReason(asset, request.action);
    if (skip) return skip;
    const result = await service.transitionAvatar({
      id: asset.id,
      actorPlayerId: actorId,
      expectedVersion: asset.version,
      action: request.action,
    });
    if (result.ok) return null;
    if (result.statusCode === 409) return "changed concurrently";
    return result.message;
  }
  const metadata = {
    id: asset.id,
    actorPlayerId: actorId,
    expectedVersion: asset.version,
    displayName: asset.displayName,
    presentationCategory: asset.presentationCategory,
    tags: asset.tags,
    tier: asset.tier,
  };
  if (request.action === "set-category") {
    if (asset.presentationCategory === request.category) return "already in category";
    metadata.presentationCategory = request.category;
  } else if (request.action === "add-search-tag") {
    const lowered = request.tag.toLowerCase();
    if (asset.tags.some((tag) => tag.toLowerCase() === lowered)) return "already tagged";
    if (asset.tags.length >= 32) return "tag limit reached";
    metadata.tags = [...asset.tags, request.tag];
  } else {
    if (asset.tier === request.tier) return "already in tier";
    metadata.tier = request.tier;
  }
  const result = await service.updateAvatarMetadata(metadata);
  if (result.ok) return null;
  return result.statusCode === 409 ? "changed concurrently" : result.message;
}

/**
 * Register directly on the existing manager scope, after its trusted-identity,
 * browser-origin, and staff/GM preHandler. This module intentionally defines no
 * parallel authentication or form parser.
 */
export function registerAvatarAssetAdminRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  service: AvatarAssetAdminService,
  onPolicyChanged: () => Promise<boolean> = async () => true,
): void {
  if (service.registryAuditFeed) {
    registerRegistryAuditRoutes(app, config, service.registryAuditFeed);
  }
  // The avatar service intentionally rejects renders above its two-slot default.
  // Queue manager thumbnails here so a list-page burst cannot turn that healthy
  // backpressure into permanent browser-side "unavailable" placeholders.
  const withAvatarPreviewSlot = createConcurrencyLimiter(2);
  const policyChanged = async (): Promise<boolean> => {
    try {
      const refreshed = await onPolicyChanged();
      if (refreshed) return true;
    } catch {
      // Report below without exposing the internal endpoint or credential.
    }
    app.log.warn("avatar policy cache invalidation is pending after a committed mutation");
    return false;
  };
  const refreshQuery = (query: string, refreshed: boolean): string =>
    refreshed ? query : `${query}&refreshPending=1`;

  // Staff review must still render layers that are draft, disabled, retired, or
  // above the current actor's creator tier. Keep this proxy inside the manager
  // gate, validate against the immutable catalog, and never expose the internal
  // avatar-service credential to the browser.
  app.get<{ Params: { manifestKey: string } }>(
    `${AVATAR_ASSET_ADMIN_BASE_PATH}/preview/:manifestKey`,
    async (request, reply) => {
      noStore(reply);
      const input = avatarPreviewInput(request.params.manifestKey);
      if (!input) return reply.code(404).send("no preview");
      const query = new URLSearchParams(input);
      const previewSignal = AbortSignal.timeout(10000);
      try {
        const preview = await withAvatarPreviewSlot(async () => {
          const response = await fetch(
            `${config.avatarDeriveUrl.replace(/\/$/u, "")}/item-preview?${query}`,
            {
              headers: { authorization: config.avatarInternalToken },
              signal: previewSignal,
            },
          );
          if (response.status === 404) return { status: 404 as const };
          if (!response.ok) return { status: 502 as const };
          return { status: 200 as const, body: Buffer.from(await response.arrayBuffer()) };
        });
        if (preview.status === 404) return reply.code(404).send("no preview");
        if (preview.status === 502) return reply.code(502).send("preview failed");
        return reply.type("image/png").send(preview.body);
      } catch {
        return reply.code(504).send("preview timeout");
      }
    },
  );

  app.get<{ Querystring: AvatarAssetListRouteQuery }>(
    AVATAR_ASSET_ADMIN_BASE_PATH,
    async (request, reply) => {
      const filter = normalizeAvatarAssetListQuery(request.query);
      const result = await service.listAvatars(filter);
      return noStore(reply)
        .type("text/html")
        .send(
          managerLayout(
            config,
            "Avatars",
            renderAvatarAssetList(result, filter, {
              ...request.query,
              error: quickActionError(request.query.changeError),
              bulk: bulkNoticeFromQuery(request.query, actorPlayerId(request)),
            }),
            { current: "avatars" },
          ),
        );
    },
  );

  app.post<{
    Body: Parameters<typeof parseAvatarAssetBulkForm>[0];
    Querystring: AvatarAssetListQuery;
  }>(`${AVATAR_ASSET_ADMIN_BASE_PATH}/bulk`, async (request, reply) => {
    const parsed = parseAvatarAssetBulkForm(request.body ?? {});
    if (!parsed.ok) return listFailureRedirect(reply, request.query, "invalid");
    const currentAssets = await service.getAvatarsForBulk(parsed.value.ids);
    const currentById = new Map(currentAssets.map((asset) => [asset.id, asset]));
    if (parsed.value.request.action === "disable" && formText(request.body?.confirm) !== "1") {
      const filter = normalizeAvatarAssetListQuery(request.query);
      return noStore(reply)
        .type("text/html")
        .send(
          managerLayout(
            config,
            "Confirm bulk avatar disable",
            renderAvatarBulkDisableConfirmation(currentAssets, parsed.value.ids, filter),
            { current: "avatars" },
          ),
        );
    }
    const actorId = actorPlayerId(request);
    let updated = 0;
    const skipReasons = new Map<string, number>();
    const failures: AvatarAssetBulkFailureNotice[] = [];
    for (const id of parsed.value.ids) {
      const current = currentById.get(id);
      const outcome = current
        ? await applyAvatarBulkAction(service, current, parsed.value.request, actorId)
        : "avatar not found";
      if (outcome === null) updated += 1;
      else {
        skipReasons.set(outcome, (skipReasons.get(outcome) ?? 0) + 1);
        failures.push({
          id,
          ...(current
            ? { manifestKey: current.manifestKey, displayName: current.displayName }
            : {}),
          reason: outcome,
        });
      }
    }
    let skipped = 0;
    let dominantReason: string | undefined;
    let dominantCount = 0;
    for (const [reason, count] of skipReasons) {
      skipped += count;
      if (count > dominantCount) {
        dominantReason = reason;
        dominantCount = count;
      }
    }
    const affectsPolicy = parsed.value.request.action !== "add-search-tag";
    const refreshed = updated > 0 && affectsPolicy ? await policyChanged() : true;
    const filter = normalizeAvatarAssetListQuery(request.query);
    const target = new URL(avatarAssetListHref(filter, filter.page), "http://manager.local");
    const reportId = storeAvatarBulkReport(actorId, {
      updated,
      skipped,
      ...(dominantReason ? { reason: dominantReason } : {}),
      failures,
    });
    target.searchParams.set("bulkReport", reportId);
    if (!refreshed) target.searchParams.set("refreshPending", "1");
    return noStore(reply).code(303).redirect(`${target.pathname}${target.search}`);
  });

  app.get<{ Params: { id: string }; Querystring: AvatarAssetDetailNoticeQuery }>(
    `${AVATAR_ASSET_ADMIN_BASE_PATH}/:id`,
    async (request, reply) => {
      const asset = await service.getAvatarDetail(request.params.id);
      if (!asset) {
        return noStore(reply)
          .code(404)
          .type("text/html")
          .send(
            managerPageMessage(
              config,
              "Asset not found",
              "No such avatar asset registry row.",
              "avatars",
            ),
          );
      }
      return noStore(reply)
        .type("text/html")
        .send(
          managerLayout(
            config,
            `Manage ${asset.displayName}`,
            renderAvatarAssetDetail(asset, request.query),
            { current: "avatars" },
          ),
        );
    },
  );

  app.post<{
    Params: { id: string };
    Body: Parameters<typeof parseAvatarAssetMetadataForm>[0];
    Querystring: AvatarAssetBackQuery;
  }>(`${AVATAR_ASSET_ADMIN_BASE_PATH}/:id/metadata`, async (request, reply) => {
    const back = avatarAssetBackQuery(request.query.back);
    const submitted: AvatarAssetSubmittedForm = {
      form: "metadata",
      displayName: formText(request.body?.displayName),
      presentationCategory: formText(request.body?.presentationCategory),
      tags: formText(request.body?.tags),
      tier: formText(request.body?.tier),
    };
    const parsed = parseAvatarAssetMetadataForm(request.body ?? {});
    if (!parsed.ok) {
      return invalidForm(reply, config, service, request.params.id, parsed.error, submitted, back);
    }
    const before = await service.getAvatarDetail(request.params.id);
    const result = await service.updateAvatarMetadata({
      id: request.params.id,
      actorPlayerId: actorPlayerId(request),
      ...parsed.value,
    });
    if (!result.ok) {
      return mutationFailure(reply, config, service, request.params.id, result, submitted, back);
    }
    const affectsPolicy =
      !before ||
      before.presentationCategory !== parsed.value.presentationCategory ||
      before.tier !== parsed.value.tier;
    const refreshed = affectsPolicy ? await policyChanged() : true;
    return detailRedirect(reply, request.params.id, refreshQuery("saved=1", refreshed), back);
  });

  app.post<{
    Params: { id: string };
    Body: Parameters<typeof parseAvatarAssetLicenseForm>[0];
    Querystring: AvatarAssetBackQuery;
  }>(`${AVATAR_ASSET_ADMIN_BASE_PATH}/:id/license`, async (request, reply) => {
    const back = avatarAssetBackQuery(request.query.back);
    const submitted: AvatarAssetSubmittedForm = {
      form: "license",
      licenseKind: formText(request.body?.kind),
      value: formText(request.body?.value),
    };
    const parsed = parseAvatarAssetLicenseForm(request.body ?? {});
    if (!parsed.ok) {
      return invalidForm(reply, config, service, request.params.id, parsed.error, submitted, back);
    }
    const result = await service.addAvatarLicense({
      id: request.params.id,
      actorPlayerId: actorPlayerId(request),
      ...parsed.value,
    });
    if (!result.ok) {
      return mutationFailure(reply, config, service, request.params.id, result, submitted, back);
    }
    return detailRedirect(reply, request.params.id, "licenseAdded=1", back);
  });

  const registerTransition = (
    action: AvatarAssetTransition,
    reasonFor?: AvatarAssetReasonedTransition,
  ) => {
    app.post<{
      Params: { id: string };
      Body: AvatarAssetTransitionForm;
      Querystring: AvatarAssetTransitionQuery;
    }>(`${AVATAR_ASSET_ADMIN_BASE_PATH}/:id/${action}`, async (request, reply) => {
      const back = avatarAssetBackQuery(request.query.back);
      const submitted: AvatarAssetSubmittedForm = {
        form: "transition",
        action,
        reason: formText(request.body?.reason),
      };
      const parsed = parseAvatarAssetTransitionForm(request.body ?? {}, reasonFor);
      if (!parsed.ok) {
        if (request.query.returnTo === "list") {
          return listFailureRedirect(reply, request.query, "invalid");
        }
        return invalidForm(
          reply,
          config,
          service,
          request.params.id,
          parsed.error,
          submitted,
          back,
        );
      }
      const result = await service.transitionAvatar({
        id: request.params.id,
        actorPlayerId: actorPlayerId(request),
        action,
        ...parsed.value,
      });
      if (!result.ok) {
        if (
          request.query.returnTo === "list" &&
          result.statusCode !== 403 &&
          result.statusCode !== 404
        ) {
          return listFailureRedirect(
            reply,
            request.query,
            result.statusCode === 409 ? "conflict" : "failed",
          );
        }
        return mutationFailure(reply, config, service, request.params.id, result, submitted, back);
      }
      const refreshed = await policyChanged();
      if (request.query.returnTo === "list") {
        // Row-swap contract: only successful list quick actions with the fragment
        // Accept header get a bare <tr>; a pending cache refresh falls back to the
        // redirect so the full page can surface the refreshPending notice.
        if (refreshed && wantsRowFragment(request)) {
          const fresh = await service.getAvatarDetail(request.params.id);
          if (fresh) {
            const filter = normalizeAvatarAssetListQuery(request.query);
            return noStore(reply)
              .type(ROW_FRAGMENT_CONTENT_TYPE)
              .send(renderAvatarAssetRow(fresh, filter));
          }
        }
        return listRedirect(reply, request.query, refreshed);
      }
      return detailRedirect(
        reply,
        request.params.id,
        refreshQuery(`transition=${encodeURIComponent(action)}`, refreshed),
        back,
      );
    });
  };

  registerTransition("publish");
  registerTransition("enable");
  registerTransition("disable");
  registerTransition("revoke", "revoke");
  registerTransition("retire", "retire");
  registerTransition("restore");

  // POST, never HTTP DELETE: the manager origin guard protects this browser
  // mutation, and the service re-checks staff-source + never-published draft.
  app.post<{
    Params: { id: string };
    Body: AvatarAssetDeleteDraftForm;
    Querystring: AvatarAssetBackQuery;
  }>(`${AVATAR_ASSET_ADMIN_BASE_PATH}/:id/delete`, async (request, reply) => {
    const back = avatarAssetBackQuery(request.query.back);
    const submitted: AvatarAssetSubmittedForm = {
      form: "delete",
      reason: formText(request.body?.reason),
      confirm: formText(request.body?.confirm),
    };
    const parsed = parseAvatarAssetDeleteDraftForm(request.body ?? {});
    if (!parsed.ok) {
      return invalidForm(reply, config, service, request.params.id, parsed.error, submitted, back);
    }
    const result = await service.deleteAvatarDraft({
      id: request.params.id,
      actorPlayerId: actorPlayerId(request),
      ...parsed.value,
    });
    if (!result.ok) {
      return mutationFailure(reply, config, service, request.params.id, result, submitted, back);
    }
    const refreshed = await policyChanged();
    // The deleted row has no detail to return to; restore the saved list context.
    const listQuery = new URLSearchParams(back);
    listQuery.set("deleted", "1");
    if (!refreshed) listQuery.set("refreshPending", "1");
    return noStore(reply).redirect(`/manager${AVATAR_ASSET_ADMIN_BASE_PATH}?${listQuery}`);
  });
}
