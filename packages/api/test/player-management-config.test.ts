import { describe, expect, it } from "vitest";
import { loadAuthentikAdminConfig, loadConfig, loadGameAdminConfig } from "../src/config.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";

const BASE_ENV = {
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
} as NodeJS.ProcessEnv;

const PLAY_ADMIN_ENV = {
  PLAY_ADMIN_HTTP_URL: "http://play:3000",
  PLAY_ADMIN_WS_URL: "ws://play:3001/ws/admin/rooms",
  ADMIN_SOCKETS_TOKEN: "test-wa-admin-sockets-token-000000000001",
};

const AUTHENTIK_ADMIN_ENV = {
  AUTHENTIK_ADMIN_API_URL: "http://authentik-server:9000",
  AUTHENTIK_ADMIN_API_TOKEN: "test-authentik-admin-token-000000000001",
};

describe("player-management authority configuration", () => {
  it("keeps both optional integrations disabled when every field is empty", () => {
    expect(loadGameAdminConfig(BASE_ENV, TEST_ADMIN_API_TOKEN)).toBeUndefined();
    expect(loadAuthentikAdminConfig(BASE_ENV)).toBeUndefined();
    expect(loadConfig(BASE_ENV)).toMatchObject({
      gameAdmin: undefined,
      authentikAdmin: undefined,
    });
  });

  it("loads the complete game admin bundle", () => {
    expect(loadConfig({ ...BASE_ENV, ...PLAY_ADMIN_ENV }).gameAdmin).toEqual({
      httpUrl: "http://play:3000",
      webSocketUrl: "ws://play:3001/ws/admin/rooms",
      adminApiToken: TEST_ADMIN_API_TOKEN,
      adminSocketsToken: PLAY_ADMIN_ENV.ADMIN_SOCKETS_TOKEN,
    });
  });

  it("rejects every partial game admin bundle", () => {
    for (const missing of Object.keys(PLAY_ADMIN_ENV)) {
      const partial = { ...PLAY_ADMIN_ENV } as Record<string, string | undefined>;
      delete partial[missing];
      expect(() => loadConfig({ ...BASE_ENV, ...partial })).toThrow(
        "Game server admin socket configuration requires",
      );
    }
  });

  it("pins game admin URLs to the expected internal surfaces", () => {
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        ...PLAY_ADMIN_ENV,
        PLAY_ADMIN_HTTP_URL: "http://play:3000/prefix",
      }),
    ).toThrow("pathless");
    expect(() =>
      loadConfig({ ...BASE_ENV, ...PLAY_ADMIN_ENV, PLAY_ADMIN_WS_URL: "ws://play:3001/ws/room" }),
    ).toThrow("exact /ws/admin/rooms path");
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        ...PLAY_ADMIN_ENV,
        PLAY_ADMIN_WS_URL: "http://play:3001/ws/admin/rooms",
      }),
    ).toThrow("ws/wss");
  });

  it("loads Authentik admin only as a complete dedicated bundle", () => {
    expect(loadConfig({ ...BASE_ENV, ...AUTHENTIK_ADMIN_ENV }).authentikAdmin).toEqual({
      apiUrl: "http://authentik-server:9000",
      token: AUTHENTIK_ADMIN_ENV.AUTHENTIK_ADMIN_API_TOKEN,
    });
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        AUTHENTIK_ADMIN_API_URL: AUTHENTIK_ADMIN_ENV.AUTHENTIK_ADMIN_API_URL,
      }),
    ).toThrow("must either both be set or both be empty");
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        AUTHENTIK_ADMIN_API_TOKEN: AUTHENTIK_ADMIN_ENV.AUTHENTIK_ADMIN_API_TOKEN,
      }),
    ).toThrow("must either both be set or both be empty");
  });

  it("accepts only a secure pathless public Authentik origin outside localhost", () => {
    expect(
      loadConfig({ ...BASE_ENV, AUTHENTIK_PUBLIC_URL: "https://auth.example.test" })
        .authentikPublicUrl,
    ).toBe("https://auth.example.test");
    expect(
      loadConfig({ ...BASE_ENV, AUTHENTIK_PUBLIC_URL: "http://auth.manytowns.localhost" })
        .authentikPublicUrl,
    ).toBe("http://auth.manytowns.localhost");
    expect(() =>
      loadConfig({ ...BASE_ENV, AUTHENTIK_PUBLIC_URL: "http://auth.example.test" }),
    ).toThrow("must use https");
    expect(() =>
      loadConfig({ ...BASE_ENV, AUTHENTIK_PUBLIC_URL: "https://auth.example.test/flow" }),
    ).toThrow("AUTHENTIK_PUBLIC_URL");
  });

  it("rejects credential reuse across the new authorities", () => {
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        ...PLAY_ADMIN_ENV,
        ADMIN_SOCKETS_TOKEN: TEST_ADMIN_API_TOKEN,
      }),
    ).toThrow("ADMIN_API_TOKEN and ADMIN_SOCKETS_TOKEN must use distinct secrets");
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        ...AUTHENTIK_ADMIN_ENV,
        AUTHENTIK_ADMIN_API_TOKEN: TEST_REQUIRED_SECRETS.ROOM_TOKEN_SECRET,
      }),
    ).toThrow("ROOM_TOKEN_SECRET and AUTHENTIK_ADMIN_API_TOKEN must use distinct secrets");
  });
});
