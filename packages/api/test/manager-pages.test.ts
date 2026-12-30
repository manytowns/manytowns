import { describe, expect, it } from "vitest";
import { reconcile, type DbRoomInv } from "../src/routes/manager.ts";
import { filterInventory } from "../src/routes/manager/inventory.ts";
import { renderInventory } from "../src/routes/manager/inventory-page.ts";
import {
  renderEditRoomForm,
  renderManifestForm,
  renderManifestReport,
  renderNewHubPage,
  renderManagerNav,
  renderNewRoomPage,
  renderStaffToolsHome,
} from "../src/routes/manager/pages.ts";
import type { ManagerRoom } from "../src/routes/manager/registry.ts";

const world = { id: "world&1", slug: "test-dev", name: "Test < World" };
const hub = { id: "hub&1", worldId: world.id, slug: "oldtown", name: "Old & Town" };

const editableRoom: ManagerRoom = {
  id: "room&1",
  worldId: world.id,
  hubId: hub.id,
  moduleId: null,
  path: "maps/a.wam",
  name: "A < Room",
  description: "Da & desc",
  visibility: "public",
  isEntry: false,
  isListed: true,
  editorVisible: true,
  sortOrder: 10,
  source: "staff",
  overlayPolicy: "regenerate",
  retiredAt: null,
  retiredReason: null,
  lastSeenInManifestAt: null,
  createdAt: new Date("2026-07-19T10:00:00.000Z"),
  updatedAt: new Date("2026-07-19T11:22:33.444Z"),
};

describe("manage — finding a page", () => {
  const addresses = (html: string) =>
    [...html.matchAll(/href="([^"]+)"/gu)].map((match) => match[1]!);

  it("groups the same pages on the home page and above every other page", () => {
    const home = renderStaffToolsHome();
    const links = renderManagerNav("housing");
    expect(addresses(home)).toHaveLength(17);
    expect(new Set(addresses(home)).size).toBe(17);
    expect(addresses(links)).toEqual(addresses(home));
    for (const group of ["Places", "People", "Running the game"]) {
      expect(home).toContain(`<h2>${group}</h2>`);
      expect(links).toContain(`<ul aria-label="${group}">`);
    }
  });

  it("marks only the page somebody is on", () => {
    expect(renderManagerNav("housing").match(/aria-current="page"[^<]*/gu)).toEqual([
      'aria-current="page">Properties',
    ]);
    expect(renderManagerNav()).not.toContain("aria-current");
  });
});

