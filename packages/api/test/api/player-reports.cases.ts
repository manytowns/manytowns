import { and, eq, inArray, schema } from "@manytowns/db";
import { describe, expect, it } from "vitest";
import { enqueueFeedbackNotifications } from "../../src/reports/player-service.ts";
import { signRoomToken, type RoomTokenContext } from "../../src/room-token.ts";
import { app, config, db } from "../support/api-harness.ts";

const SIGNED_CONTEXT = {
  roomId: "maps/demo/mainstreet.wam",
  buildId: "server-build-player-reports-1",
} satisfies RoomTokenContext;

const tokenFor = (identifier: string, context: RoomTokenContext = SIGNED_CONTEXT) =>
  signRoomToken(identifier, config.roomTokenSecret, Date.now(), undefined, context);

const headers = (
  identifier: string,
  userAgent = "Report test client/1",
  context: RoomTokenContext = SIGNED_CONTEXT,
) => ({
  "content-type": "application/json",
  "x-room-token": tokenFor(identifier, context),
  "user-agent": userAgent,
});

const bug = {
  type: "bug",
  title: "Door transition traps the player",
  body: "Walking through the north door leaves the player on a black screen.",
  category: "movement",
};

export function registerPlayerReportCases() {
  describe("player report collection routes", () => {
    it("serves exactly the new report browser module from the allow-list", async () => {
      const response = await app.inject({ method: "GET", url: "/chat/mod/rp-report.js" });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body).toContain("activateReport");
    });

    it("requires chatPlayer authentication for report data and mutations", async () => {
      const [create, list, mine, similar, notices, screenshot] = await Promise.all([
        app.inject({ method: "POST", url: "/chat/reports", payload: bug }),
        app.inject({ method: "GET", url: "/chat/reports" }),
        app.inject({ method: "GET", url: "/chat/reports/mine" }),
        app.inject({ method: "GET", url: "/chat/reports/similar?type=feature&q=sorting" }),
        app.inject({ method: "GET", url: "/chat/reports/notifications" }),
        app.inject({
          method: "PUT",
          url: "/chat/reports/captures/00000000-0000-4000-8000-000000000000/screenshot",
          headers: { "content-type": "image/png" },
          payload: Buffer.from("not a png"),
        }),
      ]);
      expect(create.statusCode).toBe(401);
      expect(list.statusCode).toBe(401);
      expect(mine.statusCode).toBe(401);
      expect(similar.statusCode).toBe(401);
      expect(notices.statusCode).toBe(401);
      expect(screenshot.statusCode).toBe(401);
    });

    it("shows owned private bugs without leaking their title through reporter or subscription joins", async () => {
      const owner = "my-report-owner@example.test";
      const occurrenceReporter = "my-report-occurrence@example.test";
      const subscriptionOnly = "my-report-subscription@example.test";
      const privateBug = {
        type: "bug",
        title: "Mirror room transition flashes account name",
        body: "Entering the mirror room briefly flashes private account text on screen.",
        category: "privacy",
      };
      const created = await app.inject({
        method: "POST",
        url: "/chat/reports",
        headers: headers(owner),
        payload: privateBug,
      });
      expect(created.statusCode).toBe(201);
      const itemId = created.json().id as string;
      const repeated = await app.inject({
        method: "POST",
        url: "/chat/reports",
        headers: headers(occurrenceReporter),
        payload: privateBug,
      });
      expect(repeated.statusCode).toBe(200);
      await db.insert(schema.feedbackSubscriptions).values({
        itemId,
        authentikSub: subscriptionOnly,
      });

      const [owned, occurrence, subscribed] = await Promise.all([
        app.inject({
          method: "GET",
          url: "/chat/reports/mine",
          headers: { "x-room-token": tokenFor(owner) },
        }),
        app.inject({
          method: "GET",
          url: "/chat/reports/mine",
          headers: { "x-room-token": tokenFor(occurrenceReporter) },
        }),
        app.inject({
          method: "GET",
          url: "/chat/reports/mine",
          headers: { "x-room-token": tokenFor(subscriptionOnly) },
        }),
      ]);
      const ownerItem = owned.json().items.find((item: { id: string }) => item.id === itemId);
      const occurrenceItem = occurrence
        .json()
        .items.find((item: { id: string }) => item.id === itemId);
      expect(ownerItem).toMatchObject({ title: privateBug.title, status: "new" });
      expect(ownerItem).not.toHaveProperty("body");
      expect(ownerItem).not.toHaveProperty("category");
      expect(occurrenceItem).toMatchObject({
        title: `Bug report ${itemId.slice(0, 8)}`,
        status: "new",
      });
      expect(occurrenceItem).not.toHaveProperty("body");
      expect(subscribed.json().items.some((item: { id: string }) => item.id === itemId)).toBe(
        false,
      );

      await db.transaction((tx) =>
        enqueueFeedbackNotifications(tx, {
          itemId,
          kind: "needs_info",
          message: "Owner-only context from the survivor report.",
        }),
      );
      const [ownerNotices, occurrenceNotices] = await Promise.all([
        app.inject({
          method: "GET",
          url: "/chat/reports/notifications",
          headers: { "x-room-token": tokenFor(owner) },
        }),
        app.inject({
          method: "GET",
          url: "/chat/reports/notifications",
          headers: { "x-room-token": tokenFor(occurrenceReporter) },
        }),
      ]);
      const ownerNotice = ownerNotices
        .json()
        .items.find((item: { itemId: string }) => item.itemId === itemId);
      const occurrenceNotice = occurrenceNotices
        .json()
        .items.find((item: { itemId: string }) => item.itemId === itemId);
      expect(ownerNotice).toMatchObject({
        title: privateBug.title,
        message: "Owner-only context from the survivor report.",
      });
      expect(occurrenceNotice).toMatchObject({
        title: `Bug report ${itemId.slice(0, 8)}`,
        message: "A report or request you follow has an update.",
      });
    });

    it("stores an unsure asset as manual classification without requiring source jargon", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/chat/reports",
        headers: headers("unsure-asset@example.test"),
        payload: {
          type: "asset",
          title: "A visual marker for quiet rooms",
          body: "Players need a small visual marker showing that a room is intended to stay quiet.",
          category: "caller-controlled category",
          assetKind: "unsure",
          placement: "Near entrances to quiet rooms.",
          licenseNote: "caller-controlled source claim",
          confirmedDistinct: true,
        },
      });
      expect(response.statusCode).toBe(201);
      const [structured] = await db
        .select()
        .from(schema.feedbackAssetRequests)
        .where(eq(schema.feedbackAssetRequests.itemId, response.json().id as string));
      expect(structured).toMatchObject({
        route: null,
        classificationState: "needs_manual_classification",
        placementUse: "Near entrances to quiet rooms.",
        playerLicenseClaim: null,
      });
      const [item] = await db
        .select({ category: schema.feedbackItems.category })
        .from(schema.feedbackItems)
        .where(eq(schema.feedbackItems.id, response.json().id as string));
      expect(item?.category).toBe("unsure / general");
    });

    it("keeps report intake live when optional screenshot storage is disabled", async () => {
      const response = await app.inject({
        method: "PUT",
        url: "/chat/reports/captures/00000000-0000-4000-8000-000000000000/screenshot",
        headers: {
          ...headers("media-disabled@example.test"),
          "content-type": "image/png",
        },
        payload: Buffer.from("not a png"),
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: "screenshot evidence is unavailable" });
    });

    it("overrides forged context, folds only exact same-build bugs, and tracks reporters", async () => {
      const firstReporter = "reporter-one@example.test";
      const secondReporter = "reporter-two@example.test";
      const first = await app.inject({
        method: "POST",
        url: "/chat/reports",
        headers: headers(firstReporter, "Trusted UA/7"),
        payload: {
          ...bug,
          reporterAuthentikSub: "forged-sub",
          persona: "Forged Persona",
          roomId: "forged-room",
          buildId: "forged-build",
          userAgent: "forged-agent",
          coords: { x: 999, y: 999 },
          context: {
            roomId: "also-forged-room",
            buildId: "also-forged-build",
            coords: { x: 888, y: 888 },
          },
          capture: {
            roomId: "sdk-room-is-still-untrusted",
            buildId: "sdk-build-is-still-untrusted",
            coords: { x: 12.34567, y: -98.76543 },
          },
        },
      });
      expect(first.statusCode).toBe(201);
      const firstBody = first.json();
      expect(firstBody).toMatchObject({ deduplicated: false, occurrenceCount: 1 });

      const [stored] = await db
        .select()
        .from(schema.feedbackItems)
        .where(eq(schema.feedbackItems.id, firstBody.id));
      expect(stored).toMatchObject({
        type: "bug",
        visibility: "staff",
        reporterAuthentikSub: firstReporter,
        persona: "Somebody",
        roomId: "maps/demo/mainstreet.wam",
        buildId: "server-build-player-reports-1",
        coords: { x: 12.346, y: -98.765 },
        userAgent: "Trusted UA/7",
      });
      expect(stored?.fingerprint).toMatch(/^[0-9a-f]{64}$/);

      const repeated = await app.inject({
        method: "POST",
        url: "/chat/reports",
        headers: headers(secondReporter),
        payload: { ...bug, capture: { coords: { x: 20, y: 30 } } },
      });
      expect(repeated.statusCode).toBe(200);
      expect(repeated.json()).toMatchObject({
        id: firstBody.id,
        deduplicated: true,
        occurrenceCount: 2,
      });

      const reporters = await db
        .select()
        .from(schema.feedbackReporters)
        .where(eq(schema.feedbackReporters.itemId, firstBody.id));
      expect(reporters.map((row) => row.authentikSub).sort()).toEqual(
        [firstReporter, secondReporter].sort(),
      );
      const subscriptions = await db
        .select()
        .from(schema.feedbackSubscriptions)
        .where(eq(schema.feedbackSubscriptions.itemId, firstBody.id));
      expect(subscriptions.map((row) => row.authentikSub).sort()).toEqual(
        [firstReporter, secondReporter].sort(),
      );
      const occurrenceAudit = await db
        .select()
        .from(schema.feedbackAudit)
        .where(
          and(
            eq(schema.feedbackAudit.itemId, firstBody.id),
            eq(schema.feedbackAudit.action, "occurrence_reported"),
          ),
        );
      expect(occurrenceAudit).toHaveLength(1);

      // One changed sentence is not silently collapsed: similarity may inform
      // staff later, but conservative automatic dedup needs an exact signal.
      const changed = await app.inject({
        method: "POST",
        url: "/chat/reports",
        headers: headers(secondReporter),
        payload: { ...bug, body: `${bug.body} It recovers after a refresh.` },
      });
      expect(changed.statusCode).toBe(201);
      const survivorId = changed.json().id as string;
      expect(survivorId).not.toBe(firstBody.id);

      // Staff merges leave the exact loser's fingerprint as a durable alias.
      // A later occurrence must land on the survivor, not increment a hidden
      // duplicate row.
      await db
        .update(schema.feedbackItems)
        .set({ status: "duplicate", mergedIntoId: survivorId, updatedAt: new Date() })
        .where(eq(schema.feedbackItems.id, firstBody.id));
      const afterMerge = await app.inject({
        method: "POST",
        url: "/chat/reports",
        headers: headers("reporter-after-merge@example.test"),
        payload: bug,
      });
      expect(afterMerge.statusCode).toBe(200);
      expect(afterMerge.json()).toMatchObject({
        id: survivorId,
        deduplicated: true,
        occurrenceCount: 2,
      });
      const [loser, survivor] = await Promise.all([
        db
          .select({ occurrenceCount: schema.feedbackItems.occurrenceCount })
          .from(schema.feedbackItems)
          .where(eq(schema.feedbackItems.id, firstBody.id)),
        db
          .select({ occurrenceCount: schema.feedbackItems.occurrenceCount })
          .from(schema.feedbackItems)
          .where(eq(schema.feedbackItems.id, survivorId)),
      ]);
      expect(loser[0]?.occurrenceCount).toBe(2);
      expect(survivor[0]?.occurrenceCount).toBe(2);
    });

    it("keeps bugs durable but does not auto-collapse when served build identity is unavailable", async () => {
      const fallbackBug = {
        ...bug,
        title: "Inventory key stops opening the inventory",
        body: "Pressing the inventory key has no effect until the room is reloaded.",
      };
      const first = await app.inject({
        method: "POST",
        url: "/chat/reports",
        headers: headers("fallback-build-one@example.test", undefined, {
          roomId: "maps/demo/mainstreet.wam",
        }),
        payload: fallbackBug,
      });
      const second = await app.inject({
        method: "POST",
        url: "/chat/reports",
        headers: headers("fallback-build-two@example.test", undefined, {
          roomId: "maps/demo/mainstreet.wam",
        }),
        payload: { ...fallbackBug, buildId: "client-forged-build" },
      });
      expect(first.statusCode).toBe(201);
      expect(second.statusCode).toBe(201);
      expect(second.json().id).not.toBe(first.json().id);
      const stored = await db
        .select({
          buildId: schema.feedbackItems.buildId,
          fingerprint: schema.feedbackItems.fingerprint,
        })
        .from(schema.feedbackItems)
        .where(
          inArray(schema.feedbackItems.id, [first.json().id as string, second.json().id as string]),
        );
      expect(stored).toHaveLength(2);
      expect(stored.every((row) => row.buildId === null && row.fingerprint === null)).toBe(true);
    });

    it("shows only public requests, deflects similar requests, and makes voting idempotent", async () => {
      const author = "feature-author@example.test";
      const voter = "feature-voter@example.test";
      const request = {
        type: "feature",
        title: "Sort the player request board",
        body: "Let players sort requests by vote count and most recently submitted.",
        category: "community",
        confirmedDistinct: true,
      };
      const created = await app.inject({
        method: "POST",
        url: "/chat/reports",
        headers: headers(author),
        payload: request,
      });
      expect(created.statusCode).toBe(201);
      const itemId = created.json().id as string;

      const publicList = await app.inject({
        method: "GET",
        url: "/chat/reports",
        headers: { "x-room-token": tokenFor(voter) },
      });
      expect(publicList.statusCode).toBe(200);
      const visible = publicList.json().items.find((item: { id: string }) => item.id === itemId);
      expect(visible).toMatchObject({ type: "feature", voteCount: 0, votedByMe: false });
      expect(visible).not.toHaveProperty("reporterAuthentikSub");
      expect(visible).not.toHaveProperty("referenceImageRef");
      expect(publicList.json().items.some((item: { type: string }) => item.type === "bug")).toBe(
        false,
      );

      const similar = await app.inject({
        method: "POST",
        url: "/chat/reports",
        headers: headers(voter),
        payload: {
          ...request,
          title: "Please sort the request board",
          confirmedDistinct: false,
        },
      });
      expect(similar.statusCode).toBe(409);
      expect(similar.json().suggestions.map((item: { id: string }) => item.id)).toContain(itemId);

      const firstVote = await app.inject({
        method: "POST",
        url: `/chat/reports/${itemId}/vote`,
        headers: headers(voter),
        payload: {},
      });
      const repeatedVote = await app.inject({
        method: "POST",
        url: `/chat/reports/${itemId}/vote`,
        headers: headers(voter),
        payload: {},
      });
      expect(firstVote.json()).toMatchObject({ inserted: true, voteCount: 1 });
      expect(repeatedVote.statusCode).toBe(409);
      expect(repeatedVote.json()).toMatchObject({ error: "already voted", voteCount: 1 });
      const [stored] = await db
        .select({ voteCount: schema.feedbackItems.voteCount })
        .from(schema.feedbackItems)
        .where(eq(schema.feedbackItems.id, itemId));
      expect(stored?.voteCount).toBe(1);
      const votes = await db
        .select()
        .from(schema.feedbackVotes)
        .where(eq(schema.feedbackVotes.itemId, itemId));
      expect(votes).toHaveLength(1);
      const subscribed = await db
        .select()
        .from(schema.feedbackSubscriptions)
        .where(
          and(
            eq(schema.feedbackSubscriptions.itemId, itemId),
            eq(schema.feedbackSubscriptions.authentikSub, voter),
          ),
        );
      expect(subscribed).toHaveLength(1);
      const mine = await app.inject({
        method: "GET",
        url: "/chat/reports/mine",
        headers: { "x-room-token": tokenFor(voter) },
      });
      expect(mine.json().items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: itemId, title: request.title, type: "feature" }),
        ]),
      );
    });

    it("displays subscriber notifications and only lets the recipient mark them read", async () => {
      const reporter = "notification-reporter@example.test";
      const outsider = "notification-outsider@example.test";
      const created = await app.inject({
        method: "POST",
        url: "/chat/reports",
        headers: headers(reporter),
        payload: {
          type: "asset",
          title: "Add a rusted water-pump prop",
          body: "The settlement needs a recognizable communal water source prop.",
          category: "world prop",
          assetKind: "prop",
          placement: "Near the Oldtown well and repair yard.",
          licenseNote: "Original art requested; source license currently unknown.",
          referenceImageRef: "https://example.test/reference/pump.png",
          confirmedDistinct: true,
        },
      });
      expect(created.statusCode).toBe(201);
      const itemId = created.json().id as string;
      await db.transaction((tx) =>
        enqueueFeedbackNotifications(tx, {
          itemId,
          kind: "needs_info",
          message: "Please clarify whether the pump should be interactive.",
        }),
      );

      const notices = await app.inject({
        method: "GET",
        url: "/chat/reports/notifications",
        headers: { "x-room-token": tokenFor(reporter) },
      });
      expect(notices.statusCode).toBe(200);
      const notice = notices
        .json()
        .items.find((item: { itemId: string }) => item.itemId === itemId);
      expect(notice).toMatchObject({
        kind: "needs_info",
        title: "Add a rusted water-pump prop",
        message: "Please clarify whether the pump should be interactive.",
        readAt: null,
      });

      const denied = await app.inject({
        method: "POST",
        url: `/chat/reports/notifications/${notice.id}/read`,
        headers: headers(outsider),
        payload: {},
      });
      expect(denied.statusCode).toBe(404);
      const marked = await app.inject({
        method: "POST",
        url: `/chat/reports/notifications/${notice.id}/read`,
        headers: headers(reporter),
        payload: {},
      });
      expect(marked.statusCode).toBe(204);
      const after = await app.inject({
        method: "GET",
        url: "/chat/reports/notifications",
        headers: { "x-room-token": tokenFor(reporter) },
      });
      expect(after.json().items.some((item: { id: string }) => item.id === notice.id)).toBe(false);
    });
  });
}
