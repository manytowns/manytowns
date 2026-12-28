import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  conductAttachmentOutcome,
  conductReportOutcome,
  nearbyPlayerNames,
} from "../src/chat/rp-conduct.ts";

const CONDUCT_SOURCE = readFileSync(new URL("../src/chat/rp-conduct.ts", import.meta.url), "utf8");
const REPORT_SOURCE = readFileSync(new URL("../src/chat/rp-report.ts", import.meta.url), "utf8");
const CHAT_ROUTE_SOURCE = readFileSync(new URL("../src/routes/chat.ts", import.meta.url), "utf8");

function sourceSection(source: string, start: string, end?: string): string {
  const startAt = source.indexOf(start);
  expect(startAt, `${start} source boundary`).toBeGreaterThanOrEqual(0);
  const endAt = end === undefined ? source.length : source.indexOf(end, startAt + start.length);
  expect(endAt, `${end ?? "EOF"} source boundary`).toBeGreaterThan(startAt);
  return source.slice(startAt, endAt);
}

function response(
  payload: unknown,
  options: { status?: number; redirected?: boolean; invalidJson?: boolean } = {},
): Response {
  const status = options.status ?? 200;
  return {
    status,
    ok: status >= 200 && status < 300,
    redirected: options.redirected ?? false,
    json: async () => {
      if (options.invalidJson) throw new SyntaxError("HTML is not JSON");
      return payload;
    },
  } as Response;
}

function fetchPaths(source: string): string[] {
  return [...source.matchAll(/fetch\("(\/chat\/[^"?]+)(?:\?[^"?]*)?"/gu)].map((match) => match[1]!);
}

async function conductModuleHarness(): Promise<{
  ready: Promise<void>;
  headers: (json?: boolean) => Record<string, string>;
}> {
  const instrumented = `${CONDUCT_SOURCE}\nexport { ready as testReady, headers as testHeaders };\n`;
  const { outputText } = ts.transpileModule(instrumented, {
    fileName: "rp-conduct.ts",
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      isolatedModules: true,
    },
  });
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}#${Date.now()}`;
  const loaded = (await import(/* @vite-ignore */ moduleUrl)) as {
    testReady: Promise<void>;
    testHeaders: (json?: boolean) => Record<string, string>;
  };
  return { ready: loaded.testReady, headers: loaded.testHeaders };
}

