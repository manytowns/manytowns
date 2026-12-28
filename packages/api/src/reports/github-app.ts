import { createHash, createSign } from "node:crypto";
import type { GitHubAppConfig } from "../config.ts";

export const GITHUB_API_VERSION = "2026-03-10";

export interface ReportIssueSource {
  title: string;
  body: string;
  roomId: string | null;
  buildId: string | null;
}

export interface GitHubIssueDraft {
  title: string;
  body: string;
  labels: string[];
}

export interface LinkedGitHubIssue {
  number: number;
  nodeId: string;
  htmlUrl: string;
  backlinkPosted: boolean;
}

interface GitHubIssueResponse {
  number?: unknown;
  node_id?: unknown;
  html_url?: unknown;
  body?: unknown;
  pull_request?: unknown;
}

interface InstallationTokenResponse {
  token?: unknown;
  expires_at?: unknown;
}

export interface GitHubAppIssueBridge {
  createIssue(
    source: ReportIssueSource,
    staffBacklink: string,
    operationKey: string,
  ): Promise<LinkedGitHubIssue>;
  /** Attach another DB report to a canonical issue without adding another bot comment. */
  linkExistingIssue(issueNumber: number): Promise<LinkedGitHubIssue>;
  /** Idempotently repair the one canonical staff-only backlink comment. */
  ensureBacklink(issueNumber: number, staffBacklink: string): Promise<void>;
}

interface GitHubAppBridgeOptions {
  fetch?: typeof fetch;
  now?: () => number;
  apiBaseUrl?: string;
  timeoutMs?: number;
  onBacklinkFailure?: (error: unknown) => void;
}

const BACKLINK_MARKER = "<!-- dystopia-player-report-backlink:v1 -->";
const CREATE_MARKER_PREFIX = "dystopia-player-report-create:v1";
const MAX_COMMENT_SCAN_PAGES = 20;
const MAX_ISSUE_SCAN_PAGES = 20;

function backlinkBody(staffBacklink: string): string {
  return `${BACKLINK_MARKER}\nStaff-only intake: [open report in triage](${staffBacklink})`;
}

export function createIssueOperationKey(reportId: string): string {
  return createHash("sha256").update(`${CREATE_MARKER_PREFIX}\0${reportId}`, "utf8").digest("hex");
}

function creationMarker(operationKey: string): string {
  if (!/^[0-9a-f]{64}$/.test(operationKey)) {
    throw new Error("A valid player-report issue operation key is required.");
  }
  return `<!-- ${CREATE_MARKER_PREFIX}:${operationKey} -->`;
}

function base64Url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

/**
 * GitHub App authentication uses a ten-minute-or-shorter RS256 JWT. The issued
 * time is backdated by one minute, per GitHub's clock-skew guidance. The JWT is
 * used only to mint a repository-scoped installation token and is never stored.
 */
