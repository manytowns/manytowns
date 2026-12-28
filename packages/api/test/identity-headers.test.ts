import type { FastifyRequest } from "fastify";
import { describe, expect, it } from "vitest";
import { identityFromHeaders } from "../src/identity.ts";
import { TEST_PROXY_ASSERTION_TOKEN } from "./internal-secret-fixture.ts";

function request(headers: Record<string, string | string[] | undefined>): FastifyRequest {
  return { headers } as unknown as FastifyRequest;
}

describe("identityFromHeaders proxy assertion", () => {
  const identityHeaders = {
    "x-authentik-uid": "stable-sub",
    "x-authentik-email": "player@example.test",
    "x-authentik-username": "player",
  };

  it("accepts Authentik identity only with the exact proxy assertion", () => {
    expect(
      identityFromHeaders(
        request({
          ...identityHeaders,
          "x-manytowns-proxy-assertion": TEST_PROXY_ASSERTION_TOKEN,
        }),
        TEST_PROXY_ASSERTION_TOKEN,
      ),
    ).toEqual({
      sub: "stable-sub",
      email: "player@example.test",
      username: "player",
      outsideId: null,
      authenticatedAt: null,
    });
  });

  it("normalizes email, and passes over an id no game of ours asks for", () => {
    const identity = identityFromHeaders(
      request({
        ...identityHeaders,
        "x-authentik-email": "  Player@Example.Test ",
        "x-authentik-mt-user-id": "16073",
        "x-manytowns-proxy-assertion": TEST_PROXY_ASSERTION_TOKEN,
      }),
      TEST_PROXY_ASSERTION_TOKEN,
    );
    expect(identity).toMatchObject({ email: "player@example.test", outsideId: null });
  });

  it.each([
    ["missing", undefined],
    ["wrong", "wrong-proxy-assertion-token-000000000000"],
    ["array-valued", [TEST_PROXY_ASSERTION_TOKEN]],
  ])("rejects an otherwise valid identity with a %s assertion", (_name, assertion) => {
    expect(
      identityFromHeaders(
        request({ ...identityHeaders, "x-manytowns-proxy-assertion": assertion }),
        TEST_PROXY_ASSERTION_TOKEN,
      ),
    ).toBeNull();
  });

  it("still requires Authentik's stable UID", () => {
    expect(
      identityFromHeaders(
        request({ "x-manytowns-proxy-assertion": TEST_PROXY_ASSERTION_TOKEN }),
        TEST_PROXY_ASSERTION_TOKEN,
      ),
    ).toBeNull();
  });

  it("keeps optional email and username behavior", () => {
    expect(
      identityFromHeaders(
        request({
          "x-manytowns-proxy-assertion": TEST_PROXY_ASSERTION_TOKEN,
          "x-authentik-uid": "stable-sub",
        }),
        TEST_PROXY_ASSERTION_TOKEN,
      ),
    ).toEqual({
      sub: "stable-sub",
      email: "",
      username: "",
      outsideId: null,
      authenticatedAt: null,
    });
  });

  it("extracts matching Authentik auth_time as session-freshness evidence", () => {
    const payload = Buffer.from(
      JSON.stringify({ sub: "stable-sub", auth_time: 1_784_779_200 }),
      "utf8",
    ).toString("base64url");
    const identity = identityFromHeaders(
      request({
        ...identityHeaders,
        "x-authentik-jwt": `header.${payload}.proxy-verified-signature`,
        "x-manytowns-proxy-assertion": TEST_PROXY_ASSERTION_TOKEN,
      }),
      TEST_PROXY_ASSERTION_TOKEN,
    );
    expect(identity?.authenticatedAt).toEqual(new Date(1_784_779_200_000));
  });

  it.each([
    "not-a-jwt",
    `header.${Buffer.from(JSON.stringify({ sub: "other-sub", auth_time: 1_784_779_200 })).toString("base64url")}.signature`,
    `header.${Buffer.from(JSON.stringify({ sub: "stable-sub", auth_time: "now" })).toString("base64url")}.signature`,
  ])("does not accept malformed or mismatched JWT freshness evidence", (jwt) => {
    const identity = identityFromHeaders(
      request({
        ...identityHeaders,
        "x-authentik-jwt": jwt,
        "x-manytowns-proxy-assertion": TEST_PROXY_ASSERTION_TOKEN,
      }),
      TEST_PROXY_ASSERTION_TOKEN,
    );
    expect(identity?.authenticatedAt).toBeNull();
  });
});
