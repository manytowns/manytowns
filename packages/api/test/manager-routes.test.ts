/**
 * Map Manager — HTTP surface: the staff gate, the reconciliation render
 * (fail-soft when map-storage is unreachable, as it is in the test env), and room
 * creation without a recompile. Against a throwaway seeded DB via app.inject.
 */
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, databaseUrl, eq, inArray, schema } from "@manytowns/db";
import { npcSupervisorLiveness } from "../src/npc-supervisor-liveness.ts";
import { renderPlotClassificationManifest } from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createPlotClaimLifecycleService } from "../src/plot-claim-lifecycle.ts";
import { createPlotOccupancyService } from "../src/plot-occupancy.ts";
import {
  TEST_ADMIN_API_TOKEN,
  TEST_PROXY_ASSERTION_HEADERS,
  TEST_REQUIRED_SECRETS,
} from "./internal-secret-fixture.ts";
import { fillTestWorld } from "./support/test-world.ts";

const TEST_DB = "platform_test_manager";
const STAFF_EMAIL = "staff@manager.test";
const REJECTED_STAFF_EMAIL = "origin-rejected-staff@manager.test";
const MISSING_CONDUCT_PATH = "/manager/conduct/00000000-0000-4000-8000-000000000000";
const MISSING_CONDUCT_BAN_ID = "00000000-0000-4000-8000-000000000001";
const MISSING_CONDUCT_LIFT_PATH = `${MISSING_CONDUCT_PATH}/bans/${MISSING_CONDUCT_BAN_ID}/lift`;
const MISSING_PLOT_REVOKE_PATH =
  "/manager/players/ak-17/plot-claims/00000000-0000-4000-8000-000000000002/revoke";
let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let app: ReturnType<typeof buildApp>;
const mapStorageFetch = vi.fn<typeof fetch>();

const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
  PUBLIC_MAP_STORAGE_URL: "http://play.manytowns.localhost/map-storage",
  // The global fetch fixture below keeps map-storage behavior hermetic.
  INTERNAL_MAP_STORAGE_URL: "http://map-storage.test:3000",
  PLAY_URL: "http://play.manytowns.localhost",
  PLATFORM_ADMIN_EMAILS: `${STAFF_EMAIL},${REJECTED_STAFF_EMAIL}`,
  // Arrival-room guardrail tests (1C): the guard fires only for this path.
  START_ROOM_URL: "/~/maps/staff/arrival-guard.wam",
} as NodeJS.ProcessEnv);

const staffHeaders = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": "staff-sub",
  "x-authentik-email": STAFF_EMAIL,
  "x-authentik-username": "staffy",
  origin: config.appExternalUrl,
};
const playerHeaders = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": "player-sub",
  "x-authentik-email": "nobody@manager.test",
  "x-authentik-username": "nobody",
  origin: config.appExternalUrl,
};

function jsonResponse(url: string, body: unknown, status = 200): Response {
  const response = new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
  Object.defineProperty(response, "url", { value: url });
  return response;
}

function mutationReceipt(requestId: string, disposition: "created" | "released") {
  return {
    schemaVersion: "release-staff-mutation-result@2",
    environment: "preview",
    scope: "world-state",
    holder: "api",
    holderEpoch: config.releaseFreeze.holderEpoch,
    requestId,
    leaseId: "f98708a7-7ff9-446a-8eb7-2abf627c1737",
    disposition,
    acquiredAt: "2026-08-01T12:00:00.000Z",
    releasedAt: disposition === "released" ? "2026-08-01T12:00:01.000Z" : null,
  };
}

function installRegistryClassification(homeRooms: string[] = []): void {
  const classification = renderPlotClassificationManifest({
    schemaVersion: "plot-classification-manifest@1",
    rooms: homeRooms.map((path) => ({
      path: path as `maps/${string}.wam`,
      plotType: "home" as const,
    })),
  });
  const homeRoomSet = new Set(homeRooms);
  mapStorageFetch.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    if (
      method === "POST" &&
      (url.pathname.endsWith("/internal/mutations/begin") ||
        url.pathname.endsWith("/internal/mutations/end"))
    ) {
      const command = JSON.parse(String(init?.body)) as { requestId: string };
      const begin = url.pathname.endsWith("/begin");
      return jsonResponse(
        url.href,
        mutationReceipt(command.requestId, begin ? "created" : "released"),
        begin ? 201 : 200,
      );
    }
    if (method === "GET" && url.pathname === "/maps/metadata/plot-classification.json") {
      const response = new Response(new Uint8Array(classification), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
      Object.defineProperty(response, "url", { value: url.href });
      return response;
    }
    const roomPath = url.pathname.slice(1);
    if (method === "GET" && homeRoomSet.has(roomPath)) {
      return jsonResponse(url.href, {
        version: "1.0.0",
        mapUrl: "./registry-home.tmj",
        entities: {},
        entityCollections: [],
        vendor: { manytowns: { plotType: "home" } },
        areas: [],
      });
    }
    throw new Error(`unexpected map-storage request: ${method} ${url.href}`);
  });
}

function expectManagerChrome(
  body: string,
  current?:
    | "rooms"
    | "players"
    | "avatars"
    | "props"
    | "housing"
    | "reports"
    | "conduct"
    | "releases"
    | "npc-runtimes",
) {
  expect(body).toContain('<body class="page-admin">');
  expect(body).toContain('href="/manager/" aria-current="page">Manage</a>');
  const managerNav = body.match(
    /<nav class="account-strip manage-strip" aria-label="Manage sections">[\s\S]*?<\/nav>/u,
  )?.[0];
  expect(managerNav).toBeDefined();
  const links = [
    ["rooms", "/manager/rooms", "Rooms"],
    ["players", "/manager/players", "Players"],
    ["avatars", "/manager/assets/avatars", "Avatars"],
    ["props", "/manager/assets/props", "Props"],
    ["housing", "/manager/housing", "Properties"],
    ["reports", "/manager/reports", "Reports"],
    ["conduct", "/manager/conduct", "Conduct"],
    ["releases", "/manager/releases", "Releases"],
    ["npc-runtimes", "/manager/npc-runtimes", "NPCs"],
  ] as const;
  for (const [section, href, label] of links) {
    expect(managerNav).toContain(
      `href="${href}"${current === section ? ' aria-current="page"' : ""}>${label}</a>`,
    );
  }
}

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
    plotClaims: createPlotClaimLifecycleService(db, config, {
      fetchImpl: mapStorageFetch,
    }),
    plotOccupancy: createPlotOccupancyService(db, config, {
      fetchImpl: mapStorageFetch,
    }),
  });
  await app.ready();
});

