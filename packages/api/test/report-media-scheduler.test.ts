import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { Db } from "@manytowns/db";
import { loadConfig } from "../src/config.ts";
import type { FeedbackMediaService } from "../src/reports/feedback-media.ts";
import { registerReportRoutes } from "../src/routes/reports.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";

describe("report media reconciliation scheduler", () => {
  it("does not let a never-settling optional-media pass block Fastify readiness", async () => {
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const feedbackMedia: FeedbackMediaService = {
      async reconcileExpired() {
        markStarted();
        return new Promise(() => undefined);
      },
      async uploadOwnedBugCapture() {
        return { ok: false, reason: "storage_unavailable" };
      },
      async readForStaff() {
        return { ok: false, reason: "storage_unavailable" };
      },
      async purgeForStaff() {
        return { ok: false, reason: "storage_unavailable" };
      },
    };
    const config = loadConfig({
      ...TEST_REQUIRED_SECRETS,
      ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
      APP_EXTERNAL_URL: "https://app.example.test",
    } as NodeJS.ProcessEnv);
    const app = Fastify({ logger: false });
    registerReportRoutes(app, config, {} as Db, {
      async resolvePlayer() {
        return null;
      },
      async resolvePersona() {
        return { name: "Test Player" };
      },
      feedbackMedia,
    });

    const ready = await Promise.race([
      app.ready().then(() => "ready" as const),
      new Promise<"timed_out">((resolve) => setTimeout(() => resolve("timed_out"), 250)),
    ]);
    expect(ready).toBe("ready");
    await started;
    await app.close();
  });
});
