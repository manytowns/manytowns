import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiConfig } from "../../config.ts";
import type { PropPresentationCategory } from "../../asset-registry/prop-taxonomy.ts";
import { managerLayout, managerPageMessage } from "./pages.ts";
import {
  PROP_ASSET_ADMIN_BASE_PATH,
  PROP_ASSET_BULK_ERRORS,
  clipPropAssetBulkReason,
  normalizePropAssetListQuery,
  parsePropAssetBulkForm,
  propAssetBulkErrorCode,
  parsePropAssetLicenseForm,
  parsePropAssetMetadataForm,
  parsePropAssetTransitionForm,
  type PropAssetAdminService,
  type PropAssetBulkAction,
  type PropAssetBulkErrorCode,
  type PropAssetBulkRequest,
  type PropAssetDetail,
  type PropAssetListQuery,
  type PropAssetMutationResult,
  type PropAssetReasonedTransition,
  type PropAssetTransition,
  type PropAssetTransitionForm,
} from "./prop-assets.ts";
import {
  propAssetListHref,
  renderPropAssetDetail,
  renderPropAssetList,
  renderPropAssetRow,
  sanitizePropAssetListContext,
  type PropAssetBulkNotice,
  type PropAssetDetailNoticeQuery,
  type PropAssetSubmittedForm,
} from "./prop-assets-page.ts";

interface ManagerStaffRequest extends FastifyRequest {
  staffPlayer: { id: string; authentikSub: string; isStaff: boolean; isGm: boolean };
}

function actorPlayerId(request: FastifyRequest): string {
  const actor = (request as ManagerStaffRequest).staffPlayer;
  if (!actor?.id) {
    throw new Error("world-prop routes must be registered inside the authenticated manager scope");
  }
  return actor.id;
}

function noStore(reply: FastifyReply): FastifyReply {
  return reply.header("Cache-Control", "no-store");
}

/** Row-swap contract: matches the Accept header the shell script sends. */
const ROW_FRAGMENT_CONTENT_TYPE = "text/vnd.mt.row-fragment+html";

function wantsRowFragment(request: FastifyRequest): boolean {
  const accept = request.headers.accept;
  return typeof accept === "string" && accept.includes(ROW_FRAGMENT_CONTENT_TYPE);
}

interface PropAssetTransitionQuery extends PropAssetListQuery {
  returnTo?: string;
  back?: string;
}

interface PropAssetListRouteQuery extends PropAssetListQuery {
  changeError?: string;
  bulkError?: string;
  driftPage?: string;
  bulkAction?: string;
  bulkUpdated?: string;
  bulkSkipped?: string;
  bulkReason?: string;
}

type PropAssetMetadataBody = Parameters<typeof parsePropAssetMetadataForm>[0];

function formText(value: unknown): string {
  // Repeated keys arrive as arrays from the scope's urlencoded parser; scalar
  // fields take the last value (the browser's final occurrence wins).
  if (Array.isArray(value)) {
    const last = value[value.length - 1];
    return typeof last === "string" ? last : "";
  }
  return typeof value === "string" ? value : "";
}

async function detailView(
  service: PropAssetAdminService,
  id: string,
  categories: readonly PropPresentationCategory[],
): Promise<{
  asset: Awaited<ReturnType<PropAssetAdminService["getPropDetail"]>>;
  categories: readonly PropPresentationCategory[];
}> {
  return { asset: await service.getPropDetail(id), categories };
}

async function mutationFailure(
  reply: FastifyReply,
  config: ApiConfig,
  service: PropAssetAdminService,
  categories: readonly PropPresentationCategory[],
  id: string,
  result: Exclude<PropAssetMutationResult, { ok: true }>,
  submitted: PropAssetSubmittedForm,
  back: string,
): Promise<FastifyReply> {
  if (result.statusCode === 403 || result.statusCode === 404) {
    return noStore(reply)
      .code(result.statusCode)
      .type("text/html")
      .send(managerPageMessage(config, result.title, result.message, "props"));
  }
  const { asset } = await detailView(service, id, categories);
  if (!asset) {
    return noStore(reply)
      .code(404)
      .type("text/html")
      .send(
        managerPageMessage(config, "Prop not found", "No such world-prop registry row.", "props"),
      );
  }
  return noStore(reply)
    .code(result.statusCode)
    .type("text/html")
    .send(
      managerLayout(
        config,
        `Manage ${asset.displayName}`,
        renderPropAssetDetail(asset, {}, { categories, error: result, submitted, back }),
        { current: "props" },
      ),
    );
}

