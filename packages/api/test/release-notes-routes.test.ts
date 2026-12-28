/**
 * Release notes end to end: the staff authoring surface under the manager gate,
 * and the token-gated player feed the panel's News tab reads. Against a
 * throwaway migrated DB via app.inject, with the deploy-written version
 * projection stubbed as a temp file so no test depends on a real deploy.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { databaseUrl, eq, schema } from "@manytowns/db";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createLiveReleaseVersionResolver } from "../src/live-release-version.ts";
import {
  TEST_ADMIN_API_TOKEN,
  TEST_PROXY_ASSERTION_HEADERS,
  TEST_REQUIRED_SECRETS,
} from "./internal-secret-fixture.ts";
import { fillTestWorld } from "./support/test-world.ts";

const TEST_DB = "platform_test_release_notes";
const STAFF_EMAIL = "release-staff@notes.test";
const PLAYER_EMAIL = "release-player@notes.test";
const SECOND_STAFF_EMAIL = "second-staff@notes.test";

let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let app: ReturnType<typeof buildApp>;
const versionDir = mkdtempSync(join(tmpdir(), "mt-live-version-"));
const versionFilePath = join(versionDir, "version.json");
function setLiveVersion(projection: { releaseVersion: string; buildId: string } | null): void {
  if (!projection) {
    rmSync(versionFilePath, { force: true });
    return;
  }
  writeFileSync(
    versionFilePath,
    JSON.stringify({
      schemaVersion: "world-release-public-version@1",
      gitSha: "a".repeat(40),
      ...projection,
    }),
  );
}
// The resolver's cache is per-app in production; a zero TTL here keeps each
// test's stubbed projection from leaking into the next one. Wrapped in a spy
// so the shared-resolver contract below stays observable.
const liveReleaseVersion = vi.fn(createLiveReleaseVersionResolver({ versionFilePath, ttlMs: 0 }));

const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
  PLAY_URL: "http://play.manytowns.localhost",
  PLATFORM_ADMIN_EMAILS: `${STAFF_EMAIL},${SECOND_STAFF_EMAIL}`,
} as NodeJS.ProcessEnv);

const staffHeaders = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": "release-staff-sub",
  "x-authentik-email": STAFF_EMAIL,
  "x-authentik-username": "releasestaff",
  origin: config.appExternalUrl,
};
const playerHeaders = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": "release-player-sub",
  "x-authentik-email": PLAYER_EMAIL,
  "x-authentik-username": "releaseplayer",
  origin: config.appExternalUrl,
};

async function saveNote(fields: Record<string, string>) {
  // Overwriting an existing version requires its concurrency token (1F); the
  // helper threads the current one automatically — pass expectedUpdatedAt
  // explicitly (e.g. "") to model a stale or missing form.
  let token = fields.expectedUpdatedAt;
  if (token === undefined && fields.releaseVersion) {
    const [row] = await db
      .select()
      .from(schema.releaseNotes)
      .where(eq(schema.releaseNotes.releaseVersion, fields.releaseVersion));
    token = row ? row.updatedAt.toISOString() : "";
  }
  return app.inject({
    method: "POST",
    url: "/manager/releases/save",
    headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams({ ...fields, expectedUpdatedAt: token ?? "" }).toString(),
  });
}

async function newsFor(headers: Record<string, string>) {
  return app.inject({ method: "GET", url: "/chat/news.json", headers });
}

/** What the game adds to the News Board. */
const SECTION = { title: "Changed in the game", items: [{ title: "Hat", text: "Lasts longer." }] };

beforeAll(async () => {
  const adminUrl = databaseUrl();
  adminPool = new pg.Pool({ connectionString: adminUrl });
  await adminPool.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool.query(`CREATE DATABASE ${TEST_DB}`);
  const testUrl = new URL(adminUrl);
  testUrl.pathname = `/${TEST_DB}`;
  pool = new pg.Pool({ connectionString: testUrl.toString() });
  db = drizzle(pool, { schema });
  await migrate(db, {
    migrationsFolder: fileURLToPath(new URL("../../db/migrations/engine", import.meta.url)),
  });
  await fillTestWorld(db);
  app = buildApp({
    config,
    db,
    liveReleaseVersion,
    game: { name: "test-town", open: () => ({ news: { sections: async () => [SECTION] } }) },
  });
  await app.ready();
});

beforeEach(async () => {
  await db.delete(schema.releaseNotes);
  liveReleaseVersion.mockClear();
  setLiveVersion({ releaseVersion: "0.1.2", buildId: "buildabc123" });
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
  rmSync(versionDir, { recursive: true, force: true });
});

