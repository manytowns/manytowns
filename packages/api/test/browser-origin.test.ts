import { describe, expect, it } from "vitest";
import { canonicalBrowserOrigin, isTrustedBrowserRequest } from "../src/browser-origin.ts";

const APP_ORIGIN = "https://app.example.test";

describe("canonical browser origin configuration", () => {
  it("normalizes a public app URL to its serialized browser origin", () => {
    expect(
      canonicalBrowserOrigin("https://APP.example.test:443/characters?source=config#section"),
    ).toBe(APP_ORIGIN);
    expect(canonicalBrowserOrigin("https://app.example.test:8443/characters")).toBe(
      "https://app.example.test:8443",
    );
  });

  it.each([
    ["relative URL", "/characters"],
    ["unsupported protocol", "file:///tmp/app"],
    ["credential-bearing URL", "https://user:secret@app.example.test"],
    ["malformed URL", "not a URL"],
    ["opaque null URL", "null"],
  ])("rejects a %s", (_case, publicUrl) => {
    expect(() => canonicalBrowserOrigin(publicUrl)).toThrow(TypeError);
  });
});

describe("browser request origin policy", () => {
  it.each(["GET", "HEAD", "OPTIONS"])("allows safe %s requests without provenance", (method) => {
    expect(isTrustedBrowserRequest(method, {}, APP_ORIGIN)).toBe(true);
  });

  it("allows a POST with the exact app Origin", () => {
    expect(isTrustedBrowserRequest("POST", { origin: APP_ORIGIN }, APP_ORIGIN)).toBe(true);
  });

  it.each([
    ["foreign", "https://attacker.example"],
    ["lookalike host", "https://app.example.test.attacker.example"],
    ["wrong scheme", "http://app.example.test"],
    ["wrong port", "https://app.example.test:444"],
    ["explicit default port", "https://app.example.test:443"],
    ["trailing slash", "https://app.example.test/"],
    ["path-bearing value", "https://app.example.test/characters"],
    ["query-bearing value", "https://app.example.test?source=form"],
    ["fragment-bearing value", "https://app.example.test#form"],
    ["non-canonical host casing", "https://APP.example.test"],
    ["credential-bearing value", "https://user@app.example.test"],
    ["unsupported protocol", "file:///tmp/form"],
    ["comma-joined duplicate value", `${APP_ORIGIN}, ${APP_ORIGIN}`],
    ["malformed value", "not a URL"],
    ["opaque null origin", "null"],
    ["empty value", ""],
  ])("rejects a POST with a %s Origin", (_case, origin) => {
    expect(isTrustedBrowserRequest("POST", { origin }, APP_ORIGIN)).toBe(false);
  });

  it.each([[[APP_ORIGIN]], [[APP_ORIGIN, APP_ORIGIN]]])(
    "rejects array-valued or duplicate Origin headers",
    (origin) => {
      const headers = { origin } as unknown as Parameters<typeof isTrustedBrowserRequest>[1];
      expect(isTrustedBrowserRequest("POST", headers, APP_ORIGIN)).toBe(false);
    },
  );

  it("uses a same-origin Referer only when Origin is absent", () => {
    expect(
      isTrustedBrowserRequest(
        "POST",
        { referer: `${APP_ORIGIN}/characters/123/appearance?from=roster` },
        APP_ORIGIN,
      ),
    ).toBe(true);
  });

  it.each([
    ["foreign", "https://attacker.example/form"],
    ["lookalike host", "https://app.example.test.attacker.example/form"],
    ["wrong scheme", "http://app.example.test/form"],
    ["wrong port", "https://app.example.test:444/form"],
    ["malformed value", "not a URL"],
    ["opaque null value", "null"],
    ["empty value", ""],
  ])("rejects a POST whose Referer fallback is %s", (_case, referer) => {
    expect(isTrustedBrowserRequest("POST", { referer }, APP_ORIGIN)).toBe(false);
  });

  it("rejects a POST when both Origin and Referer are absent", () => {
    expect(isTrustedBrowserRequest("POST", {}, APP_ORIGIN)).toBe(false);
  });

  it("does not let a same-origin Referer rescue an explicit foreign Origin", () => {
    expect(
      isTrustedBrowserRequest(
        "POST",
        {
          origin: "https://attacker.example",
          referer: `${APP_ORIGIN}/characters`,
        },
        APP_ORIGIN,
      ),
    ).toBe(false);
  });

  it("ignores a foreign Referer when an explicit same-origin Origin is present", () => {
    expect(
      isTrustedBrowserRequest(
        "POST",
        {
          origin: APP_ORIGIN,
          referer: "https://attacker.example/form",
        },
        APP_ORIGIN,
      ),
    ).toBe(true);
  });
});
