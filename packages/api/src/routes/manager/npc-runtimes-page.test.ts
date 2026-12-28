import { describe, expect, it } from "vitest";
import type { ApiConfig } from "../../config.ts";
import { managerLayout, renderStaffToolsHome } from "./pages.ts";
import { renderNpcRuntimesPage, type NpcRuntimesPageOptions } from "./npc-runtimes-page.ts";
import type { NpcRuntimeSummary } from "./npc-runtimes.ts";

const config = {
  brandName: "Manytowns",
  appExternalUrl: "http://app.manytowns.localhost",
  playUrl: "http://play.manytowns.localhost",
} as ApiConfig;

const staffPlayerId = "11111111-1111-4111-8111-111111111111";
const otherPlayerId = "33333333-3333-4333-8333-333333333333";

const pageOptions: NpcRuntimesPageOptions = {
  scenarioKeys: ["wick-gate"],
  canCreate: true,
  canEditAppearance: true,
};

type ReadinessFinding = NonNullable<NpcRuntimesPageOptions["readiness"]>["findings"][number];

function finding(overrides: Partial<ReadinessFinding> = {}): ReadinessFinding {
  return {
    id: "runtime-disabled:wick",
    code: "runtime-disabled",
    severity: "warning",
    title: "Wick is disabled",
    detail: "Enable the runtime when Wick should stand a shift.",
    playerKeys: ["player-wick"],
    repairKey: "wick",
    ...overrides,
  };
}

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
    lastHeartbeatAt: new Date("2026-08-14T07:15:00.000Z"),
    lastError: "Previous network timeout",
    restartCount: 2,
    updatedAt: new Date("2026-08-14T07:15:02.000Z"),
    ...overrides,
    scheduleWindow: overrides.scheduleWindow ?? null,
  };
}

