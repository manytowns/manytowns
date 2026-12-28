import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setTownSlug } from "@manytowns/wa-maps/src/plan/map-plan.ts";
import type { ApiConfig } from "../src/config.ts";
import type { WorldPropManifest } from "../src/asset-registry/prop-manifest.ts";
import { fetchServableMaps, fetchServedWorldPropCatalog } from "../src/routes/manager.ts";

setTownSlug("millbrook");

const fetchMock = vi.fn<typeof fetch>();
const config = {
  internalMapStorageUrl: "http://map-storage.test:3000/",
} as ApiConfig;
const emptyManifest: WorldPropManifest = {
  schemaVersion: "asset-manifest@1",
  assetType: "world_prop",
  collectionName: "World Props",
  itemCount: 0,
  sourceDigest: "a".repeat(64),
  items: [],
};
const emptyCollection = {
  collectionName: "World Props",
  tags: [],
  version: "1",
  collection: [],
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("map manager — fetchServableMaps()", () => {
  it("returns a valid inventory and normalizes the base URL", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          version: "build-123",
          maps: {
            "maps/demo/mainstreet.wam": { metadata: { name: "Main Street" } },
            // Map storage makes this one beside the town's files. It is no room of ours.
            "built/millbrook/millbrook.wam": {},
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    await expect(fetchServableMaps(config)).resolves.toEqual({
      maps: {
        version: "build-123",
        maps: { "maps/demo/mainstreet.wam": { metadata: { name: "Main Street" } } },
      },
    });
    expect(fetchMock).toHaveBeenCalledWith("http://map-storage.test:3000/maps", {
      headers: { authorization: `Bearer ${config.mapStorageAuthenticationToken}` },
      signal: expect.any(AbortSignal),
    });
  });

  it("fails soft on non-success responses", async () => {
    fetchMock.mockResolvedValueOnce(new Response("unavailable", { status: 503 }));

    await expect(fetchServableMaps(config)).resolves.toEqual({
      maps: null,
      error: "map-storage GET /maps → 503",
    });
  });

  it("fails soft on an unexpected response shape", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ version: "build-123" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(fetchServableMaps(config)).resolves.toEqual({
      maps: null,
      error: "map-storage /maps returned an unexpected shape",
    });
  });

  it("fails soft when the request rejects", async () => {
    fetchMock.mockRejectedValueOnce(new Error("map-storage offline"));

    await expect(fetchServableMaps(config)).resolves.toEqual({
      maps: null,
      error: "map-storage offline",
    });
  });
});

describe("world-prop manager — served prop collection", () => {
  it("reads the fixed credential-free internal path and recognizes an exact projection", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(emptyCollection), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      }),
    );

    await expect(fetchServedWorldPropCatalog(config, emptyManifest)).resolves.toEqual({
      state: "current",
      expectedItemCount: 0,
      itemCount: 0,
      differenceCount: 0,
      detail: undefined,
      drift: [],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://map-storage.test:3000/maps/collections/props/PropCollection.json",
      {
        credentials: "omit",
        headers: { Accept: "application/json" },
        redirect: "error",
        signal: expect.any(AbortSignal),
      },
    );
  });

  it("distinguishes missing and malformed catalogs without exposing response content", async () => {
    fetchMock.mockResolvedValueOnce(new Response("missing secret body", { status: 404 }));
    await expect(fetchServedWorldPropCatalog(config, emptyManifest)).resolves.toMatchObject({
      state: "missing",
      detail: expect.not.stringContaining("secret"),
    });

    fetchMock.mockResolvedValueOnce(
      new Response('{"remoteSecret":"do not render"}', {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const malformed = await fetchServedWorldPropCatalog(config, emptyManifest);
    expect(malformed).toMatchObject({
      state: "malformed",
      detail: "served catalog failed strict structural validation",
    });
    expect(malformed.detail).not.toContain("remoteSecret");
  });

  it("rejects non-JSON, credentialed, path-prefixed, and failed transports generically", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(emptyCollection), {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
    );
    await expect(fetchServedWorldPropCatalog(config, emptyManifest)).resolves.toMatchObject({
      state: "malformed",
      detail: "served catalog response is not application/json",
    });

    await expect(
      fetchServedWorldPropCatalog(
        { ...config, internalMapStorageUrl: "http://user:secret@map-storage.test:3000/prefix" },
        emptyManifest,
      ),
    ).resolves.toMatchObject({
      state: "unreachable",
      detail: "internal map-storage URL is invalid",
    });

    fetchMock.mockRejectedValueOnce(
      new Error("connect failed http://map-storage.test:3000/private?token=secret"),
    );
    await expect(fetchServedWorldPropCatalog(config, emptyManifest)).resolves.toMatchObject({
      state: "unreachable",
      detail: "map-storage request failed",
    });
  });
});
