import { describe, expect, it, vi } from "vitest";
import { CloudflareTurnService, stunOnlyIceServers } from "../src/cloudflare-turn.ts";
import { loadConfig } from "../src/config.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";

const cloudflareResponse = {
  iceServers: [
    {
      urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"],
    },
    {
      urls: [
        "turn:turn.cloudflare.com:3478?transport=udp",
        "turn:turn.cloudflare.com:53?transport=udp",
        "turn:turn.cloudflare.com:3478?transport=tcp",
        "turn:turn.cloudflare.com:80?transport=tcp",
        "turns:turn.cloudflare.com:5349?transport=tcp",
        "turns:turn.cloudflare.com:443?transport=tcp",
      ],
      username: "short-lived-user",
      credential: "short-lived-password",
    },
  ],
};

describe("CloudflareTurnService", () => {
  it("requests, validates, filters, and caches short-lived ICE credentials", async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      Promise.resolve(
        new Response(JSON.stringify(cloudflareResponse), {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const service = new CloudflareTurnService(
      { keyId: "turn-key", apiToken: "turn-token", ttlSeconds: 86_400 },
      fetchMock as unknown as typeof fetch,
    );

    const first = await service.getIceServers("player@example.com");
    const second = await service.getIceServers("player@example.com");

    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      "/turn/keys/turn-key/credentials/generate-ice-servers",
    );
    const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(request.headers).toMatchObject({
      Authorization: "Bearer turn-token",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(request.body))).toEqual({ ttl: 86_400 });
    expect(first).toEqual([
      { urls: ["stun:stun.cloudflare.com:3478"] },
      {
        urls: [
          "turn:turn.cloudflare.com:3478?transport=udp",
          "turns:turn.cloudflare.com:443?transport=tcp",
        ],
        username: "short-lived-user",
        credential: "short-lived-password",
        credentialType: "password",
      },
    ]);
  });

  it("rejects a response without usable relay credentials", async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      Promise.resolve(
        new Response(JSON.stringify({ iceServers: [{ urls: ["stun:example.test:3478"] }] }), {
          status: 201,
        }),
      ),
    );
    const service = new CloudflareTurnService(
      { keyId: "turn-key", apiToken: "turn-token", ttlSeconds: 3_600 },
      fetchMock as unknown as typeof fetch,
    );

    await expect(service.getIceServers("player@example.com")).rejects.toThrow(
      "did not contain a relay server",
    );
  });

  it("builds a STUN-only fallback without credentials", () => {
    expect(stunOnlyIceServers(["stun:stun.cloudflare.com:3478"])).toEqual([
      { urls: ["stun:stun.cloudflare.com:3478"] },
    ]);
  });
});

describe("Cloudflare TURN configuration", () => {
  it("requires the key ID and API token together", () => {
    expect(() =>
      loadConfig({
        ...TEST_REQUIRED_SECRETS,
        ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
        CLOUDFLARE_TURN_KEY_ID: "turn-key",
      } as NodeJS.ProcessEnv),
    ).toThrow("must either both be set or both be empty");
  });

  it("loads managed TURN and STUN settings", () => {
    const config = loadConfig({
      ...TEST_REQUIRED_SECRETS,
      ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
      STUN_SERVER: "stun:one.example:3478, stun:two.example:3478",
      CLOUDFLARE_TURN_KEY_ID: "turn-key",
      CLOUDFLARE_TURN_API_TOKEN: "turn-token",
      CLOUDFLARE_TURN_TTL_SECONDS: "43200",
    } as NodeJS.ProcessEnv);

    expect(config.stunServerUrls).toEqual(["stun:one.example:3478", "stun:two.example:3478"]);
    expect(config.cloudflareTurn).toEqual({
      keyId: "turn-key",
      apiToken: "turn-token",
      ttlSeconds: 43_200,
    });
  });
});

it("a connection that hangs is given up for a new one", async () => {
  let calls = 0;
  const service = new CloudflareTurnService(
    { keyId: "key-id", apiToken: "api-token", ttlSeconds: 600 },
    (_input, init) => {
      calls += 1;
      if (calls > 1) return Promise.resolve(Response.json(cloudflareResponse));
      return new Promise((_done, fail) =>
        init!.signal!.addEventListener("abort", () => fail(init!.signal!.reason as Error)),
      );
    },
  );
  expect((await service.getIceServers("player")).length).toBeGreaterThan(0);
  expect(calls).toBe(2);
});
