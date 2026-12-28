import { and, desc, eq, schema, sql, type Db } from "@manytowns/db";
import {
  createAssetRequestHandoffArtifact,
  validateApprovedAssetReview,
  type ApprovedAssetReview,
} from "./asset-request-handoff.ts";

type AssetReviewRow = typeof schema.feedbackAssetLicenseReviews.$inferSelect;
type AssetHandoffRow = typeof schema.feedbackAssetHandoffs.$inferSelect;
type AssetRequestRow = typeof schema.feedbackAssetRequests.$inferSelect;
type AssetLifecycleItem = Pick<
  typeof schema.feedbackItems.$inferSelect,
  "id" | "type" | "status" | "visibility" | "mergedIntoId"
>;

/**
 * The time by the database's clock. It wrote `createdAt` and refuses an earlier `updatedAt`, and
 * Node's clock, which has no microseconds, can fall just before it.
 */
const databaseNow = sql`clock_timestamp()`;

const ACTIVE_ASSET_STATUSES = new Set<AssetLifecycleItem["status"]>(["new", "triaged", "linked"]);

export interface AssetReviewActor {
  playerId: string;
  actor: string;
}

export type RecordAssetReviewInput =
  | {
      itemId: string;
      decision: "approved";
      review: unknown;
      reason: string;
      actor: AssetReviewActor;
    }
  | {
      itemId: string;
      decision: "rejected";
      curatorBrief: string;
      reason: string;
      actor: AssetReviewActor;
    };

export type AssetHandoffFailureReason =
  | "not_found"
  | "not_asset"
  | "not_classified"
  | "already_classified"
  | "invalid_review"
  | "not_approved"
  | "superseded"
  | "invalid_transition";

export type AssetReviewResult =
  | { ok: true; review: AssetReviewRow }
  | { ok: false; reason: AssetHandoffFailureReason; issues?: readonly string[] };

export type AssetHandoffResult =
  | { ok: true; handoff: AssetHandoffRow; created: boolean }
  | { ok: false; reason: AssetHandoffFailureReason; issues?: readonly string[] };

export type AssetClassificationResult =
  | { ok: true; request: AssetRequestRow }
  | { ok: false; reason: AssetHandoffFailureReason; issues?: readonly string[] };

function cleanText(value: string, max: number): string | null {
  const result = value.replace(/\r\n?/g, "\n").trim().slice(0, max);
  return result || null;
}

function canEnterAssetLifecycle(item: AssetLifecycleItem): boolean {
  return (
    item.visibility === "public" &&
    item.mergedIntoId === null &&
    ACTIVE_ASSET_STATUSES.has(item.status)
  );
}

function approvedReviewValues(review: ApprovedAssetReview) {
  return {
    route: review.route,
    decision: "approved" as const,
    curatorBrief: review.curatorBrief,
    sourceUse: review.provenance.sourceLane,
    originUrls: [...review.provenance.sourceUrls],
    offeredLicenses: [...review.provenance.offeredLicenseIds],
    licenseEvidenceUrls: [...review.provenance.licenseEvidenceUrls],
    proposedElectedLicense: review.provenance.electedLicenseId,
    authors: [...review.provenance.authors],
    attributionUrls: [...review.provenance.attributionUrls],
    evidenceRef: review.provenance.licenseEvidenceUrls[0]!,
    verifiedAt: new Date(),
    sourceSha256: review.provenance.sourceSha256 ?? null,
    policyVersion: "asset-request-handoff@1",
  };
}