describe("conduct report response contracts", () => {
  it("accepts only an exact non-redirected report acknowledgement and preserves its id", async () => {
    await expect(
      conductReportOutcome(response({ ok: true, id: "conduct-report-123" })),
    ).resolves.toEqual({ kind: "recorded", id: "conduct-report-123" });
    await expect(
      conductReportOutcome(response({ ok: true, id: "conduct-report-123", extra: true })),
    ).resolves.toEqual({ kind: "failed" });
    await expect(conductReportOutcome(response({ ok: true, id: "" }))).resolves.toEqual({
      kind: "failed",
    });
    await expect(conductReportOutcome(response({ id: "conduct-report-123" }))).resolves.toEqual({
      kind: "failed",
    });
  });

  it("treats a redirected 200 HTML login response as failure", async () => {
    const redirectedHtml = response("<html>Sign in</html>", {
      status: 200,
      redirected: true,
      invalidJson: true,
    });
    await expect(conductReportOutcome(redirectedHtml)).resolves.toEqual({ kind: "failed" });
  });

  it("distinguishes the exact banned response from an expired 403 session", async () => {
    await expect(
      conductReportOutcome(response({ error: "banned" }, { status: 403 })),
    ).resolves.toEqual({ kind: "not_permitted" });
    await expect(
      conductReportOutcome(response({ error: "unauthenticated" }, { status: 403 })),
    ).resolves.toEqual({ kind: "session_expired" });
    await expect(
      conductReportOutcome(response({ error: "banned", detail: "unexpected" }, { status: 403 })),
    ).resolves.toEqual({ kind: "session_expired" });
  });

  it("gives a system actor its own refusal outcome", async () => {
    await expect(
      conductReportOutcome(response({ error: "system_actor_not_reportable" }, { status: 422 })),
    ).resolves.toEqual({ kind: "system_actor" });
    await expect(
      conductReportOutcome(
        response({ error: "system_actor_not_reportable", detail: "unexpected" }, { status: 422 }),
      ),
    ).resolves.toEqual({ kind: "failed" });
  });

  it("maps exact attachment acknowledgements and legible refusal outcomes", async () => {
    await expect(conductAttachmentOutcome(response({ unsealed: 3 }))).resolves.toEqual({
      kind: "attached",
      unsealed: 3,
    });
    await expect(conductAttachmentOutcome(response({ unsealed: 3, extra: true }))).resolves.toEqual(
      { kind: "failed" },
    );
    await expect(conductAttachmentOutcome(response({ unsealed: 0 }))).resolves.toEqual({
      kind: "failed",
    });

    const refusals = [
      [409, "attachment_subject_mismatch", "subject_mismatch"],
      [409, "attachment_already_attached", "already_attached"],
      [409, "attachment_no_matching_conversation", "no_matching_conversation"],
      [409, "attachment_expired", "expired"],
      [404, "unknown_report", "unknown_report"],
      [401, "anything", "session_expired"],
    ] as const;
    for (const [status, error, kind] of refusals) {
      await expect(
        conductAttachmentOutcome(response({ error }, { status })),
        error,
      ).resolves.toEqual({ kind });
    }
  });

  it("reads an iterable WA.players.list and preserves multi-word player names", () => {
    let calls = 0;
    const waStub = {
      players: {
        list: () => {
          calls += 1;
          return new Set([
            { name: " Big Bob " },
            { name: "Ada Lovelace" },
            { name: "Mary Jane" },
            { name: "Clockwork Guide", isNpc: true },
            { name: "   " },
          ]);
        },
      },
    };
    expect(nearbyPlayerNames(waStub)).toEqual([
      "Ada Lovelace",
      "Big Bob",
      "Clockwork Guide",
      "Mary Jane",
    ]);
    expect(calls).toBe(1);
  });

  it("keeps a valid post-init room token when optional game tracking rejects", async () => {
    const hadWindow = Object.hasOwn(globalThis, "window");
    const previousWindow = Reflect.get(globalThis, "window") as unknown;
    Reflect.set(globalThis, "window", {
      WA: {
        onInit: async () => undefined,
        player: { userRoomToken: "valid-room-token" },
        players: {
          configureTracking: async () => {
            throw new Error("tracking unavailable");
          },
        },
      },
    });
    try {
      const harness = await conductModuleHarness();
      await harness.ready;
      expect(harness.headers()).toEqual({ "X-Room-Token": "valid-room-token" });
      expect(harness.headers(true)).toEqual({
        "content-type": "application/json",
        "X-Room-Token": "valid-room-token",
      });
    } finally {
      if (hadWindow) Reflect.set(globalThis, "window", previousWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });
});

describe("conduct report panel source contract", () => {
  it("keeps feedback and conduct code, endpoints, and form state structurally separate", () => {
    const reportImports = [...REPORT_SOURCE.matchAll(/from "([^"]+)"/gu)].map((match) => match[1]!);
    const conductImports = [...CONDUCT_SOURCE.matchAll(/from "([^"]+)"/gu)].map(
      (match) => match[1]!,
    );
    expect(reportImports).toEqual(["./rp-conduct.ts"]);
    expect(conductImports).toEqual([]);
    expect(REPORT_SOURCE).toContain('import { mountConductView } from "./rp-conduct.ts"');
    expect(REPORT_SOURCE).not.toContain("submitConduct");
    expect(CONDUCT_SOURCE).not.toContain("submitReport");
    expect(REPORT_SOURCE).not.toContain('fetch("/chat/conduct/');
    expect(REPORT_SOURCE).not.toContain('fetch("/chat/whisper/attach-to-report"');
    expect(CONDUCT_SOURCE).not.toContain('fetch("/chat/reports');
    expect(REPORT_SOURCE).not.toContain("rp-conduct-state");
    expect(CONDUCT_SOURCE).not.toContain("rp-report-state");
    expect([...new Set(fetchPaths(CONDUCT_SOURCE))]).toEqual([
      "/chat/conduct/mine",
      "/chat/conduct/report",
      "/chat/whisper/attach-to-report",
    ]);
  });

  it("posts only the authoritative conduct fields and keeps the locked disclosure adjacent", () => {
    const surface = sourceSection(CONDUCT_SOURCE, "function buildSurface", "/** Mount exactly");
    const submit = sourceSection(
      CONDUCT_SOURCE,
      "async function submitConduct",
      "function ensureStyles",
    );
    expect(surface).toContain('subject.name = "target"');
    expect(surface).toContain('category.name = "category"');
    expect(surface).toContain('body.name = "body"');
    expect(surface).toContain("subject.required = true");
    expect(surface).toContain("category.required = true");
    expect(surface).toContain("body.required = true");
    expect(
      [...surface.matchAll(/option\("(harassment|impersonation|cheating|other)",/gu)].map(
        (match) => match[1],
      ),
    ).toEqual(["harassment", "impersonation", "cheating", "other"]);
    expect(submit).toContain('fetch("/chat/conduct/report"');
    expect(submit).toContain("body: JSON.stringify({ target, category, body })");
    expect(surface).toMatch(
      /"Staff will see your name so they can follow up\. The person you report is not told who reported them\. If staff take action, they are told the action only\."[\s\S]*?intake\.append\(disclosure\);[\s\S]*?const form = el\("form"\)/u,
    );
  });

  it("explains optional UTC-day attachment consent and preserves partial-success wording", () => {
    const surface = sourceSection(CONDUCT_SOURCE, "function buildSurface", "/** Mount exactly");
    const submit = sourceSection(
      CONDUCT_SOURCE,
      "async function submitConduct",
      "function ensureStyles",
    );
    expect(surface).toContain("Attach a whisper conversation (optional)");
    expect(surface).toContain("A thread is one player pair per UTC day.");
    expect(surface).toContain("Choose the UTC day you are attaching.");
    expect(surface).toContain("Attaching is irreversible");
    expect(surface).toContain("it permanently unseals those messages for staff");
    expect(surface).toContain("Only your own conversation with the player named above");
    expect(surface).toContain("a mismatch is refused");
    expect(surface).toContain("If you attach nothing, the report files normally.");
    expect(surface).toContain('day.type = "date"');
    expect(surface).toContain("new Date().toISOString().slice(0, 10)");
    expect(submit).toContain('fetch("/chat/whisper/attach-to-report"');
    expect(submit).toContain("body: JSON.stringify({ with: target, day, reportId: outcome.id })");
    expect(submit).toContain("Report filed, but the conversation was not attached:");
    expect(submit).toContain("Do not file the report again; contact staff");
    expect(submit).toContain("permanently attached for staff");
    expect(submit).toContain("Could not confirm whether the report was filed.");
    expect(submit).toContain("Check Your reports before retrying");
    expect(CONDUCT_SOURCE).toContain(
      "That is a system character, not a player. If something about it is wrong, tell staff directly.",
    );
    expect(submit).not.toContain("Nothing was sent");
  });

  it("loads and renders status-only reports scoped to the caller", () => {
    const item = sourceSection(CONDUCT_SOURCE, "interface ConductMineItem", "export type");
    const fields = [...item.matchAll(/^\s+(\w+):/gmu)].map((match) => match[1]);
    expect(fields).toEqual(["id", "category", "status", "createdAt"]);

    const loadMine = sourceSection(
      CONDUCT_SOURCE,
      "async function loadMine",
      "function reportFailureMessage",
    );
    expect(loadMine).toContain('fetch("/chat/conduct/mine"');
    const renderMine = sourceSection(
      CONDUCT_SOURCE,
      "function renderMine",
      "async function loadMine",
    );
    const renderedFields = [
      ...new Set([...renderMine.matchAll(/item\.(\w+)/gu)].map((m) => m[1])),
    ].sort();
    expect(renderedFields).toEqual(["category", "createdAt", "id", "status"]);

    const mineRoute = sourceSection(
      CHAT_ROUTE_SOURCE,
      'app.get("/chat/conduct/mine"',
      "  /**\n   * Attach a whisper conversation",
    );
    expect(mineRoute).toContain("chatRoomTokenSession(request, db, config)");
    expect(mineRoute).toContain("reporterPlayerId: session.player.id");
    expect(mineRoute).toContain("({ id, category, status, createdAt })");
    expect(mineRoute).not.toContain("staffNote");
    expect(mineRoute).not.toContain("subjectNotifiedAt");
    expect(mineRoute).not.toContain("body:");
  });

  it("keeps excluded features out and builds both report surfaces without innerHTML", () => {
    expect(CONDUCT_SOURCE).not.toMatch(/screenshot|type = "file"/iu);
    expect(CONDUCT_SOURCE).not.toMatch(/method: "(?:PUT|PATCH|DELETE)"/u);
    expect(CONDUCT_SOURCE).not.toMatch(/\/chat\/conduct\/(?:edit|withdraw|reply)/u);
    expect(CONDUCT_SOURCE).not.toContain("staff reply");
    expect(CONDUCT_SOURCE).not.toContain("innerHTML");
    expect(REPORT_SOURCE).not.toContain("innerHTML");
  });
});
