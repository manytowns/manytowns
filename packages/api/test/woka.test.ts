import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import {
  AVATAR_RENDER_URL_VERSION,
  characterAvatarPreviewUrl,
  characterAvatarUrl,
  characterWokaTexture,
  hasWheelchair,
  loadLpcCollectionManifest,
  signAvatarCacheKey,
  type WokaUrls,
} from "../src/woka.ts";
import {
  TEST_ADMIN_API_TOKEN,
  TEST_AVATAR_INTERNAL_TOKEN,
  TEST_REQUIRED_SECRETS,
} from "./internal-secret-fixture.ts";

const urls: WokaUrls = {
  playUrl: "https://play.example.test/",
  publicMapStorageUrl: "https://maps.example.test/map-storage/",
  avatarPublicUrl: "https://play.example.test/avatar/",
};

describe("dynamic WOKA cache contract", () => {
  it("always binds public avatar URLs and texture ids to the render schema", () => {
    expect(characterAvatarUrl("abc-123", urls)).toBe(
      `https://play.example.test/avatar/char-abc-123.png?r=${AVATAR_RENDER_URL_VERSION}`,
    );
    expect(characterAvatarPreviewUrl("abc-123", urls)).toBe(
      `https://play.example.test/avatar/char-abc-123-preview.png?r=${AVATAR_RENDER_URL_VERSION}`,
    );

    const texture = characterWokaTexture("abc-123", urls, new Date("2026-07-09T22:45:31Z"));
    expect(texture).toEqual({
      id: `char-abc-123-${AVATAR_RENDER_URL_VERSION}-1783637131000`,
      url:
        `https://play.example.test/avatar/char-abc-123.png?r=${AVATAR_RENDER_URL_VERSION}` +
        "&v=1783637131000",
    });
  });

  it("tells the game who has a wheelchair", () => {
    const layers = { wheelchair: { stem: "wheelchair", color: "blue" } };
    expect(hasWheelchair({ layers })).toBe(true);
    expect(hasWheelchair({ layers: {} })).toBe(false);
    const { url } = characterWokaTexture("abc-123", urls, null, true);
    expect(new URL(url).searchParams.get("wheels")).toBe("1");
  });

  it("binds effective policy versions to one character with a stable HMAC contract", () => {
    const characterId = "12345678-1234-1234-1234-123456789abc";
    const effective = `avatar-effective-v1-${"a".repeat(64)}`;
    const signingKey = "signed-cache-test-secret-000000000000000";
    const generation = 1_700_000_000_000_000;
    const signed = signAvatarCacheKey(characterId, effective, signingKey, generation);
    expect(signed).toBe(
      `avatar-signed-v2-${generation}-${"a".repeat(64)}-ed2c3b74813a7475f11807930ef59e847f1ba0eb5079971f66ab1b32e1100986`,
    );
    expect(
      signAvatarCacheKey("22345678-1234-1234-1234-123456789abc", effective, signingKey, generation),
    ).not.toBe(signed);

    const signedUrls = { ...urls, avatarCacheSigningKey: signingKey };
    const publicVersion = new URL(
      characterAvatarUrl(characterId, signedUrls, effective),
    ).searchParams.get("v");
    expect(publicVersion).toMatch(
      new RegExp(`^avatar-signed-v2-[0-9]{13,20}-${"a".repeat(64)}-[0-9a-f]{64}$`, "u"),
    );
    expect(
      new URL(characterAvatarPreviewUrl(characterId, signedUrls, effective)).searchParams.get("v"),
    ).toBe(publicVersion);
    expect(
      new URL(characterAvatarUrl(characterId, signedUrls, effective)).searchParams.get("v"),
    ).toBe(publicVersion);
    expect(publicVersion).not.toBe(signed);
    expect(publicVersion).toContain(`-${"a".repeat(64)}-`);

    expect(() => characterAvatarUrl(characterId, urls, effective)).toThrow(
      /require the server signing key/u,
    );
    expect(() =>
      characterAvatarUrl(characterId, signedUrls, "avatar-effective-v1-not-a-digest"),
    ).toThrow(/invalid effective avatar cache key/u);
  });

  it("requires the generated roster when a runtime consumer marks it mandatory", () => {
    expect(() =>
      loadLpcCollectionManifest(
        "/definitely-missing-manytowns-runtime-data/lpc-collection.json",
        true,
      ),
    ).toThrow(/generated LPC collection manifest is missing/);
  });
});

const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
  PUBLIC_MAP_STORAGE_URL: "http://play.manytowns.localhost/map-storage",
  PLAY_URL: "http://play.manytowns.localhost",
} as NodeJS.ProcessEnv);
const TOKEN = TEST_ADMIN_API_TOKEN;

describe("character woka assignment", () => {
  it("defaults the public avatar URL but keeps the internal token independent", async () => {
    const deployed = loadConfig({
      ...TEST_REQUIRED_SECRETS,
      ADMIN_API_TOKEN: TOKEN,
      PLAY_URL: "https://play.example.test",
    } as NodeJS.ProcessEnv);
    expect(deployed.avatarPublicUrl).toBe("https://play.example.test/avatars");
    expect(deployed.avatarInternalToken).toBe(TEST_AVATAR_INTERNAL_TOKEN);

    const explicit = loadConfig({
      ...TEST_REQUIRED_SECRETS,
      ADMIN_API_TOKEN: TOKEN,
      PLAY_URL: "https://play.example.test",
      AVATAR_PUBLIC_URL: "https://cdn.example.test/avatars",
      AVATAR_INTERNAL_TOKEN: "dedicated-avatar-token-0000000000000001",
      PLATFORM_ADMIN_EMAILS: "Owner@Example.test, owner@example.test other@example.test",
    } as NodeJS.ProcessEnv);
    expect(explicit.avatarPublicUrl).toBe("https://cdn.example.test/avatars");
    expect(explicit.avatarInternalToken).toBe("dedicated-avatar-token-0000000000000001");
    expect(explicit.platformAdminEmails).toEqual(["owner@example.test", "other@example.test"]);
  });

  it("characterWokaTexture builds a same-origin avatar-service url", async () => {
    const urls = {
      playUrl: config.playUrl,
      publicMapStorageUrl: config.publicMapStorageUrl,
      avatarPublicUrl: config.avatarPublicUrl,
    };
    const woka = characterWokaTexture("abc-123", urls);
    expect(woka.id).toBe("char-abc-123-native-woka-64px-v1");
    expect(woka.url).toBe(`${config.avatarPublicUrl}/char-abc-123.png?r=native-woka-64px-v1`);

    const versioned = characterWokaTexture("abc-123", urls, new Date("2026-07-09T22:45:31Z"));
    expect(versioned.id).toBe("char-abc-123-native-woka-64px-v1-1783637131000");
    expect(versioned.url).toBe(
      `${config.avatarPublicUrl}/char-abc-123.png?r=native-woka-64px-v1&v=1783637131000`,
    );
  });
});