beforeEach(() => {
  // The board's readiness reader consults the process-wide supervisor
  // liveness. No supervisor polls during tests, so without this stamp a suite
  // running past the grace window would nondeterministically sprout
  // supervisor-unreachable cards into unrelated board assertions.
  npcSupervisorLiveness.recordRosterPoll();
  mapStorageFetch.mockReset();
  mapStorageFetch.mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith("/internal/mutations/begin") || url.endsWith("/internal/mutations/end")) {
      const command = JSON.parse(String(init?.body)) as { requestId: string };
      const begin = url.endsWith("/begin");
      return jsonResponse(
        url,
        mutationReceipt(command.requestId, begin ? "created" : "released"),
        begin ? 201 : 200,
      );
    }
    throw new Error("map-storage unavailable");
  });
  vi.stubGlobal("fetch", mapStorageFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("map manager routes", () => {
  it("prevents framing across manager success, detail, error, and not-found responses", async () => {
    const responses = [
      await app.inject({ method: "GET", url: "/manager/", headers: staffHeaders }),
      await app.inject({ method: "GET", url: "/manager/rooms", headers: staffHeaders }),
      await app.inject({ method: "GET", url: "/manager/conduct", headers: staffHeaders }),
      await app.inject({
        method: "GET",
        url: "/manager/assets/registry-changes",
        headers: staffHeaders,
      }),
      await app.inject({ method: "GET", url: "/manager/" }),
      await app.inject({
        method: "GET",
        url: "/manager/no-such-page",
        headers: staffHeaders,
      }),
    ];

    expect(responses.map((response) => response.statusCode)).toEqual([
      200, 200, 200, 200, 401, 404,
    ]);
    for (const response of responses) {
      expect(response.headers["content-security-policy"]).toBe("frame-ancestors 'none'");
      expect(response.headers["x-frame-options"]).toBe("DENY");
    }
  });

  it("keeps every manager route inside the staff-gated scope", async () => {
    const protectedRoutes = [
      { method: "GET", url: "/manager/" },
      { method: "GET", url: "/manager/rooms" },
      { method: "GET", url: "/manager/rooms/new" },
      { method: "GET", url: "/manager/hubs/new" },
      { method: "GET", url: "/manager/rooms.json" },
      { method: "GET", url: "/manager/players" },
      { method: "GET", url: "/manager/players/reports" },
      { method: "GET", url: "/manager/players/lint" },
      { method: "GET", url: "/manager/players/ak-17" },
      { method: "GET", url: "/manager/housing" },
      { method: "GET", url: "/manager/conduct" },
      { method: "GET", url: "/manager/npcs" },
      { method: "GET", url: "/manager/npcs/new" },
      { method: "GET", url: "/manager/npcs/inventory-guide/edit" },
      { method: "GET", url: "/manager/npc-runtimes" },
      { method: "GET", url: MISSING_CONDUCT_PATH },
      {
        method: "POST",
        url: `${MISSING_CONDUCT_PATH}/transition`,
      },
      {
        method: "POST",
        url: `${MISSING_CONDUCT_PATH}/note`,
      },
      {
        method: "POST",
        url: `${MISSING_CONDUCT_PATH}/ban`,
      },
      {
        method: "POST",
        url: MISSING_CONDUCT_LIFT_PATH,
      },
      { method: "POST", url: "/manager/players/search" },
      { method: "POST", url: "/manager/players/create" },
      { method: "POST", url: "/manager/players/merge" },
      { method: "POST", url: "/manager/players/ak-17/permissions" },
      { method: "POST", url: "/manager/players/ak-17/account/refresh" },
      { method: "POST", url: "/manager/players/ak-17/account/unlink" },
      { method: "POST", url: "/manager/players/ak-17/identity" },
      { method: "POST", url: "/manager/players/ak-17/active" },
      { method: "POST", url: "/manager/players/ak-17/sessions/revoke" },
      { method: "POST", url: "/manager/players/ak-17/sources/31/unlink" },
      { method: "POST", url: "/manager/players/ak-17/delete" },
      { method: "POST", url: "/manager/players/ak-17/bans" },
      { method: "POST", url: "/manager/players/ak-17/bans/ban-1/lift" },
      { method: "POST", url: "/manager/players/ak-17/kick" },
      { method: "POST", url: MISSING_PLOT_REVOKE_PATH },
      { method: "POST", url: "/manager/rooms" },
      { method: "POST", url: "/manager/rooms/test-room" },
      { method: "POST", url: "/manager/rooms/test-room/retire" },
      { method: "POST", url: "/manager/rooms/test-room/restore" },
      { method: "POST", url: "/manager/hubs" },
      { method: "GET", url: "/manager/manifest" },
      { method: "POST", url: "/manager/manifest" },
      { method: "POST", url: "/manager/npc-runtimes" },
      { method: "POST", url: "/manager/npc-runtimes/wick/enable" },
      { method: "POST", url: "/manager/npc-runtimes/wick/disable" },
      { method: "POST", url: "/manager/npc-runtimes/wick/schedule" },
      { method: "POST", url: "/manager/npc-runtimes/wick/cadence" },
      { method: "POST", url: "/manager/npcs" },
      { method: "POST", url: "/manager/npcs/inventory-guide" },
      { method: "POST", url: "/manager/npcs/inventory-guide/enable" },
      { method: "POST", url: "/manager/npcs/inventory-guide/disable" },
      { method: "POST", url: "/manager/npcs/inventory-guide/delete" },
      { method: "GET", url: "/manager/rooms/test-room/edit" },
      { method: "GET", url: "/manager/assets/avatars" },
      { method: "GET", url: "/manager/assets/registry-changes" },
      { method: "GET", url: "/manager/assets/avatars/preview/belt_other_female" },
      { method: "GET", url: "/manager/assets/avatars/test-asset" },
      { method: "POST", url: "/manager/assets/avatars/test-asset/metadata" },
      { method: "POST", url: "/manager/assets/avatars/test-asset/license" },
      { method: "POST", url: "/manager/assets/avatars/test-asset/publish" },
      { method: "POST", url: "/manager/assets/avatars/test-asset/enable" },
      { method: "POST", url: "/manager/assets/avatars/test-asset/disable" },
      { method: "POST", url: "/manager/assets/avatars/test-asset/revoke" },
      { method: "POST", url: "/manager/assets/avatars/test-asset/retire" },
      { method: "POST", url: "/manager/assets/avatars/test-asset/restore" },
      { method: "POST", url: "/manager/assets/avatars/test-asset/delete" },
      { method: "POST", url: "/manager/assets/avatars/bulk" },
      { method: "GET", url: "/manager/assets/props" },
      { method: "GET", url: "/manager/assets/props/test-asset" },
      { method: "POST", url: "/manager/assets/props/test-asset/metadata" },
      { method: "POST", url: "/manager/assets/props/test-asset/license" },
      { method: "POST", url: "/manager/assets/props/test-asset/publish" },
      { method: "POST", url: "/manager/assets/props/test-asset/enable" },
      { method: "POST", url: "/manager/assets/props/test-asset/disable" },
      { method: "POST", url: "/manager/assets/props/test-asset/revoke" },
      { method: "POST", url: "/manager/assets/props/test-asset/retire" },
      { method: "POST", url: "/manager/assets/props/test-asset/restore" },
      { method: "POST", url: "/manager/assets/props/test-asset/review-spine" },
    ] as const;

    for (const route of protectedRoutes) {
      const res = await app.inject({
        ...route,
        headers: route.method === "POST" ? { origin: config.appExternalUrl } : undefined,
      });
      expect(res.statusCode, `${route.method} ${route.url}`).toBe(401);
      expect(res.headers["cache-control"], `${route.method} ${route.url}`).toBe("no-store");
    }
  });

  it("rejects every manager mutation from a foreign or unproven browser source", async () => {
    const managerMutationRoutes = [
      { method: "POST", url: "/manager/rooms" },
      { method: "POST", url: "/manager/rooms/origin-test-room" },
      { method: "POST", url: "/manager/rooms/origin-test-room/retire" },
      { method: "POST", url: "/manager/rooms/origin-test-room/restore" },
      { method: "POST", url: "/manager/hubs" },
      { method: "POST", url: "/manager/manifest" },
      { method: "POST", url: "/manager/npc-runtimes" },
      { method: "POST", url: "/manager/npc-runtimes/wick/enable" },
      { method: "POST", url: "/manager/npc-runtimes/wick/disable" },
      { method: "POST", url: "/manager/npc-runtimes/wick/schedule" },
      { method: "POST", url: "/manager/npc-runtimes/wick/cadence" },
      { method: "POST", url: "/manager/npcs" },
      { method: "POST", url: "/manager/npcs/origin-test-guide" },
      { method: "POST", url: "/manager/npcs/origin-test-guide/enable" },
      { method: "POST", url: "/manager/npcs/origin-test-guide/disable" },
      { method: "POST", url: "/manager/npcs/origin-test-guide/delete" },
      { method: "POST", url: "/manager/players/search" },
      { method: "POST", url: "/manager/players/create" },
      { method: "POST", url: "/manager/players/merge" },
      { method: "POST", url: "/manager/players/origin-test-player/permissions" },
      { method: "POST", url: "/manager/players/origin-test-player/account/refresh" },
      { method: "POST", url: "/manager/players/origin-test-player/account/unlink" },
      { method: "POST", url: "/manager/players/origin-test-player/identity" },
      { method: "POST", url: "/manager/players/origin-test-player/active" },
      { method: "POST", url: "/manager/players/origin-test-player/sessions/revoke" },
      {
        method: "POST",
        url: "/manager/players/origin-test-player/sources/31/unlink",
      },
      { method: "POST", url: "/manager/players/origin-test-player/delete" },
      { method: "POST", url: "/manager/players/origin-test-player/bans" },
      {
        method: "POST",
        url: "/manager/players/origin-test-player/bans/origin-test-ban/lift",
      },
      { method: "POST", url: "/manager/players/origin-test-player/kick" },
      { method: "POST", url: MISSING_PLOT_REVOKE_PATH },
      {
        method: "POST",
        url: `${MISSING_CONDUCT_PATH}/transition`,
      },
      {
        method: "POST",
        url: `${MISSING_CONDUCT_PATH}/note`,
      },
      {
        method: "POST",
        url: `${MISSING_CONDUCT_PATH}/ban`,
      },
      {
        method: "POST",
        url: MISSING_CONDUCT_LIFT_PATH,
      },
      { method: "POST", url: "/manager/assets/avatars/origin-test-asset/metadata" },
      { method: "POST", url: "/manager/assets/avatars/origin-test-asset/license" },
      { method: "POST", url: "/manager/assets/avatars/origin-test-asset/publish" },
      { method: "POST", url: "/manager/assets/avatars/origin-test-asset/enable" },
      { method: "POST", url: "/manager/assets/avatars/origin-test-asset/disable" },
      { method: "POST", url: "/manager/assets/avatars/origin-test-asset/revoke" },
      { method: "POST", url: "/manager/assets/avatars/origin-test-asset/retire" },
      { method: "POST", url: "/manager/assets/avatars/origin-test-asset/restore" },
      { method: "POST", url: "/manager/assets/avatars/origin-test-asset/delete" },
      { method: "POST", url: "/manager/assets/avatars/bulk" },
      { method: "POST", url: "/manager/assets/props/origin-test-asset/metadata" },
      { method: "POST", url: "/manager/assets/props/origin-test-asset/license" },
      { method: "POST", url: "/manager/assets/props/origin-test-asset/publish" },
      { method: "POST", url: "/manager/assets/props/origin-test-asset/enable" },
      { method: "POST", url: "/manager/assets/props/origin-test-asset/disable" },
      { method: "POST", url: "/manager/assets/props/origin-test-asset/revoke" },
      { method: "POST", url: "/manager/assets/props/origin-test-asset/retire" },
      { method: "POST", url: "/manager/assets/props/origin-test-asset/restore" },
      { method: "POST", url: "/manager/assets/props/origin-test-asset/review-spine" },
      { method: "POST", url: "/manager/assets/props/bulk" },
    ] as const;
    const { origin: _trustedOrigin, ...staffIdentityHeaders } = staffHeaders;
    const provenances = [
      { label: "foreign Origin", headers: { origin: "https://attacker.example" } },
      { label: "missing Origin and Referer", headers: {} },
    ] as const;

    for (const provenance of provenances) {
      for (const route of managerMutationRoutes) {
        const response = await app.inject({
          ...route,
          headers: { ...staffIdentityHeaders, ...provenance.headers },
        });
        expect(response.statusCode, `${provenance.label}: ${route.method} ${route.url}`).toBe(403);
        if (provenance.label === "foreign Origin" && route.url === "/manager/rooms") {
          expect(response.body).toBe("Forbidden");
          expect(response.headers["cache-control"]).toBe("no-store");
          expect(response.headers["content-type"]).toContain("text/plain");
        }
      }
    }
  });

  it("rejects untrusted manager POSTs before provisioning or updating staff identity", async () => {
    const freshSub = "origin-rejected-fresh-staff-sub";
    const existingSub = "origin-rejected-existing-staff-sub";
    const rejectedIdentityHeaders = {
      ...TEST_PROXY_ASSERTION_HEADERS,
      "x-authentik-uid": freshSub,
      "x-authentik-email": REJECTED_STAFF_EMAIL,
      "x-authentik-username": "rejected-staff",
    };
    const provenances = [{ origin: "https://attacker.example" }, {}] as const;

    for (const provenance of provenances) {
      const response = await app.inject({
        method: "POST",
        url: "/manager/rooms",
        headers: { ...rejectedIdentityHeaders, ...provenance },
      });
      expect(response.statusCode).toBe(403);
      expect(response.body).toBe("Forbidden");
      expect(
        await db.query.players.findFirst({
          where: eq(schema.players.authentikSub, freshSub),
        }),
      ).toBeUndefined();
    }

    const [existing] = await db
      .insert(schema.players)
      .values({
        authentikSub: existingSub,
        email: REJECTED_STAFF_EMAIL,
        displayName: "Unpromoted Staff",
        isStaff: false,
        isGm: false,
      })
      .returning();
    for (const provenance of provenances) {
      const response = await app.inject({
        method: "POST",
        url: "/manager/rooms",
        headers: {
          ...rejectedIdentityHeaders,
          "x-authentik-uid": existingSub,
          ...provenance,
        },
      });
      expect(response.statusCode).toBe(403);
      expect(response.body).toBe("Forbidden");
      expect(
        await db.query.players.findFirst({
          where: eq(schema.players.id, existing!.id),
        }),
      ).toEqual(existing);
    }
  });

  it("keeps same-origin non-staff manager POSTs staff-gated", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/manager/rooms",
      headers: playerHeaders,
    });
    expect(response.statusCode).toBe(403);
    expect(response.body).toContain("Staff only");
    expect(response.body).not.toBe("Forbidden");
  });

  it("does not apply the mutation-origin guard to manager GET requests", async () => {
    const { origin: _trustedOrigin, ...staffIdentityHeaders } = staffHeaders;
    const response = await app.inject({
      method: "GET",
      url: "/manager/rooms",
      headers: { ...staffIdentityHeaders, origin: "https://attacker.example" },
    });
    expect(response.statusCode).toBe(200);
  });

  it("takes the same map twice when the first answer got lost, and no older one", async () => {
    const staff = { headers: staffHeaders };
    const started = await app.inject({
      ...staff,
      method: "POST",
      url: "/manager/maps",
      payload: { name: "Saved twice", base: "empty", width: "30", height: "20" },
    });
    const url = String(started.headers.location);
    const page = await app.inject({ ...staff, method: "GET", url });
    expect(page.headers["cache-control"]).toBe("no-store");
    const { plan } = JSON.parse(/id="map-config">([^<]+)</u.exec(page.body)![1]!);
    const save = (description: string, version: number) =>
      app.inject({
        ...staff,
        method: "POST",
        url: `${url}/save`,
        payload: { plan: { ...plan, description }, version },
      });
    expect((await save("First", 1)).json()).toEqual({ version: 2 });
    expect((await save("First", 1)).json()).toEqual({ version: 2 });
    expect((await save("Another", 1)).statusCode).toBe(409);
    expect((await save("Second", 2)).json()).toEqual({ version: 3 });
    expect((await save("First", 1)).statusCode).toBe(409);
  });

  it("renders the Manage landing page with the seventeen governed surfaces", async () => {
    const res = await app.inject({ method: "GET", url: "/manager/", headers: staffHeaders });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toContain("<h1>Manage</h1>");
    expect(res.body).toContain('<body class="page-admin">');
    expect(res.body).toContain('href="/manager/" aria-current="page">Manage</a>');
    // The home tiles ARE the section navigation — the strip would list the same
    // destinations twice, so home suppresses it. Inner pages keep it.
    expect(res.body).not.toContain('aria-label="Manage sections"');
    expect(res.body.match(/class="card card-main"/gu)).toHaveLength(17);
    expect(res.body).toContain('href="/manager/tables"');
    expect(res.body).toContain('href="/manager/radio"');
    expect(res.body).toContain('href="/manager/town-rules"');
    expect(res.body).toContain('href="/manager/rooms"');
    expect(res.body).toContain('href="/manager/maps"');
    expect(res.body).toContain('href="/manager/map-pictures"');
    expect(res.body).toContain('<span class="name">Rooms</span>');
    expect(res.body).toContain('href="/manager/players"');
    expect(res.body).toContain('<span class="name">Players</span>');
    expect(res.body).toContain('href="/manager/assets/avatars"');
    expect(res.body).toContain('<span class="name">Avatars</span>');
    expect(res.body).toContain('href="/manager/assets/props"');
    expect(res.body).toContain('<span class="name">Props</span>');
    expect(res.body).toContain('href="/manager/reports"');
    expect(res.body).toContain('<span class="name">Reports</span>');
    expect(res.body).toContain("the bugs and ideas players send in");
    expect(res.body).toContain('href="/manager/conduct"');
    expect(res.body).toContain('<span class="name">Conduct</span>');
    expect(res.body).toContain('href="/manager/materials"');
    expect(res.body).toContain('<span class="name">Materials</span>');
    // Buildings are put up in the map maker. The page is still there for whoever has its address.
    expect(res.body).not.toContain('href="/manager/buildings"');
    expect(res.body).toContain('href="/manager/housing"');
    expect(res.body).toContain('<span class="name">Properties</span>');
    expect(res.body).toContain('href="/manager/releases"');
    expect(res.body).toContain('<span class="name">Releases</span>');
    expect(res.body).toContain('href="/manager/npc-runtimes"');
    expect(res.body).toContain('<span class="name">NPCs</span>');
    expect(res.body).toContain('class="cards home-grid"');
  });

  it("renders persisted NPC health and applies narrow desired-state and cadence updates", async () => {
    const heartbeat = new Date("2026-08-14T07:15:00.000Z");
    const [npcPlayer] = await db
      .insert(schema.players)
      .values({
        authentikSub: "manager-npc-status-sub",
        email: "manager-npc-status@example.test",
        displayName: "Runtime account",
        isNpc: true,
      })
      .returning();
    const [orphanNpcPlayer, humanPlayer] = await db
      .insert(schema.players)
      .values([
        {
          authentikSub: "manager-orphan-npc-status-sub",
          email: "manager-orphan-npc-status@example.test",
          displayName: "Orphan NPC account",
          isNpc: true,
        },
        {
          authentikSub: "manager-human-status-sub",
          email: "manager-human-status@example.test",
          displayName: "Human account",
          isNpc: false,
        },
      ])
      .returning();
    const [npcCharacter] = await db
      .insert(schema.characters)
      .values({ playerId: npcPlayer!.id, name: "Wick status character" })
      .returning();
    await db.insert(schema.npcRuntimes).values([
      {
        key: "manager-wick-status",
        displayName: "Wick <Gate>",
        playerId: npcPlayer!.id,
        characterId: npcCharacter!.id,
        roomPath: "/~/maps/town/gate.wam",
        scenarioKey: "wick-gate",
        requireAudience: false,
        speechGapSeconds: 8,
        startOffsetSeconds: 0,
        enabled: true,
      },
      {
        key: "zzzz-runtime",
        displayName: "Later runtime",
        playerId: npcPlayer!.id,
        characterId: npcCharacter!.id,
        roomPath: "/~/maps/town/gate.wam",
        scenarioKey: "wick-gate",
      },
      {
        // A posting of an off-duty NPC that ended over 15s ago: the roster
        // read owes it the off-duty restore before answering.
        key: "aaaa-restore-due",
        displayName: "Restore due",
        playerId: npcPlayer!.id,
        characterId: npcCharacter!.id,
        roomPath: "/~/maps/town/gate.wam",
        scenarioKey: "wick-gate",
        enabled: true,
        summonStartsAt: new Date(Date.now() - 60 * 60 * 1000),
        summonEndsAt: new Date(Date.now() - 60 * 1000),
        summonRestoresEnabled: true,
        stationX: 4,
        stationY: 5,
        stationFacing: "north",
        summonedByPlayerId: npcPlayer!.id,
      },
      {
        // Freshly expired (< 15s): still inside the walk-off grace poll, so
        // the restore must NOT land yet.
        key: "aaab-restore-graced",
        displayName: "Restore graced",
        playerId: npcPlayer!.id,
        characterId: npcCharacter!.id,
        roomPath: "/~/maps/town/gate.wam",
        scenarioKey: "wick-gate",
        enabled: true,
        summonStartsAt: new Date(Date.now() - 60 * 60 * 1000),
        summonEndsAt: new Date(Date.now() - 5 * 1000),
        summonRestoresEnabled: true,
        stationX: 4,
        stationY: 5,
        stationFacing: "north",
        summonedByPlayerId: npcPlayer!.id,
      },
    ]);

    const supervisorHeaders = {
      authorization: `Bearer ${TEST_REQUIRED_SECRETS.NPC_SUPERVISOR_TOKEN}`,
    };
    const roster = await app.inject({
      method: "GET",
      url: "/internal/npc-runtimes",
      headers: supervisorHeaders,
    });
    expect(roster.statusCode).toBe(200);
    expect(roster.headers["cache-control"]).toBe("private, no-store");
    const rosterBody = roster.json<{
      schemaVersion: string;
      npcPlayerUuids: string[];
      runtimes: Array<Record<string, unknown>>;
    }>();
    expect(rosterBody.schemaVersion).toBe("npc-runtime-roster@6");
    expect(rosterBody.npcPlayerUuids).toEqual(
      [npcPlayer!.gameUserUuid, orphanNpcPlayer!.gameUserUuid].sort(),
    );
    expect(rosterBody.npcPlayerUuids).not.toContain(humanPlayer!.gameUserUuid);
    expect(rosterBody.runtimes.map((runtime) => runtime.key)).toEqual([
      "aaaa-restore-due",
      "aaab-restore-graced",
      "manager-wick-status",
      "zzzz-runtime",
    ]);
    // The overdue restore applied on this very read; the pending flag is ON
    // the wire now (@6) so the supervisor can hold an expired-but-unapplied
    // summon off duty instead of relaunching it at home.
    const restored = rosterBody.runtimes.find((runtime) => runtime.key === "aaaa-restore-due");
    expect(restored).toMatchObject({ enabled: false, summonRestoresEnabled: false });
    const graced2 = rosterBody.runtimes.find((runtime) => runtime.key === "aaab-restore-graced");
    expect(graced2).toMatchObject({ summonRestoresEnabled: true });
    const graced = rosterBody.runtimes.find((runtime) => runtime.key === "aaab-restore-graced");
    expect(graced).toMatchObject({ enabled: true });
    const restoredRow = await db.query.npcRuntimes.findFirst({
      where: eq(schema.npcRuntimes.key, "aaaa-restore-due"),
    });
    expect(restoredRow).toMatchObject({ enabled: false, summonRestoresEnabled: false });
    const wickRow = rosterBody.runtimes.find((runtime) => runtime.key === "manager-wick-status");
    expect(wickRow).toMatchObject({
      key: "manager-wick-status",
      playerId: npcPlayer!.id,
      characterId: npcCharacter!.id,
      characterName: "Wick status character",
      playerIsNpc: true,
      scheduleWindow: null,
      requireAudience: false,
      speechGapSeconds: 8,
      startOffsetSeconds: 0,
      possessed: false,
      configurationUpdatedAt: expect.any(String),
    });
    expect(wickRow).not.toHaveProperty("playerUuid");
    expect(roster.body).not.toContain("username");

    const status = await app.inject({
      method: "PATCH",
      url: "/internal/npc-runtimes/manager-wick-status/status",
      headers: supervisorHeaders,
      payload: {
        schemaVersion: "npc-runtime-status@2",
        // Reserving: this asserts the runtime failed without a launch holding it,
        // which is what lets an unclaimed runtime's health land at all.
        launchId: "3f2a1c8e-5b4d-4e7a-9c1f-2d8e6b4a7c93",
        reserveLaunch: true,
        state: "failed",
        lastHeartbeatAt: heartbeat.toISOString(),
        lastError: 'credential rejected <script>alert("x")</script>',
        restartCount: 2,
      },
    });
    expect(status.statusCode).toBe(204);

    const page = await app.inject({
      method: "GET",
      url: "/manager/npc-runtimes",
      headers: staffHeaders,
    });
    expect(page.statusCode).toBe(200);
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(page.body).toContain("Wick &lt;Gate&gt;");
    expect(page.body).toContain(heartbeat.toISOString());
    expect(page.body).toContain(
      "credential rejected &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;",
    );
    expect(page.body).not.toContain("<script>alert");
    expect(page.body).toContain('href="/manager/npc-runtimes/manager-wick-status"');
    expectManagerChrome(page.body, "npc-runtimes");

    // Cadence and appearance moved off the board onto the NPC's own page.
    const detail = await app.inject({
      method: "GET",
      url: "/manager/npc-runtimes/manager-wick-status",
      headers: staffHeaders,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.headers["cache-control"]).toBe("no-store");
    expect(detail.body).toContain(`href="/characters/${npcCharacter!.id}/appearance"`);
    expect(detail.body).toContain("audience not required");
    expect(detail.body).toContain("8s gap override");
    expect(detail.body).toContain("no start offset");
    expectManagerChrome(detail.body, "npc-runtimes");

    const cadence = await app.inject({
      method: "POST",
      url: "/manager/npc-runtimes/manager-wick-status/cadence",
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: "requireAudience=false&requireAudience=true&speechGapSeconds=&startOffsetSeconds=5",
    });
    expect(cadence.statusCode).toBe(303);
    expect(cadence.headers.location).toBe(
      "/manager/npc-runtimes/manager-wick-status?cadenceSaved=1",
    );
    expect(cadence.headers["cache-control"]).toBe("no-store");

    const disabled = await app.inject({
      method: "POST",
      url: "/manager/npc-runtimes/manager-wick-status/disable",
      headers: staffHeaders,
    });
    expect(disabled.statusCode).toBe(303);
    expect(disabled.headers.location).toBe("/manager/npc-runtimes/manager-wick-status?disabled=1");
    expect(disabled.headers["cache-control"]).toBe("no-store");

    const stored = await db.query.npcRuntimes.findFirst({
      where: eq(schema.npcRuntimes.key, "manager-wick-status"),
    });
    expect(stored).toMatchObject({
      enabled: false,
      state: "failed",
      lastHeartbeatAt: heartbeat,
      lastError: 'credential rejected <script>alert("x")</script>',
      restartCount: 2,
      requireAudience: true,
      speechGapSeconds: null,
      startOffsetSeconds: 5,
    });
  });

  it("renders one-form NPC creation and refuses unavailable or invalid creation without writes", async () => {
    const [author] = await db.select({ id: schema.players.id }).from(schema.players).limit(1);
    await db.insert(schema.npcScenarios).values({
      key: "wick-gate",
      name: "Wick at the gate",
      roomPath: "/~/maps/millbrook.wam",
      document: { version: 1, name: "Wick", actor: "Wick", steps: [{ type: "hold" }] },
      enabled: true,
      authoredByPlayerId: author!.id,
    });
    const form = await app.inject({
      method: "GET",
      url: "/manager/npc-runtimes",
      headers: staffHeaders,
    });
    expect(form.statusCode).toBe(200);
    expect(form.headers["cache-control"]).toBe("no-store");
    expectManagerChrome(form.body, "npc-runtimes");
    const createForm = form.body.match(
      /<form method="post" action="\/manager\/npc-runtimes"[\s\S]*?<\/form>/u,
    )?.[0];
    const scenarioControl = createForm?.match(
      /<select name="scenarioKey"[^>]*>([\s\S]*?)<\/select>/u,
    )?.[1];
    const scheduleControl = createForm?.match(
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
    expect(createForm).toMatch(
      /<input name="displayName" value="" maxlength="80"\s+required disabled>/u,
    );
    // A select when the registry has active rooms, a free input when it does
    // not — this suite's registry contents vary by test order, so assert the
    // field exists either way.
    expect(createForm).toContain('name="roomPath"');
    expect(scenarioControl).toContain('<option value="wick-gate" selected>wick-gate</option>');
    expect(scenarioControl?.match(/<option /gu)).toHaveLength(1);
    expect(scheduleControl).toContain(
      '<option value="" selected>none — stands whenever on duty</option>',
    );
    expect(scheduleControl).toContain('<option value="absolute">absolute window</option>');
    expect(scheduleControl).toContain('<option value="daily">daily recurring window</option>');
    expect(scheduleControl).not.toContain("summon");
    expect(scheduleControl?.match(/<option /gu)).toHaveLength(3);
    expect(createForm).not.toContain('<input name="scenarioKey"');
    expect(createForm).not.toContain('name="key"');
    expect(createForm).not.toContain('name="playerId"');
    expect(createForm).not.toContain('name="characterId"');
    expect(createForm).not.toContain('name="enabled"');
    expect(createForm?.match(/<(?:input|select|button)\b[^>]*\sdisabled(?=[\s>])/gu)).toHaveLength(
      13,
    );
    expect(form.body).toContain(
      "NPC identity provisioning is unavailable because Authentik administration is not configured.",
    );

    const rowCounts = async () => ({
      players: (await db.select({ id: schema.players.id }).from(schema.players)).length,
      characters: (await db.select({ id: schema.characters.id }).from(schema.characters)).length,
      runtimes: (await db.select({ key: schema.npcRuntimes.key }).from(schema.npcRuntimes)).length,
    });
    const before = await rowCounts();
    const createPayload = {
      displayName: "Market Crier runtime",
      roomPath: "/~/maps/millbrook.wam",
      scenarioKey: "wick-gate",
      requireAudience: "true",
      speechGapSeconds: "",
      startOffsetSeconds: "",
    };
    const create = await app.inject({
      method: "POST",
      url: "/manager/npc-runtimes",
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams(createPayload).toString(),
    });
    expect(create.statusCode).toBe(503);
    expect(create.headers["cache-control"]).toBe("no-store");
    expect(create.body).toContain("NPC identity provisioning is unavailable. Nothing was saved.");
    expect(create.body).toContain(
      "NPC identity provisioning is unavailable because Authentik administration is not configured.",
    );
    expect(await rowCounts()).toEqual(before);

    const invalidScenario = await app.inject({
      method: "POST",
      url: "/manager/npc-runtimes",
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        ...createPayload,
        scenarioKey: "../../arbitrary-file",
      }).toString(),
    });
    expect(invalidScenario.statusCode).toBe(400);
    expect(invalidScenario.headers["cache-control"]).toBe("no-store");
    expect(invalidScenario.body).toContain("Choose a scenario from the offered list.");
    expect(await rowCounts()).toEqual(before);
  });

  it("renders a styled 404 inside the staff chrome for unknown manager pages", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/manager/no-such-page",
      headers: staffHeaders,
    });
    expect(res.statusCode).toBe(404);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toContain("<h1>Not found</h1>");
    expect(res.body).toContain("No such management page.");
    expectManagerChrome(res.body);
  });

  it("keeps the GET-only housing page private and explicit when its authority is unavailable", async () => {
    const unavailable = await app.inject({
      method: "GET",
      url: "/manager/housing",
      headers: staffHeaders,
    });

    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.headers["cache-control"]).toBe("private, no-store");
    expect(unavailable.body).toContain('data-state="housing_unavailable"');
    expect(unavailable.body).toContain("This page can't be shown just now.");
    expectManagerChrome(unavailable.body, "housing");

    const post = await app.inject({
      method: "POST",
      url: "/manager/housing",
      headers: staffHeaders,
    });
    expect(post.statusCode).toBe(404);
  });

  it("reuses the audited player revoke route for a classified commercial property", async () => {
    const roomPath = "maps/interiors/manager-housing-audit.wam";
    const areaId = "30000000-0000-4000-8000-000000000003";
    const ownerId = "manager-housing-owner-wa-uuid";
    const claimedAt = new Date("2026-08-15T14:00:00.000Z");
    const reason = "Resolve the manager housing audit acceptance case.";
    const [owner] = await db
      .insert(schema.players)
      .values({
        authentikSub: "manager-housing-owner-sub",
        gameUserUuid: ownerId,
        email: "manager-housing-owner@example.test",
        displayName: "Manager Housing Owner",
      })
      .returning();
    const [claim] = await db
      .insert(schema.plotClaims)
      .values({
        roomPath,
        areaId,
        areaName: "Audit shop",
        playerId: owner!.id,
        plotType: "shop",
        claimedAt,
      })
      .returning();
    const classification = renderPlotClassificationManifest({
      schemaVersion: "plot-classification-manifest@1",
      rooms: [{ path: roomPath, plotType: "shop" }],
    });
    let servedOwnerId: string | null = ownerId;
    const servedWam = () => ({
      version: "1.0.0",
      mapUrl: "./manager-housing-audit.tmj",
      entities: {},
      entityCollections: [],
      vendor: { manytowns: { plotType: "shop" } },
      areas: [
        {
          id: areaId,
          name: "Audit shop",
          x: 0,
          y: 0,
          width: 64,
          height: 64,
          properties: [
            {
              type: "personalAreaPropertyData",
              accessClaimMode: "dynamic",
              allowedTags: [],
              ownerId: servedOwnerId,
            },
          ],
        },
      ],
    });
    mapStorageFetch.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "GET" && url.pathname === "/maps/metadata/plot-classification.json") {
        const response = new Response(new Uint8Array(classification), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
        Object.defineProperty(response, "url", { value: url.href });
        return response;
      }
      if (url.pathname === `/${roomPath}` && method === "GET") {
        return jsonResponse(url.href, servedWam());
      }
      if (url.pathname === `/${roomPath}` && method === "PATCH") {
        expect(new Headers(init?.headers).get("authorization")).toBe(
          `Bearer ${config.mapStorageAuthenticationToken}`,
        );
        const patch = JSON.parse(String(init?.body)) as Array<{
          op: string;
          path: string;
          value: unknown;
        }>;
        expect(patch).toHaveLength(3);
        expect(patch[0]).toEqual({
          op: "test",
          path: "/vendor/manytowns/plotType",
          value: "shop",
        });
        expect(patch[1]).toEqual({ op: "test", path: "/areas", value: servedWam().areas });
        expect(patch[2]).toMatchObject({ op: "replace", path: "/areas" });
        expect(patch[2]!.value).toEqual([
          expect.objectContaining({
            id: areaId,
            properties: [expect.objectContaining({ ownerId: null })],
          }),
        ]);
        servedOwnerId = null;
        const response = new Response(null, { status: 204 });
        Object.defineProperty(response, "url", { value: url.href });
        return response;
      }
      throw new Error(`unexpected map-storage request: ${method} ${url.href}`);
    });

    const directory = await app.inject({
      method: "GET",
      url: "/manager/housing",
      headers: staffHeaders,
    });
    const action = `/manager/players/db-${owner!.id}/plot-claims/${claim!.id}/revoke`;
    expect(directory.statusCode).toBe(200);
    expect(directory.headers["cache-control"]).toBe("private, no-store");
    expect(directory.body).toContain("<h1>Properties</h1>");
    expect(directory.body).toContain("Audit shop");
    expect(directory.body).toContain("<td>shop</td>");
    expect(directory.body).toContain(`action="${action}"`);

    const revoked = await app.inject({
      method: "POST",
      url: action,
      headers: {
        ...staffHeaders,
        "content-type": "application/x-www-form-urlencoded",
      },
      payload: new URLSearchParams({ reason, confirm: "REVOKE" }).toString(),
    });
    expect(revoked.statusCode, revoked.body).toBe(303);
    expect(servedOwnerId).toBeNull();

    const storedClaim = await db.query.plotClaims.findFirst({
      where: eq(schema.plotClaims.id, claim!.id),
    });
    expect(storedClaim?.releasedAt).toBeInstanceOf(Date);

    const [staff] = await db
      .select({ id: schema.players.id })
      .from(schema.players)
      .where(eq(schema.players.authentikSub, staffHeaders["x-authentik-uid"]));
    const audits = await db
      .select()
      .from(schema.playerAdminAudit)
      .where(
        and(
          eq(schema.playerAdminAudit.targetPlayerId, owner!.id),
          eq(schema.playerAdminAudit.action, "plot.release.staff"),
        ),
      )
      .orderBy(asc(schema.playerAdminAudit.id));
    expect(audits.map((audit) => audit.outcome)).toEqual(["requested", "succeeded"]);
    expect(new Set(audits.map((audit) => audit.correlationId)).size).toBe(1);
    expect(audits.every((audit) => audit.actorPlayerId === staff!.id)).toBe(true);
    expect(audits.every((audit) => audit.reason === reason)).toBe(true);
    expect(audits[0]?.before).toMatchObject({
      claimId: claim!.id,
      roomPath,
      areaId,
      areaName: "Audit shop",
      plotType: "shop",
      claimedAt: claimedAt.toISOString(),
      ownerId,
    });
    expect(audits[0]?.after).toEqual({ ownerId: null, furniturePolicy: "preserve" });
    expect(audits[1]?.after).toMatchObject({
      furniturePolicy: "preserve",
      releasedAt: storedClaim!.releasedAt!.toISOString(),
    });
  });

  it("rejects forged staff headers that bypass Traefik and does not provision them", async () => {
    const forgedSub = "forged-direct-staff-sub";
    const res = await app.inject({
      method: "GET",
      url: "/manager/rooms",
      headers: {
        "x-authentik-uid": forgedSub,
        "x-authentik-email": STAFF_EMAIL,
        "x-authentik-username": "forged-staff",
      },
    });

    expect(res.statusCode).toBe(401);
    expect(
      await db.query.players.findFirst({
        where: eq(schema.players.authentikSub, forgedSub),
      }),
    ).toBeUndefined();
  });

  it("403s a signed-in non-staff player across manager read and create surfaces", async () => {
    const responses = [
      await app.inject({ method: "GET", url: "/manager/", headers: playerHeaders }),
      await app.inject({ method: "GET", url: "/manager/housing", headers: playerHeaders }),
      await app.inject({ method: "GET", url: "/manager/npc-runtimes", headers: playerHeaders }),
      await app.inject({
        method: "POST",
        url: "/manager/npc-runtimes",
        headers: {
          ...playerHeaders,
          "content-type": "application/x-www-form-urlencoded",
        },
        payload: new URLSearchParams({
          displayName: "Blocked NPC",
          roomPath: "/~/maps/millbrook.wam",
          scenarioKey: "wick-gate",
        }).toString(),
      }),
    ];
    for (const res of responses) {
      expect(res.statusCode).toBe(403);
      expect(res.body).toContain("Staff only");
      expect(res.body).toContain("Management tools are limited to staff and GMs.");
      expect(res.body).not.toContain('href="/manager/"');
      expect(res.body).not.toContain('aria-label="Manage sections"');
    }
  });

  it("allows a GM-only player into staff tools", async () => {
    const gmHeaders = {
      ...TEST_PROXY_ASSERTION_HEADERS,
      "x-authentik-uid": "gm-only-sub",
      "x-authentik-email": "gm-only@manager.test",
      "x-authentik-username": "gm-only",
    };
    await db.insert(schema.players).values({
      authentikSub: "gm-only-sub",
      email: "gm-only@manager.test",
      displayName: "GM Only",
      isGm: true,
    });

    const res = await app.inject({ method: "GET", url: "/manager/", headers: gmHeaders });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("<h1>Manage</h1>");
    // Home suppresses the section strip (its tiles are the nav) — assert the
    // full chrome on an inner page instead, which also exercises the gate there.
    const rooms = await app.inject({ method: "GET", url: "/manager/rooms", headers: gmHeaders });
    expect(rooms.statusCode).toBe(200);
    expectManagerChrome(rooms.body, "rooms");
  });

  it("renders the seeded inventory for staff, fail-soft on map-storage", async () => {
    const res = await app.inject({ method: "GET", url: "/manager/rooms", headers: staffHeaders });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("<h1>Rooms</h1>");
    expect(res.body).toContain("Room overview");
    expectManagerChrome(res.body, "rooms");
    expect(res.body).toContain("maps/demo/mainstreet.wam"); // a seeded room
    expect(res.body).toContain("map-storage unreachable"); // fetch fail-soft
  });

  it("renders all 600 seeded avatar assets and a no-store staff detail page", async () => {
    const rows = await db
      .select({ id: schema.assetRegistry.id, manifestKey: schema.assetRegistry.manifestKey })
      .from(schema.assetRegistry)
      .where(eq(schema.assetRegistry.assetType, "avatar_layer"));
    expect(rows).toHaveLength(600);

    const list = await app.inject({
      method: "GET",
      url: "/manager/assets/avatars",
      headers: staffHeaders,
    });
    expect(list.statusCode).toBe(200);
    expect(list.headers["cache-control"]).toBe("no-store");
    expect(list.headers["content-type"]).toContain("text/html");
    expect(list.body).toContain("Avatar catalog");
    expectManagerChrome(list.body, "avatars");
    expect(list.body).toContain("<b>600</b> matching avatar layers");
    expect(list.body).toContain("arms_armour");

    const armour = rows.find((row) => row.manifestKey === "arms_armour");
    expect(armour).toBeDefined();
    const detail = await app.inject({
      method: "GET",
      url: `/manager/assets/avatars/${armour!.id}`,
      headers: staffHeaders,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.headers["cache-control"]).toBe("no-store");
    expect(detail.headers["content-type"]).toContain("text/html");
    expect(detail.body).toContain("Armour");
    expect(detail.body).toContain("arms_armour");
    expect(detail.body).toContain("Immutable catalog spine");
    expect(detail.body).toContain("Audit history");
    expectManagerChrome(detail.body, "avatars");
  });

  it("updates avatar metadata transactionally, audits it, and rejects a stale version", async () => {
    const [before] = await db
      .select()
      .from(schema.assetRegistry)
      .where(eq(schema.assetRegistry.manifestKey, "arms_armour"));
    expect(before).toBeDefined();
    const auditsBefore = await db
      .select()
      .from(schema.assetRegistryAudit)
      .where(eq(schema.assetRegistryAudit.assetId, before!.id));
    const expectedVersion = before!.updatedAt.toISOString();
    const payload = new URLSearchParams({
      expectedVersion,
      displayName: "Armour (manager test)",
      presentationCategory: before!.presentationCategory,
      tags: [...before!.tags, "manager-test"].join(","),
      tier: before!.tier,
    }).toString();

    const save = await app.inject({
      method: "POST",
      url: `/manager/assets/avatars/${before!.id}/metadata`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload,
    });
    expect(save.statusCode).toBe(302);
    expect(save.headers["cache-control"]).toBe("no-store");
    expect(save.headers.location).toBe(`/manager/assets/avatars/${before!.id}?saved=1`);

    const [after] = await db
      .select()
      .from(schema.assetRegistry)
      .where(eq(schema.assetRegistry.id, before!.id));
    expect(after).toMatchObject({
      displayName: "Armour (manager test)",
      presentationCategory: before!.presentationCategory,
      tier: before!.tier,
    });
    expect(after!.tags).toContain("manager-test");
    expect(after!.updatedAt.getTime()).toBeGreaterThan(before!.updatedAt.getTime());

    const auditsAfter = await db
      .select()
      .from(schema.assetRegistryAudit)
      .where(eq(schema.assetRegistryAudit.assetId, before!.id));
    expect(auditsAfter).toHaveLength(auditsBefore.length + 1);
    const written = auditsAfter.find(
      (entry) => !auditsBefore.some((prior) => prior.id === entry.id),
    );
    const actor = await db.query.players.findFirst({
      where: eq(schema.players.authentikSub, staffHeaders["x-authentik-uid"]),
    });
    expect(written).toMatchObject({
      action: "metadata_update",
      actorKind: "staff",
      actorPlayerId: actor!.id,
    });
    expect(written!.fromState).toMatchObject({ displayName: before!.displayName });
    expect(written!.toState).toMatchObject({ displayName: "Armour (manager test)" });

    const stale = await app.inject({
      method: "POST",
      url: `/manager/assets/avatars/${before!.id}/metadata`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        expectedVersion,
        displayName: "Stale overwrite",
        presentationCategory: before!.presentationCategory,
        tags: "stale",
        tier: before!.tier,
      }).toString(),
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.headers["cache-control"]).toBe("no-store");
    expect(stale.body).toContain("Asset changed");
    const auditsAfterStale = await db
      .select()
      .from(schema.assetRegistryAudit)
      .where(eq(schema.assetRegistryAudit.assetId, before!.id));
    expect(auditsAfterStale).toHaveLength(auditsAfter.length);
    const [afterStale] = await db
      .select()
      .from(schema.assetRegistry)
      .where(eq(schema.assetRegistry.id, before!.id));
    expect(afterStale!.displayName).toBe("Armour (manager test)");
  });

  it("keeps manager checkbox controls out of full-width field styling", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/manager/rooms/new",
      headers: staffHeaders,
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('input type="checkbox"');
    expect(res.body).toContain('.field input:not([type="checkbox"])');
    expect(res.body).toContain('.field input[type="checkbox"]');
  });

  it("rooms.json returns rows + a null mapStorage version when unreachable", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/manager/rooms.json",
      headers: staffHeaders,
    });
    expect(res.statusCode).toBe(200);
    const json = res.json() as { version: string | null; rows: Array<{ path: string }> };
    expect(json.version).toBeNull();
    expect(json.rows.some((r) => r.path === "maps/interiors/shelter.wam")).toBe(true);
  });

  it("rooms.json reconciles a deterministic servable-map response", async () => {
    mapStorageFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          version: "abcdef0123456789",
          maps: {
            "maps/demo/mainstreet.wam": {
              metadata: { name: "Main Street" },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const res = await app.inject({
      method: "GET",
      url: "/manager/rooms.json",
      headers: staffHeaders,
    });
    expect(res.statusCode).toBe(200);
    const json = res.json() as {
      version: string | null;
      rows: Array<{ path: string; status: string; served: boolean }>;
    };
    expect(json.version).toBe("abcdef0123456789");
    expect(json.rows.find((row) => row.path === "maps/demo/mainstreet.wam")).toMatchObject({
      status: "ok",
      served: true,
    });
    expect(mapStorageFetch).toHaveBeenCalledWith("http://map-storage.test:3000/maps", {
      headers: { authorization: `Bearer ${config.mapStorageAuthenticationToken}` },
      signal: expect.any(AbortSignal),
    });
  });

  it("creates a staff room without a recompile, and it shows in the inventory", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/manager/rooms",
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        worldId: (await db.select({ id: schema.worlds.id }).from(schema.worlds).limit(1))[0]!.id,
        path: "maps/staff/new-room.wam",
        name: "Staff New Room",
        visibility: "staff",
        isListed: "true",
        editorVisible: "true",
        sortOrder: "42",
        overlayPolicy: "merge",
      }).toString(),
    });
    expect(create.statusCode).toBe(302);
    const row = await db
      .select()
      .from(schema.rooms)
      .where(eq(schema.rooms.path, "maps/staff/new-room.wam"));
    expect(row[0]?.source).toBe("staff");
    expect(row[0]?.overlayPolicy).toBe("merge"); // policy persisted
    // Post-action anchor: the redirect targets the new row's :target highlight.
    expect(create.headers.location).toBe(`/manager/rooms?created=1#room-${row[0]!.id}`);
    const list = await app.inject({ method: "GET", url: "/manager/rooms", headers: staffHeaders });
    expect(list.body).toContain("maps/staff/new-room.wam");
    expect(list.body).toContain(`<tr id="room-${row[0]!.id}">`);
  });

  it("blocks new overlay policy and changed overlay policy while a release freeze is active", async () => {
    mapStorageFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/internal/mutations/begin")) {
        return jsonResponse(url, { error: "freeze_active" }, 409);
      }
      throw new Error("map-storage unavailable");
    });

    const worldId = (await db.select({ id: schema.worlds.id }).from(schema.worlds).limit(1))[0]!.id;
    const create = await app.inject({
      method: "POST",
      url: "/manager/rooms",
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        worldId,
        path: "maps/staff/frozen-create.wam",
        name: "Frozen Create",
        visibility: "staff",
        sortOrder: "0",
        overlayPolicy: "merge",
      }).toString(),
    });
    expect(create.statusCode).toBe(423);
    expect(create.body).toContain("overlay policy changes are temporarily frozen");
    expect(
      await db
        .select()
        .from(schema.rooms)
        .where(eq(schema.rooms.path, "maps/staff/frozen-create.wam")),
    ).toHaveLength(0);

    const [room] = await db
      .select()
      .from(schema.rooms)
      .where(eq(schema.rooms.path, "maps/staff/new-room.wam"));
    const update = await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        name: "Should Not Save",
        visibility: "staff",
        sortOrder: "42",
        overlayPolicy: "regenerate",
        expectedUpdatedAt: room!.updatedAt.toISOString(),
      }).toString(),
    });
    expect(update.statusCode).toBe(423);
    const [unchanged] = await db.select().from(schema.rooms).where(eq(schema.rooms.id, room!.id));
    expect(unchanged!.name).toBe(room!.name);
    expect(unchanged!.overlayPolicy).toBe(room!.overlayPolicy);
  });

  it("resolves browser checkbox pairs and duplicated scalars through the repeated-key parser", async () => {
    installRegistryClassification();
    // The real browser wire format: every boolean is a hidden "false" + a
    // checkbox "true" pair, so a checked box arrives as two values of one key.
    // The parser now surfaces repeats as arrays (for bulk ids); scalar readers
    // must take the last value — checked => true, unchecked => false — and a
    // duplicated scalar key must not 500 or blank the field.
    const worldId = (await db.select({ id: schema.worlds.id }).from(schema.worlds).limit(1))[0]!.id;
    const create = await app.inject({
      method: "POST",
      url: "/manager/rooms",
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload:
        `worldId=${encodeURIComponent(worldId)}` +
        "&path=maps%2Fstaff%2Fcheckbox-pairs.wam" +
        "&name=First&name=Checkbox%20Pairs" +
        "&visibility=public" +
        "&isEntry=false&isEntry=true" +
        "&isListed=false" +
        "&editorVisible=false&editorVisible=true" +
        "&sortOrder=7&overlayPolicy=frozen",
    });
    expect(create.statusCode).toBe(302);
    const [row] = await db
      .select()
      .from(schema.rooms)
      .where(eq(schema.rooms.path, "maps/staff/checkbox-pairs.wam"));
    expect(row).toBeDefined();
    expect(row!.name).toBe("Checkbox Pairs");
    expect(row!.isEntry).toBe(true);
    expect(row!.isListed).toBe(false);
    expect(row!.editorVisible).toBe(true);
    expect(row!.overlayPolicy).toBe("frozen");
  });

  it("edits a room's overlay policy and the edit form reflects it", async () => {
    installRegistryClassification();
    const [room] = await db
      .select()
      .from(schema.rooms)
      .where(eq(schema.rooms.path, "maps/staff/new-room.wam"));
    const save = await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        name: "Staff New Room",
        visibility: "staff",
        sortOrder: "42",
        overlayPolicy: "frozen",
        expectedUpdatedAt: room!.updatedAt.toISOString(),
      }).toString(),
    });
    expect(save.statusCode).toBe(302);
    expect(save.headers.location).toBe(`/manager/rooms?saved=1#room-${room!.id}`);
    const [after] = await db.select().from(schema.rooms).where(eq(schema.rooms.id, room!.id));
    expect(after!.overlayPolicy).toBe("frozen");
    const form = await app.inject({
      method: "GET",
      url: `/manager/rooms/${room!.id}/edit`,
      headers: staffHeaders,
    });
    expect(form.body).toContain('value="frozen" selected');
    expect(form.body).toContain(
      `<input type="hidden" name="expectedUpdatedAt" value="${after!.updatedAt.toISOString()}">`,
    );
  });

  it("keeps compiler-designated home rooms active with merge overlays", async () => {
    const [world] = await db
      .select({ id: schema.worlds.id })
      .from(schema.worlds)
      .where(eq(schema.worlds.slug, "test-dev"));
    const [homeRoom, ordinaryRoom] = await db
      .insert(schema.rooms)
      .values([
        {
          worldId: world!.id,
          path: "maps/staff/registry-home.wam",
          name: "Registry Home",
          source: "staff",
          overlayPolicy: "merge",
        },
        {
          worldId: world!.id,
          path: "maps/staff/registry-ordinary.wam",
          name: "Registry Ordinary",
          source: "staff",
          overlayPolicy: "merge",
        },
      ])
      .returning();
    const [retiredHomeRoom] = await db
      .insert(schema.rooms)
      .values({
        worldId: world!.id,
        path: "maps/staff/registry-retired-home.wam",
        name: "Registry Retired Home",
        source: "staff",
        overlayPolicy: "frozen",
        retiredAt: new Date(),
        retiredReason: "Test fixture",
      })
      .returning();
    const unregisteredHomePath = "maps/staff/registry-unregistered-home.wam";
    installRegistryClassification([homeRoom!.path, retiredHomeRoom!.path, unregisteredHomePath]);

    const blockedCreate = await app.inject({
      method: "POST",
      url: "/manager/rooms",
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        worldId: world!.id,
        path: unregisteredHomePath,
        name: "Unregistered Home",
        visibility: "staff",
        sortOrder: "0",
        overlayPolicy: "regenerate",
      }).toString(),
    });
    expect(blockedCreate.statusCode).toBe(409);
    expect(blockedCreate.body).toContain("must be registered with merge overlays");
    expect(
      await db.select().from(schema.rooms).where(eq(schema.rooms.path, unregisteredHomePath)),
    ).toHaveLength(0);

    const policyChange = await app.inject({
      method: "POST",
      url: `/manager/rooms/${homeRoom!.id}`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        name: homeRoom!.name,
        visibility: homeRoom!.visibility,
        sortOrder: String(homeRoom!.sortOrder),
        overlayPolicy: "frozen",
        expectedUpdatedAt: homeRoom!.updatedAt.toISOString(),
      }).toString(),
    });
    expect(policyChange.statusCode).toBe(409);
    expect(policyChange.body).toContain("must keep merge overlays");

    const singleRetire = await app.inject({
      method: "POST",
      url: `/manager/rooms/${homeRoom!.id}/retire`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ reason: "Try retiring home" }).toString(),
    });
    expect(singleRetire.statusCode).toBe(409);
    expect(singleRetire.body).toContain("cannot be retired live");

    const blockedRestore = await app.inject({
      method: "POST",
      url: `/manager/rooms/${retiredHomeRoom!.id}/restore`,
      headers: staffHeaders,
    });
    expect(blockedRestore.statusCode).toBe(409);
    expect(blockedRestore.body).toContain("cannot be restored with a non-merge overlay");

    const bulkRetire = await app.inject({
      method: "POST",
      url: "/manager/rooms/bulk",
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams([
        ["ids", homeRoom!.id],
        ["ids", ordinaryRoom!.id],
        ["action", "retire"],
        ["reason", "Try bulk retiring home"],
      ]).toString(),
    });
    expect(bulkRetire.statusCode).toBe(409);
    expect(bulkRetire.body).toContain("cannot be retired live");

    const rows = await db
      .select({
        id: schema.rooms.id,
        overlayPolicy: schema.rooms.overlayPolicy,
        retiredAt: schema.rooms.retiredAt,
      })
      .from(schema.rooms)
      .where(inArray(schema.rooms.id, [homeRoom!.id, ordinaryRoom!.id]));
    expect(rows).toHaveLength(2);
    expect(rows.every((room) => room.retiredAt === null)).toBe(true);
    expect(rows.find((room) => room.id === homeRoom!.id)?.overlayPolicy).toBe("merge");
    const [stillRetired] = await db
      .select({ retiredAt: schema.rooms.retiredAt, overlayPolicy: schema.rooms.overlayPolicy })
      .from(schema.rooms)
      .where(eq(schema.rooms.id, retiredHomeRoom!.id));
    expect(stillRetired!.retiredAt).toBeInstanceOf(Date);
    expect(stillRetired!.overlayPolicy).toBe("frozen");
    const auditRows = await db
      .select({ roomId: schema.roomRegistryAudit.roomId })
      .from(schema.roomRegistryAudit)
      .where(
        inArray(schema.roomRegistryAudit.roomId, [
          homeRoom!.id,
          ordinaryRoom!.id,
          retiredHomeRoom!.id,
        ]),
      );
    expect(auditRows).toHaveLength(0);
  });

  it("guards room edits with expectedUpdatedAt optimistic concurrency", async () => {
    installRegistryClassification();
    const [world] = await db
      .select({ id: schema.worlds.id })
      .from(schema.worlds)
      .where(eq(schema.worlds.slug, "test-dev"));
    // Inserted without an explicit updatedAt, so the row carries the DB's
    // microsecond default — the precision case seeded/compiler rooms live in.
    const [room] = await db
      .insert(schema.rooms)
      .values({
        worldId: world!.id,
        path: "maps/staff/concurrency.wam",
        name: "Concurrency Room",
        source: "staff",
      })
      .returning();
    const expected = room!.updatedAt.toISOString();
    const editPayload = (overrides: Record<string, string>) =>
      new URLSearchParams({
        name: "Concurrency Room v2",
        visibility: "public",
        sortOrder: "0",
        overlayPolicy: "regenerate",
        expectedUpdatedAt: expected,
        ...overrides,
      }).toString();

    const save = await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: editPayload({}),
    });
    expect(save.statusCode).toBe(302);
    expect(save.headers.location).toBe(`/manager/rooms?saved=1#room-${room!.id}`);

    // The same token cannot land twice: the second write 409s against FRESH state
    // and the stale submission is not silently written.
    const stale = await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: editPayload({ name: "Stale overwrite" }),
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.body).toContain("Another edit landed after this form loaded.");
    expect(stale.body).toContain('value="Concurrency Room v2"');
    expectManagerChrome(stale.body, "rooms");
    const [after] = await db.select().from(schema.rooms).where(eq(schema.rooms.id, room!.id));
    expect(after!.name).toBe("Concurrency Room v2");

    // A form that predates the token (or lost it) is treated as stale, not merged.
    const missing = await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        name: "Tokenless overwrite",
        visibility: "public",
        sortOrder: "0",
        overlayPolicy: "regenerate",
      }).toString(),
    });
    expect(missing.statusCode).toBe(409);

    // Empty name 400s and re-renders the edit form with the submitted values.
    const blankName = await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: editPayload({
        name: "  ",
        description: "Preserved text",
        expectedUpdatedAt: after!.updatedAt.toISOString(),
      }),
    });
    expect(blankName.statusCode).toBe(400);
    expect(blankName.body).toContain('<p class="err-note" role="alert">Name is required.</p>');
    expect(blankName.body).toContain('<textarea name="description">Preserved text</textarea>');
  });

  it("requires a retirement reason and can restore the room", async () => {
    installRegistryClassification();
    const [room] = await db
      .select()
      .from(schema.rooms)
      .where(eq(schema.rooms.path, "maps/staff/new-room.wam"));

    // Unified retire (B6): the inventory row links to the edit page's lifecycle
    // panel instead of embedding a per-row disclosure form.
    const inventoryBefore = await app.inject({
      method: "GET",
      url: "/manager/rooms",
      headers: staffHeaders,
    });
    expect(inventoryBefore.body).toContain(`/manager/rooms/${room!.id}/edit#lifecycle`);
    expect(inventoryBefore.body).not.toContain("<details>");
    const editPage = await app.inject({
      method: "GET",
      url: `/manager/rooms/${room!.id}/edit`,
      headers: staffHeaders,
    });
    expect(editPage.body).toContain('<div class="panel rail-danger" id="lifecycle"');
    expect(editPage.body).toContain(`action="/manager/rooms/${room!.id}/retire"`);
    expect(editPage.body).toContain(
      '<button class="mini-btn mini-btn-danger" type="submit">Retire room</button>',
    );

    const missingReason = await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}/retire`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ reason: "   " }).toString(),
    });
    expect(missingReason.statusCode).toBe(400);
    expect(missingReason.body).toContain("A retirement reason is required");
    // The 400 re-renders the EDIT page (lifecycle panel), not the inventory.
    expect(missingReason.body).toContain('<div class="panel rail-danger" id="lifecycle"');
    expect(missingReason.body).toContain(
      '<textarea name="reason" maxlength="1000" required>   </textarea>',
    );
    expectManagerChrome(missingReason.body, "rooms");
    const [notRetired] = await db.select().from(schema.rooms).where(eq(schema.rooms.id, room!.id));
    expect(notRetired!.retiredAt).toBeNull();

    const retire = await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}/retire`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ reason: "Duplicate staff room" }).toString(),
    });
    expect(retire.statusCode).toBe(302);
    expect(retire.headers.location).toBe(`/manager/rooms?retired=1#room-${room!.id}`);
    const [retired] = await db.select().from(schema.rooms).where(eq(schema.rooms.id, room!.id));
    expect(retired!.retiredAt).toBeInstanceOf(Date);
    // The required reason must be persisted, not discarded.
    expect(retired!.retiredReason).toBe("Duplicate staff room");

    // The retired room's lifecycle panel shows the stored reason + restore.
    const retiredEdit = await app.inject({
      method: "GET",
      url: `/manager/rooms/${room!.id}/edit`,
      headers: staffHeaders,
    });
    expect(retiredEdit.body).toContain("<h2>Retired</h2>");
    expect(retiredEdit.body).toContain('<p class="dim">Duplicate staff room</p>');
    expect(retiredEdit.body).toContain(`action="/manager/rooms/${room!.id}/restore"`);

    // Re-retiring an already-retired room is a no-op and must not report success.
    const reRetire = await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}/retire`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ reason: "again" }).toString(),
    });
    expect(reRetire.statusCode).toBe(409);
    expect(reRetire.body).toContain("That room is already retired or no longer exists.");
    expect(reRetire.body).toContain('<div class="panel rail-danger" id="lifecycle"');

    const inventory = await app.inject({
      method: "GET",
      url: "/manager/rooms?retired=1",
      headers: staffHeaders,
    });
    expect(inventory.body).toContain("Room retired.");
    expect(inventory.body).toContain(`/manager/rooms/${room!.id}/restore`);
    expect(inventory.body).toContain(`<tr id="room-${room!.id}" class="dim rail-neutral">`);

    const restore = await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}/restore`,
      headers: staffHeaders,
    });
    expect(restore.statusCode).toBe(302);
    expect(restore.headers.location).toBe(`/manager/rooms?restored=1#room-${room!.id}`);
    const [restored] = await db.select().from(schema.rooms).where(eq(schema.rooms.id, room!.id));
    expect(restored!.retiredAt).toBeNull();
    expect(restored!.retiredReason).toBeNull();

    const repeatedRestore = await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}/restore`,
      headers: staffHeaders,
    });
    expect(repeatedRestore.statusCode).toBe(409);
    expect(repeatedRestore.body).toContain("already active or no longer exists");
    expectManagerChrome(repeatedRestore.body, "rooms");
  });

  it("filters the rooms inventory server-side with a toolbar and clickable statline counts", async () => {
    const list = await app.inject({
      method: "GET",
      url: "/manager/rooms?q=mainstreet&status=ok&world=test-dev",
      headers: staffHeaders,
    });
    expect(list.statusCode).toBe(200);
    expect(list.body).toContain('<form method="get" action="/manager/rooms" class="toolbar">');
    // Active filter values survive in the controls.
    expect(list.body).toContain(
      '<input name="q" value="mainstreet" placeholder="room name or path">',
    );
    expect(list.body).toContain('<option value="ok" selected>served</option>');
    expect(list.body).toContain('<option value="test-dev" selected>test-dev</option>');
    expect(list.body).toContain(
      '<button class="mini-btn mini-btn-primary" type="submit">Apply</button>',
    );
    expect(list.body).toContain('<a class="mini-link" href="/manager/rooms">clear</a>');
    // Only the matching row renders (q matches the path substring).
    expect(list.body).toContain("maps/demo/mainstreet.wam");
    expect(list.body).not.toContain("maps/interiors/shelter.wam");
    expect(list.body).toContain('<tr id="room-');
    // Statline counts are links that pivot the status filter, keeping q + world.
    expect(list.body).toContain(
      'href="/manager/rooms?q=mainstreet&amp;status=retired&amp;world=test-dev"',
    );

    const none = await app.inject({
      method: "GET",
      url: "/manager/rooms?q=zzz-no-such-room",
      headers: staffHeaders,
    });
    expect(none.statusCode).toBe(200);
    expect(none.body).toContain('<p class="dim">No rooms match.</p>');
  });

  it("re-renders the new-room form with submitted values when required fields are missing", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/manager/rooms",
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        worldId: "",
        path: "maps/staff/incomplete.wam",
        name: "",
        description: "Keep me",
        visibility: "staff",
        isEntry: "true",
        isListed: "false",
        editorVisible: "false",
        sortOrder: "77",
        overlayPolicy: "frozen",
      }).toString(),
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain(
      '<p class="err-note" role="alert">World, path and name are required.</p>',
    );
    expect(res.body).toContain('value="maps/staff/incomplete.wam"');
    expect(res.body).toContain('<textarea name="description">Keep me</textarea>');
    expect(res.body).toContain('<option value="staff" selected>staff</option>');
    expect(res.body).toContain('<option value="frozen" selected>');
    expect(res.body).toContain('name="isEntry" value="true" checked');
    expect(res.body).not.toContain('name="isListed" value="true" checked');
    expect(res.body).toContain('<input name="sortOrder" type="number" value="77">');
    expectManagerChrome(res.body, "rooms");
    const rows = await db
      .select()
      .from(schema.rooms)
      .where(eq(schema.rooms.path, "maps/staff/incomplete.wam"));
    expect(rows).toHaveLength(0);
  });

  it("re-renders the new-room form on a duplicate path instead of a 500", async () => {
    installRegistryClassification();
    const [world] = await db
      .select({ id: schema.worlds.id })
      .from(schema.worlds)
      .where(eq(schema.worlds.slug, "test-dev"));
    const res = await app.inject({
      method: "POST",
      url: "/manager/rooms",
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        worldId: world!.id,
        path: "maps/demo/mainstreet.wam", // seeded — violates rooms_world_path_unique
        name: "Dup Room",
        sortOrder: "5",
        overlayPolicy: "regenerate",
      }).toString(),
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain(
      '<p class="err-note" role="alert">That path is already registered.</p>',
    );
    expect(res.body).toContain('value="maps/demo/mainstreet.wam"');
    expect(res.body).toContain('value="Dup Room"');
    const rows = await db
      .select()
      .from(schema.rooms)
      .where(eq(schema.rooms.path, "maps/demo/mainstreet.wam"));
    expect(rows).toHaveLength(1);
  });

  it("rejects a hub from a different world as a form error, not an FK 500", async () => {
    const [otherWorld] = await db
      .insert(schema.worlds)
      .values({ slug: "other-world-hub-check", name: "Other World", isDefault: false })
      .returning();
    const [hub] = await db.select({ id: schema.hubs.id }).from(schema.hubs).limit(1);
    try {
      const res = await app.inject({
        method: "POST",
        url: "/manager/rooms",
        headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams({
          worldId: otherWorld!.id,
          hubId: hub!.id,
          path: "maps/staff/cross-world.wam",
          name: "Cross World",
        }).toString(),
      });
      expect(res.statusCode).toBe(400);
      expect(res.body).toContain("That hub belongs to a different world.");
      const rows = await db
        .select()
        .from(schema.rooms)
        .where(eq(schema.rooms.path, "maps/staff/cross-world.wam"));
      expect(rows).toHaveLength(0);
    } finally {
      await db.delete(schema.worlds).where(eq(schema.worlds.id, otherWorld!.id));
    }
  });

  it("groups hub options by world in the room forms", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/manager/rooms/new",
      headers: staffHeaders,
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('<option value="">(none — gated / unlisted)</option>');
    expect(res.body).toContain('<optgroup label="Test / Dev">');
  });

  it("re-renders the new-hub form with submitted values when required fields are missing", async () => {
    const [world] = await db
      .select({ id: schema.worlds.id })
      .from(schema.worlds)
      .where(eq(schema.worlds.slug, "test-dev"));
    const res = await app.inject({
      method: "POST",
      url: "/manager/hubs",
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        worldId: world!.id,
        slug: "half-typed-hub",
        name: "",
        visibility: "staff",
      }).toString(),
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain(
      '<p class="err-note" role="alert">World, slug and name are required.</p>',
    );
    expect(res.body).toContain(
      '<input name="slug" value="half-typed-hub" placeholder="oldtown" required>',
    );
    expect(res.body).toContain(`<option value="${world!.id}" selected>`);
    expect(res.body).toContain('<option value="staff" selected>staff</option>');
    expectManagerChrome(res.body, "rooms");
  });
});

describe("arrival-room guardrail (audit 1C)", () => {
  it("badges the arrival row and refuses retire and staff-flip with a 409", async () => {
    const [world] = await db
      .select({ id: schema.worlds.id })
      .from(schema.worlds)
      .where(eq(schema.worlds.slug, "test-dev"));
    const [room] = await db
      .insert(schema.rooms)
      .values({
        worldId: world!.id,
        path: "maps/staff/arrival-guard.wam",
        name: "Arrival Guard Room",
        source: "staff",
      })
      .returning();

    const inventory = await app.inject({
      method: "GET",
      url: "/manager/rooms",
      headers: staffHeaders,
    });
    expect(inventory.body).toContain(">arrival</span>");

    const retire = await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}/retire`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ reason: "should not land" }).toString(),
    });
    expect(retire.statusCode).toBe(409);
    expect(retire.body).toContain("retiring it would lock every player out");
    const [afterRetire] = await db.select().from(schema.rooms).where(eq(schema.rooms.id, room!.id));
    expect(afterRetire!.retiredAt).toBeNull();

    const staffFlip = await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        name: "Arrival Guard Room",
        visibility: "staff",
        sortOrder: "0",
        overlayPolicy: "merge",
        expectedUpdatedAt: room!.updatedAt.toISOString(),
      }).toString(),
    });
    expect(staffFlip.statusCode).toBe(409);
    expect(staffFlip.body).toContain("staff-gating it would refuse every player");
    const [afterFlip] = await db.select().from(schema.rooms).where(eq(schema.rooms.id, room!.id));
    expect(afterFlip!.visibility).toBe("public");

    // A public-visibility save on the arrival room still works normally.
    const normalSave = await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        name: "Arrival Guard Room v2",
        visibility: "public",
        sortOrder: "0",
        overlayPolicy: "merge",
        expectedUpdatedAt: afterFlip!.updatedAt.toISOString(),
      }).toString(),
    });
    expect(normalSave.statusCode).toBe(302);
  });
});