describe("map manager — page contracts", () => {
  it("preserves the new-hub form body byte-for-byte", () => {
    expect(renderNewHubPage([world]))
      .toBe(`<p><a class="mini-link" href="/manager/rooms">← Rooms</a></p>
  <div class="section-head"><h2>New hub</h2><p>Hubs group navigable rooms in the room-switcher.</p></div>
  <form method="post" action="/manager/hubs" class="fields local-character-form">
    <label class="field"><span class="flabel">World</span><select name="worldId" required><option value="world&amp;1">Test &lt; World</option></select></label>
    <label class="field"><span class="flabel">Slug</span><input name="slug" value="" placeholder="oldtown" required></label>
    <label class="field"><span class="flabel">Name</span><input name="name" value="" required></label>
    <label class="field"><span class="flabel">Visibility</span><select name="visibility"><option value="public">public</option><option value="staff">staff</option></select></label>
    <div class="actions"><button class="btn-primary" type="submit">Create hub</button></div>
  </form>`);
  });

  it("re-renders the new-hub form with submitted values and an inline error", () => {
    const html = renderNewHubPage([world], {
      prefill: { worldId: world.id, slug: "old&town", name: "Old & Town", visibility: "staff" },
      error: "World, slug and name are required.",
    });

    expect(html).toContain(
      '<p class="err-note" role="alert">World, slug and name are required.</p>',
    );
    expect(html).toContain('<option value="world&amp;1" selected>Test &lt; World</option>');
    expect(html).toContain(
      '<input name="slug" value="old&amp;town" placeholder="oldtown" required>',
    );
    expect(html).toContain('<input name="name" value="Old &amp; Town" required>');
    expect(html).toContain('<option value="staff" selected>staff</option>');
  });

  it("preserves escaped room defaults, checkbox values, and overlay policy options", () => {
    const html = renderNewRoomPage([world], [hub], { prefill: { path: 'maps/a&"b.wam' } });

    expect(html).toContain('value="maps/a&amp;&quot;b.wam"');
    expect(html).toContain(
      '<optgroup label="Test &lt; World"><option value="hub&amp;1">Old &amp; Town</option></optgroup>',
    );
    expect(html).toContain(
      '<label class="dim"><input type="hidden" name="isEntry" value="false"><input type="checkbox" name="isEntry" value="true"> entry</label>',
    );
    expect(html).toContain(
      '<label class="dim"><input type="hidden" name="isListed" value="false"><input type="checkbox" name="isListed" value="true" checked> listed</label>',
    );
    expect(html).toContain(
      '<select name="overlayPolicy"><option value="regenerate">regenerate — wipe staff edits on deploy</option><option value="merge" selected>merge — keep staff props + areas</option><option value="frozen">frozen — staff owns the whole overlay</option></select>',
    );
    expect(html).toContain('<fieldset class="field"');
    expect(html).toContain('<legend class="flabel">Flags</legend>');
    expect(html).not.toContain('<div class="field');
  });

  it("re-renders the new-room form with every submitted value and an inline error", () => {
    const html = renderNewRoomPage([world], [hub], {
      prefill: {
        worldId: world.id,
        hubId: hub.id,
        path: "maps/dup.wam",
        name: "Dup < Room",
        description: "Keep & me",
        visibility: "staff",
        isEntry: true,
        isListed: false,
        editorVisible: false,
        sortOrder: 7,
        overlayPolicy: "frozen",
      },
      error: "That path is already registered.",
    });

    expect(html).toContain('<p class="err-note" role="alert">That path is already registered.</p>');
    expect(html).toContain('<option value="world&amp;1" selected>Test &lt; World</option>');
    expect(html).toContain(
      '<optgroup label="Test &lt; World"><option value="hub&amp;1" selected>Old &amp; Town</option></optgroup>',
    );
    expect(html).toContain(
      '<input name="path" value="maps/dup.wam" placeholder="maps/…/room.wam" required>',
    );
    expect(html).toContain('<input name="name" value="Dup &lt; Room" required>');
    expect(html).toContain('<textarea name="description">Keep &amp; me</textarea>');
    expect(html).toContain('<option value="staff" selected>staff</option>');
    expect(html).toContain('name="isEntry" value="true" checked');
    expect(html).not.toContain('name="isListed" value="true" checked');
    expect(html).toContain('<option value="frozen" selected>');
    expect(html).toContain('<input name="sortOrder" type="number" value="7">');
  });

  it("embeds the concurrency token, world-grouped hubs, and the lifecycle panel in the edit form", () => {
    const html = renderEditRoomForm(editableRoom, [world], [hub]);

    expect(html).toContain(
      '<input type="hidden" name="expectedUpdatedAt" value="2026-07-19T11:22:33.444Z">',
    );
    expect(html).toContain(
      '<optgroup label="Test &lt; World"><option value="hub&amp;1" selected>Old &amp; Town</option></optgroup>',
    );
    expect(html).toContain('<input name="name" value="A &lt; Room" required>');
    expect(html).toContain('<textarea name="description">Da &amp; desc</textarea>');
    expect(html).toContain(
      '<div class="panel rail-danger" id="lifecycle" style="margin-top:1rem"><h2>Retire</h2>',
    );
    expect(html).toContain('action="/manager/rooms/room%261/retire"');
    expect(html).toContain('<textarea name="reason" maxlength="1000" required></textarea>');
    expect(html).toContain(
      '<button class="mini-btn mini-btn-danger" type="submit">Retire room</button>',
    );
    expect(html).not.toContain('action="/manager/rooms/room%261/restore"');
  });

  it("re-renders the edit form with submitted values, and the lifecycle panel with a preserved reason", () => {
    const html = renderEditRoomForm(editableRoom, [world], [hub], {
      prefill: {
        hubId: null,
        name: "Renamed",
        visibility: "staff",
        overlayPolicy: "frozen",
        isListed: false,
      },
      error: "Name is required.",
      lifecycle: { error: "A retirement reason is required.", reason: "half & typed" },
    });

    expect(html).toContain('<p class="err-note" role="alert">Name is required.</p>');
    expect(html).toContain('<input name="name" value="Renamed" required>');
    expect(html).toContain('<option value="hub&amp;1">Old &amp; Town</option>'); // hubId cleared
    expect(html).toContain('<option value="staff" selected>staff</option>');
    expect(html).toContain('<option value="frozen" selected>');
    expect(html).not.toContain('name="isListed" value="true" checked');
    expect(html).toContain('<p class="err-note" role="alert">A retirement reason is required.</p>');
    expect(html).toContain(
      '<textarea name="reason" maxlength="1000" required>half &amp; typed</textarea>',
    );
  });

  it("shows the stored retirement reason and the restore form for a retired room", () => {
    const html = renderEditRoomForm(
      {
        ...editableRoom,
        retiredAt: new Date("2026-07-19T12:00:00.000Z"),
        retiredReason: "Old & busted",
      },
      [world],
      [hub],
    );

    expect(html).toContain(
      '<div class="panel rail-danger" id="lifecycle" style="margin-top:1rem"><h2>Retired</h2>',
    );
    expect(html).toContain('<p class="dim">Old &amp; busted</p>');
    expect(html).toContain('action="/manager/rooms/room%261/restore"');
    expect(html).not.toContain('action="/manager/rooms/room%261/retire"');
  });

  it("preserves grouped inventory ordering, status copy, escaping, and registration links", () => {
    const room: DbRoomInv = {
      id: "room&1",
      worldSlug: world.slug,
      worldName: world.name,
      hubSlug: hub.slug,
      hubName: hub.name,
      path: "maps/a.wam",
      name: "A < Room",
      visibility: "staff",
      isEntry: true,
      isListed: false,
      editorVisible: false,
      sortOrder: 10,
      source: "staff",
      retiredAt: null,
      overlayPolicy: "merge",
      hubVisibility: "public",
      hubRetiredAt: null,
      worldRetiredAt: null,
      worldIsDefault: true,
      behindDoor: false,
    };
    const served = new Map([
      [room.path, { metadata: { name: "Served A" } }],
      ["maps/z space.wam", { metadata: { name: "Zed & Map" } }],
    ]);
    const rows = reconcile([room], served);
    const html = renderInventory(
      rows,
      {
        maps: {
          version: "abcdef0123456789",
          maps: Object.fromEntries(served),
        },
      },
      { created: "1" },
    );

    expect(html).toContain('<p class="ok-note">Room registered.</p>');
    expect(html).toContain("map-storage serving <b>2</b> · build <code>abcdef01</code>");
    expect(html).toContain(
      '<div class="section-head"><h2>Test &lt; World</h2><p class="dim">world · test-dev</p></div>',
    );
    expect(html).toContain('<tr id="room-room&amp;1">');
    expect(html).toContain('<b>A &lt; Room</b><br><span class="dim">served: Served A</span>');
    expect(html).toContain('staff <span class="dim">entry unlisted no-editor</span>');
    expect(html).toContain('href="/manager/rooms/new?path=maps%2Fz%20space.wam">register</a>');
    expect(html).toContain(
      '<a class="mini-link" href="/manager/rooms/room%261/edit#lifecycle" aria-label="Retire A &lt; Room">retire…</a>',
    );
    expect(html).not.toContain("<details>");
    expect(html).not.toContain('action="/manager/rooms/room%261/retire"');
    expect(html.indexOf("A &lt; Room")).toBeLessThan(html.indexOf("Zed &amp; Map"));

    const retiredHtml = renderInventory(
      reconcile([{ ...room, retiredAt: new Date("2026-07-19T12:00:00.000Z") }], served),
      {
        maps: {
          version: "abcdef0123456789",
          maps: Object.fromEntries(served),
        },
      },
      { restored: "1" },
    );
    expect(retiredHtml).toContain('<p class="ok-note">Room restored.</p>');
    expect(retiredHtml).toContain('<tr id="room-room&amp;1" class="dim rail-neutral">');
    expect(retiredHtml).toContain('action="/manager/rooms/room%261/restore"');
    expect(retiredHtml).not.toContain('href="/manager/rooms/room%261/edit#lifecycle"');
  });

  it("renders the filter toolbar, clickable statline counts, and the empty-filter state", () => {
    const room: DbRoomInv = {
      id: "room&1",
      worldSlug: world.slug,
      worldName: world.name,
      hubSlug: hub.slug,
      hubName: hub.name,
      path: "maps/a.wam",
      name: "A < Room",
      visibility: "public",
      isEntry: false,
      isListed: true,
      editorVisible: true,
      sortOrder: 10,
      source: "staff",
      retiredAt: null,
      overlayPolicy: "merge",
      hubVisibility: "public",
      hubRetiredAt: null,
      worldRetiredAt: null,
      worldIsDefault: true,
      behindDoor: false,
    };
    const served = new Map([
      [room.path, {}],
      ["maps/z space.wam", { metadata: { name: "Zed & Map" } }],
    ]);
    const rows = reconcile([room], served);
    const servable = {
      maps: { version: "abcdef0123456789", maps: Object.fromEntries(served) },
    };
    const html = renderInventory(
      rows,
      servable,
      {},
      {
        filter: { q: "", status: "", world: "", visibility: "", source: "", policy: "", reach: "" },
        worldOptions: ["test-dev"],
      },
    );

    expect(html).toContain('<form method="get" action="/manager/rooms" class="toolbar">');
    expect(html).toContain('<input name="q" value="" placeholder="room name or path">');
    expect(html).toContain(
      '<select name="status"><option value="">all</option><option value="ok">served</option><option value="registered-not-served">no map</option><option value="built-not-registered">unregistered</option><option value="retired">retired</option></select>',
    );
    expect(html).toContain(
      '<select name="world"><option value="">all worlds</option><option value="test-dev">test-dev</option></select>',
    );
    expect(html).toContain(
      '<button class="mini-btn mini-btn-primary" type="submit">Apply</button>',
    );
    expect(html).toContain('<a class="mini-link" href="/manager/rooms">clear</a>');
    expect(html).toContain('<a href="/manager/rooms?status=ok"><b>1</b> served</a>');
    expect(html).toContain(
      '<a href="/manager/rooms?status=built-not-registered"><b>1</b> unregistered</a>',
    );
    expect(html).toContain('<a href="/manager/rooms?status=retired"><b>0</b> retired</a>');

    // Active filters survive in the controls and in the statline links.
    const filtered = renderInventory(
      filterInventory(rows, {
        q: "room",
        status: "ok",
        world: "test-dev",
        visibility: "",
        source: "",
        policy: "",
        reach: "",
      }),
      servable,
      {},
      {
        filter: {
          q: "room",
          status: "ok",
          world: "test-dev",
          visibility: "",
          source: "",
          policy: "",
          reach: "",
        },
        worldOptions: ["test-dev"],
      },
    );
    expect(filtered).toContain('<input name="q" value="room" placeholder="room name or path">');
    expect(filtered).toContain('<option value="ok" selected>served</option>');
    expect(filtered).toContain('<option value="test-dev" selected>test-dev</option>');
    expect(filtered).toContain(
      '<a href="/manager/rooms?q=room&amp;status=retired&amp;world=test-dev"><b>0</b> retired</a>',
    );
    expect(filtered).toContain('<tr id="room-room&amp;1">');
    expect(filtered).not.toContain("Zed &amp; Map"); // orphan filtered out

    const empty = renderInventory(
      filterInventory(rows, {
        q: "no-such",
        status: "",
        world: "",
        visibility: "",
        source: "",
        policy: "",
        reach: "",
      }),
      servable,
      {},
      {
        filter: {
          q: "no-such",
          status: "",
          world: "",
          visibility: "",
          source: "",
          policy: "",
          reach: "",
        },
        worldOptions: ["test-dev"],
      },
    );
    expect(empty).toContain('<p class="dim">No rooms match.</p>');
    expect(empty).not.toContain("<tbody>");
  });

  it("preserves the manifest form, its shell command styling, and re-render states", () => {
    const html = renderManifestForm();
    expect(html).toContain(
      "<pre><code>pnpm --filter &lt;your game's maps&gt; exec tsx tools/emit-room-manifest.ts &gt; room-manifest.json</code></pre>",
    );
    expect(html).not.toContain('<pre class="notes"');
    expect(html).toContain("required></textarea>");

    const rerender = renderManifestForm({
      manifest: '{"schemaVersion":"room-manifest@9"}',
      error: "The manifest schemaVersion must be room-manifest@1.",
    });
    expect(rerender).toContain(
      '<p class="err-note" role="alert">The manifest schemaVersion must be room-manifest@1.</p>',
    );
    expect(rerender).toContain(
      "required>{&quot;schemaVersion&quot;:&quot;room-manifest@9&quot;}</textarea>",
    );

    expect(renderManifestForm({ expired: true })).toContain(
      '<p class="dim">That report has expired — re-ingest to see details.</p>',
    );
  });

  it("preserves the manifest report body and escapes manifest values", () => {
    expect(
      renderManifestReport({
        manifestCount: 2,
        matchedCount: 0,
        created: [{ path: "maps/new&.wam", name: "New < Room" }],
        orphaned: [
          {
            id: "old&1",
            path: "maps/old.wam",
            name: "Old > Room",
            source: "compiler",
            retiredAt: null,
          },
        ],
      }),
    ).toBe(`
  <p class="page-tools"><a class="mini-link" href="/manager/rooms">← Rooms</a></p>
  <h2>Manifest ingested</h2>
  <p class="dim">0 already registered · 1 created · 1 orphaned.</p>
  <h3>Created (staff-only drafts)</h3>
  <p class="dim">visibility=staff, hubless, unlisted — invisible to players until you assign a hub and triage them.</p>
  <ul style="margin:.5rem 0 .75rem"><li><code>maps/new&amp;.wam</code> — New &lt; Room</li></ul>
  <h3>Orphaned compiler rooms (retire candidates)</h3>
  <p class="dim">Registered as source=compiler but no longer in the manifest. Review before retiring.</p>
  <ul style="margin:.5rem 0 .75rem"><li><code>maps/old.wam</code> — Old &gt; Room <a class="mini-link" href="/manager/rooms/old%261/edit#lifecycle">retire…</a></li></ul>`);
  });
});

