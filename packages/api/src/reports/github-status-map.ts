/**
 * Versioned, player-safe projection of GitHub issue state.
 *
 * Only these reserved labels cross the GitHub-to-player boundary. Callers must
 * not retain or expose arbitrary labels from a private repository.
 */
export const GITHUB_PLAYER_STATUS_MAP_VERSION = 1 as const;

export const GITHUB_PLAYER_STATUS_LABELS = {
  linked: "player:linked",
  shipped: "player:shipped",
  declined: "player:declined",
} as const;

export const GITHUB_DISPATCH_LABEL = "player:dispatch";

export type GitHubPlayerStatus = keyof typeof GITHUB_PLAYER_STATUS_LABELS;
export type GitHubPlayerStatusLabel = (typeof GITHUB_PLAYER_STATUS_LABELS)[GitHubPlayerStatus];
export type GitHubIssueState = "open" | "closed";
export type GitHubIssueStateReason = "completed" | "not_planned" | "unknown" | null;

export interface RecognizedGitHubLabels {
  /** Deterministically ordered and deduplicated reserved status labels. */
  statusLabels: GitHubPlayerStatusLabel[];
  dispatch: boolean;
}

export interface GitHubStatusMapInput {
  state: GitHubIssueState;
  stateReason: GitHubIssueStateReason;
  recognizedLabels: RecognizedGitHubLabels;
}

export interface GitHubStatusMappingSuccess {
  ok: true;
  version: typeof GITHUB_PLAYER_STATUS_MAP_VERSION;
  status: GitHubPlayerStatus;
  declineReason: string | null;
  basis: "reserved_label" | "issue_state";
}

export interface GitHubStatusMappingFailure {
  ok: false;
  version: typeof GITHUB_PLAYER_STATUS_MAP_VERSION;
  code: "conflicting_status_labels" | "unmapped_closed_state";
}

export type GitHubStatusMappingResult = GitHubStatusMappingSuccess | GitHubStatusMappingFailure;

const ORDERED_STATUS_LABELS = [
  GITHUB_PLAYER_STATUS_LABELS.linked,
  GITHUB_PLAYER_STATUS_LABELS.shipped,
  GITHUB_PLAYER_STATUS_LABELS.declined,
] as const;

const STATUS_BY_LABEL = new Map<GitHubPlayerStatusLabel, GitHubPlayerStatus>([
  [GITHUB_PLAYER_STATUS_LABELS.linked, "linked"],
  [GITHUB_PLAYER_STATUS_LABELS.shipped, "shipped"],
  [GITHUB_PLAYER_STATUS_LABELS.declined, "declined"],
]);

function normalizedLabel(value: string): string {
  return value.trim().toLocaleLowerCase("en-US");
}

/**
 * Reduce a complete GitHub label list to the fixed player-safe allowlist.
 * Unknown/private labels are deliberately discarded rather than returned.
 */
export function recognizeGitHubLabels(labels: readonly string[]): RecognizedGitHubLabels {
  const normalized = new Set(labels.map(normalizedLabel));
  return {
    statusLabels: ORDERED_STATUS_LABELS.filter((label) => normalized.has(label)),
    dispatch: normalized.has(GITHUB_DISPATCH_LABEL),
  };
}

/**
 * Map the allowlisted GitHub projection to the existing feedback state model.
 * Reserved status labels have explicit precedence over issue state. Ambiguous
 * labels and unknown closed reasons fail closed and must not mutate reports.
 */
export function mapGitHubIssueStatus(input: GitHubStatusMapInput): GitHubStatusMappingResult {
  const labels = [...new Set(input.recognizedLabels.statusLabels)];
  if (labels.length > 1) {
    return {
      ok: false,
      version: GITHUB_PLAYER_STATUS_MAP_VERSION,
      code: "conflicting_status_labels",
    };
  }

  const label = labels[0];
  if (label) {
    const status = STATUS_BY_LABEL.get(label);
    if (!status) {
      // The input type is closed, but keep the runtime boundary fail-closed if
      // an untyped caller constructs an impossible value.
      return {
        ok: false,
        version: GITHUB_PLAYER_STATUS_MAP_VERSION,
        code: "conflicting_status_labels",
      };
    }
    return {
      ok: true,
      version: GITHUB_PLAYER_STATUS_MAP_VERSION,
      status,
      declineReason: status === "declined" ? "Staff marked this request as declined." : null,
      basis: "reserved_label",
    };
  }

  if (input.state === "open") {
    return {
      ok: true,
      version: GITHUB_PLAYER_STATUS_MAP_VERSION,
      status: "linked",
      declineReason: null,
      basis: "issue_state",
    };
  }
  if (input.stateReason === "completed") {
    return {
      ok: true,
      version: GITHUB_PLAYER_STATUS_MAP_VERSION,
      status: "shipped",
      declineReason: null,
      basis: "issue_state",
    };
  }
  if (input.stateReason === "not_planned") {
    return {
      ok: true,
      version: GITHUB_PLAYER_STATUS_MAP_VERSION,
      status: "declined",
      declineReason: "Staff closed this request as not planned.",
      basis: "issue_state",
    };
  }
  return {
    ok: false,
    version: GITHUB_PLAYER_STATUS_MAP_VERSION,
    code: "unmapped_closed_state",
  };
}