describe("NPC runtime manager page", () => {
  it("reports status and links each runtime to its own page instead of carrying controls", () => {
    const html = renderNpcRuntimesPage(
      [
        runtime(),
        runtime({
          key: "lookout",
          displayName: "Lookout",
          enabled: false,
          state: "stopped",
          lastHeartbeatAt: null,
          lastError: null,
          restartCount: 0,
        }),
      ],
      pageOptions,
      new Date("2026-08-14T07:15:30.000Z"),
    );

    expect(html).toContain("2026-08-14T07:15:00.000Z");
    expect(html).toContain("Previous network timeout");
    expect(html).toContain('<span class="status status-active">running</span>');
    expect(html).toContain('href="/manager/npc-runtimes/wick"');
    expect(html).toContain('href="/manager/npc-runtimes/lookout"');
    expect(html).toContain('<span class="status status-active">on duty</span>');
    expect(html).toContain('<span class="status status-declined">off duty</span>');
    expect(html).toContain('<span class="dim">never</span>');
    expect(html).toContain(
      '<b aria-current="page">NPCs</b> · <a href="/manager/npc-scenarios">Shared routines</a>',
    );
    // Every edit surface lives on the NPC's own page now. Leaving even one here
    // is what let this table grow to twelve columns of nested forms. Scoped to
    // the table because the create form is legitimately still on this page.
    const table = html.slice(html.indexOf('<div class="table-wrap">'), html.indexOf("</table>"));
    expect(table).not.toContain("<form");
    expect(table).not.toContain("<details");
    expect(html).not.toContain("/appearance");
  });

  describe("the Driver column", () => {
    const NOW = new Date("2026-08-17T12:00:00.000Z");
    const held = (overrides = {}) =>
      runtime({
        possessedByPlayerId: "44444444-4444-4444-8444-444444444444",
        possessedByDisplayName: "Robin",
        possessionStartedAt: new Date("2026-08-17T11:30:00.000Z"),
        possessionExpiresAt: new Date("2026-08-17T12:30:00.000Z"),
        possessionReason: "running the gate scene",
        ...overrides,
      });

    it("names the GM holding the stage, with the expiry and reason", () => {
      const html = renderNpcRuntimesPage([held()], pageOptions, NOW);
      expect(html).toContain(">GM<");
      expect(html).toContain("Robin");
      expect(html).toContain("running the gate scene");
    });

    it("shows an expired lease as releasing rather than free", () => {
      const html = renderNpcRuntimesPage(
        [held({ possessionExpiresAt: new Date("2026-08-17T11:45:00.000Z") })],
        pageOptions,
        NOW,
      );
      // The seat is mid-handover. Calling it free here is what would let a second
      // driver take a runtime the first has not finished leaving.
      expect(html).toContain(">releasing<");
      expect(html).not.toContain(">nobody<");
    });

    it("distinguishes the bot driving from nobody driving", () => {
      expect(renderNpcRuntimesPage([runtime({ state: "running" })], pageOptions, NOW)).toContain(
        ">bot<",
      );
      expect(renderNpcRuntimesPage([runtime({ state: "stopped" })], pageOptions, NOW)).toContain(
        ">nobody<",
      );
    });

    it("refuses to call a seat free when Authentik shows a session with no lease", () => {
      const html = renderNpcRuntimesPage(
        [runtime({ state: "stopped", identitySessionState: "unleased" })],
        pageOptions,
        NOW,
      );
      expect(html).toContain("session drift");
      expect(html).toContain("do not treat this seat as free");
      expect(html).not.toContain(">nobody<");
    });

    it("refuses to call a seat free when the session check is unavailable", () => {
      const html = renderNpcRuntimesPage(
        [runtime({ state: "stopped", identitySessionState: "unavailable" })],
        pageOptions,
        NOW,
      );
      expect(html).toContain("session check unavailable");
      expect(html).not.toContain(">nobody<");
    });

    const HOLDER = "44444444-4444-4444-8444-444444444444";
    it("escapes a hostile possession reason and holder name", () => {
      const html = renderNpcRuntimesPage(
        [held({ possessedByDisplayName: "<script>x</script>", possessionReason: '"><script>y' })],
        pageOptions,
        NOW,
      );
      expect(html).not.toContain("<script>x</script>");
      expect(html).not.toContain('"><script>y');
    });
  });

  it("says whether a retired NPC is gone or only tombstoned", () => {
    const gone = renderNpcRuntimesPage([], {
      ...pageOptions,
      retired: { displayName: "Wick", retained: false },
    });
    const kept = renderNpcRuntimesPage([], {
      ...pageOptions,
      retired: { displayName: "Wick", retained: true },
    });

    expect(gone).toContain("Wick is gone.");
    expect(gone).toContain("nothing referred to it");
    // "Retired" alone would leave staff unsure whether the identity really went.
    expect(kept).toContain("Wick is retired.");
    expect(kept).toContain("still refers to the identity");
    expect(kept).not.toContain("is gone.");
  });

  it("names an operator-socket outage instead of letting it look like a possession fault", () => {
    const down = renderNpcRuntimesPage([runtime()], {
      ...pageOptions,
      readiness: {
        identityInventory: "available",
        presenceObservation: "unavailable",
        findings: [],
      },
    });
    const up = renderNpcRuntimesPage([runtime()], {
      ...pageOptions,
      readiness: {
        identityInventory: "available",
        presenceObservation: "available",
        findings: [],
      },
    });

    expect(down).toContain('data-readiness-presence="unavailable"');
    expect(down).toContain("Room occupancy cannot be observed.");
    // The banner has to say what still holds, or staff read the refusal as data
    // loss and go looking for a way to force it.
    expect(down).toContain("holds the lease and keeps the bot stopped");
    expect(down).toContain("force a release");
    expect(up).not.toContain("data-readiness-presence");
  });

  it("renders the readiness section above an otherwise unchanged runtime table", () => {
    const baseline = renderNpcRuntimesPage([runtime()], pageOptions);
    const html = renderNpcRuntimesPage([runtime()], {
      ...pageOptions,
      readiness: {
        identityInventory: "available",
        presenceObservation: "available",
        findings: [finding()],
      },
    });
    const readinessStart = html.indexOf('<section class="panel panel-full" id="npc-readiness">');
    const tableStart = html.indexOf('<div class="table-wrap"><table>');
    const baselineTableStart = baseline.indexOf('<div class="table-wrap"><table>');

    expect(readinessStart).toBeGreaterThan(html.indexOf('href="/manager/npc-builder"'));
    expect(tableStart).toBeGreaterThan(readinessStart);
    expect(html.slice(tableStart)).toBe(baseline.slice(baselineTableStart));
    expect(html).toContain('id="readiness-runtime-disabled%3Awick"');
  });

  it("escapes hostile findings and encodes player and runtime repair targets", () => {
    const playerKey = "player/'\"><script>";
    const runtimeKey = "runtime/'\"><script>";
    const html = renderNpcRuntimesPage([runtime({ key: runtimeKey })], {
      ...pageOptions,
      readiness: {
        identityInventory: "available",
        presenceObservation: "available",
        findings: [
          finding({
            id: 'identity/\"><script>&',
            code: "human-account-marked-npc",
            severity: "danger",
            title: '<img src=x onerror="title">',
            detail: '<svg onload="detail">&',
            playerKeys: [playerKey],
            repairKey: playerKey,
          }),
          finding({
            id: "runtime-target",
            repairKey: runtimeKey,
          }),
        ],
      },
    });

    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<svg onload");
    expect(html).toContain("&lt;img src=x onerror=&quot;title&quot;&gt;");
    expect(html).toContain("&lt;svg onload=&quot;detail&quot;&gt;&amp;");
    expect(html).toContain('id="readiness-identity%2F%22%3E%3Cscript%3E%26"');
    expect(html).toContain('class="card rail-danger"');
    expect(html).toContain('<span class="status status-declined">danger</span>');
    expect(html).toContain('class="card rail-warn"');
    expect(html).toContain('<span class="status status-warn">warning</span>');
    expect(html).toContain(
      'href="/manager/players/player%2F&#39;%22%3E%3Cscript%3E">review player</a>',
    );
    expect(html).toContain(
      'href="/manager/npc-runtimes/runtime%2F&#39;%22%3E%3Cscript%3E">open its page</a>',
    );
  });

  it("keeps informational no-shift findings neutral and identity outages explicit", () => {
    const html = renderNpcRuntimesPage([], {
      ...pageOptions,
      readiness: {
        identityInventory: "unknown",
        presenceObservation: "available",
        findings: [
          finding({
            id: "no-runtime:player-wick",
            code: "no-runtime",
            severity: "info",
            title: "No shift",
            detail: "This NPC is part of the cast but has not been rostered.",
            repairKey: "player-wick",
          }),
        ],
      },
    });
    const readiness = html.slice(
      html.indexOf('<section class="panel panel-full" id="npc-readiness">'),
      html.indexOf('<div class="table-wrap">'),
    );

    expect(readiness).toContain('class="card rail-neutral"');
    expect(readiness).toContain('<span class="status status-triaged">info</span>');
    expect(readiness).not.toContain('class="card rail-danger"');
    expect(readiness).not.toContain('class="card rail-warn"');
    expect(readiness).toContain(
      'class="dim rail-neutral" role="status" data-readiness-identity="unknown"',
    );
    expect(readiness).toContain("Identity readiness unknown.");
    expect(readiness).toContain('href="/manager/players/player-wick">review player</a>');
  });

  it("marks a reported running runtime stale when its heartbeat is missing or old", () => {
    const html = renderNpcRuntimesPage(
      [
        runtime({ lastHeartbeatAt: null }),
        runtime({
          key: "old-heartbeat",
          lastHeartbeatAt: new Date("2026-08-14T07:14:00.000Z"),
        }),
      ],
      pageOptions,
      new Date("2026-08-14T07:15:00.000Z"),
    );

    expect(html.match(/status-declined">stale/gu)).toHaveLength(2);
    expect(html.match(/<span class="dim">reported running<\/span>/gu)).toHaveLength(2);
  });

  it("shows a stopped runtime off schedule without masking live or failed state", () => {
    const scheduleWindow = { kind: "daily" as const, startTime: "22:00", endTime: "02:00" };
    const html = renderNpcRuntimesPage(
      [
        runtime({ key: "waiting", scheduleWindow, state: "stopped" }),
        runtime({
          key: "still-running",
          scheduleWindow,
          state: "running",
          lastHeartbeatAt: new Date("2026-08-15T15:59:55.000Z"),
        }),
        runtime({
          key: "still-starting",
          scheduleWindow,
          state: "starting",
        }),
        runtime({ key: "failed", scheduleWindow, state: "failed" }),
      ],
      pageOptions,
      new Date("2026-08-15T16:00:00.000Z"),
    );

    expect(html).toContain('<span class="status status-triaged">off schedule</span>');
    expect(html).toContain('<span class="status status-active">running</span>');
    expect(html).toContain('<span class="status status-warn">starting</span>');
    expect(html).toContain('<span class="status status-declined">failed</span>');
    expect(html.match(/off schedule/gu)).toHaveLength(1);
  });

  it("escapes every hostile DB string and escaped URL component", () => {
    const html = renderNpcRuntimesPage(
      [
        runtime({
          key: "wick/'\"><script>",
          displayName: '<img src=x onerror="display">',
          characterId: "character/'\"><script>",
          roomPath: 'maps/<room>?q="one"&next=two',
          scenarioKey: "scenario<script>",
          state: "failed<script>" as NpcRuntimeSummary["state"],
          enabled: false,
          lastError: '<svg onload="error">&',
        }),
        runtime({
          key: "malformed-schedule",
          scheduleWindow: {
            kind: "daily",
            startTime: '<script>alert("schedule")</script>',
            endTime: "02:00",
          },
          state: "stopped",
        }),
      ],
      pageOptions,
      new Date("2026-08-14T07:15:30.000Z"),
    );

    expect(html).not.toContain("scenario<script>");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<svg onload");
    expect(html).toContain("&lt;img src=x onerror=&quot;display&quot;&gt;");
    expect(html).toContain("maps/&lt;room&gt;?q=&quot;one&quot;&amp;next=two");
    expect(html).toContain("scenario&lt;script&gt;");
    expect(html).toContain("failed&lt;script&gt;");
    expect(html).toContain("&lt;svg onload=&quot;error&quot;&gt;&amp;");
    expect(html).toContain('<span class="status status-declined">invalid schedule</span>');
    expect(html).toContain('href="/manager/npc-runtimes/wick%2F&#39;%22%3E%3Cscript%3E"');
  });

  it("offers no schedule or either shape, and never a way to create one posted", () => {
    const html = renderNpcRuntimesPage([], pageOptions);
    const createForm = html.match(
      /<form method="post" action="\/manager\/npc-runtimes"[\s\S]*?<\/form>/u,
    )?.[0];
    const scenarioSelect = createForm?.match(
      /<select name="scenarioKey"[^>]*>([\s\S]*?)<\/select>/u,
    )?.[1];
    const scheduleSelect = createForm?.match(
      /<select name="scheduleKind"[^>]*>([\s\S]*?)<\/select>/u,
    )?.[1];

    expect(createForm).toBeDefined();
    expect([...(createForm ?? "").matchAll(/\bname="([^"]+)"/gu)].map((match) => match[1])).toEqual(
      [
        "displayName",
        "roomPath",
        "scenarioKey",
        "scheduleKind",
        "startsAt",
        "endsAt",
        "startTime",
        "endTime",
        "requireAudience",
        "requireAudience",
        "speechGapSeconds",
        "startOffsetSeconds",
      ],
    );
    expect(
      [...(scenarioSelect ?? "").matchAll(/<option value="([^"]+)"/gu)].map((match) => match[1]),
    ).toEqual(pageOptions.scenarioKeys);
    expect(scenarioSelect).not.toContain("summon-station");
    expect(createForm).not.toContain('<input name="scenarioKey"');
    // No schedule is the default and a real answer: the runtime stands whenever
    // it is on duty. That used to be spelled lifecycle=always, which is why the
    // kind select can now be left alone and the form still submits.
    expect(scheduleSelect?.match(/<option /gu) ?? []).toHaveLength(3);
    expect(scheduleSelect).toContain('<option value="" selected>none — stands whenever on duty');
    expect(scheduleSelect).toContain('<option value="absolute">absolute window</option>');
    expect(scheduleSelect).toContain('<option value="daily">daily recurring window</option>');
    // Creation never posts an NPC anywhere: a station belongs to a summon, and
    // a summon is something staff do to a runtime that already exists.
    expect(createForm).not.toContain("station");
    expect(createForm).not.toContain("summon");
    expect(createForm).toContain("Daily windows recur in America/New_York.");
    expect(createForm).toContain('type="checkbox" name="requireAudience" value="true" checked');
    // The overrides moved behind the Advanced disclosure; the fields are
    // still present and bounded, just indented differently.
    expect(createForm).toContain('name="speechGapSeconds" value=""');
    expect(createForm).toContain('name="startOffsetSeconds" value=""');
    expect(createForm).toContain("stay quiet unless someone is nearby");
    expect(createForm).toContain("Advanced pacing overrides");
    expect(createForm).toContain('name="displayName" value="" maxlength="80"');
    expect(createForm).toContain('name="roomPath" value="" maxlength="2000"');
    expect(createForm).not.toContain('name="key"');
    expect(createForm).not.toContain('name="playerId"');
    expect(createForm).not.toContain('name="characterId"');
    expect(createForm).not.toContain('name="enabled"');
    expect(createForm).toContain("Create NPC (off duty)");
  });

  it("escapes submitted values, errors, and unavailable reasons", () => {
    const html = renderNpcRuntimesPage([], {
      ...pageOptions,
      form: {
        displayName: '<svg onload="display">',
        roomPath: 'maps/<room>?q="one"&next=two',
        scenarioKey: "wick-gate",
        scheduleKind: "absolute",
        startsAt: '<time onfocus="start">',
        endsAt: "</input><script>end</script>",
        startTime: '22:00" autofocus',
        endTime: "02:00<end>",
        requireAudience: "true",
        speechGapSeconds: '"><script>gap</script>',
        startOffsetSeconds: "2<offset>",
      },
      error: '<b onclick="error">Nope</b>',
      createUnavailableReason: '<img src=x onerror="reason">',
    });

    expect(html).not.toContain("<svg onload");
    expect(html).not.toContain('<b onclick="error">');
    expect(html).not.toContain("<img src=x");
    expect(html).toContain('value="&lt;svg onload=&quot;display&quot;&gt;"');
    expect(html).toContain('value="maps/&lt;room&gt;?q=&quot;one&quot;&amp;next=two"');
    expect(html).toContain('value="&lt;time onfocus=&quot;start&quot;&gt;"');
    expect(html).toContain('value="&lt;/input&gt;&lt;script&gt;end&lt;/script&gt;"');
    expect(html).toContain('value="22:00&quot; autofocus"');
    expect(html).toContain('value="02:00&lt;end&gt;"');
    expect(html).toContain('value="&quot;&gt;&lt;script&gt;gap&lt;/script&gt;"');
    expect(html).toContain('value="2&lt;offset&gt;"');
    expect(html).toContain("&lt;b onclick=&quot;error&quot;&gt;Nope&lt;/b&gt;");
    expect(html).toContain("&lt;img src=x onerror=&quot;reason&quot;&gt;");
    expect(html).toContain('name="displayName"');
    expect(html).toContain(" disabled");
  });

  it("omits creation and appearance controls for non-GM staff", () => {
    const html = renderNpcRuntimesPage([runtime()], {
      ...pageOptions,
      canCreate: false,
      canEditAppearance: false,
    });

    expect(html).not.toContain('id="npc-runtime-create-form"');
    expect(html).not.toContain("/appearance");
    // The board is the same for everyone; authority is enforced on the NPC page.
    expect(html).toContain('href="/manager/npc-runtimes/wick"');
  });

  it("adds the NPC section to manager navigation and the staff home", () => {
    const layout = managerLayout(config, "Cast", "<main></main>", {
      current: "npc-runtimes",
    });
    const home = renderStaffToolsHome();

    expect(layout).toContain('href="/manager/npc-runtimes" aria-current="page">NPCs</a>');
    expect(home).toContain('href="/manager/npc-runtimes"');
    expect(home).toContain('<span class="name">NPCs</span>');
    expect(home).toContain("Add characters to a town, say what they do");
  });
});
