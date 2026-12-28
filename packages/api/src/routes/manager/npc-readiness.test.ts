import { describe, expect, it } from "vitest";
import { type AuthentikSourceConnection } from "../../authentik/admin-client.ts";
import {
  buildNpcReadiness,
  type NpcReadinessPlayerProjection,
  type NpcReadinessRuntimeProjection,
} from "./npc-readiness.ts";
import { setOutsideIdentity } from "../../outside-identity.ts";
import { guildIdentity } from "../../../test/support/outside-identity.ts";

setOutsideIdentity(guildIdentity);

const observedAt = new Date("2026-08-17T18:00:00.000Z");

function sourceConnection(
  userPk: number,
  sourceSlug = guildIdentity.source.slug,
): AuthentikSourceConnection {
  return {
    pk: userPk * 10,
    userPk,
    sourcePk: "source-pk",
    sourceSlug,
    sourceName: "Dreamland Reborn",
    sourceComponent: "authentik_sources_oauth.source",
    sourceModel: "authentik_sources_oauth.oauthsource",
    identifier: `guild:${userPk}`,
    created: "2026-08-01T00:00:00.000Z",
    lastUpdated: "2026-08-01T00:00:00.000Z",
  };
}

function player(
  id: string,
  overrides: Partial<NpcReadinessPlayerProjection> = {},
): NpcReadinessPlayerProjection {
  return {
    id,
    displayName: `NPC ${id}`,
    isNpc: true,
    hasOutsideCharacters: false,
    entersWorld: { hasSelection: true, hasAppearance: true },
    sourceConnections: [],
    ...overrides,
  };
}

function runtime(
  key: string,
  playerId: string,
  overrides: Partial<NpcReadinessRuntimeProjection> = {},
): NpcReadinessRuntimeProjection {
  return {
    key,
    displayName: `Runtime ${key}`,
    playerId,
    enabled: true,
    summonWindow: null,
    summonRestoresEnabled: null,
    scheduleWindow: null,
    state: "running",
    lastHeartbeatAt: new Date("2026-08-17T17:59:55.000Z"),
    lastError: null,
    restartCount: 0,
    ...overrides,
  };
}

function resultFor(
  players: readonly NpcReadinessPlayerProjection[],
  runtimes: readonly NpcReadinessRuntimeProjection[],
  identityInventory: "available" | "unknown" = "available",
) {
  return buildNpcReadiness(players, runtimes, {
    identityInventory,
    presenceObservation: "available",
    observedAt,
  });
}

