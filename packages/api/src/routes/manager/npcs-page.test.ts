import { describe, expect, it } from "vitest";
import type { ApiConfig } from "../../config.ts";
import { managerLayout } from "./pages.ts";
import { npcDraft, renderNpcEditorPage, renderNpcsPage } from "./npcs-page.ts";
import type { NpcFormDraft, NpcSummary } from "./npcs.ts";

const config = {
  brandName: "Manytowns",
  appExternalUrl: "http://app.manytowns.localhost",
  playUrl: "http://play.manytowns.localhost",
} as ApiConfig;

function npc(overrides: Partial<NpcSummary> = {}): NpcSummary {
  return {
    key: "millbrook-gate-guide",
    displayName: "Millbrook Gate Guide",
    roomPath: "maps/millbrook.wam",
    areaName: "millbrook-gate",
    lines: [{ text: "Keep your lantern low." }, { text: "The gate closes at midnight." }],
    lifecycle: "always",
    scheduleWindow: null,
    enabled: true,
    createdAt: new Date("2026-08-14T12:00:00.000Z"),
    updatedAt: new Date("2026-08-14T12:30:00.000Z"),
    ...overrides,
  };
}

describe("script NPC manager page", () => {
  it("escapes hostile registry strings while showing placement, schedule, and NPC subnavigation", () => {
    const html = renderNpcsPage(
      [
        npc({
          key: "guide/'\"><script>alert(1)</script>",
          displayName: '<img src=x onerror="display">',
          roomPath: 'maps/<room>?q="one"&next=two',
          areaName: '<svg onload="area">& plaza',
          lines: [{ text: '<iframe src="dialogue">' }],
          lifecycle: "scheduled",
          scheduleWindow: {
            startsAt: '2026-08-14T20:00:00Z<script>alert("start")</script>',
            endsAt: '2026-08-15T02:00:00Z&"end"',
          },
          enabled: false,
        }),
      ],
      "NPC updated. New dialogue is available on the next runtime request.",
    );

    expect(html).toContain(
      '<a href="/manager/npc-runtimes">NPCs</a> · <a href="/manager/npc-scenarios">Shared routines</a> · <b aria-current="page">Area messages</b>',
    );
    expect(html).toContain("area: &lt;svg onload=&quot;area&quot;&gt;&amp; plaza");
    expect(html).toContain("invalid absolute schedule");
    expect(html).toContain("2026-08-14T20:00:00Z&lt;script&gt;");
    expect(html).toContain("2026-08-15T02:00:00Z&amp;");
    expect(html).toContain("&lt;iframe src=&quot;dialogue&quot;&gt;");
    expect(html).toContain('<span class="status status-declined">disabled</span>');
    expect(html).toContain("NPC updated. New dialogue is available on the next runtime request.");
    expect(html).toContain(
      'href="/manager/npcs/guide%2F&#39;%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E/edit"',
    );
    expect(html).toContain(
      'action="/manager/npcs/guide%2F&#39;%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E/enable"',
    );
    expect(html).not.toContain('<img src=x onerror="display">');
    expect(html).not.toContain('<svg onload="area">');
    expect(html).not.toContain('<iframe src="dialogue">');
    expect(html).not.toContain("<script>alert(1)</script>");
  });

  it("preserves and escapes a hostile draft, error, lifecycle, and schedule values", () => {
    const draft: NpcFormDraft = {
      key: 'new-\"><script>alert(1)</script>',
      displayName: 'Draft <Guide> "quoted"',
      roomPath: 'maps/<draft>&"room".wam',
      areaName: 'Gate <North> & "Market"',
      lines: 'First <line> & "warning"\nSecond </textarea><script>alert(2)</script>',
      lifecycle: "scheduled",
      scheduleKind: 'daily"><script>alert(3)</script>',
      startsAt: '2026-08-14T20:00:00-04:00" autofocus',
      endsAt: "2026-08-15T02:00:00-04:00<end>",
      startTime: '22:00" autofocus',
      endTime: "02:00<end>",
      enabled: false,
    };
    const html = renderNpcEditorPage(npc(), {
      draft,
      error: 'Rejected <img src=x onerror="error"> & retry.',
    });

    expect(html).toContain('value="new-&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"');
    expect(html).toContain('value="Draft &lt;Guide&gt; &quot;quoted&quot;"');
    expect(html).toContain('value="maps/&lt;draft&gt;&amp;&quot;room&quot;.wam"');
    expect(html).toContain('value="Gate &lt;North&gt; &amp; &quot;Market&quot;"');
    expect(html).toContain(
      "First &lt;line&gt; &amp; &quot;warning&quot;\nSecond &lt;/textarea&gt;&lt;script&gt;alert(2)&lt;/script&gt;",
    );
    expect(html).toContain('<option value="scheduled" selected>');
    expect(html).toContain(
      'value="daily&quot;&gt;&lt;script&gt;alert(3)&lt;/script&gt;" selected>invalid: ' +
        "daily&quot;&gt;&lt;script&gt;alert(3)&lt;/script&gt;",
    );
    expect(html).toContain('value="2026-08-14T20:00:00-04:00&quot; autofocus"');
    expect(html).toContain('value="2026-08-15T02:00:00-04:00&lt;end&gt;"');
    expect(html).toContain('value="22:00&quot; autofocus"');
    expect(html).toContain('value="02:00&lt;end&gt;"');
    expect(html).toContain(
      'role="alert">Rejected &lt;img src=x onerror=&quot;error&quot;&gt; &amp; retry.</p>',
    );
    expect(html).toContain("Must exactly match an area declared by that map.");
    expect(html).toContain("Absolute schedule only. ISO timestamp with timezone.");
    expect(html).toContain("Daily windows recur in America/New_York.");
    expect(html).toContain("An end before the start wraps past midnight.");
    expect(html).toContain('type="checkbox" name="enabled" value="true"> enabled');
    expect(html).not.toContain('value="true" checked');
    expect(html).not.toContain("</textarea><script>alert(2)</script>");
    expect(html).not.toContain('<img src=x onerror="error">');
  });

  it("copies registry area, dialogue, schedule, and enabled state into an edit draft", () => {
    const scheduled = npc({
      areaName: "north-market",
      lines: [{ text: "First" }, { text: "Second" }],
      lifecycle: "scheduled",
      scheduleWindow: {
        startsAt: "2026-08-14T20:00:00-04:00",
        endsAt: "2026-08-15T02:00:00-04:00",
      },
      enabled: false,
    });

    expect(npcDraft(scheduled)).toEqual({
      key: "millbrook-gate-guide",
      displayName: "Millbrook Gate Guide",
      roomPath: "maps/millbrook.wam",
      areaName: "north-market",
      lines: "First\nSecond",
      lifecycle: "scheduled",
      scheduleKind: "absolute",
      startsAt: "2026-08-14T20:00:00-04:00",
      endsAt: "2026-08-15T02:00:00-04:00",
      startTime: "",
      endTime: "",
      enabled: false,
    });
  });

  it("round-trips and displays a recurring daily schedule in the world time zone", () => {
    const scheduled = npc({
      lifecycle: "scheduled",
      scheduleWindow: { kind: "daily", startTime: "22:00", endTime: "02:00" },
    });

    expect(npcDraft(scheduled)).toMatchObject({
      scheduleKind: "daily",
      startsAt: "",
      endsAt: "",
      startTime: "22:00",
      endTime: "02:00",
    });
    expect(renderNpcsPage([scheduled])).toContain("daily 22:00–02:00 (America/New_York)");
  });

  it("selects NPCs in the manager section navigation", () => {
    const html = managerLayout(config, "Script NPCs", renderNpcsPage([]), {
      current: "npc-runtimes",
    });

    expect(html).toContain('href="/manager/npc-runtimes" aria-current="page">NPCs</a>');
    expect(html).toContain("No area messages yet.");
  });
});