/** Classify a fail-closed legacy request before any provenance review begins. */
export async function classifyAssetRequest(
  db: Db,
  input: {
    itemId: string;
    route: "avatar_layer" | "world_prop";
    placementUse: string;
    reason: string;
    actor: AssetReviewActor;
  },
): Promise<AssetClassificationResult> {
  const placementUse = cleanText(input.placementUse, 1_000);
  const reason = cleanText(input.reason, 2_000);
  const issues = [
    ...(placementUse ? [] : ["placement and intended use are required"]),
    ...(reason ? [] : ["reason is required"]),
  ];
  if (issues.length) return { ok: false, reason: "invalid_review", issues };

  return db.transaction(async (tx) => {
    const [item] = await tx
      .select({
        id: schema.feedbackItems.id,
        type: schema.feedbackItems.type,
        status: schema.feedbackItems.status,
        visibility: schema.feedbackItems.visibility,
        mergedIntoId: schema.feedbackItems.mergedIntoId,
      })
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, input.itemId))
      .limit(1)
      .for("update");
    if (!item) return { ok: false, reason: "not_found" } as const;
    if (item.type !== "asset") return { ok: false, reason: "not_asset" } as const;
    if (!canEnterAssetLifecycle(item)) {
      return { ok: false, reason: "invalid_transition" } as const;
    }

    const [request] = await tx
      .select()
      .from(schema.feedbackAssetRequests)
      .where(eq(schema.feedbackAssetRequests.itemId, item.id))
      .limit(1)
      .for("update");
    if (!request) return { ok: false, reason: "not_found" } as const;
    if (request.classificationState !== "needs_manual_classification") {
      return { ok: false, reason: "already_classified" } as const;
    }

    const [review] = await tx
      .select({ id: schema.feedbackAssetLicenseReviews.id })
      .from(schema.feedbackAssetLicenseReviews)
      .where(eq(schema.feedbackAssetLicenseReviews.itemId, item.id))
      .limit(1);
    if (review) return { ok: false, reason: "invalid_transition" } as const;

    const [classified] = await tx
      .update(schema.feedbackAssetRequests)
      .set({
        route: input.route,
        placementUse,
        classificationState: "classified",
        classifiedBy: input.actor.playerId,
        updatedAt: databaseNow,
      })
      .where(eq(schema.feedbackAssetRequests.itemId, item.id))
      .returning();
    if (!classified) throw new Error("asset request classification update failed");

    await tx.insert(schema.feedbackAudit).values({
      itemId: item.id,
      actor: input.actor.actor,
      action: "asset_request_classified",
      field: "assetRequest",
      oldValue: {
        classificationState: request.classificationState,
        route: request.route,
        placementUse: request.placementUse,
      },
      newValue: {
        classificationState: classified.classificationState,
        route: classified.route,
        placementUse: classified.placementUse,
      },
      reason,
    });
    return { ok: true, request: classified } as const;
  });
}

