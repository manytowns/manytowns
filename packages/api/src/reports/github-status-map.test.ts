import { describe, expect, it } from "vitest";
import {
  GITHUB_DISPATCH_LABEL,
  GITHUB_PLAYER_STATUS_LABELS,
  GITHUB_PLAYER_STATUS_MAP_VERSION,
  mapGitHubIssueStatus,
  recognizeGitHubLabels,
  type GitHubIssueStateReason,
  type RecognizedGitHubLabels,
} from "./github-status-map.ts";

function mapped(
  state: "open" | "closed",
  stateReason: GitHubIssueStateReason,
  statusLabels: RecognizedGitHubLabels["statusLabels"] = [],
) {
  return mapGitHubIssueStatus({
    state,
    stateReason,
    recognizedLabels: { statusLabels, dispatch: false },
  });
}

describe("GitHub player-status map", () => {
  it("has an explicit version and discards every unrecognized label", () => {
    expect(GITHUB_PLAYER_STATUS_MAP_VERSION).toBe(1);
    expect(
      recognizeGitHubLabels([
        " private-security-triage ",
        "PLAYER:SHIPPED",
        ` ${GITHUB_DISPATCH_LABEL.toUpperCase()} `,
        "player:shipped",
      ]),
    ).toEqual({
      statusLabels: [GITHUB_PLAYER_STATUS_LABELS.shipped],
      dispatch: true,
    });
  });

  it.each([
    [GITHUB_PLAYER_STATUS_LABELS.linked, "linked", null],
    [GITHUB_PLAYER_STATUS_LABELS.shipped, "shipped", null],
    [GITHUB_PLAYER_STATUS_LABELS.declined, "declined", "Staff marked this request as declined."],
  ] as const)("lets the reserved %s label override issue state", (label, status, reason) => {
    expect(mapped("closed", "not_planned", [label])).toEqual({
      ok: true,
      version: 1,
      status,
      declineReason: reason,
      basis: "reserved_label",
    });
  });

  it("fails closed when more than one reserved status label is present", () => {
    expect(
      mapped("open", null, [
        GITHUB_PLAYER_STATUS_LABELS.linked,
        GITHUB_PLAYER_STATUS_LABELS.shipped,
      ]),
    ).toEqual({
      ok: false,
      version: 1,
      code: "conflicting_status_labels",
    });
  });

  it("deduplicates a repeated reserved label before mapping", () => {
    expect(
      mapped("open", null, [
        GITHUB_PLAYER_STATUS_LABELS.shipped,
        GITHUB_PLAYER_STATUS_LABELS.shipped,
      ]),
    ).toMatchObject({ ok: true, status: "shipped" });
  });

  it.each([
    ["open", null, "linked", null],
    ["closed", "completed", "shipped", null],
    ["closed", "not_planned", "declined", "Staff closed this request as not planned."],
  ] as const)("maps issue state %s/%s to %s", (state, stateReason, status, declineReason) => {
    expect(mapped(state, stateReason)).toEqual({
      ok: true,
      version: 1,
      status,
      declineReason,
      basis: "issue_state",
    });
  });

  it.each([null, "unknown"] as const)(
    "does not guess what a closed issue with reason %s means",
    (stateReason) => {
      expect(mapped("closed", stateReason)).toEqual({
        ok: false,
        version: 1,
        code: "unmapped_closed_state",
      });
    },
  );
});
