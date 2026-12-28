import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiConfig } from "../../config.ts";
import { parseManagerForm } from "../manager.ts";
import { registerNpcRoutes } from "./npcs-routes.ts";
import { NpcKeyConflictError, type NpcAdminService, type NpcSummary } from "./npcs.ts";

const config = {
  brandName: "Manytowns",
  appExternalUrl: "http://app.manytowns.localhost",
  playUrl: "http://play.manytowns.localhost",
} as ApiConfig;

const wick: NpcSummary = {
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
};

function service(overrides: Partial<NpcAdminService> = {}): NpcAdminService {
  return {
    listNpcs: async () => [wick],
    findNpc: async (key) => (key === wick.key ? wick : undefined),
    createNpc: async () => {},
    updateNpc: async () => true,
    setEnabled: async () => true,
    deleteNpc: async () => true,
    ...overrides,
  };
}

const apps: FastifyInstance[] = [];

async function managerApp(npcService: NpcAdminService): Promise<FastifyInstance> {
  const app = Fastify();
  // Use the production manager parser so repeated hidden-false + checked-true
  // values take the same last-wins path as a browser form submission.
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => done(null, parseManagerForm(body as string)),
  );
  registerNpcRoutes(app, config, npcService);
  await app.ready();
  apps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function urlencoded(body: string) {
  return {
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: body,
  };
}

function npcBody(overrides: Record<string, string | string[]> = {}): string {
  const body: Record<string, string | string[]> = {
    key: "millbrook-night-guide",
    displayName: " Millbrook Night Guide ",
    roomPath: " maps/millbrook.wam ",
    areaName: " millbrook-night-gate ",
    lines: " Keep your lantern low.\r\nThe gate closes at midnight. ",
    lifecycle: "scheduled",
    scheduleKind: "absolute",
    startsAt: "2026-08-14T20:00:00-04:00",
    endsAt: "2026-08-15T02:00:00-04:00",
    startTime: "",
    endTime: "",
    enabled: ["false", "true"],
    ...overrides,
  };
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(body)) {
    if (Array.isArray(value)) value.forEach((entry) => params.append(key, entry));
    else params.append(key, value);
  }
  return params.toString();
}