export function createGitHubAppJwt(
  appId: string,
  privateKey: string,
  nowMs: number = Date.now(),
): string {
  const nowSeconds = Math.floor(nowMs / 1_000);
  const encodedHeader = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const encodedPayload = base64Url(
    JSON.stringify({
      iat: nowSeconds - 60,
      exp: nowSeconds + 9 * 60,
      iss: appId,
    }),
  );
  const unsigned = `${encodedHeader}.${encodedPayload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  return `${unsigned}.${signer.sign(privateKey).toString("base64url")}`;
}

function cleanText(value: string, maxLength: number): string {
  return value.replaceAll("\0", "").trim().slice(0, maxLength);
}

function markdownValue(value: string | null | undefined, fallback = "Not captured"): string {
  const cleaned = value ? cleanText(value, 8_000) : "";
  if (!cleaned) return fallback;
  return cleaned
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

/**
 * Serialize by explicit allowlist. Identity, email, Authentik subject, persona,
 * and character fields are intentionally absent from the input contract and can
 * therefore never be copied into GitHub by object spreading.
 */
export function serializeReportIssue(
  source: ReportIssueSource,
  operationKey?: string,
): GitHubIssueDraft {
  const title = cleanText(source.title, 180) || "Untitled player report";
  return {
    title: `[Playtest] ${title}`,
    labels: ["playtest", "bug"],
    body: [
      "## Room / location",
      markdownValue(source.roomId),
      "",
      "## Expected behavior",
      "> The reported interaction should complete without the described failure.",
      "",
      "## Actual behavior",
      markdownValue(source.body, "No additional detail supplied"),
      "",
      "## Steps to reproduce",
      markdownValue(source.body, "No additional detail supplied"),
      "",
      "## Build",
      markdownValue(source.buildId),
      ...(operationKey ? ["", creationMarker(operationKey)] : []),
    ].join("\n"),
  };
}

function issueFromResponse(
  response: GitHubIssueResponse,
  expectedNumber?: number,
): Omit<LinkedGitHubIssue, "backlinkPosted"> {
  if (
    typeof response.number !== "number" ||
    !Number.isSafeInteger(response.number) ||
    response.number < 1 ||
    typeof response.node_id !== "string" ||
    !response.node_id ||
    typeof response.html_url !== "string" ||
    !response.html_url
  ) {
    throw new Error("GitHub returned an invalid issue response.");
  }
  if (expectedNumber !== undefined && response.number !== expectedNumber) {
    throw new Error("GitHub returned the wrong issue.");
  }
  if (response.pull_request !== undefined) {
    throw new Error("Pull requests cannot be linked as report issues.");
  }
  return { number: response.number, nodeId: response.node_id, htmlUrl: response.html_url };
}

async function responseJson(response: Response, operation: string): Promise<unknown> {
  if (!response.ok) {
    throw new Error(`GitHub ${operation} failed with HTTP ${response.status}.`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`GitHub ${operation} returned invalid JSON.`);
  }
}

/** Create the least-privilege, single-repository GitHub App issue bridge. */
export function createGitHubAppIssueBridge(
  config: GitHubAppConfig,
  options: GitHubAppBridgeOptions = {},
): GitHubAppIssueBridge {
  const request = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const apiBaseUrl = (options.apiBaseUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 10_000;
  const githubRequest: typeof fetch = (input, init = {}) =>
    request(input, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(timeoutMs),
    });
  const repositoryPath = `${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`;
  const headers = (authorization: string): Record<string, string> => ({
    accept: "application/vnd.github+json",
    authorization: `Bearer ${authorization}`,
    "content-type": "application/json",
    "x-github-api-version": GITHUB_API_VERSION,
  });

  const installationToken = async (): Promise<string> => {
    const jwt = createGitHubAppJwt(config.appId, config.privateKey, now());
    const response = await githubRequest(
      `${apiBaseUrl}/app/installations/${encodeURIComponent(config.installationId)}/access_tokens`,
      {
        method: "POST",
        headers: headers(jwt),
        body: JSON.stringify({
          repositories: [config.repo],
          permissions: { issues: "write" },
        }),
      },
    );
    const result = (await responseJson(
      response,
      "installation-token exchange",
    )) as InstallationTokenResponse | null;
    if (!result || typeof result.token !== "string" || !result.token) {
      throw new Error("GitHub returned an invalid installation token.");
    }
    return result.token;
  };

  const postBacklink = async (
    token: string,
    issueNumber: number,
    staffBacklink: string,
  ): Promise<void> => {
    const response = await githubRequest(
      `${apiBaseUrl}/repos/${repositoryPath}/issues/${issueNumber}/comments`,
      {
        method: "POST",
        headers: headers(token),
        body: JSON.stringify({ body: backlinkBody(staffBacklink) }),
      },
    );
    await responseJson(response, "issue backlink");
  };

  const ensureBacklinkWithToken = async (
    token: string,
    issueNumber: number,
    staffBacklink: string,
  ): Promise<void> => {
    for (let page = 1; page <= MAX_COMMENT_SCAN_PAGES; page += 1) {
      const response = await githubRequest(
        `${apiBaseUrl}/repos/${repositoryPath}/issues/${issueNumber}/comments?per_page=100&page=${page}`,
        { headers: headers(token) },
      );
      const comments = await responseJson(response, "issue-comment lookup");
      if (!Array.isArray(comments)) throw new Error("GitHub returned invalid issue comments.");
      if (
        comments.some(
          (comment) =>
            comment !== null &&
            typeof comment === "object" &&
            typeof (comment as { body?: unknown }).body === "string" &&
            (comment as { body: string }).body.includes(BACKLINK_MARKER),
        )
      ) {
        return;
      }
      if (comments.length < 100) {
        await postBacklink(token, issueNumber, staffBacklink);
        return;
      }
    }
    // Fail closed instead of risking a duplicate when an unusually large issue
    // exceeds the bounded verification scan. The DB keeps this repair pending.
    throw new Error("GitHub issue has too many comments to verify a unique backlink safely.");
  };

  const findIssueByOperationKey = async (
    token: string,
    operationKey: string,
  ): Promise<Omit<LinkedGitHubIssue, "backlinkPosted"> | null> => {
    const marker = creationMarker(operationKey);
    for (let page = 1; page <= MAX_ISSUE_SCAN_PAGES; page += 1) {
      const response = await githubRequest(
        `${apiBaseUrl}/repos/${repositoryPath}/issues?state=all&per_page=100&page=${page}`,
        { headers: headers(token) },
      );
      const issues = await responseJson(response, "creation-marker lookup");
      if (!Array.isArray(issues)) throw new Error("GitHub returned an invalid issue list.");
      const found = issues.find(
        (issue) =>
          issue !== null &&
          typeof issue === "object" &&
          typeof (issue as GitHubIssueResponse).body === "string" &&
          ((issue as GitHubIssueResponse).body as string).includes(marker),
      );
      if (found) return issueFromResponse(found as GitHubIssueResponse);
      if (issues.length < 100) return null;
    }
    // Never create when the bounded scan cannot prove absence; this preserves
    // at-most-once semantics for repositories with unusually deep issue history.
    throw new Error("GitHub has too many issues to verify a unique creation marker safely.");
  };

  return {
    async createIssue(source, staffBacklink, operationKey) {
      const token = await installationToken();
      const recovered = await findIssueByOperationKey(token, operationKey);
      const draft = serializeReportIssue(source, operationKey);
      const issue = recovered
        ? recovered
        : issueFromResponse(
            (await responseJson(
              await githubRequest(`${apiBaseUrl}/repos/${repositoryPath}/issues`, {
                method: "POST",
                headers: headers(token),
                body: JSON.stringify(draft),
              }),
              "issue creation",
            )) as GitHubIssueResponse,
          );
      let backlinkPosted = false;
      try {
        if (recovered) await ensureBacklinkWithToken(token, issue.number, staffBacklink);
        else await postBacklink(token, issue.number, staffBacklink);
        backlinkPosted = true;
      } catch (error) {
        // The issue/link is still useful and must be persisted even if this
        // best-effort convenience comment fails. DB audit state records pending
        // repair, and ensureBacklink performs the idempotent retry.
        options.onBacklinkFailure?.(error);
      }
      return { ...issue, backlinkPosted };
    },

    async linkExistingIssue(issueNumber) {
      if (!Number.isSafeInteger(issueNumber) || issueNumber < 1) {
        throw new Error("A positive GitHub issue number is required.");
      }
      const token = await installationToken();
      const response = await githubRequest(
        `${apiBaseUrl}/repos/${repositoryPath}/issues/${issueNumber}`,
        { headers: headers(token) },
      );
      const issue = issueFromResponse(
        (await responseJson(response, "issue lookup")) as GitHubIssueResponse,
        issueNumber,
      );
      return {
        ...issue,
        // The route's issue-serialized ensureBacklink call creates the marker if
        // this is the first DB link and observes it for report two (or twenty).
        backlinkPosted: false,
      };
    },

    async ensureBacklink(issueNumber, staffBacklink) {
      if (!Number.isSafeInteger(issueNumber) || issueNumber < 1) {
        throw new Error("A positive GitHub issue number is required.");
      }
      const token = await installationToken();
      await ensureBacklinkWithToken(token, issueNumber, staffBacklink);
    },
  };
}
