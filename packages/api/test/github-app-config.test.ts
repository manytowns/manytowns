import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";

const PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2_048 })
  .privateKey.export({ format: "pem", type: "pkcs8" })
  .toString()
  .trim();
const BASE_ENV = {
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
} as NodeJS.ProcessEnv;
const GITHUB_ENV = {
  GITHUB_APP_ID: "Iv1_abcdef123456",
  GITHUB_APP_INSTALLATION_ID: "1234567",
  GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY.replaceAll("\n", "\\n"),
  GITHUB_APP_REPOSITORY: "example/game",
} as const;

describe("GitHub App configuration", () => {
  it("leaves the DB-backed reports feature enabled when the optional bridge is absent", () => {
    expect(loadConfig(BASE_ENV).githubApp).toBeUndefined();
  });

  it("loads a complete one-repository App bundle and restores escaped PEM newlines", () => {
    expect(loadConfig({ ...BASE_ENV, ...GITHUB_ENV }).githubApp).toEqual({
      appId: "Iv1_abcdef123456",
      installationId: "1234567",
      privateKey: PRIVATE_KEY,
      owner: "example",
      repo: "game",
    });
  });

  it("enables webhook sync only with the secret and immutable repository id pair", () => {
    const config = loadConfig({
      ...BASE_ENV,
      ...GITHUB_ENV,
      GITHUB_APP_WEBHOOK_SECRET: "github-webhook-secret-0000000000000001",
      GITHUB_APP_REPOSITORY_ID: "987654321",
    });
    expect(config.githubApp?.webhook).toEqual({
      secret: "github-webhook-secret-0000000000000001",
      repositoryId: "987654321",
    });
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        ...GITHUB_ENV,
        GITHUB_APP_WEBHOOK_SECRET: "github-webhook-secret-0000000000000001",
      }),
    ).toThrow("GITHUB_APP_REPOSITORY_ID");
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        ...GITHUB_ENV,
        GITHUB_APP_WEBHOOK_SECRET: "github-webhook-secret-0000000000000001",
        GITHUB_APP_REPOSITORY_ID: "not-numeric",
      }),
    ).toThrow("positive integer");
  });

  it("rejects partial or malformed GitHub App configuration", () => {
    expect(() => loadConfig({ ...BASE_ENV, GITHUB_APP_ID: "123" })).toThrow(
      "GITHUB_APP_INSTALLATION_ID",
    );
    expect(() =>
      loadConfig({ ...BASE_ENV, ...GITHUB_ENV, GITHUB_APP_REPOSITORY: "not-a-pair" }),
    ).toThrow("GITHUB_APP_REPOSITORY");
    expect(() =>
      loadConfig({ ...BASE_ENV, ...GITHUB_ENV, GITHUB_APP_PRIVATE_KEY: "x".repeat(40) }),
    ).toThrow("valid PEM private key");
  });

  it("keeps the App private key distinct from every other credential authority", () => {
    expect(() =>
      loadConfig({
        ...BASE_ENV,
        ...GITHUB_ENV,
        ROOM_TOKEN_SECRET: PRIVATE_KEY,
      }),
    ).toThrow("ROOM_TOKEN_SECRET and GITHUB_APP_PRIVATE_KEY must use distinct secrets");
  });

  it("treats Compose's all-blank optional bundle as disabled", () => {
    expect(
      loadConfig({
        ...BASE_ENV,
        GITHUB_APP_ID: "",
        GITHUB_APP_INSTALLATION_ID: "",
        GITHUB_APP_PRIVATE_KEY: "",
        GITHUB_APP_REPOSITORY: "",
      }).githubApp,
    ).toBeUndefined();
  });
});