describe("NPC readiness", () => {
  it("asks nothing of an NPC's account, because no NPC signs in", () => {
    const result = resultFor(
      [player("local"), player("guild-linked", { sourceConnections: [sourceConnection(1)] })],
      [runtime("local", "local"), runtime("guild-linked", "guild-linked")],
    );

    expect(result.findings).toEqual([]);
  });

  it("describes an NPC without a runtime as an ordinary unassigned shift", () => {
    const result = resultFor([player("cast")], []);

    expect(result.findings).toContainEqual(
      expect.objectContaining({
        id: "no-runtime:cast",
        code: "no-runtime",
        severity: "info",
        title: "No shift assigned",
        playerKeys: ["db-cast"],
        repairKey: "db-cast",
      }),
    );
  });

  it("reports disabled, off-duty, and failed runtime facts separately", () => {
    const scheduled = runtime("watch", "watch-player", {
      enabled: false,
      scheduleWindow: {
        startsAt: "2026-08-17T15:00:00.000Z",
        endsAt: "2026-08-17T17:00:00.000Z",
      },
      state: "failed",
      lastHeartbeatAt: new Date("2026-08-17T16:59:00.000Z"),
      lastError: "Browser exited",
      restartCount: 3,
    });

    const result = resultFor([], [scheduled]);

    expect(result.findings.map((finding) => finding.code)).toEqual([
      "runtime-failed",
      "runtime-disabled",
      "runtime-off-duty",
    ]);
    expect(result.findings.find((finding) => finding.code === "runtime-failed")?.detail).toContain(
      "State: failed. Last error: Browser exited. Restarts: 3. " +
        "Last heartbeat: 2026-08-17T16:59:00.000Z.",
    );
    expect(result.findings).toContainEqual(
      expect.objectContaining({ code: "runtime-disabled", repairKey: "watch" }),
    );
    expect(result.findings).toContainEqual(
      expect.objectContaining({ code: "runtime-off-duty", repairKey: "watch" }),
    );
  });

  it("names a silent supervisor once, and blames it instead of every stale NPC", () => {
    const observedAt = new Date("2026-08-17T18:00:00.000Z");
    const staleHeartbeat = new Date("2026-08-17T17:00:00.000Z");
    const running = runtime("watch", "watch-player", {
      state: "running",
      lastHeartbeatAt: staleHeartbeat,
    });

    const silent = buildNpcReadiness([], [running], {
      identityInventory: "unknown",
      presenceObservation: "available",
      observedAt,
      supervisor: {
        lastRosterPollAt: new Date("2026-08-17T17:58:00.000Z"),
        sinceAt: new Date("2026-08-17T12:00:00.000Z"),
      },
    });
    // The outage is reported once as danger; the per-runtime stale finding is
    // suppressed because during an outage EVERY row is stale and repeating it
    // per NPC would bury the one actionable fact.
    expect(silent.findings.map((finding) => finding.code)).toEqual(["supervisor-unreachable"]);
    expect(silent.findings[0]).toMatchObject({ severity: "danger", repairKey: null });
    expect(silent.findings[0]!.detail).toContain("2026-08-17T17:58:00.000Z");

    // A fresh poll: no outage, and the stale runtime is now individually
    // suspect.
    const polling = buildNpcReadiness([], [running], {
      identityInventory: "unknown",
      presenceObservation: "available",
      observedAt,
      supervisor: { lastRosterPollAt: observedAt, sinceAt: observedAt },
    });
    expect(polling.findings.map((finding) => finding.code)).toEqual(["runtime-stale"]);
    expect(polling.findings[0]!.detail).toContain(staleHeartbeat.toISOString());
  });

  it("gives a fresh api its grace, then treats continued silence as the outage", () => {
    const sinceAt = new Date("2026-08-17T18:00:00.000Z");
    const row = runtime("watch", "watch-player", { state: "stopped" });
    const graced = buildNpcReadiness([], [row], {
      identityInventory: "unknown",
      presenceObservation: "available",
      observedAt: new Date(sinceAt.valueOf() + 30_000),
      supervisor: { lastRosterPollAt: null, sinceAt },
    });
    expect(graced.findings).toEqual([]);

    const overdue = buildNpcReadiness([], [row], {
      identityInventory: "unknown",
      presenceObservation: "available",
      observedAt: new Date(sinceAt.valueOf() + 90_000),
      supervisor: { lastRosterPollAt: null, sinceAt },
    });
    expect(overdue.findings.map((finding) => finding.code)).toEqual(["supervisor-unreachable"]);
    expect(overdue.findings[0]!.detail).toContain("since the api started");

    // Silence over an empty roster is not an outage anyone needs paged about.
    const empty = buildNpcReadiness([], [], {
      identityInventory: "unknown",
      presenceObservation: "available",
      observedAt: new Date(sinceAt.valueOf() + 90_000),
      supervisor: { lastRosterPollAt: null, sinceAt },
    });
    expect(empty.findings).toEqual([]);
  });

  it("does not tell staff to enable an NPC the door is guaranteed to refuse", () => {
    const playerId = "cast-player";
    const undressed = player(playerId, {
      entersWorld: { hasSelection: true, hasAppearance: false },
    });
    const disabled = runtime("guide", playerId, { enabled: false, state: "stopped" });

    // identityInventory "unknown" keeps the identity findings out of frame;
    // this test is about the disabled-vs-cannot-enter interplay alone.
    const result = buildNpcReadiness([undressed], [disabled], {
      identityInventory: "unknown",
      presenceObservation: "available",
      observedAt: new Date("2026-08-17T18:00:00.000Z"),
    });

    // The danger card names the real next step (dress it); a second card
    // advising "enable it" would launch a browser into a refused door.
    expect(result.findings.map((finding) => finding.code)).toEqual(["cannot-enter-world"]);
  });

  it("does not describe an expired summon as an editable off-duty schedule", () => {
    // A summon is its own window now, and it leaves the runtime's ordinary
    // schedule untouched. There is nothing here for staff to go and edit, so a
    // spent summon must not be reported as a schedule that needs attention.
    const summoned = runtime("summoned", "summoned-player", {
      summonWindow: {
        startsAt: "2026-08-17T15:00:00.000Z",
        endsAt: "2026-08-17T17:00:00.000Z",
      },
      state: "stopped",
      lastHeartbeatAt: null,
    });

    const result = resultFor([], [summoned]);

    expect(result.findings).not.toContainEqual(
      expect.objectContaining({ code: "runtime-off-duty" }),
    );
  });

  it("reports a pending retry with its persisted diagnostics", () => {
    const result = resultFor(
      [],
      [
        runtime("retrying", "retry-player", {
          state: "stopped",
          lastError: "Timed out",
          lastHeartbeatAt: null,
          restartCount: 2,
        }),
      ],
    );

    const finding = result.findings.find((candidate) => candidate.code === "runtime-restarting");
    expect(finding).toMatchObject({ severity: "warning", repairKey: "retrying" });
    expect(finding?.detail).toContain(
      "State: stopped. Last error: Timed out. Restarts: 2. Last heartbeat: never.",
    );
  });

  it("distinguishes an active launch from a waiting retry", () => {
    const result = resultFor(
      [],
      [
        runtime("launching", "launching-player", {
          state: "starting",
          restartCount: 2,
        }),
      ],
    );

    const finding = result.findings.find((candidate) => candidate.code === "runtime-restarting");
    expect(finding?.detail).toContain("is launching after a prior failure");
    expect(finding?.detail).toContain("Wait for the launch to finish");
    expect(finding?.detail).not.toContain("waiting for another launch attempt");
    expect(finding?.detail).not.toContain("Review the error");
  });

  it("does not report a disabled runtime as still retrying", () => {
    const result = resultFor(
      [],
      [
        runtime("disabled-retry", "disabled-player", {
          enabled: false,
          state: "stopped",
          lastError: "Timed out",
          restartCount: 2,
        }),
      ],
    );

    expect(result.findings).not.toContainEqual(
      expect.objectContaining({ code: "runtime-restarting" }),
    );
    expect(result.findings).toContainEqual(expect.objectContaining({ code: "runtime-disabled" }));
  });

  it("warns when an NPC flag covers Guild login and Guild-backed character history", () => {
    const likelyHuman = player("human", {
      displayName: "Human Player",
      hasOutsideCharacters: true,
      sourceConnections: [sourceConnection(1)],
    });

    const result = resultFor([likelyHuman], [runtime("human", "human")]);

    expect(result.findings).toContainEqual(
      expect.objectContaining({
        id: "human-account-marked-npc:human",
        code: "human-account-marked-npc",
        severity: "warning",
        playerKeys: ["db-human"],
        repairKey: "db-human",
      }),
    );
  });

  it("keeps identity-derived findings unknown when Authentik inventory is unavailable", () => {
    const likelyHuman = player("unknown", {
      hasOutsideCharacters: true,
      sourceConnections: [sourceConnection(1)],
    });

    const result = resultFor([likelyHuman], [], "unknown");

    expect(result.identityInventory).toBe("unknown");
    expect(result.findings.map((finding) => finding.code)).toEqual(["no-runtime"]);
  });

  it("returns stable, sorted, deduplicated findings without reading the wall clock", () => {
    const duplicatedPlayer = player("stable");
    const duplicatedRuntime = runtime("stable", "stable", { enabled: false });
    const first = resultFor(
      [duplicatedPlayer, duplicatedPlayer],
      [duplicatedRuntime, duplicatedRuntime],
    );
    const second = resultFor(
      [duplicatedPlayer, duplicatedPlayer],
      [duplicatedRuntime, duplicatedRuntime],
    );

    expect(second).toEqual(first);
    expect(first.findings.map((finding) => finding.id)).toEqual(["runtime-disabled:stable"]);
    expect(new Set(first.findings.map((finding) => finding.id)).size).toBe(first.findings.length);
  });
});