function invalidForm(
  reply: FastifyReply,
  config: ApiConfig,
  service: PropAssetAdminService,
  categories: readonly PropPresentationCategory[],
  id: string,
  message: string,
  submitted: PropAssetSubmittedForm,
  back: string,
): Promise<FastifyReply> {
  return mutationFailure(
    reply,
    config,
    service,
    categories,
    id,
    { ok: false, statusCode: 400, title: "Invalid prop change", message },
    submitted,
    back,
  );
}

function detailRedirect(
  reply: FastifyReply,
  id: string,
  query: string,
  back: string,
): FastifyReply {
  const suffix = back ? `${query}&back=${encodeURIComponent(back)}` : query;
  return noStore(reply).redirect(
    `/manager${PROP_ASSET_ADMIN_BASE_PATH}/${encodeURIComponent(id)}?${suffix}`,
  );
}

function listRedirect(reply: FastifyReply, query: PropAssetTransitionQuery): FastifyReply {
  const filter = normalizePropAssetListQuery(query);
  return noStore(reply).redirect(propAssetListHref(filter, filter.page));
}

type QuickActionError = "invalid" | "conflict" | "failed";

/** A row's own switch or publish button went wrong: say what, and that nothing changed. */
function quickActionError(
  value: string | undefined,
): { title: string; message: string } | undefined {
  if (value === "invalid") {
    return {
      title: "That form was out of date.",
      message: "Nothing was changed. The list below is current; try again.",
    };
  }
  if (value === "conflict") {
    return {
      title: "Someone else had just changed that prop.",
      message: "Nothing was changed. The list below is current; check it and try again.",
    };
  }
  if (value === "failed") {
    return {
      title: "That did not work.",
      message: "Nothing was changed. Try again, and tell an engineer if it keeps happening.",
    };
  }
  return undefined;
}

/** A refused bulk submission names what was missing (the code rides the redirect). */
function bulkFormError(value: string | undefined): { title: string; message: string } | undefined {
  const code = propAssetBulkErrorCode(value);
  return code
    ? { title: "Nothing was changed.", message: PROP_ASSET_BULK_ERRORS[code] }
    : undefined;
}

function listFailureRedirect(
  reply: FastifyReply,
  query: PropAssetListQuery,
  error: QuickActionError,
): FastifyReply {
  const filter = normalizePropAssetListQuery(query);
  const target = new URL(propAssetListHref(filter, filter.page), "http://manager.local");
  target.searchParams.set("changeError", error);
  return noStore(reply).code(303).redirect(`${target.pathname}${target.search}`);
}

function bulkFailureRedirect(
  reply: FastifyReply,
  query: PropAssetListQuery,
  code: PropAssetBulkErrorCode,
): FastifyReply {
  const filter = normalizePropAssetListQuery(query);
  const target = new URL(propAssetListHref(filter, filter.page), "http://manager.local");
  target.searchParams.set("bulkError", code);
  return noStore(reply).code(303).redirect(`${target.pathname}${target.search}`);
}

