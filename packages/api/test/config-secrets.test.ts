import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";

const BASE_ENV = {
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
} as NodeJS.ProcessEnv;

describe("internal secret configuration", () => {
  it("uses a neutral arrival address and preserves a game's explicit address", () => {
    expect(loadConfig(BASE_ENV).startRoomUrl).toBe("/~/built/town/town.wam");
    const startRoomUrl = "/~/built/first-map/first-map.wam";
    expect(loadConfig({ ...BASE_ENV, START_ROOM_URL: startRoomUrl }).startRoomUrl).toBe(
      startRoomUrl,
    );
  });

  it("pins public product identity despite retired host branding variables", () => {
    expect(
      loadConfig({
        ...BASE_ENV,
        BRAND_NAME: "Manytowns Preview",
        WORLD_NAME: "Manytowns Preview",
      }),
    ).toMatchObject({
      brandName: "Manytowns",
      worldName: "Manytowns",
    });
  });

  it("loads independent explicit authorities", () => {
    const config = loadConfig(BASE_ENV);
    expect(config.avatarInternalToken).toBe(TEST_REQUIRED_SECRETS.AVATAR_INTERNAL_TOKEN);
    expect(config.registryActivationToken).toBe(TEST_REQUIRED_SECRETS.REGISTRY_ACTIVATION_TOKEN);
    expect(config.assetPolicyInternalToken).toBe(TEST_REQUIRED_SECRETS.ASSET_POLICY_INTERNAL_TOKEN);
    expect(config.mapStorageAuthenticationToken).toBe(
      TEST_REQUIRED_SECRETS.MAP_STORAGE_AUTHENTICATION_TOKEN,
    );
    expect(config.proxyAssertionToken).toBe(TEST_REQUIRED_SECRETS.PROXY_ASSERTION_TOKEN);
    expect(config.roomTokenSecret).toBe(TEST_REQUIRED_SECRETS.ROOM_TOKEN_SECRET);
    expect(config.npcSupervisorToken).toBe(TEST_REQUIRED_SECRETS.NPC_SUPERVISOR_TOKEN);
  });

  it("rejects a missing, placeholder, undersized, or whitespace-padded admin token", () => {
    for (const value of [undefined, "CHANGEME", "too-short", ` ${TEST_ADMIN_API_TOKEN} `]) {
      expect(() => loadConfig({ ...BASE_ENV, ADMIN_API_TOKEN: value })).toThrow("ADMIN_API_TOKEN");
    }
  });

  for (const name of Object.keys(TEST_REQUIRED_SECRETS)) {
    it(`rejects missing ${name} instead of falling back to the admin token`, () => {
      const env = { ...BASE_ENV };
      delete env[name];
      expect(() => loadConfig(env)).toThrow(name);
    });

    it(`rejects empty, placeholder, and undersized ${name}`, () => {
      for (const value of ["", "CHANGEME", "too-short"]) {
        expect(() => loadConfig({ ...BASE_ENV, [name]: value })).toThrow(name);
      }
    });
  }

  it("rejects collisions between independent authorities", () => {
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        AVATAR_INTERNAL_TOKEN: TEST_REQUIRED_SECRETS.PROXY_ASSERTION_TOKEN,
      }),
    ).toThrow("AVATAR_INTERNAL_TOKEN and PROXY_ASSERTION_TOKEN must use distinct secrets");
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        ROOM_TOKEN_SECRET: BASE_ENV.ADMIN_API_TOKEN!.padEnd(32, "0"),
        ADMIN_API_TOKEN: BASE_ENV.ADMIN_API_TOKEN!.padEnd(32, "0"),
      }),
    ).toThrow("ADMIN_API_TOKEN and ROOM_TOKEN_SECRET must use distinct secrets");
  });

  it("keeps a game's own secrets apart from the engine's", () => {
    const own = [["GUILD_TOKEN", TEST_ADMIN_API_TOKEN]] as const;
    expect(() => loadConfig(BASE_ENV, own)).toThrow(
      "ADMIN_API_TOKEN and GUILD_TOKEN must use distinct secrets",
    );
  });

  it("loads optional encrypted feedback media only with a canonical distinct key", () => {
    const key = "ab".repeat(32);
    expect(loadConfig({ ...BASE_ENV, FEEDBACK_MEDIA_SECRET: key }).feedbackMedia).toEqual({
      secret: key,
      directory: "/data/feedback-media",
    });
    expect(
      loadConfig({
        ...BASE_ENV,
        FEEDBACK_MEDIA_SECRET: Buffer.alloc(32, 7).toString("base64"),
        FEEDBACK_MEDIA_DIR: "/private/report-media",
      }).feedbackMedia?.directory,
    ).toBe("/private/report-media");
    expect(() => loadConfig({ ...BASE_ENV, FEEDBACK_MEDIA_DIR: "/private/report-media" })).toThrow(
      "FEEDBACK_MEDIA_SECRET",
    );
    expect(() => loadConfig({ ...BASE_ENV, FEEDBACK_MEDIA_SECRET: "x".repeat(40) })).toThrow(
      "exactly 32 bytes",
    );
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        FEEDBACK_MEDIA_SECRET: key,
        ROOM_TOKEN_SECRET: key,
      }),
    ).toThrow("ROOM_TOKEN_SECRET and FEEDBACK_MEDIA_SECRET must use distinct secrets");
  });
});
