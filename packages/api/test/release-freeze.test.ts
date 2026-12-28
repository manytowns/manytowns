import { describe, expect, it, vi } from "vitest";
import {
  assertOverlayPolicyMutable,
  getActiveReleaseFreeze,
  ReleaseFreezeActiveError,
  ReleaseMutationAuthorityError,
  ReleaseMutationCompletionUncertainError,
  withReleaseStaffMutation,
} from "../src/release-freeze.ts";

const config = {
  statusUrl: "http://release-approval.test:3000/internal/freezes/preview",
  statusToken: "status-token",
  mutationToken: "mutation-token",
  holderEpoch: "19f9d14e-7c44-4c1d-9948-461d7e8579df",
};

const activeStatus = {
  schemaVersion: "release-freeze-status@1",
  environment: "preview",
  active: true,
  approvalId: "7f0af0da-4e6a-4f55-b9ec-fd4c337706f8",
  recordSha256: "a".repeat(64),
  envelopeSha256: "b".repeat(64),
  archiveSha256: "c".repeat(64),
  targetSha256: "d".repeat(64),
  targetNamespace: "maps",
  playOrigin: "https://play.example.test",
  appOrigin: "https://app.example.test",
  mapStorageOrigin: "https://maps.example.test",
  matrixDomain: "matrix.example.test",
  databaseHost: "platform-db",
  databasePort: "5432",
  databaseName: "platform",
  worldId: "b36936c4-4789-4f49-89a4-bbef508d6249",
  worldSlug: "manytowns",
  acquiredAt: "2026-08-01T12:00:00.000Z",
  latestExecutionPhase: "publication-intent",
  activePublicationOperation: {
    operationId: "9e1322fe-ec7b-4e55-8b69-41004bb61b72",
    requestId: "456647fd-7d7f-48f9-952f-0ca5f1a45dbc",
    approvalId: "7f0af0da-4e6a-4f55-b9ec-fd4c337706f8",
    recordSha256: "a".repeat(64),
    acquiredAt: "2026-08-01T12:00:01.000Z",
  },
} as const;

function jsonResponse(
  url: string,
  body: unknown,
  init: { status?: number; redirected?: boolean } = {},
): Response {
  const response = new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json" },
  });
  Object.defineProperties(response, {
    url: { value: url },
    redirected: { value: init.redirected ?? false },
  });
  return response;
}

function mutationResult(requestId: string, disposition: "created" | "existing" | "released") {
  return {
    schemaVersion: "release-staff-mutation-result@2",
    environment: "preview",
    scope: "world-state",
    holder: "api",
    holderEpoch: config.holderEpoch,
    requestId,
    leaseId: "f98708a7-7ff9-446a-8eb7-2abf627c1737",
    disposition,
    acquiredAt: "2026-08-01T12:00:00.000Z",
    releasedAt: disposition === "released" ? "2026-08-01T12:00:01.000Z" : null,
  };
}

