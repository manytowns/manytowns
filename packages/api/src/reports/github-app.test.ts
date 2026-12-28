import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { GitHubAppConfig } from "../config.ts";
import {
  createGitHubAppIssueBridge,
  createGitHubAppJwt,
  createIssueOperationKey,
  GITHUB_API_VERSION,
  serializeReportIssue,
  type ReportIssueSource,
} from "./github-app.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2_048 });
const PRIVATE_KEY = privateKey.export({ format: "pem", type: "pkcs8" }).toString().trim();

const CONFIG: GitHubAppConfig = {
  appId: "12345",
  installationId: "67890",
  privateKey: PRIVATE_KEY,
  owner: "example",
  repo: "game",
};

const SOURCE: ReportIssueSource = {
  title: "Door does not open",
  body: "Walk to the east door and interact. Nothing happens.",
  roomId: "main-street",
  buildId: "preview-abc123",
};
const REPORT_ID = "0bb85724-876a-4fe8-b0df-3612270cb192";
const OPERATION_KEY = createIssueOperationKey(REPORT_ID);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("GitHub App report bridge", () => {
  it("creates a short-lived RS256 app JWT with clock-skew allowance", () => {
    const now = Date.UTC(2026, 6, 18, 12, 0, 0);
    const token = createGitHubAppJwt(CONFIG.appId, PRIVATE_KEY, now);
    const [header, payload, signature] = token.split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({
      alg: "RS256",
      typ: "JWT",
    });
    expect(JSON.parse(Buffer.from(payload!, "base64url").toString())).toEqual({
      iat: now / 1_000 - 60,
      exp: now / 1_000 + 540,
      iss: "12345",
    });
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${header}.${payload}`);
    verifier.end();
    expect(verifier.verify(publicKey, Buffer.from(signature!, "base64url"))).toBe(true);
  });

  it("serializes only the GitHub allowlist and matches the playtest issue shape", () => {
    const sourceWithPrivateIdentity = {
      ...SOURCE,
      id: REPORT_ID,
      reporterAuthentikSub: "authentik-secret-sub",
      email: "player@example.test",
      persona: "Private Character Name",
      characterId: "mt-character-123",
    };
    const issue = serializeReportIssue(sourceWithPrivateIdentity, OPERATION_KEY);
    const rendered = JSON.stringify(issue);
    expect(issue.title).toBe("[Playtest] Door does not open");
    expect(issue.labels).toEqual(["playtest", "bug"]);
    expect(issue.body).toContain("## Room / location");
    expect(issue.body).toContain("## Expected behavior");
    expect(issue.body).toContain("## Actual behavior");
    expect(issue.body).toContain("## Steps to reproduce");
    expect(issue.body).not.toContain("## Category");
    expect(issue.body).not.toContain("## Coordinates");
    expect(issue.body).not.toContain("## Browser / OS");
    expect(issue.body).toContain(OPERATION_KEY);
    expect(issue.body).not.toContain(REPORT_ID);
    expect(rendered).not.toContain("authentik-secret-sub");
    expect(rendered).not.toContain("player@example.test");
    expect(rendered).not.toContain("Private Character Name");
    expect(rendered).not.toContain("mt-character-123");
  });

  it("mints a single-repo issues:write token, creates an issue, and posts the staff backlink", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ token: "ghs_installation_token" }, 201))
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            number: 42,
            node_id: "I_kwDOExample",
            html_url: "https://github.com/example/game/issues/42",
          },
          201,
        ),
      )
      .mockResolvedValueOnce(jsonResponse({ id: 99 }, 201));
    const bridge = createGitHubAppIssueBridge(CONFIG, {
      fetch: request,
      now: () => Date.UTC(2026, 6, 18, 12, 0, 0),
      apiBaseUrl: "https://api.github.test",
    });

    await expect(
      bridge.createIssue(SOURCE, "https://app.example/manager/reports/opaque-id", OPERATION_KEY),
    ).resolves.toEqual({
      number: 42,
      nodeId: "I_kwDOExample",
      htmlUrl: "https://github.com/example/game/issues/42",
      backlinkPosted: true,
    });

    expect(request).toHaveBeenCalledTimes(4);
    const [tokenUrl, tokenInit] = request.mock.calls[0]!;
    expect(tokenUrl).toBe("https://api.github.test/app/installations/67890/access_tokens");
    expect(JSON.parse(String(tokenInit?.body))).toEqual({
      repositories: ["game"],
      permissions: { issues: "write" },
    });
    expect(tokenInit?.headers).toMatchObject({ "x-github-api-version": GITHUB_API_VERSION });
    expect(tokenInit?.signal).toBeInstanceOf(AbortSignal);

    expect(request.mock.calls[1]?.[0]).toBe(
      "https://api.github.test/repos/example/game/issues?state=all&per_page=100&page=1",
    );
    const [issueUrl, issueInit] = request.mock.calls[2]!;
    expect(issueUrl).toBe("https://api.github.test/repos/example/game/issues");
    expect(issueInit?.headers).toMatchObject({
      authorization: "Bearer ghs_installation_token",
    });
    const issueBody = JSON.parse(String(issueInit?.body)) as {
      title: string;
      body: string;
      labels: string[];
    };
    expect(issueBody).toMatchObject({
      title: "[Playtest] Door does not open",
      labels: ["playtest", "bug"],
    });
    expect(issueBody.body).toContain(OPERATION_KEY);
    expect(issueBody.body).not.toContain(REPORT_ID);

    const [commentUrl, commentInit] = request.mock.calls[3]!;
    expect(commentUrl).toBe("https://api.github.test/repos/example/game/issues/42/comments");
    expect(JSON.parse(String(commentInit?.body))).toEqual({
      body: "<!-- dystopia-player-report-backlink:v1 -->\nStaff-only intake: [open report in triage](https://app.example/manager/reports/opaque-id)",
    });
  });

  it("reconciles a marked issue after an ambiguous create without making a duplicate", async () => {
    const existingBody = serializeReportIssue(SOURCE, OPERATION_KEY).body;
    const existingBacklink =
      "<!-- dystopia-player-report-backlink:v1 -->\nStaff-only intake: [open report in triage](https://app.example/manager/reports/opaque-id)";
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ token: "ghs_installation_token" }, 201))
      .mockResolvedValueOnce(
        jsonResponse([
          {
            number: 42,
            node_id: "I_recovered",
            html_url: "https://github.com/example/game/issues/42",
            body: existingBody,
          },
        ]),
      )
      .mockResolvedValueOnce(jsonResponse([{ id: 99, body: existingBacklink }]));
    const bridge = createGitHubAppIssueBridge(CONFIG, {
      fetch: request,
      apiBaseUrl: "https://api.github.test",
    });

    await expect(
      bridge.createIssue(SOURCE, "https://app.example/manager/reports/opaque-id", OPERATION_KEY),
    ).resolves.toEqual({
      number: 42,
      nodeId: "I_recovered",
      htmlUrl: "https://github.com/example/game/issues/42",
      backlinkPosted: true,
    });
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[1]?.[1]?.method).toBeUndefined();
    expect(request.mock.calls[2]?.[0]).toContain("/issues/42/comments?");
  });

  it("links another report without posting a second backlink comment", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ token: "ghs_installation_token" }, 201))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            number: 7,
            node_id: "I_existing",
            html_url: "https://github.com/example/game/issues/7",
          },
          200,
        ),
      );
    const bridge = createGitHubAppIssueBridge(CONFIG, {
      fetch: request,
      apiBaseUrl: "https://api.github.test",
    });

    await expect(bridge.linkExistingIssue(7)).resolves.toMatchObject({
      number: 7,
      nodeId: "I_existing",
      backlinkPosted: false,
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("rejects linking a pull request through the issues endpoint", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ token: "ghs_installation_token" }, 201))
      .mockResolvedValueOnce(
        jsonResponse({
          number: 8,
          node_id: "PR_existing",
          html_url: "https://github.com/example/game/pull/8",
          pull_request: { url: "https://api.github.test/pulls/8" },
        }),
      );
    const bridge = createGitHubAppIssueBridge(CONFIG, {
      fetch: request,
      apiBaseUrl: "https://api.github.test",
    });

    await expect(bridge.linkExistingIssue(8)).rejects.toThrow("Pull requests cannot be linked");
  });

  it("repairs a pending backlink idempotently without posting a duplicate", async () => {
    const existingBody =
      "<!-- dystopia-player-report-backlink:v1 -->\nStaff-only intake: [open report in triage](https://app.example/manager/reports/opaque-id)";
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ token: "ghs_installation_token" }, 201))
      .mockResolvedValueOnce(jsonResponse([{ id: 1, body: existingBody }]));
    const bridge = createGitHubAppIssueBridge(CONFIG, {
      fetch: request,
      apiBaseUrl: "https://api.github.test",
    });

    await expect(
      bridge.ensureBacklink(42, "https://app.example/manager/reports/opaque-id"),
    ).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]?.[0]).toBe(
      "https://api.github.test/repos/example/game/issues/42/comments?per_page=100&page=1",
    );
  });

  it("posts the one marked backlink when an existing issue has none", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ token: "ghs_installation_token" }, 201))
      .mockResolvedValueOnce(jsonResponse([]))
      .mockResolvedValueOnce(jsonResponse({ id: 100 }, 201));
    const bridge = createGitHubAppIssueBridge(CONFIG, {
      fetch: request,
      apiBaseUrl: "https://api.github.test",
    });

    await expect(
      bridge.ensureBacklink(43, "https://app.example/manager/reports/opaque-id"),
    ).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[2]?.[0]).toBe(
      "https://api.github.test/repos/example/game/issues/43/comments",
    );
    expect(JSON.parse(String(request.mock.calls[2]?.[1]?.body))).toEqual({
      body: "<!-- dystopia-player-report-backlink:v1 -->\nStaff-only intake: [open report in triage](https://app.example/manager/reports/opaque-id)",
    });
  });
});