function positiveInt(value: string | undefined): number | undefined {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

const BULK_ACTIONS: readonly PropAssetBulkAction[] = [
  "publish",
  "enable",
  "disable",
  "set-category",
  "add-search-tag",
  "set-audience-tier",
  "review-spine",
];

/** Every reason a bulk action can leave a prop alone. The result notice is rebuilt
 * from this list, so an address somebody was sent cannot put other words on the page. */
const BULK_SKIP_REASONS = [
  "retired",
  "not published yet",
  "already disabled",
  "already published",
  "already live",
  "changed picture needs approval first",
  "art file is missing",
  "art failed a check",
  "changed by someone else just now",
  "could not be changed",
  "nothing to approve",
  "already in that category",
  "needs moving to a listed category first",
  "already has that tag",
  "already has 32 tags, the most allowed",
  "already set to that audience",
  "no longer in the catalog",
] as const;
type BulkSkipReason = (typeof BULK_SKIP_REASONS)[number];

/** Keeps the "3 already live; 1 retired" parts that are ours and drops anything else. */
function bulkReasonFromQuery(value: unknown): string {
  if (typeof value !== "string") return "";
  return clipPropAssetBulkReason(value)
    .split("; ")
    .filter((part) => {
      const match = /^[1-9]\d{0,2} (.+)$/u.exec(part);
      return match !== null && BULK_SKIP_REASONS.some((reason) => reason === match[1]);
    })
    .join("; ");
}

function bulkNoticeFromQuery(query: PropAssetListRouteQuery): PropAssetBulkNotice | undefined {
  if (query.bulkUpdated === undefined && query.bulkSkipped === undefined) return undefined;
  const updated = positiveInt(query.bulkUpdated);
  const skipped = positiveInt(query.bulkSkipped);
  if (updated === undefined || skipped === undefined) return undefined;
  const reason = bulkReasonFromQuery(query.bulkReason);
  const action = BULK_ACTIONS.find((candidate) => candidate === query.bulkAction);
  return { updated, skipped, ...(action ? { action } : {}), ...(reason ? { reason } : {}) };
}

/** Why a prop that is not healthy cannot be published or enabled, in plain words. */
function unhealthySkipReason(health: PropAssetDetail["healthStatus"]): BulkSkipReason {
  if (health === "pending") return "changed picture needs approval first";
  if (health === "orphaned") return "art file is missing";
  return "art failed a check";
}

/** Mirrors the row quick-action gating: live→disable, disabled+healthy→enable,
 * draft+healthy→publish. Anything else is a skipped (not failed) bulk outcome. */
function bulkTransitionSkipReason(
  asset: PropAssetDetail,
  action: "publish" | "enable" | "disable",
): BulkSkipReason | null {
  const status =
    asset.availabilityState === "retired"
      ? "retired"
      : asset.moderationState === "draft" || asset.availabilityState === "draft"
        ? "draft"
        : asset.availabilityState === "disabled"
          ? "disabled"
          : "live";
  const offReason: BulkSkipReason =
    status === "retired"
      ? "retired"
      : status === "draft"
        ? "not published yet"
        : "already disabled";
  if (action === "disable") return status === "live" ? null : offReason;
  if (asset.healthStatus !== "healthy") return unhealthySkipReason(asset.healthStatus);
  if (action === "publish") {
    return status === "draft" ? null : status === "retired" ? "retired" : "already published";
  }
  return status === "disabled" ? null : status === "live" ? "already live" : offReason;
}

/** Applies one bulk action against CURRENT state via the existing single-asset
 * service calls (which own auditing). Returns null when updated, else a skip reason. */
async function applyPropBulkAction(
  service: PropAssetAdminService,
  asset: PropAssetDetail,
  request: PropAssetBulkRequest,
  actorId: string,
  categories: readonly PropPresentationCategory[],
): Promise<BulkSkipReason | null> {
  const failed = (statusCode: number): BulkSkipReason =>
    statusCode === 409 ? "changed by someone else just now" : "could not be changed";
  if (request.action === "publish" || request.action === "enable" || request.action === "disable") {
    const skip = bulkTransitionSkipReason(asset, request.action);
    if (skip) return skip;
    const result = await service.transitionProp({
      id: asset.id,
      actorPlayerId: actorId,
      expectedVersion: asset.version,
      action: request.action,
    });
    return result.ok ? null : failed(result.statusCode);
  }
  if (request.action === "review-spine") {
    // Same audited single-asset review the detail page posts; only a prop whose
    // spine is actually waiting is touched, so a mixed selection stays honest.
    if (
      asset.healthStatus === "healthy" &&
      asset.reviewedSourceSpineSha256 === asset.currentSourceSpineSha256
    ) {
      return "nothing to approve";
    }
    if (asset.healthStatus === "invalid" || asset.healthStatus === "orphaned") {
      return unhealthySkipReason(asset.healthStatus);
    }
    const result = await service.reviewPropSpine({
      id: asset.id,
      actorPlayerId: actorId,
      expectedVersion: asset.version,
      reason: request.reason,
    });
    return result.ok ? null : failed(result.statusCode);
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
    if (asset.presentationCategory === request.category) return "already in that category";
    metadata.presentationCategory = request.category;
  } else {
    // A save restates the category, and the server takes only listed ones: a prop
    // still filed under an old category has to be moved first. Say so, not "failed".
    if (categories.length && !categories.some(({ id }) => id === asset.presentationCategory)) {
      return "needs moving to a listed category first";
    }
    if (request.action === "add-search-tag") {
      const lowered = request.tag.toLowerCase();
      if (asset.tags.some((tag) => tag.toLowerCase() === lowered)) return "already has that tag";
      if (asset.tags.length >= 32) return "already has 32 tags, the most allowed";
      metadata.tags = [...asset.tags, request.tag];
    } else {
      if (asset.tier === request.tier) return "already set to that audience";
      metadata.tier = request.tier;
    }
  }
  const result = await service.updatePropMetadata(metadata);
  return result.ok ? null : failed(result.statusCode);
}

/** Register inside the manager's existing trusted-identity and origin-checked scope. */
export function registerPropAssetAdminRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  service: PropAssetAdminService,
  categories: readonly PropPresentationCategory[] = [],
): void {
  app.get<{ Querystring: PropAssetListRouteQuery }>(
    PROP_ASSET_ADMIN_BASE_PATH,
    async (request, reply) => {
      const filter = normalizePropAssetListQuery(request.query);
      let result: Awaited<ReturnType<PropAssetAdminService["listProps"]>>;
      try {
        result = await service.listProps(filter);
      } catch {
        request.log.warn("Prop browser list could not be loaded");
        return noStore(reply)
          .code(503)
          .type("text/html")
          .send(
            managerPageMessage(
              config,
              "Props unavailable",
              "The prop list could not be loaded. Reload this page to try again.",
              "props",
            ),
          );
      }
      const driftPage = positiveInt(request.query.driftPage);
      return noStore(reply)
        .type("text/html")
        .send(
          managerLayout(
            config,
            "Props",
            renderPropAssetList(result, filter, {
              categories,
              error:
                bulkFormError(request.query.bulkError) ??
                quickActionError(request.query.changeError),
              driftPage: driftPage && driftPage > 0 ? driftPage : 1,
              bulk: bulkNoticeFromQuery(request.query),
            }),
            { current: "props" },
          ),
        );
    },
  );

  app.get<{ Params: { id: string }; Querystring: PropAssetDetailNoticeQuery }>(
    `${PROP_ASSET_ADMIN_BASE_PATH}/:id`,
    async (request, reply) => {
      const { asset } = await detailView(service, request.params.id, categories);
      if (!asset) {
        return noStore(reply)
          .code(404)
          .type("text/html")
          .send(
            managerPageMessage(
              config,
              "Prop not found",
              "No such world-prop registry row.",
              "props",
            ),
          );
      }
      return noStore(reply)
        .type("text/html")
        .send(
          managerLayout(
            config,
            `Manage ${asset.displayName}`,
            renderPropAssetDetail(asset, request.query, {
              categories,
              back: sanitizePropAssetListContext(request.query.back),
            }),
            { current: "props" },
          ),
        );
    },
  );

  app.post<{ Body: Parameters<typeof parsePropAssetBulkForm>[0]; Querystring: PropAssetListQuery }>(
    `${PROP_ASSET_ADMIN_BASE_PATH}/bulk`,
    async (request, reply) => {
      const parsed = parsePropAssetBulkForm(request.body ?? {});
      if (!parsed.ok) return bulkFailureRedirect(reply, request.query, parsed.code);
      const bulkRequest = parsed.value.request;
      if (
        bulkRequest.action === "set-category" &&
        !categories.some(({ id }) => id === bulkRequest.category)
      ) {
        return bulkFailureRedirect(reply, request.query, "no-category");
      }
      const actorId = actorPlayerId(request);
      let updated = 0;
      const skipReasons = new Map<BulkSkipReason, number>();
      for (const id of parsed.value.ids) {
        const current = await service.getPropDetail(id);
        const outcome: BulkSkipReason | null = current
          ? await applyPropBulkAction(service, current, bulkRequest, actorId, categories)
          : "no longer in the catalog";
        if (outcome === null) updated += 1;
        else skipReasons.set(outcome, (skipReasons.get(outcome) ?? 0) + 1);
      }
      // Every reason with its count, commonest first: a mixed selection used to
      // report only the commonest one, as if it covered all the skipped props.
      const reasons = [...skipReasons].sort(
        ([leftReason, leftCount], [rightReason, rightCount]) =>
          rightCount - leftCount || leftReason.localeCompare(rightReason),
      );
      const skipped = reasons.reduce((sum, [, count]) => sum + count, 0);
      const reasonText = reasons.map(([reason, count]) => `${count} ${reason}`).join("; ");
      const filter = normalizePropAssetListQuery(request.query);
      const target = new URL(propAssetListHref(filter, filter.page), "http://manager.local");
      target.searchParams.set("bulkAction", bulkRequest.action);
      target.searchParams.set("bulkUpdated", String(updated));
      target.searchParams.set("bulkSkipped", String(skipped));
      if (reasonText) target.searchParams.set("bulkReason", reasonText);
      return noStore(reply).code(303).redirect(`${target.pathname}${target.search}`);
    },
  );

  app.post(`${PROP_ASSET_ADMIN_BASE_PATH}/publish-new`, async (request, reply) => {
    const result = await service.publishNewProps({ actorPlayerId: actorPlayerId(request) });
    if (!result.ok) return listFailureRedirect(reply, {}, "failed");
    const notice = new URLSearchParams({
      bulkAction: "publish",
      bulkUpdated: String(result.published),
      bulkSkipped: "0",
    });
    return noStore(reply).code(303).redirect(`/manager${PROP_ASSET_ADMIN_BASE_PATH}?${notice}`);
  });

  app.post<{
    Params: { id: string };
    Body: PropAssetMetadataBody;
    Querystring: PropAssetDetailNoticeQuery;
  }>(`${PROP_ASSET_ADMIN_BASE_PATH}/:id/metadata`, async (request, reply) => {
    const back = sanitizePropAssetListContext(request.query.back);
    const submitted: PropAssetSubmittedForm = {
      form: "metadata",
      displayName: formText(request.body?.displayName),
      presentationCategory: formText(request.body?.presentationCategory),
      tags: formText(request.body?.tags),
      tier: formText(request.body?.tier),
    };
    const parsed = parsePropAssetMetadataForm(request.body ?? {});
    if (!parsed.ok) {
      return invalidForm(
        reply,
        config,
        service,
        categories,
        request.params.id,
        parsed.error,
        submitted,
        back,
      );
    }
    if (!categories.some(({ id }) => id === parsed.value.presentationCategory)) {
      return invalidForm(
        reply,
        config,
        service,
        categories,
        request.params.id,
        "Choose a category from the registered prop taxonomy.",
        submitted,
        back,
      );
    }
    const result = await service.updatePropMetadata({
      id: request.params.id,
      actorPlayerId: actorPlayerId(request),
      ...parsed.value,
    });
    if (!result.ok) {
      return mutationFailure(
        reply,
        config,
        service,
        categories,
        request.params.id,
        result,
        submitted,
        back,
      );
    }
    return detailRedirect(reply, request.params.id, "saved=1", back);
  });

  app.post<{
    Params: { id: string };
    Body: Parameters<typeof parsePropAssetLicenseForm>[0];
    Querystring: PropAssetDetailNoticeQuery;
  }>(`${PROP_ASSET_ADMIN_BASE_PATH}/:id/license`, async (request, reply) => {
    const back = sanitizePropAssetListContext(request.query.back);
    const submitted: PropAssetSubmittedForm = {
      form: "license",
      licenseKind: formText(request.body?.kind),
      value: formText(request.body?.value),
    };
    const parsed = parsePropAssetLicenseForm(request.body ?? {});
    if (!parsed.ok) {
      return invalidForm(
        reply,
        config,
        service,
        categories,
        request.params.id,
        parsed.error,
        submitted,
        back,
      );
    }
    const result = await service.addPropLicense({
      id: request.params.id,
      actorPlayerId: actorPlayerId(request),
      ...parsed.value,
    });
    if (!result.ok) {
      return mutationFailure(
        reply,
        config,
        service,
        categories,
        request.params.id,
        result,
        submitted,
        back,
      );
    }
    return detailRedirect(reply, request.params.id, "licenseAdded=1", back);
  });

  const registerTransition = (
    action: PropAssetTransition,
    reasonFor?: PropAssetReasonedTransition,
  ) => {
    app.post<{
      Params: { id: string };
      Body: PropAssetTransitionForm;
      Querystring: PropAssetTransitionQuery;
    }>(`${PROP_ASSET_ADMIN_BASE_PATH}/:id/${action}`, async (request, reply) => {
      const back = sanitizePropAssetListContext(request.query.back);
      const submitted: PropAssetSubmittedForm = {
        form: "transition",
        action,
        reason: formText(request.body?.reason),
      };
      const parsed = parsePropAssetTransitionForm(request.body ?? {}, reasonFor);
      if (!parsed.ok) {
        if (request.query.returnTo === "list") {
          return listFailureRedirect(reply, request.query, "invalid");
        }
        return invalidForm(
          reply,
          config,
          service,
          categories,
          request.params.id,
          parsed.error,
          submitted,
          back,
        );
      }
      const result = await service.transitionProp({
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
        return mutationFailure(
          reply,
          config,
          service,
          categories,
          request.params.id,
          result,
          submitted,
          back,
        );
      }
      if (wantsRowFragment(request)) {
        const fresh = await service.getPropDetail(request.params.id);
        if (fresh) {
          const filter = normalizePropAssetListQuery(request.query);
          return noStore(reply)
            .code(200)
            .type(ROW_FRAGMENT_CONTENT_TYPE)
            .send(renderPropAssetRow(fresh, filter, categories));
        }
      }
      if (request.query.returnTo === "list") return listRedirect(reply, request.query);
      return detailRedirect(
        reply,
        request.params.id,
        `transition=${encodeURIComponent(action)}`,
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

  app.post<{
    Params: { id: string };
    Body: PropAssetTransitionForm;
    Querystring: PropAssetDetailNoticeQuery;
  }>(`${PROP_ASSET_ADMIN_BASE_PATH}/:id/review-spine`, async (request, reply) => {
    const back = sanitizePropAssetListContext(request.query.back);
    const submitted: PropAssetSubmittedForm = {
      form: "spine-review",
      reason: formText(request.body?.reason),
    };
    const parsed = parsePropAssetTransitionForm(request.body ?? {}, "spine-review");
    if (!parsed.ok || !parsed.value.reason) {
      return invalidForm(
        reply,
        config,
        service,
        categories,
        request.params.id,
        parsed.ok ? "A review note is required." : parsed.error,
        submitted,
        back,
      );
    }
    const result = await service.reviewPropSpine({
      id: request.params.id,
      actorPlayerId: actorPlayerId(request),
      expectedVersion: parsed.value.expectedVersion,
      reason: parsed.value.reason,
    });
    if (!result.ok) {
      return mutationFailure(
        reply,
        config,
        service,
        categories,
        request.params.id,
        result,
        submitted,
        back,
      );
    }
    return detailRedirect(reply, request.params.id, "spineReviewed=1", back);
  });
}