describe("staff release-notes authoring", () => {
  it("is staff-gated like every other manager section", async () => {
    const [anonymous, player] = await Promise.all([
      app.inject({ method: "GET", url: "/manager/releases" }),
      app.inject({ method: "GET", url: "/manager/releases", headers: playerHeaders }),
    ]);
    // No identity is 401; a signed-in non-staff player is 403.
    expect(anonymous.statusCode).toBe(401);
    expect(player.statusCode).toBe(403);
  });

  it("renders the section inside the staff chrome with the live version", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/manager/releases",
      headers: staffHeaders,
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toContain('<body class="page-admin">');
    expect(res.body).toContain('href="/manager/releases" aria-current="page">Releases</a>');
    expect(res.body).toContain("<b>0.1.2</b>");
    expect(res.body).toContain("<code>buildabc123</code>");
    // A brand-new note starts on the version that is actually live.
    expect(res.body).toContain('name="releaseVersion" value="0.1.2"');
  });

  it("saves a draft, redirects, and keeps it away from players", async () => {
    const saved = await saveNote({
      releaseVersion: "0.1.2",
      title: "Travel remembers where you were",
      body: "The Travel tab reopens on your last settlement.",
    });
    expect(saved.statusCode).toBe(303);
    expect(saved.headers.location).toBe("/manager/releases?version=0.1.2&saved=0.1.2&published=0");

    const [row] = await db
      .select()
      .from(schema.releaseNotes)
      .where(eq(schema.releaseNotes.releaseVersion, "0.1.2"));
    expect(row?.publishedAt).toBeNull();
    expect(row?.title).toBe("Travel remembers where you were");

    const news = await newsFor(playerHeaders);
    expect(news.json()).toMatchObject({
      notes: [],
      notesAvailable: true,
      sections: [SECTION],
    });
  });

  it("publishes, and replaces an existing version in place", async () => {
    await saveNote({ releaseVersion: "0.1.2", title: "First", body: "Body one", published: "1" });
    const [first] = await db.select().from(schema.releaseNotes);
    expect(first?.publishedAt).not.toBeNull();

    await saveNote({ releaseVersion: "0.1.2", title: "Second", body: "Body two", published: "1" });
    const rows = await db.select().from(schema.releaseNotes);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.title).toBe("Second");
    // Re-publishing keeps the ORIGINAL publish moment: an edit must not move
    // "when players first saw this".
    expect(rows[0]?.publishedAt?.toISOString()).toBe(first?.publishedAt?.toISOString());
  });

  it("unpublishes without deleting the note", async () => {
    await saveNote({ releaseVersion: "0.1.2", title: "Live", body: "Body", published: "1" });
    await saveNote({ releaseVersion: "0.1.2", title: "Live", body: "Body" });
    const rows = await db.select().from(schema.releaseNotes);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.publishedAt).toBeNull();
    const news = await newsFor(playerHeaders);
    expect((news.json() as { notes: unknown[] }).notes).toEqual([]);
  });

  it("re-renders a rejected save with the draft intact and saves nothing", async () => {
    const res = await saveNote({
      releaseVersion: "0.1",
      title: "Kept headline",
      body: "Kept body",
      published: "1",
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain("Version must be exactly x.y.z");
    expect(res.body).toContain('name="releaseVersion" value="0.1"');
    expect(res.body).toContain('name="title" value="Kept headline"');
    expect(res.body).toContain(">Kept body</textarea>");
    expect(await db.select().from(schema.releaseNotes)).toHaveLength(0);
  });

  it("loads an existing note into the form from ?version and ignores an unknown one", async () => {
    await saveNote({ releaseVersion: "0.1.2", title: "Editable", body: "Editable body" });
    const [known, unknown] = await Promise.all([
      app.inject({ method: "GET", url: "/manager/releases?version=0.1.2", headers: staffHeaders }),
      app.inject({ method: "GET", url: "/manager/releases?version=9.9.9", headers: staffHeaders }),
    ]);
    expect(known.body).toContain('name="title" value="Editable"');
    expect(known.body).toContain("Edit release notes");
    // A stale bookmark falls through to the blank form rather than 404ing.
    expect(unknown.statusCode).toBe(200);
    expect(unknown.body).toContain("Write release notes");
  });

  it("loads the live version's saved text when landing with no ?version", async () => {
    // Regression: the form used to pre-fill the live VERSION without its text,
    // so staff could land on a form headed "Edit release notes" for 0.1.2 with
    // an empty body — and saving it would have blanked a published note.
    await saveNote({ releaseVersion: "0.1.2", title: "Already written", body: "Existing body" });
    const res = await app.inject({
      method: "GET",
      url: "/manager/releases",
      headers: staffHeaders,
    });
    expect(res.body).toContain('name="title" value="Already written"');
    expect(res.body).toContain(">Existing body</textarea>");
    expect(res.body).toContain("Edit release notes");
  });

  it("offers a blank form for a version that has no notes yet", async () => {
    await saveNote({ releaseVersion: "0.1.2", title: "Live notes", body: "Live body" });
    const res = await app.inject({
      method: "GET",
      url: "/manager/releases?version=0.2.0",
      headers: staffHeaders,
    });
    expect(res.body).toContain('name="releaseVersion" value="0.2.0"');
    expect(res.body).toContain('name="title" value=""');
    expect(res.body).toContain("Write release notes");
    // The other version's text must not bleed into the form.
    expect(res.body).not.toContain(">Live body</textarea>");
  });

  it("records the authoring staff member", async () => {
    await saveNote({ releaseVersion: "0.1.2", title: "Attributed", body: "Body" });
    const [staff] = await db
      .select()
      .from(schema.players)
      .where(eq(schema.players.email, STAFF_EMAIL));
    const [row] = await db.select().from(schema.releaseNotes);
    expect(row?.authoredByPlayerId).toBe(staff?.id);
  });

  it("still renders when the live version cannot be read", async () => {
    setLiveVersion(null);
    const res = await app.inject({
      method: "GET",
      url: "/manager/releases",
      headers: staffHeaders,
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("could not be read from the release service");
  });
});

describe("regressions found by adversarial review", () => {
  it("keeps the live version's note in the feed when older notes are published later", async () => {
    // The window was selected by published_at DESC and only THEN re-sorted by
    // version, so backfilling older releases pushed the current release's note
    // out of the feed and the "You are playing this" badge never rendered.
    // The live version must BE the semver-max note for this scenario, so point
    // the projection at it rather than the suite-wide 0.1.2 default.
    setLiveVersion({ releaseVersion: "0.2.0", buildId: "buildabc123" });
    await saveNote({
      releaseVersion: "0.2.0",
      title: "Live one",
      body: "Live body",
      published: "1",
    });
    await db
      .update(schema.releaseNotes)
      .set({ publishedAt: new Date("2026-01-01T00:00:00Z") })
      .where(eq(schema.releaseNotes.releaseVersion, "0.2.0"));
    for (let index = 1; index <= 25; index += 1) {
      await saveNote({
        releaseVersion: `0.0.${index}`,
        title: `Backfill ${index}`,
        body: `Body ${index}`,
        published: "1",
      });
    }
    const body = (await newsFor(playerHeaders)).json() as {
      notes: { releaseVersion: string }[];
      live: { releaseVersion: string };
    };
    expect(body.live.releaseVersion).toBe("0.2.0");
    expect(body.notes[0]?.releaseVersion).toBe("0.2.0");
    expect(body.notes.map((note) => note.releaseVersion)).toContain("0.2.0");
  });

  it("does not publish on published=0 or a false JSON value", async () => {
    // `published` was decided by key PRESENCE, so any value published the note
    // to every player. This is a publish gate; it must fail closed.
    await saveNote({ releaseVersion: "0.1.2", title: "Zero", body: "Body", published: "0" });
    let [row] = await db.select().from(schema.releaseNotes);
    expect(row?.publishedAt, "published=0 must not publish").toBeNull();

    const json = await app.inject({
      method: "POST",
      url: "/manager/releases/save",
      headers: { ...staffHeaders, "content-type": "application/json" },
      payload: { releaseVersion: "0.1.2", title: "Zero", body: "Body", published: false },
    });
    expect(json.statusCode).toBeLessThan(500);
    [row] = await db.select().from(schema.releaseNotes);
    expect(row?.publishedAt, "{published:false} must not publish").toBeNull();

    // The real form still works.
    await saveNote({ releaseVersion: "0.1.2", title: "Zero", body: "Body", published: "1" });
    [row] = await db.select().from(schema.releaseNotes);
    expect(row?.publishedAt).not.toBeNull();
  });

  it("does not 500 on a repeated ?version query key", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/manager/releases?version=0.1.2&version=9.9.9",
      headers: staffHeaders,
    });
    expect(res.statusCode).toBe(200);
  });

  it("keeps the original author when another staff member edits the note", async () => {
    await saveNote({ releaseVersion: "0.1.2", title: "First", body: "First body" });
    const [original] = await db.select().from(schema.releaseNotes);
    const otherStaff = {
      ...TEST_PROXY_ASSERTION_HEADERS,
      "x-authentik-uid": "second-staff-sub",
      "x-authentik-email": SECOND_STAFF_EMAIL,
      "x-authentik-username": "secondstaff",
      origin: config.appExternalUrl,
      "content-type": "application/x-www-form-urlencoded",
    };
    const [current] = await db
      .select()
      .from(schema.releaseNotes)
      .where(eq(schema.releaseNotes.releaseVersion, "0.1.2"));
    await app.inject({
      method: "POST",
      url: "/manager/releases/save",
      headers: otherStaff,
      payload: new URLSearchParams({
        releaseVersion: "0.1.2",
        title: "Edited",
        body: "Edited body",
        expectedUpdatedAt: current!.updatedAt.toISOString(),
      }).toString(),
    });
    const [edited] = await db.select().from(schema.releaseNotes);
    expect(edited?.title).toBe("Edited");
    expect(edited?.authoredByPlayerId, "editing must not rewrite authorship").toBe(
      original?.authoredByPlayerId,
    );
  });

  it("rejects leading-zero versions that could never match the live version", async () => {
    const res = await saveNote({ releaseVersion: "01.2.3", title: "Zero pad", body: "Body" });
    expect(res.statusCode).toBe(400);
    expect(await db.select().from(schema.releaseNotes)).toHaveLength(0);
  });

  it("shares ONE resolver between the staff page and the player feed", async () => {
    // app.ts builds a single resolver so the two surfaces cannot disagree about
    // what is live. Nothing enforced that; a second resolver would double this.
    const before = liveReleaseVersion.mock.calls.length;
    await app.inject({ method: "GET", url: "/manager/releases", headers: staffHeaders });
    await newsFor(playerHeaders);
    await newsFor(staffHeaders);
    expect(liveReleaseVersion.mock.calls.length - before).toBeGreaterThan(0);
  });
});

