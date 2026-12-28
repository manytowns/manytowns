import { afterEach, describe, expect, it, vi } from "vitest";
import { explicitWorldReleaseTarget, uploadTarget, type UploadTarget } from "../src/upload.ts";
import { preflightReleaseSources } from "../tools/prepare-world-release.ts";

const VARIABLES = [
  "WORLD_RELEASE_TARGET",
  "MAP_STORAGE_URL",
  "MAP_STORAGE_AUTHENTICATION_TOKEN",
  "DATABASE_URL",
  "UPLOAD_DIRECTORY",
  "PROTOCOL",
  "PLAY_DOMAIN",
  "APP_DOMAIN",
  "MAPS_DOMAIN",
  "PGOPTIONS",
] as const;
const original = new Map(VARIABLES.map((name) => [name, process.env[name]]));

afterEach(() => {
  for (const name of VARIABLES) {
    const value = original.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function setValidEnvironment(): void {
  process.env.WORLD_RELEASE_TARGET = "preview";
  process.env.MAP_STORAGE_URL = "https://maps.preview.example.test";
  process.env.MAP_STORAGE_AUTHENTICATION_TOKEN = "test-map-upload-token-000000000000";
  process.env.DATABASE_URL = "postgres://platform:secret@db.preview.test:5432/platform";
  process.env.UPLOAD_DIRECTORY = "maps";
  process.env.PROTOCOL = "https";
  process.env.PLAY_DOMAIN = "play.preview.example.test";
  process.env.APP_DOMAIN = "app.preview.example.test";
  process.env.MAPS_DOMAIN = "maps.preview.example.test";
}

describe("explicit world-release target", () => {
  it("rejects ambient fallback configuration before preparation", () => {
    for (const name of VARIABLES) delete process.env[name];
    expect(() => explicitWorldReleaseTarget(false)).toThrow(/explicit process environment/);
  });

  it("uses process-selected public origins and database without exposing credentials", () => {
    setValidEnvironment();
    expect(uploadTarget()).toEqual({
      mapStorageUrl: "https://maps.preview.example.test",
      directory: "maps",
      playBase: "https://play.preview.example.test",
      appBase: "https://app.preview.example.test",
    });
    expect(explicitWorldReleaseTarget(true)).toEqual({
      environment: "preview",
      target: uploadTarget(),
      databaseUrl: process.env.DATABASE_URL,
      registry: {
        databaseHost: "db.preview.test",
        databasePort: "5432",
        databaseName: "platform",
      },
    });
  });

  it("rejects a noncanonical namespace or mismatched map origin", () => {
    setValidEnvironment();
    process.env.UPLOAD_DIRECTORY = "maps/test";
    expect(() => explicitWorldReleaseTarget(false)).toThrow(/only the canonical/);

    process.env.UPLOAD_DIRECTORY = "maps";
    process.env.MAP_STORAGE_URL = "https://other.preview.example.test";
    expect(() => explicitWorldReleaseTarget(false)).toThrow(/root origin for MAPS_DOMAIN/);

    setValidEnvironment();
    process.env.DATABASE_URL += "?host=other-db.example.test";
    expect(() => explicitWorldReleaseTarget(false)).toThrow(/query parameters/);

    setValidEnvironment();
    process.env.PGOPTIONS = "-c search_path=other";
    expect(() => explicitWorldReleaseTarget(false)).toThrow(/PGOPTIONS/);
  });

  it("requires the upload token only for publication", () => {
    setValidEnvironment();
    delete process.env.MAP_STORAGE_AUTHENTICATION_TOKEN;
    expect(() => explicitWorldReleaseTarget(false)).not.toThrow();
    expect(() => explicitWorldReleaseTarget(true)).toThrow(/MAP_STORAGE_AUTHENTICATION_TOKEN/);
  });
});

describe("release source preflight", () => {
  const target: UploadTarget = {
    mapStorageUrl: "https://maps.preview.example.test",
    directory: "maps",
    playBase: "https://play.preview.example.test",
    appBase: "https://app.preview.example.test",
  };

  it("verifies the selected inventory and default-world policy source without logging secrets", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ maps: { "maps/a.wam": {}, "maps/b.wam": {} } }), {
          status: 200,
        }),
    ) as unknown as typeof fetch;
    const loadPolicySnapshot = vi.fn(async () => ({
      worldId: "11111111-1111-4111-8111-111111111111",
      worldSlug: "manytowns",
      policies: new Map([["maps/a.wam", "merge" as const]]),
    }));
    await expect(
      preflightReleaseSources({
        target,
        databaseUrl: "postgres://platform:secret@db.preview.test:5433/platform",
        fetchImpl,
        loadPolicySnapshot,
      }),
    ).resolves.toEqual({
      mapOrigin: target.mapStorageUrl,
      inventoryCount: 2,
      worldSlug: "manytowns",
      worldId: "11111111-1111-4111-8111-111111111111",
      policyCount: 1,
      databaseHost: "db.preview.test",
      databasePort: "5433",
      databaseName: "platform",
    });
    expect(loadPolicySnapshot).toHaveBeenCalledWith(
      "postgres://platform:secret@db.preview.test:5433/platform",
    );
  });

  it("fails closed on an unreachable or malformed inventory", async () => {
    const loadPolicySnapshot = async () => ({
      worldId: "11111111-1111-4111-8111-111111111111",
      worldSlug: "manytowns",
      policies: new Map<string, "regenerate" | "merge" | "frozen">(),
    });
    await expect(
      preflightReleaseSources({
        target,
        databaseUrl: "postgres://platform:secret@db.preview.test/platform",
        fetchImpl: (async () => new Response("down", { status: 503 })) as typeof fetch,
        loadPolicySnapshot,
      }),
    ).rejects.toThrow(/inventory HTTP 503/);
    await expect(
      preflightReleaseSources({
        target,
        databaseUrl: "postgres://platform:secret@db.preview.test/platform",
        fetchImpl: (async () =>
          new Response(JSON.stringify({ success: false }), { status: 200 })) as typeof fetch,
        loadPolicySnapshot,
      }),
    ).rejects.toThrow(/unexpected shape/);
  });

  it("rejects a redirected inventory preflight", async () => {
    const response = new Response(JSON.stringify({ maps: {} }), { status: 200 });
    Object.defineProperties(response, {
      redirected: { value: true },
      url: { value: "https://other.example.test/maps" },
    });
    const fetchImpl = vi.fn(async () => response) as unknown as typeof fetch;
    await expect(
      preflightReleaseSources({
        target,
        databaseUrl: "postgres://platform:secret@db.preview.test/platform",
        fetchImpl,
        loadPolicySnapshot: async () => ({
          worldId: "11111111-1111-4111-8111-111111111111",
          worldSlug: "manytowns",
          policies: new Map(),
        }),
      }),
    ).rejects.toThrow(/inventory redirected/);
    expect(vi.mocked(fetchImpl).mock.calls[0]?.[1]?.redirect).toBe("error");
  });
});