describe("rooms inventory — reachability display (audit 1B)", () => {
  const invRoom = (over: Record<string, unknown>) =>
    ({
      id: "r1",
      worldSlug: "test-dev",
      worldName: "Test Dev",
      hubSlug: "oldtown",
      hubName: "Oldtown",
      path: "maps/a.wam",
      name: "A",
      visibility: "public",
      isEntry: false,
      isListed: true,
      editorVisible: true,
      sortOrder: 1,
      source: "compiler",
      retiredAt: null,
      overlayPolicy: "merge",
      hubVisibility: "public",
      hubRetiredAt: null,
      worldRetiredAt: null,
      worldIsDefault: true,
      behindDoor: false,
      ...over,
    }) as DbRoomInv;

  it("warns on a hub whose active rooms disagree on player access", () => {
    const rows = reconcile(
      [
        invRoom({}),
        invRoom({ id: "r2", path: "maps/b.wam", name: "Locked Door", visibility: "staff" }),
      ],
      new Map([
        ["maps/a.wam", {}],
        ["maps/b.wam", {}],
      ]),
    );
    const html = renderInventory(rows, { maps: { version: "abcdef0123456789", maps: {} } }, {}, {});
    expect(html).toContain("Mixed player access in this hub.");
    expect(html).toContain("Locked Door");
    expect(html).toContain("players: yes");
    expect(html).toContain("players: no — room staff-gated");
    expect(html).toContain(">merge</span>");
  });

  it("stays quiet when every active room agrees", () => {
    const rows = reconcile(
      [invRoom({}), invRoom({ id: "r2", path: "maps/b.wam", name: "B" })],
      new Map([
        ["maps/a.wam", {}],
        ["maps/b.wam", {}],
      ]),
    );
    expect(
      renderInventory(rows, { maps: { version: "abcdef0123456789", maps: {} } }, {}, {}),
    ).not.toContain("Mixed player access");
  });
});