export async function recordAssetLicenseReview(
  db: Db,
  input: RecordAssetReviewInput,
): Promise<AssetReviewResult> {
  const reason = cleanText(input.reason, 2_000);
  if (!reason) return { ok: false, reason: "invalid_review", issues: ["reason is required"] };
  const approved = input.decision === "approved" ? validateApprovedAssetReview(input.review) : null;
  if (approved && !approved.ok) {
    return { ok: false, reason: "invalid_review", issues: approved.issues };
  }
  const rejectedBrief = input.decision === "rejected" ? cleanText(input.curatorBrief, 2_000) : null;
  if (input.decision === "rejected" && !rejectedBrief) {
    return {
      ok: false,
      reason: "invalid_review",
      issues: ["curator brief is required"],
    };
  }

  return db.transaction(async (tx) => {
    const [item] = await tx
      .select({
        id: schema.feedbackItems.id,
        type: schema.feedbackItems.type,
        status: schema.feedbackItems.status,
        visibility: schema.feedbackItems.visibility,
        mergedIntoId: schema.feedbackItems.mergedIntoId,
      })
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, input.itemId))
      .limit(1)
      .for("update");
    if (!item) return { ok: false, reason: "not_found" } as const;
    if (item.type !== "asset") return { ok: false, reason: "not_asset" } as const;
    if (!canEnterAssetLifecycle(item)) {
      return { ok: false, reason: "invalid_transition" } as const;
    }
    const [request] = await tx
      .select()
      .from(schema.feedbackAssetRequests)
      .where(eq(schema.feedbackAssetRequests.itemId, item.id))
      .limit(1)
      .for("update");
    if (!request || request.classificationState !== "classified" || !request.route) {
      return { ok: false, reason: "not_classified" } as const;
    }
    if (approved?.ok && approved.value.route !== request.route) {
      return {
        ok: false,
        reason: "invalid_review",
        issues: ["review route does not match the classified request"],
      } as const;
    }
    const [latest] = await tx
      .select({ id: schema.feedbackAssetLicenseReviews.id })
      .from(schema.feedbackAssetLicenseReviews)
      .where(eq(schema.feedbackAssetLicenseReviews.itemId, item.id))
      .orderBy(desc(schema.feedbackAssetLicenseReviews.id))
      .limit(1)
      .for("update");
    const [openPriorHandoff] = latest
      ? await tx
          .select()
          .from(schema.feedbackAssetHandoffs)
          .where(eq(schema.feedbackAssetHandoffs.reviewId, latest.id))
          .limit(1)
          .for("update")
      : [];
    const common = {
      itemId: item.id,
      supersedesReviewId: latest?.id ?? null,
      reviewerId: input.actor.playerId,
      reviewerActor: input.actor.actor,
      reason,
    };
    const [review] = await tx
      .insert(schema.feedbackAssetLicenseReviews)
      .values(
        approved?.ok
          ? { ...common, ...approvedReviewValues(approved.value) }
          : {
              ...common,
              route: request.route,
              decision: "rejected",
              curatorBrief: rejectedBrief!,
              originUrls: [],
              offeredLicenses: [],
              licenseEvidenceUrls: [],
              authors: [],
              attributionUrls: [],
              policyVersion: "asset-request-handoff@1",
            },
      )
      .returning();
    if (!review) throw new Error("asset license review insert failed");
    if (
      openPriorHandoff &&
      (openPriorHandoff.state === "prepared" || openPriorHandoff.state === "claimed")
    ) {
      const supersededAt = databaseNow;
      await tx
        .update(schema.feedbackAssetHandoffs)
        .set({
          state: "superseded",
          claimedBy: input.actor.actor,
          updatedAt: supersededAt,
        })
        .where(eq(schema.feedbackAssetHandoffs.id, openPriorHandoff.id));
      await tx.insert(schema.feedbackAssetHandoffEvents).values({
        handoffId: openPriorHandoff.id,
        action: "superseded",
        actor: input.actor.actor,
        fromState: openPriorHandoff.state,
        toState: "superseded",
        reason: "Superseded by a newer license review.",
        createdAt: supersededAt,
      });
    }
    await tx.insert(schema.feedbackAudit).values({
      itemId: item.id,
      actor: input.actor.actor,
      action: input.decision === "approved" ? "asset_license_approved" : "asset_license_rejected",
      field: "assetLicenseReview",
      oldValue: latest ? { reviewId: String(latest.id) } : null,
      newValue: { reviewId: String(review.id), decision: review.decision, route: review.route },
      reason,
    });
    return { ok: true, review } as const;
  });
}

function reviewForArtifact(row: AssetReviewRow): ApprovedAssetReview | null {
  if (
    row.decision !== "approved" ||
    (row.sourceUse !== "direct_source" && row.sourceUse !== "reference_only") ||
    !row.proposedElectedLicense
  ) {
    return null;
  }
  return {
    approval: "approved",
    route: row.route,
    curatorBrief: row.curatorBrief,
    provenance: {
      sourceLane: row.sourceUse,
      sourceUrls: row.originUrls,
      offeredLicenseIds:
        row.offeredLicenses as ApprovedAssetReview["provenance"]["offeredLicenseIds"],
      electedLicenseId:
        row.proposedElectedLicense as ApprovedAssetReview["provenance"]["electedLicenseId"],
      licenseEvidenceUrls: row.licenseEvidenceUrls,
      authors: row.authors,
      attributionUrls: row.attributionUrls,
      ...(row.sourceSha256 ? { sourceSha256: row.sourceSha256 } : {}),
    },
  };
}