describe("rooms bulk actions (audit 2G)", () => {
  it("applies bulk visibility while skipping the arrival room, and bulk-retires with one reason", async () => {
    installRegistryClassification();
    const [world] = await db
      .select({ id: schema.worlds.id })
      .from(schema.worlds)
      .where(eq(schema.worlds.slug, "test-dev"));
    const inserted = await db
      .insert(schema.rooms)
      .values([
        { worldId: world!.id, path: "maps/staff/bulk-a.wam", name: "Bulk A", source: "staff" },
        { worldId: world!.id, path: "maps/staff/bulk-b.wam", name: "Bulk B", source: "staff" },
      ])
      .returning();
    const [arrival] = await db
      .select()
      .from(schema.rooms)
      .where(eq(schema.rooms.path, "maps/staff/arrival-guard.wam"));

    const ids = [inserted[0]!.id, inserted[1]!.id, arrival!.id];
    const flip = await app.inject({
      method: "POST",
      url: "/manager/rooms/bulk",
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams([
        ...ids.map((id) => ["ids", id] as [string, string]),
        ["action", "set-visibility-staff"],
      ]).toString(),
    });
    expect(flip.statusCode).toBe(302);
    expect(flip.headers.location).toContain("bulkUpdated=2");
    expect(flip.headers.location).toContain("bulkSkipped=1");
    const [arrivalAfter] = await db
      .select()
      .from(schema.rooms)
      .where(eq(schema.rooms.id, arrival!.id));
    expect(arrivalAfter!.visibility).toBe("public");

    const missingReason = await app.inject({
      method: "POST",
      url: "/manager/rooms/bulk",
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams([
        ["ids", inserted[0]!.id],
        ["action", "retire"],
      ]).toString(),
    });
    expect(missingReason.statusCode).toBe(400);
    expect(missingReason.body).toContain("retirement reason is required");

    const retire = await app.inject({
      method: "POST",
      url: "/manager/rooms/bulk",
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams([
        ["ids", inserted[0]!.id],
        ["ids", inserted[1]!.id],
        ["action", "retire"],
        ["reason", "Bulk cleanup"],
      ]).toString(),
    });
    expect(retire.statusCode).toBe(302);
    expect(retire.headers.location).toContain("bulkUpdated=2");
    const retired = await db
      .select()
      .from(schema.rooms)
      .where(eq(schema.rooms.id, inserted[0]!.id));
    expect(retired[0]!.retiredAt).toBeInstanceOf(Date);
    expect(retired[0]!.retiredReason).toBe("Bulk cleanup");
    expect(retired[0]!.isListed).toBe(false);

    // The inventory renders the bulk affordances.
    const page = await app.inject({ method: "GET", url: "/manager/rooms", headers: staffHeaders });
    expect(page.body).toContain('id="rooms-bulk"');
    expect(page.body).toContain('form="rooms-bulk"');
  });
});

