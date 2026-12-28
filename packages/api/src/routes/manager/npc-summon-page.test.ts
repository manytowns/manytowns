import { describe, expect, it } from "vitest";
import { renderNpcSummonPage } from "./npc-summon-page.ts";
import type { NpcSummonCandidate } from "./npc-runtimes.ts";

const roomId = "33333333-3333-4333-8333-333333333333";

function candidate(overrides: Partial<NpcSummonCandidate> = {}): NpcSummonCandidate {
  return {
    key: "wick",
    displayName: "Wick",
    roomPath: "maps/town/gate.wam",
    possessed: false,
    enabled: true,
    state: "stopped",
    room: { id: roomId, path: "maps/town/gate.wam" },
    ...overrides,
  };
}

describe("NPC summon manager page", () => {
  it("offers the play-it-myself mode to GMs only, as a non-binding spot", () => {
    const gm = renderNpcSummonPage([candidate()], { canPossess: true });
    expect(gm).toContain("Who plays the character?");
    expect(gm).toContain("The character plays itself");
    expect(gm).toContain("I&#39;ll play it");
    // The play mode's promises: audited reason, reload note, and the spot as
    // a note rather than a teleport.
    expect(gm).toContain('id="scene-reason"');
    expect(gm).toContain("not a teleport");
    expect(gm).toContain("reload your game tab afterward");
    expect(gm).toContain(">Send the character</button>");

    const staff = renderNpcSummonPage([candidate()]);
    expect(staff).not.toContain("Who plays the character?");
    expect(staff).not.toContain('id="scene-reason"');
  });

  it("names refusal-and-reset states in the picker before the submit", () => {
    const html = renderNpcSummonPage([
      candidate(),
      candidate({ key: "held", displayName: "Held", possessed: true }),
      candidate({ key: "down", displayName: "Down", state: "failed" }),
      candidate({ key: "resting", displayName: "Resting", enabled: false }),
    ]);
    expect(html).toContain("stage held — summon will be refused");
    expect(html).toContain("failed — summoning resets its failure record");
    expect(html).toContain("off duty — summon puts it on duty for the posting");
  });

  it("uses the shared authoritative room canvas with search and honest launch timing", () => {
    const html = renderNpcSummonPage([candidate()]);

    expect(html).toContain('id="npc-summon-form"');
    expect(html).toContain('id="summon-search" type="search"');
    expect(html).toContain('id="summon-map"');
    expect(html).toContain("window.ManytownsRoomMap={create:create}");
    expect(html).toContain('fetch("/manager/buildings/room-map.json?room="+');
    expect(html).toContain('img.src="/manager/buildings/room-tileset.png?room="+');
    expect(html).toContain('search.addEventListener("input"');
    expect(html).toContain("within <b>a minute</b>");
    expect(html).toContain("The highlighted adjacent tile is the approach");
    expect(html).toContain('name="stationFacing" value="north"');
    expect(html).toContain('name="durationMinutes" type="number" min="1" max="1440"');
    expect(html).toContain('submit.textContent=mode()==="play"?"Taking the stage…":"Sending…"');
  });

  it("escapes candidate JSON, option text, form values, and errors", () => {
    const html = renderNpcSummonPage(
      [
        candidate({
          key: 'wick"><\/script><script>alert("key")<\/script>',
          displayName: '<img src=x onerror="display">',
          roomPath: 'maps/<room>?q="one"&next=two',
          room: {
            id: 'room"><\/script><script>alert("id")<\/script>',
            path: "maps/<room>.wam",
          },
        }),
      ],
      {
        form: {
          runtimeKey: 'wick"><\/script><script>alert("key")<\/script>',
          stationX: '"><script>alert("x")</script>',
          stationY: "2<3",
          stationFacing: "south",
          durationMinutes: "30<60",
        },
        error: '<svg onload="error">Nope</svg>',
      },
    );

    expect(html).not.toContain('</script><script>alert("key")</script>');
    expect(html).not.toContain('<img src=x onerror="display">');
    expect(html).not.toContain('<svg onload="error">');
    expect(html).toContain("\\u003c/script>\\u003cscript>alert");
    expect(html).toContain("&lt;img src=x onerror=&quot;display&quot;&gt;");
    expect(html).toContain("maps/&lt;room&gt;?q=&quot;one&quot;&amp;next=two");
    expect(html).toContain('value="&quot;&gt;&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"');
    expect(html).toContain('value="2&lt;3"');
    expect(html).toContain('value="30&lt;60"');
    expect(html).toContain("&lt;svg onload=&quot;error&quot;&gt;Nope&lt;/svg&gt;");
  });

  it("disables summoning when no runtime has one active unambiguous room", () => {
    const html = renderNpcSummonPage([candidate({ room: null })]);

    expect(html).toContain("No character has one unambiguous active room-map registration");
    expect(html).toContain("room unavailable");
    expect(html).toContain('id="summon-runtime" name="runtimeKey" required disabled');
    expect(html).toContain('id="summon-submit" type="submit"\n        disabled');
  });
});