/** Prepare a read-only curator packet; this function never touches asset sources. */
export async function prepareAssetHandoff(
  db: Db,
  itemId: string,
  actor: AssetReviewActor,
): Promise<AssetHandoffResult> {
  return db.transaction(async (tx) => {
    const [item] = await tx
      .select({
        id: schema.feedbackItems.id,
        type: schema.feedbackItems.type,
        status: schema.feedbackItems.status,
        visibility: schema.feedbackItems.visibility,
        mergedIntoId: schema.feedbackItems.mergedIntoId,
      })
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, itemId))
      .limit(1)
      .for("update");
    if (!item) return { ok: false, reason: "not_found" } as const;
    if (item.type !== "asset") return { ok: false, reason: "not_asset" } as const;
    if (!canEnterAssetLifecycle(item)) {
      return { ok: false, reason: "invalid_transition" } as const;
    }
    const [review] = await tx
      .select()
      .from(schema.feedbackAssetLicenseReviews)
      .where(eq(schema.feedbackAssetLicenseReviews.itemId, item.id))
      .orderBy(desc(schema.feedbackAssetLicenseReviews.id))
      .limit(1)
      .for("update");
    if (!review || review.decision !== "approved") {
      return { ok: false, reason: "not_approved" } as const;
    }
    const [superseding] = await tx
      .select({ id: schema.feedbackAssetLicenseReviews.id })
      .from(schema.feedbackAssetLicenseReviews)
      .where(eq(schema.feedbackAssetLicenseReviews.supersedesReviewId, review.id))
      .limit(1);
    if (superseding) return { ok: false, reason: "superseded" } as const;
    const artifactInput = reviewForArtifact(review);
    if (!artifactInput) {
      return {
        ok: false,
        reason: "invalid_review",
        issues: ["approved review cannot be represented by the handoff contract"],
      } as const;
    }
    const validation = validateApprovedAssetReview(artifactInput);
    if (!validation.ok) {
      return { ok: false, reason: "invalid_review", issues: validation.issues } as const;
    }
    const artifact = createAssetRequestHandoffArtifact(validation.value);
    const existing = await tx
      .select()
      .from(schema.feedbackAssetHandoffs)
      .where(eq(schema.feedbackAssetHandoffs.reviewId, review.id))
      .limit(1);
    if (existing[0]) return { ok: true, handoff: existing[0], created: false } as const;
    const [handoff] = await tx
      .insert(schema.feedbackAssetHandoffs)
      .values({
        itemId: item.id,
        reviewId: review.id,
        route: review.route,
        contractVersion: "asset-request-handoff@1",
        payload: artifact.handoff as unknown as Record<string, unknown>,
        payloadSha256: artifact.sha256,
        idempotencyKey: artifact.idempotencyKey,
        state: "prepared",
        preparedBy: actor.playerId,
      })
      .returning();
    if (!handoff) throw new Error("asset handoff insert failed");
    await tx.insert(schema.feedbackAssetHandoffEvents).values({
      handoffId: handoff.id,
      action: "prepared",
      actor: actor.actor,
      toState: "prepared",
    });
    await tx.insert(schema.feedbackAudit).values({
      itemId: item.id,
      actor: actor.actor,
      action: "asset_handoff_prepared",
      field: "assetHandoff",
      newValue: {
        handoffId: handoff.id,
        route: handoff.route,
        payloadSha256: handoff.payloadSha256,
      },
    });
    return { ok: true, handoff, created: true } as const;
  });
}

