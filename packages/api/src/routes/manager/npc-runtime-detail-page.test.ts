import { describe, expect, it } from "vitest";
import { renderNpcRuntimeDetailPage } from "./npc-runtime-detail-page.ts";
import type { NpcRuntimeSummary } from "./npc-runtimes.ts";

const staffPlayerId = "11111111-1111-4111-8111-111111111111";
const otherPlayerId = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-08-17T12:00:00.000Z");

function runtime(overrides: Partial<NpcRuntimeSummary> = {}): NpcRuntimeSummary {
  return {
    key: "wick",
    displayName: "Wick",
    characterId: "22222222-2222-4222-8222-222222222222",
    roomPath: "maps/town/gate.wam",
    scenarioKey: "wick-gate-guide",
    summonStartsAt: null,
    summonEndsAt: null,
    summonRestoresEnabled: null,
    stationX: null,
    stationY: null,
    stationFacing: null,
    summonedByPlayerId: null,
    summonedByDisplayName: null,
    possessedByPlayerId: null,
    possessedByDisplayName: null,
    possessionStartedAt: null,
    possessionExpiresAt: null,
    possessionReason: null,
    identitySessionState: "none",
    hasAppearance: true,
    requireAudience: true,
    speechGapSeconds: null,
    startOffsetSeconds: null,
    enabled: true,
    state: "running",
    lastHeartbeatAt: new Date("2026-08-17T11:59:55.000Z"),
    lastError: null,
    restartCount: 0,
    updatedAt: new Date("2026-08-17T11:00:00.000Z"),
    ...overrides,
    scheduleWindow: overrides.scheduleWindow ?? null,
  };
}

const held = (overrides: Partial<NpcRuntimeSummary> = {}) =>
  runtime({
    possessedByPlayerId: staffPlayerId,
    possessedByDisplayName: "Robin",
    possessionStartedAt: new Date("2026-08-17T11:30:00.000Z"),
    possessionExpiresAt: new Date("2026-08-17T12:30:00.000Z"),
    possessionReason: "running the gate scene",
    state: "stopped",
    ...overrides,
  });

const director = {
  actorPlayerId: staffPlayerId,
  actorIsGm: true,
  canPossess: true,
  canEditAppearance: true,
};