describe("release freeze status client", () => {
  it("allows writes only for the exact inactive response and uses read-only authority", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(config.statusUrl, {
        schemaVersion: "release-freeze-status@1",
        environment: "preview",
        active: false,
      }),
    );

    await expect(assertOverlayPolicyMutable(config, fetchImpl)).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledWith(config.statusUrl, {
      method: "GET",
      headers: { Authorization: "Bearer status-token" },
      redirect: "error",
      signal: expect.any(AbortSignal),
    });
  });

  it("reads a release made without a chat server (R253)", async () => {
    const { matrixDomain: _old, ...status } = activeStatus;
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(config.statusUrl, status));
    const active = await getActiveReleaseFreeze(config, fetchImpl);
    expect(active?.approvalId).toBe(activeStatus.approvalId);
    expect(active).not.toHaveProperty("matrixDomain");
  });

  it("parses and binds the complete active release identity", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(config.statusUrl, activeStatus));

    await expect(getActiveReleaseFreeze(config, fetchImpl)).resolves.toMatchObject({
      approvalId: activeStatus.approvalId,
      archiveSha256: activeStatus.archiveSha256,
      targetSha256: activeStatus.targetSha256,
      worldId: activeStatus.worldId,
      worldSlug: activeStatus.worldSlug,
    });
    await expect(assertOverlayPolicyMutable(config, fetchImpl)).rejects.toBeInstanceOf(
      ReleaseFreezeActiveError,
    );
  });

  it.each([
    [
      "extra field",
      {
        schemaVersion: "release-freeze-status@1",
        environment: "preview",
        active: false,
        extra: true,
      },
    ],
    [
      "wrong environment",
      { schemaVersion: "release-freeze-status@1", environment: "production", active: false },
    ],
    [
      "malformed active receipt",
      { schemaVersion: "release-freeze-status@1", environment: "preview", active: true },
    ],
    ["active receipt with a bad chat domain", { ...activeStatus, matrixDomain: "a/b" }],
    ["active receipt with invalid time", { ...activeStatus, acquiredAt: "not-a-time" }],
  ])("fails closed for %s", async (_label, body) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(config.statusUrl, body));
    await expect(assertOverlayPolicyMutable(config, fetchImpl)).rejects.toThrow("write denied");
  });

  it("fails closed for network, redirect, HTTP, and JSON failures", async () => {
    await expect(
      assertOverlayPolicyMutable(
        config,
        vi.fn<typeof fetch>(async () => {
          throw new Error("offline");
        }),
      ),
    ).rejects.toThrow("unavailable");

    await expect(
      assertOverlayPolicyMutable(
        config,
        vi.fn<typeof fetch>(async () => jsonResponse(config.statusUrl, {}, { redirected: true })),
      ),
    ).rejects.toThrow("rejected");

    await expect(
      assertOverlayPolicyMutable(
        config,
        vi.fn<typeof fetch>(async () => jsonResponse(config.statusUrl, {}, { status: 503 })),
      ),
    ).rejects.toThrow("rejected");

    await expect(
      assertOverlayPolicyMutable(
        config,
        vi.fn<typeof fetch>(async () => {
          const response = new Response("not-json");
          Object.defineProperty(response, "url", { value: config.statusUrl });
          return response;
        }),
      ),
    ).rejects.toThrow("invalid");
  });
});

describe("release mutation lease client", () => {
  it("holds one exact API lease around the complete mutation", async () => {
    const order: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const request = JSON.parse(String(init?.body)) as { requestId: string; holder: string };
      expect(request.holder).toBe("api");
      if (url.endsWith("/begin")) {
        order.push("begin");
        return jsonResponse(url, mutationResult(request.requestId, "created"), { status: 201 });
      }
      order.push("end");
      return jsonResponse(url, mutationResult(request.requestId, "released"));
    });

    await expect(
      withReleaseStaffMutation(
        config,
        async () => {
          order.push("write");
          return 42;
        },
        fetchImpl,
      ),
    ).resolves.toBe(42);
    expect(order).toEqual(["begin", "write", "end"]);
  });

  it("does not run the mutation when the freeze wins admission", async () => {
    const work = vi.fn(async () => undefined);
    const fetchImpl = vi.fn<typeof fetch>(async (input) =>
      jsonResponse(String(input), { error: "freeze_active" }, { status: 409 }),
    );
    await expect(withReleaseStaffMutation(config, work, fetchImpl)).rejects.toBeInstanceOf(
      ReleaseFreezeActiveError,
    );
    expect(work).not.toHaveBeenCalled();
  });

  it("reports a completed write whose durable lease cannot be closed", async () => {
    let calls = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const request = JSON.parse(String(init?.body)) as { requestId: string };
      calls += 1;
      return calls === 1
        ? jsonResponse(String(input), mutationResult(request.requestId, "created"), { status: 201 })
        : jsonResponse(String(input), { error: "offline" }, { status: 503 });
    });
    const operation = withReleaseStaffMutation(config, async () => "written", fetchImpl);
    await expect(operation).rejects.toThrow("write committed");
    await expect(operation).rejects.toBeInstanceOf(ReleaseMutationCompletionUncertainError);
  });
});