export async function transitionAssetHandoff(
  db: Db,
  itemId: string,
  handoffId: string,
  next: "claimed" | "accepted" | "rejected" | "superseded",
  actor: string,
  reason: string | null,
): Promise<AssetHandoffResult> {
  return db.transaction(async (tx) => {
    // Every review/handoff writer takes the parent item first. Besides avoiding
    // lock-order inversions, this makes the latest-review check and transition
    // one serializable lifecycle decision for this item.
    const [item] = await tx
      .select({
        id: schema.feedbackItems.id,
        type: schema.feedbackItems.type,
        status: schema.feedbackItems.status,
        visibility: schema.feedbackItems.visibility,
        mergedIntoId: schema.feedbackItems.mergedIntoId,
      })
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, itemId))
      .limit(1)
      .for("update");
    if (!item) return { ok: false, reason: "not_found" } as const;
    if (item.type !== "asset") return { ok: false, reason: "not_asset" } as const;

    const [latestReview] = await tx
      .select({ id: schema.feedbackAssetLicenseReviews.id })
      .from(schema.feedbackAssetLicenseReviews)
      .where(eq(schema.feedbackAssetLicenseReviews.itemId, item.id))
      .orderBy(desc(schema.feedbackAssetLicenseReviews.id))
      .limit(1)
      .for("update");
    const [current] = await tx
      .select()
      .from(schema.feedbackAssetHandoffs)
      .where(
        and(
          eq(schema.feedbackAssetHandoffs.id, handoffId),
          eq(schema.feedbackAssetHandoffs.itemId, itemId),
        ),
      )
      .limit(1)
      .for("update");
    if (!current) return { ok: false, reason: "not_found" } as const;
    if (!latestReview || latestReview.id !== current.reviewId) {
      if (current.state === "prepared" || current.state === "claimed") {
        const supersededAt = databaseNow;
        await tx
          .update(schema.feedbackAssetHandoffs)
          .set({ state: "superseded", claimedBy: actor, updatedAt: supersededAt })
          .where(eq(schema.feedbackAssetHandoffs.id, current.id));
        await tx.insert(schema.feedbackAssetHandoffEvents).values({
          handoffId: current.id,
          action: "superseded",
          actor,
          fromState: current.state,
          toState: "superseded",
          reason: "Superseded by a newer license review.",
          createdAt: supersededAt,
        });
      }
      return { ok: false, reason: "superseded" } as const;
    }
    // Once the request leaves the active public queue, only terminal cleanup
    // remains valid; claiming or accepting stale work must stay fail-closed.
    if (!canEnterAssetLifecycle(item) && next !== "rejected" && next !== "superseded") {
      return { ok: false, reason: "invalid_transition" } as const;
    }
    const allowed =
      (current.state === "prepared" && (next === "claimed" || next === "rejected")) ||
      (current.state === "claimed" && (next === "accepted" || next === "rejected")) ||
      ((current.state === "prepared" || current.state === "claimed") && next === "superseded");
    if (!allowed) return { ok: false, reason: "invalid_transition" } as const;
    const [handoff] = await tx
      .update(schema.feedbackAssetHandoffs)
      .set({
        state: next,
        claimedBy: actor,
        updatedAt: databaseNow,
      })
      .where(eq(schema.feedbackAssetHandoffs.id, current.id))
      .returning();
    if (!handoff) throw new Error("asset handoff update failed");
    await tx.insert(schema.feedbackAssetHandoffEvents).values({
      handoffId: current.id,
      action: next,
      actor,
      fromState: current.state,
      toState: next,
      reason: cleanText(reason ?? "", 2_000),
    });
    return { ok: true, handoff, created: false } as const;
  });
}

export async function listAssetHandoffs(db: Db): Promise<AssetHandoffRow[]> {
  return db
    .select()
    .from(schema.feedbackAssetHandoffs)
    .orderBy(desc(schema.feedbackAssetHandoffs.createdAt));
}