describe("script NPC manager routes", () => {
  it("renders list, create, and edit views with NPC navigation and no-store responses", async () => {
    const listNpcs = vi.fn(async () => [wick]);
    const findNpc = vi.fn(async () => wick);
    const app = await managerApp(service({ listNpcs, findNpc }));

    const list = await app.inject({ method: "GET", url: "/npcs?created=1" });
    const create = await app.inject({ method: "GET", url: "/npcs/new" });
    const edit = await app.inject({ method: "GET", url: `/npcs/${wick.key}/edit?saved=1` });

    for (const response of [list, create, edit]) {
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["content-type"]).toContain("text/html");
      expect(response.body).toContain('href="/manager/npc-runtimes" aria-current="page">NPCs</a>');
      expect(response.body).toContain(
        '<a href="/manager/npc-runtimes">NPCs</a> · <a href="/manager/npc-scenarios">Shared routines</a> · <b aria-current="page">Area messages</b>',
      );
    }
    expect(list.body).toContain("NPC created. Its current script is available without a deploy.");
    expect(create.body).toContain("Create an area message");
    expect(edit.body).toContain("NPC updated. New dialogue is live on the next request.");
    expect(listNpcs).toHaveBeenCalledOnce();
    expect(findNpc).toHaveBeenCalledExactlyOnceWith(wick.key);
  });

  it("creates a wrapping daily NPC schedule from browser wire format", async () => {
    const createNpc = vi.fn(async () => {});
    const app = await managerApp(service({ createNpc }));
    const response = await app.inject({
      method: "POST",
      url: "/npcs",
      ...urlencoded(
        npcBody({
          scheduleKind: "daily",
          startsAt: "",
          endsAt: "",
          startTime: "22:00",
          endTime: "02:00",
        }),
      ),
    });

    expect(response.statusCode).toBe(303);
    expect(createNpc).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        lifecycle: "scheduled",
        scheduleWindow: { kind: "daily", startTime: "22:00", endTime: "02:00" },
      }),
    );
  });

  it("creates a scheduled NPC from browser wire format and redirects with PRG", async () => {
    const createNpc = vi.fn(async () => {});
    const app = await managerApp(service({ createNpc }));
    const response = await app.inject({
      method: "POST",
      url: "/npcs",
      ...urlencoded(npcBody()),
    });

    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/manager/npcs?created=1");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(createNpc).toHaveBeenCalledExactlyOnceWith({
      key: "millbrook-night-guide",
      displayName: "Millbrook Night Guide",
      roomPath: "maps/millbrook.wam",
      areaName: "millbrook-night-gate",
      lines: [{ text: "Keep your lantern low." }, { text: "The gate closes at midnight." }],
      lifecycle: "scheduled",
      scheduleWindow: {
        startsAt: "2026-08-14T20:00:00-04:00",
        endsAt: "2026-08-15T02:00:00-04:00",
      },
      enabled: true,
    });
  });

  it("preserves and escapes a rejected create draft without calling the create service", async () => {
    const createNpc = vi.fn(async () => {});
    const app = await managerApp(service({ createNpc }));
    const response = await app.inject({
      method: "POST",
      url: "/npcs",
      ...urlencoded(
        npcBody({
          key: "BAD<script>alert(1)</script>",
          displayName: 'Draft <Guide> "quoted"',
          roomPath: 'maps/<draft>&"room".wam',
          areaName: 'Gate <North> & "Market"',
          lines: "First </textarea><script>alert(2)</script>",
          enabled: "false",
        }),
      ),
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain(
      "Key must be a lowercase slug using letters, numbers, and single hyphens.",
    );
    expect(response.body).toContain('value="BAD&lt;script&gt;alert(1)&lt;/script&gt;"');
    expect(response.body).toContain('value="Draft &lt;Guide&gt; &quot;quoted&quot;"');
    expect(response.body).toContain('value="maps/&lt;draft&gt;&amp;&quot;room&quot;.wam"');
    expect(response.body).toContain('value="Gate &lt;North&gt; &amp; &quot;Market&quot;"');
    expect(response.body).toContain("First &lt;/textarea&gt;&lt;script&gt;alert(2)&lt;/script&gt;");
    expect(response.body).toContain('type="checkbox" name="enabled" value="true"> enabled');
    expect(response.body).not.toContain("BAD<script>alert(1)</script>");
    expect(response.body).not.toContain("</textarea><script>alert(2)</script>");
    expect(createNpc).not.toHaveBeenCalled();
  });

  it("returns a preserved 409 create form when the service reports a key conflict", async () => {
    const createNpc = vi.fn(async () => {
      throw new NpcKeyConflictError();
    });
    const updateNpc = vi.fn(async () => true);
    const deleteNpc = vi.fn(async () => true);
    const app = await managerApp(service({ createNpc, updateNpc, deleteNpc }));
    const response = await app.inject({
      method: "POST",
      url: "/npcs",
      ...urlencoded(npcBody({ displayName: "Conflicting <Guide>" })),
    });

    expect(response.statusCode).toBe(409);
    expect(response.body).toContain(
      "That NPC key is already in use. Choose a different lowercase slug.",
    );
    expect(response.body).toContain('value="Conflicting &lt;Guide&gt;"');
    expect(response.body).toContain('<option value="scheduled" selected>');
    expect(createNpc).toHaveBeenCalledOnce();
    expect(updateNpc).not.toHaveBeenCalled();
    expect(deleteNpc).not.toHaveBeenCalled();
  });

  it("edits an NPC and redirects to the possibly changed key with PRG", async () => {
    const findNpc = vi.fn(async () => wick);
    const updateNpc = vi.fn(async () => true);
    const app = await managerApp(service({ findNpc, updateNpc }));
    const response = await app.inject({
      method: "POST",
      url: `/npcs/${wick.key}`,
      ...urlencoded(
        npcBody({
          key: "millbrook-guide-renamed",
          displayName: "Renamed Guide",
          areaName: "millbrook-west-gate",
          lines: "One edited line",
          lifecycle: "always",
          startsAt: "",
          endsAt: "",
          enabled: "false",
        }),
      ),
    });

    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/manager/npcs/millbrook-guide-renamed/edit?saved=1");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(findNpc).toHaveBeenCalledExactlyOnceWith(wick.key);
    expect(updateNpc).toHaveBeenCalledExactlyOnceWith(wick.key, {
      key: "millbrook-guide-renamed",
      displayName: "Renamed Guide",
      roomPath: "maps/millbrook.wam",
      areaName: "millbrook-west-gate",
      lines: [{ text: "One edited line" }],
      lifecycle: "always",
      scheduleWindow: null,
      enabled: false,
    });
  });

  it("preserves a rejected edit and does not call the update service", async () => {
    const updateNpc = vi.fn(async () => true);
    const app = await managerApp(service({ updateNpc }));
    const response = await app.inject({
      method: "POST",
      url: `/npcs/${wick.key}`,
      ...urlencoded(
        npcBody({
          displayName: "Edited <Guide>",
          startsAt: "2026-08-15T02:00:00-04:00",
          endsAt: "2026-08-14T20:00:00-04:00",
        }),
      ),
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("The scheduled end must be later than the start.");
    expect(response.body).toContain('value="Edited &lt;Guide&gt;"');
    expect(response.body).toContain('value="2026-08-15T02:00:00-04:00"');
    expect(response.body).toContain('value="2026-08-14T20:00:00-04:00"');
    expect(updateNpc).not.toHaveBeenCalled();
  });

  it("returns a preserved 409 edit form when a renamed key conflicts", async () => {
    const updateNpc = vi.fn(async () => {
      throw new NpcKeyConflictError();
    });
    const app = await managerApp(service({ updateNpc }));
    const response = await app.inject({
      method: "POST",
      url: `/npcs/${wick.key}`,
      ...urlencoded(npcBody({ key: "already-taken", displayName: "Taken <Guide>" })),
    });

    expect(response.statusCode).toBe(409);
    expect(response.body).toContain(
      "That NPC key is already in use. Choose a different lowercase slug.",
    );
    expect(response.body).toContain('value="already-taken"');
    expect(response.body).toContain('value="Taken &lt;Guide&gt;"');
    expect(updateNpc).toHaveBeenCalledOnce();
  });

  it("uses idempotent enable and disable POSTs with 303 PRG", async () => {
    const setEnabled = vi.fn(async () => true);
    const app = await managerApp(service({ setEnabled }));

    const enabled = await app.inject({ method: "POST", url: `/npcs/${wick.key}/enable` });
    const disabled = await app.inject({ method: "POST", url: `/npcs/${wick.key}/disable` });

    expect(enabled.headers.location).toBe(`/manager/npcs?toggled=${wick.key}&on=1`);
    expect(disabled.headers.location).toBe(`/manager/npcs?toggled=${wick.key}&on=0`);
    for (const response of [enabled, disabled]) {
      expect(response.statusCode).toBe(303);
      expect(response.headers["cache-control"]).toBe("no-store");
    }
    expect(setEnabled.mock.calls).toEqual([
      [wick.key, true],
      [wick.key, false],
    ]);
  });

  it("requires exact delete confirmation without writing, then deletes with 303 PRG", async () => {
    const findNpc = vi.fn(async () => wick);
    const deleteNpc = vi.fn(async () => true);
    const app = await managerApp(service({ findNpc, deleteNpc }));

    const rejected = await app.inject({
      method: "POST",
      url: `/npcs/${wick.key}/delete`,
      ...urlencoded("confirm=wrong-key"),
    });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.headers["cache-control"]).toBe("no-store");
    expect(rejected.body).toContain(`Type ${wick.key} exactly to confirm permanent deletion.`);
    expect(deleteNpc).not.toHaveBeenCalled();

    const deleted = await app.inject({
      method: "POST",
      url: `/npcs/${wick.key}/delete`,
      ...urlencoded(`confirm=${wick.key}`),
    });
    expect(deleted.statusCode).toBe(303);
    expect(deleted.headers.location).toBe("/manager/npcs?deleted=1");
    expect(deleted.headers["cache-control"]).toBe("no-store");
    expect(deleteNpc).toHaveBeenCalledExactlyOnceWith(wick.key);
    expect(findNpc).toHaveBeenCalledTimes(2);
  });

  it("does not call an edit or delete write service when the NPC is missing", async () => {
    const findNpc = vi.fn(async () => undefined);
    const updateNpc = vi.fn(async () => true);
    const deleteNpc = vi.fn(async () => true);
    const app = await managerApp(service({ findNpc, updateNpc, deleteNpc }));

    const edit = await app.inject({
      method: "POST",
      url: "/npcs/missing",
      ...urlencoded(npcBody()),
    });
    const deleted = await app.inject({
      method: "POST",
      url: "/npcs/missing/delete",
      ...urlencoded("confirm=missing"),
    });

    expect(edit.statusCode).toBe(404);
    expect(deleted.statusCode).toBe(404);
    expect(edit.body).toContain("Area message not found");
    expect(deleted.body).toContain("Area message not found");
    expect(updateNpc).not.toHaveBeenCalled();
    expect(deleteNpc).not.toHaveBeenCalled();
  });
});