describe("NPC runtime detail page", () => {
  it("links back to the board and names the runtime and its Authentik account", () => {
    const html = renderNpcRuntimeDetailPage(runtime(), director, NOW);
    expect(html).toContain('href="/manager/npc-runtimes"');
    expect(html).toContain("<h1>Wick</h1>");
    expect(html).toContain("<code>npc-wick</code>");
  });

  describe("the stage", () => {
    it("offers one take form, with a required reason, when nobody holds the stage", () => {
      const html = renderNpcRuntimeDetailPage(runtime({ state: "stopped" }), director, NOW);
      expect(html).toContain('action="/manager/npc-runtimes/wick/possession"');
      expect(html).toContain('name="reason"');
      expect(html).toContain('name="durationMinutes"');
      expect(html).toContain("Take the stage");
      expect(html).not.toContain("/possession/release");
    });

    it("replaces the take form with release once a director holds it", () => {
      const html = renderNpcRuntimeDetailPage(held(), director, NOW);
      expect(html).toContain('action="/manager/npc-runtimes/wick/possession/release"');
      expect(html).toContain("Robin");
      expect(html).toContain("running the gate scene");
      // Offering the full take form would invite taking a stage someone
      // already holds — but the HOLDER keeps a one-click re-check, because
      // self-re-take is the designed retry for a pending seat and doubles as
      // a lease renewal.
      expect(html).not.toContain("Hold the stage for");
      expect(html).toContain("Re-check the seat");
      expect(html).toContain('value="running the gate scene"');
      // The renewal re-posts the lease's own hour, not the 60-minute default
      // blindly — held() runs 11:30 to 12:30.
      expect(html).toContain('name="durationMinutes" value="60"');
      const fourHour = renderNpcRuntimeDetailPage(
        held({ possessionExpiresAt: new Date("2026-08-17T15:30:00.000Z") }),
        director,
        NOW,
      );
      expect(fourHour).toContain('name="durationMinutes" value="240"');

      // Another GM sees release only: the re-check belongs to the holder.
      const other = renderNpcRuntimeDetailPage(
        held(),
        { ...director, actorPlayerId: otherPlayerId },
        NOW,
      );
      expect(other).not.toContain("Re-check the seat");
      expect(other).not.toContain("Hold the stage for");
    });

    it("weights force release like retirement: the typed key gates it", () => {
      const html = renderNpcRuntimeDetailPage(held(), director, NOW);
      const force = html.match(/<details><summary[^>]*>Force release[\s\S]*?<\/details>/u)?.[0];
      expect(force).toContain('name="confirm"');
      expect(force).toContain("Type the NPC's key to confirm");
    });

    it("still offers release on an expired lease and says why it is needed", () => {
      const html = renderNpcRuntimeDetailPage(
        held({ possessionExpiresAt: new Date("2026-08-17T11:45:00.000Z") }),
        director,
        NOW,
      );
      expect(html).toContain(">releasing<");
      expect(html).toContain("/possession/release");
      expect(html).toContain("This lease has expired");
    });

    it("gives a non-GM holder release but never the force override", () => {
      const holderOnly = { ...director, actorIsGm: false };
      const mine = renderNpcRuntimeDetailPage(held(), holderOnly, NOW);
      expect(mine).toContain("/possession/release");
      expect(mine).not.toContain("Force release");

      // Someone else's stage is not theirs to end.
      const theirs = renderNpcRuntimeDetailPage(
        held({ possessedByPlayerId: otherPlayerId }),
        holderOnly,
        NOW,
      );
      expect(theirs).not.toContain("/possession/release");
      expect(theirs).toContain("Only the director holding this NPC or a GM");

      expect(renderNpcRuntimeDetailPage(held(), director, NOW)).toContain("Force release");
    });

    it("shows the stage read-only to staff who may not direct", () => {
      const html = renderNpcRuntimeDetailPage(
        runtime({ state: "stopped" }),
        { ...director, canPossess: false },
        NOW,
      );
      expect(html).toContain(">nobody<");
      expect(html).not.toContain("/possession");
    });

    it("warns loudly when a claimed stage is not yet confirmed empty", () => {
      const html = renderNpcRuntimeDetailPage(
        held(),
        { ...director, alert: "not confirmed empty yet" },
        NOW,
      );
      // A quiet ok-note here would read as "you're on", which is the collision.
      expect(html).toContain('role="alert"');
      expect(html).toContain("not confirmed empty yet");
    });

    it("escapes a hostile possession reason and holder name", () => {
      const html = renderNpcRuntimeDetailPage(
        held({ possessedByDisplayName: "<script>x</script>", possessionReason: '"><script>y' }),
        director,
        NOW,
      );
      expect(html).not.toContain("<script>x</script>");
      expect(html).not.toContain('"><script>y');
    });
  });

  describe("duty", () => {
    it("names the outcome rather than the flag", () => {
      const on = renderNpcRuntimeDetailPage(runtime({ enabled: true }), director, NOW);
      expect(on).toContain('action="/manager/npc-runtimes/wick/disable"');
      expect(on).toContain("Take off duty");
      const off = renderNpcRuntimeDetailPage(runtime({ enabled: false }), director, NOW);
      expect(off).toContain('action="/manager/npc-runtimes/wick/enable"');
      expect(off).toContain("Put on duty");
    });

    it("offers Dismiss only to the active summoner or a GM", () => {
      const summoned = (
        summoner: string,
        endsAt = "2026-08-17T17:00:00.000Z",
        restoresEnabled = false,
      ) =>
        runtime({
          summonStartsAt: new Date("2026-08-17T11:00:00.000Z"),
          summonEndsAt: new Date(endsAt),
          summonRestoresEnabled: restoresEnabled,
          stationX: 12,
          stationY: 7,
          stationFacing: "west",
          summonedByPlayerId: summoner,
          summonedByDisplayName: summoner === staffPlayerId ? "Station Keeper" : "Other Staff",
        });
      const staff = { ...director, actorIsGm: false };

      // A posting that borrowed an off-duty NPC says which way it returns.
      const restoring = renderNpcRuntimeDetailPage(
        summoned(staffPlayerId, undefined, true),
        staff,
        NOW,
      );
      expect(restoring).toContain("off duty, where it stood before the summon");

      const mine = renderNpcRuntimeDetailPage(summoned(staffPlayerId), staff, NOW);
      expect(mine).toContain('action="/manager/npc-runtimes/wick/dismiss"');
      expect(mine).toContain("<b>(12, 7)</b> facing west");
      expect(mine).toContain(`Station Keeper <code>${staffPlayerId}</code>`);
      // A posted NPC is still an ordinary NPC. Dropping the lifecycle tag is
      // what makes that true: being summoned no longer removes the controls
      // that describe the runtime itself, so staff can still take it off duty
      // or retune how it speaks while it stands the post.
      expect(mine).toContain('action="/manager/npc-runtimes/wick/disable"');
      expect(mine).toContain('action="/manager/npc-runtimes/wick/cadence"');
      expect(mine).toContain('action="/manager/npc-runtimes/wick/schedule"');

      expect(renderNpcRuntimeDetailPage(summoned(otherPlayerId), staff, NOW)).not.toContain(
        "/dismiss",
      );
      expect(renderNpcRuntimeDetailPage(summoned(otherPlayerId), director, NOW)).toContain(
        "/dismiss",
      );
      const ended = renderNpcRuntimeDetailPage(
        summoned(staffPlayerId, "2026-08-17T11:30:00.000Z"),
        staff,
        NOW,
      );
      // A spent summon is not a broken runtime: the overlay simply lifted.
      expect(ended).not.toContain("/dismiss");
      expect(ended).toContain("standing its ordinary shift again");
    });
  });

  describe("behaviour", () => {
    it("edits a scheduled window and preserves an explicit zero apart from null", () => {
      const html = renderNpcRuntimeDetailPage(
        runtime({
          scheduleWindow: { kind: "daily", startTime: "22:00", endTime: "02:00" },
          requireAudience: false,
          speechGapSeconds: 0,
          startOffsetSeconds: 15,
        }),
        director,
        NOW,
      );
      expect(html).toContain('action="/manager/npc-runtimes/wick/schedule"');
      expect(html).toContain("daily 22:00–02:00 (America/New_York)");
      expect(html).toContain('action="/manager/npc-runtimes/wick/cadence"');
      expect(html).toContain("audience not required");
      expect(html).toContain("0s gap override");
      expect(html).toContain("15s start offset");
      expect(html).toContain('name="speechGapSeconds" value="0"');
      expect(html).toContain('name="startOffsetSeconds" value="15"');
    });

    it("reopens the edit it rejected, carrying the submitted values and the reason", () => {
      const html = renderNpcRuntimeDetailPage(
        runtime(),
        {
          ...director,
          cadenceEdit: {
            key: "wick",
            form: {
              requireAudience: "true",
              speechGapSeconds: '"><script>gap</script>',
              startOffsetSeconds: "",
            },
            error: '<b onclick="x">bad</b>',
          },
        },
        NOW,
      );
      expect(html).toContain("<details open>");
      expect(html).toContain('role="alert"');
      expect(html).toContain("&lt;b onclick=&quot;x&quot;&gt;bad&lt;/b&gt;");
      expect(html).toContain('value="&quot;&gt;&lt;script&gt;gap&lt;/script&gt;"');
    });
  });

  it("offers Move/rename to GMs with room and scenario selects prefilled", () => {
    const html = renderNpcRuntimeDetailPage(
      runtime(),
      { ...director, roomPaths: ["/~/maps/millbrook.wam"], scenarioKeys: ["wick-gate"] },
      NOW,
    );
    expect(html).toContain("Move / rename");
    expect(html).toContain('action="/manager/npc-runtimes/wick/move"');
    // The current room leads the select even when absent from the registry
    // list, so the form never silently proposes a different answer.
    expect(html).toContain('<option value="maps/town/gate.wam" selected>');
    expect(html).toContain('<option value="/~/maps/millbrook.wam">');

    const staffOnly = renderNpcRuntimeDetailPage(runtime(), { ...director, actorIsGm: false }, NOW);
    expect(staffOnly).not.toContain("Move / rename");
  });

  it("offers one-click schedule clearing exactly while a schedule exists", () => {
    const scheduled = renderNpcRuntimeDetailPage(
      runtime({ scheduleWindow: { kind: "daily", startTime: "22:00", endTime: "02:00" } }),
      director,
      NOW,
    );
    // Clearing used to mean hand-blanking the prefilled window fields.
    expect(scheduled).toContain("Clear schedule");
    expect(scheduled).toContain('<input type="hidden" name="scheduleKind" value="">');
    const unscheduled = renderNpcRuntimeDetailPage(runtime(), director, NOW);
    expect(unscheduled).not.toContain("Clear schedule");
  });

  it("offers Clear-failure-and-relaunch exactly while the runtime is failed", () => {
    const failed = renderNpcRuntimeDetailPage(
      runtime({ state: "failed", lastError: "Browser exited" }),
      director,
      NOW,
    );
    expect(failed).toContain('action="/manager/npc-runtimes/wick/clear-failure"');
    expect(failed).toContain("Clear failure and relaunch");

    const healthy = renderNpcRuntimeDetailPage(runtime(), director, NOW);
    expect(healthy).not.toContain("/clear-failure");
  });

  it("escapes a malformed schedule window rather than rendering it", () => {
    const html = renderNpcRuntimeDetailPage(
      runtime({
        scheduleWindow: {
          kind: "daily",
          startTime: '<script>alert("schedule")</script>',
          endTime: "02:00",
        },
        state: "stopped",
      }),
      director,
      NOW,
    );
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;alert(&quot;schedule&quot;)&lt;/script&gt;");
  });

  it("requires the key itself to retire, and says what survives", () => {
    const html = renderNpcRuntimeDetailPage(runtime(), { ...director, canRetire: true }, NOW);
    expect(html).toContain('action="/manager/npc-runtimes/wick/retire"');
    // The key, not a generic word: typing RETIRE proves you meant to retire
    // something, typing the key proves you meant to retire this one.
    expect(html).toContain("Type <code>wick</code>");
    expect(html).toContain("cannot be undone");
    expect(html).toContain("player report");

    expect(
      renderNpcRuntimeDetailPage(runtime(), { ...director, canRetire: false }, NOW),
    ).not.toContain("/retire");
  });

  it("omits the appearance link from staff who may not edit it", () => {
    expect(renderNpcRuntimeDetailPage(runtime(), director, NOW)).toContain("/appearance");
    expect(
      renderNpcRuntimeDetailPage(runtime(), { ...director, canEditAppearance: false }, NOW),
    ).not.toContain("/appearance");
  });

  it("escapes every hostile DB string and encodes the key into each action URL", () => {
    const html = renderNpcRuntimeDetailPage(
      runtime({
        key: "wick/'\"><script>",
        displayName: '<img src=x onerror="display">',
        characterId: "character/'\"><script>",
        roomPath: 'maps/<room>?q="one"&next=two',
        scenarioKey: "scenario<script>",
        state: "failed<script>" as NpcRuntimeSummary["state"],
        lastError: '<svg onload="error">&',
      }),
      director,
      NOW,
    );

    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<svg onload");
    expect(html).not.toContain("scenario<script>");
    expect(html).toContain("&lt;img src=x onerror=&quot;display&quot;&gt;");
    expect(html).toContain("maps/&lt;room&gt;?q=&quot;one&quot;&amp;next=two");
    expect(html).toContain("&lt;svg onload=&quot;error&quot;&gt;&amp;");
    expect(html).toContain("<code>npc-wick/&#39;&quot;&gt;&lt;script&gt;</code>");
    expect(html).toContain('action="/manager/npc-runtimes/wick%2F&#39;%22%3E%3Cscript%3E/disable"');
    expect(html).toContain('href="/characters/character%2F&#39;%22%3E%3Cscript%3E/appearance"');
  });
});