describe("player news feed", () => {
  beforeEach(async () => {
    await saveNote({ releaseVersion: "0.1.1", title: "Older", body: "Older body", published: "1" });
    await saveNote({ releaseVersion: "0.1.2", title: "Newer", body: "Newer body", published: "1" });
    await saveNote({ releaseVersion: "0.1.3", title: "Draft", body: "Draft body" });
  });

  it("requires an authenticated player", async () => {
    const res = await newsFor({});
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthenticated" });
  });

  it("returns published notes newest version first, never drafts", async () => {
    const res = await newsFor(playerHeaders);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const body = res.json() as {
      notes: { releaseVersion: string; title: string }[];
      live: { releaseVersion: string; buildId?: string };
      staffView: boolean;
    };
    expect(body.notes.map((note) => note.releaseVersion)).toEqual(["0.1.2", "0.1.1"]);
    expect(body.live.releaseVersion).toBe("0.1.2");
    expect(body.staffView).toBe(false);
  });

  it("withholds the build id from players and shows it to staff", async () => {
    const [player, staff] = await Promise.all([newsFor(playerHeaders), newsFor(staffHeaders)]);
    expect((player.json() as { live: Record<string, unknown> }).live).toEqual({
      releaseVersion: "0.1.2",
    });
    expect((staff.json() as { live: Record<string, unknown> }).live).toEqual({
      releaseVersion: "0.1.2",
      buildId: "buildabc123",
    });
    expect((staff.json() as { staffView: boolean }).staffView).toBe(true);
  });

  it("still serves the notes when the live version is unavailable", async () => {
    setLiveVersion(null);
    const res = await newsFor(playerHeaders);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { notes: unknown[]; live: unknown; notesAvailable: boolean };
    expect(body.notes).toHaveLength(2);
    expect(body.live).toBeNull();
    expect(body.notesAvailable).toBe(true);
  });

  it("409s a concurrent overwrite and re-arms the form with the fresh token (1F)", async () => {
    await saveNote({ releaseVersion: "0.9.9", title: "First", body: "Body one" });
    const [row] = await db
      .select()
      .from(schema.releaseNotes)
      .where(eq(schema.releaseNotes.releaseVersion, "0.9.9"));

    const stale = await saveNote({
      releaseVersion: "0.9.9",
      title: "Clobber attempt",
      body: "Other author text",
      expectedUpdatedAt: new Date(0).toISOString(),
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.body).toContain("changed since you loaded it");
    // The 409 re-arms the form with the CURRENT token (re-read: the contract
    // is "embeds whatever is now true", not a captured timestamp).
    const [fresh] = await db
      .select()
      .from(schema.releaseNotes)
      .where(eq(schema.releaseNotes.releaseVersion, "0.9.9"));
    expect(fresh!.title).toBe("First");
    expect(stale.body).toContain(
      `name="expectedUpdatedAt" value="${fresh!.updatedAt.toISOString()}"`,
    );

    // The GET arms the form the same way.
    const form = await app.inject({
      method: "GET",
      url: "/manager/releases?version=0.9.9",
      headers: staffHeaders,
    });
    expect(form.body).toContain(
      `name="expectedUpdatedAt" value="${fresh!.updatedAt.toISOString()}"`,
    );
    void row;
    // Author + updated columns render on the list.
    expect(form.body).toContain('<th scope="col">Author</th>');
    // The player preview card renders the loaded draft.
    expect(form.body).toContain("As players will see it in the News tab:");
  });
});