describe("room registry audit ledger (audit 3C)", () => {
  it("records update, retire, restore, and bulk actions with the staff actor", async () => {
    installRegistryClassification();
    const [world] = await db
      .select({ id: schema.worlds.id })
      .from(schema.worlds)
      .where(eq(schema.worlds.slug, "test-dev"));
    const [room] = await db
      .insert(schema.rooms)
      .values({
        worldId: world!.id,
        path: "maps/staff/audit-ledger.wam",
        name: "Ledger Room",
        source: "staff",
      })
      .returning();

    await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        name: "Ledger Room v2",
        visibility: "staff",
        sortOrder: "0",
        overlayPolicy: "merge",
        expectedUpdatedAt: room!.updatedAt.toISOString(),
      }).toString(),
    });
    await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}/retire`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ reason: "Ledger test" }).toString(),
    });
    await app.inject({
      method: "POST",
      url: `/manager/rooms/${room!.id}/restore`,
      headers: staffHeaders,
    });
    await app.inject({
      method: "POST",
      url: "/manager/rooms/bulk",
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams([
        ["ids", room!.id],
        ["action", "set-unlisted"],
      ]).toString(),
    });

    const ledger = await db
      .select()
      .from(schema.roomRegistryAudit)
      .where(eq(schema.roomRegistryAudit.roomId, room!.id));
    const actions = ledger.map((row) => row.action).sort();
    expect(actions).toEqual(["bulk:set-unlisted", "restore", "retire", "update"]);
    expect(ledger.every((row) => row.actorKind === "staff")).toBe(true);
    expect(ledger.every((row) => row.actorPlayerId !== null)).toBe(true);
    const retireRow = ledger.find((row) => row.action === "retire");
    expect(retireRow!.reason).toBe("Ledger test");
    expect((retireRow!.fromState as { retired: boolean }).retired).toBe(false);

    // The ledger is append-only: the migration trigger refuses UPDATE (drizzle
    // wraps the pg error, so assert the behavior — rejection + unchanged rows).
    await expect(
      db
        .update(schema.roomRegistryAudit)
        .set({ action: "tampered" })
        .where(eq(schema.roomRegistryAudit.roomId, room!.id)),
    ).rejects.toThrow();
    const untampered = await db
      .select()
      .from(schema.roomRegistryAudit)
      .where(eq(schema.roomRegistryAudit.roomId, room!.id));
    expect(untampered.some((row) => row.action === "tampered")).toBe(false);

    // The edit page renders the history panel with the actor name.
    const page = await app.inject({
      method: "GET",
      url: `/manager/rooms/${room!.id}/edit`,
      headers: staffHeaders,
    });
    expect(page.body).toContain("Registry history");
    expect(page.body).toContain("<code>retire</code>");
    expect(page.body).toContain("Ledger test");
  });
});
