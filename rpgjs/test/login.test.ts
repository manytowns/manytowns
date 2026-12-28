import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { addLogin } from "../src/server/login.ts";

test("logging out makes the game forget the player before the sign-in itself ends", () => {
  const routes = new Map<string, (request: unknown, reply: unknown) => void>();
  const app = { get: (path: string, answer: never) => routes.set(path, answer) };
  const logOutUrl = "https://auth.example.net/flows/-/default/invalidation/";
  const settings = { playUrl: "https://play.example.net", logOutUrl, login: {} };
  addLogin(app as never, settings as never, { read: () => undefined } as never, async () => {});

  const done: unknown[][] = [];
  const note =
    (name: string) =>
    (...given: unknown[]) => {
      done.push([name, ...given]);
      return reply;
    };
  const reply = {
    set: note("set"),
    clearCookie: note("clearCookie"),
    redirect: note("redirect"),
  };
  routes.get("/log-out")?.({}, reply);

  assert.deepEqual(done.slice(1), [
    ["clearCookie", "do-session"],
    ["redirect", 303, logOutUrl],
  ]);
});

test("somebody goes by their address, or by their account where people sign up with an address", async (t) => {
  const answers: Record<string, unknown> = {
    "/.well-known/openid-configuration": {
      authorization_endpoint: "https://auth.example.net/authorize",
      token_endpoint: "https://auth.example.net/token",
      userinfo_endpoint: "https://auth.example.net/userinfo",
    },
    "/token": { access_token: "a" },
    "/userinfo": { sub: "account-1", email: "tess@example.net" },
  };
  t.mock.method(globalThis, "fetch", async (to: string | URL) =>
    Response.json(answers[new URL(to).pathname]),
  );
  const told: unknown[] = [];
  const whoIs = async (byAccount: boolean) => {
    const routes = new Map<string, (request: unknown, reply: unknown) => Promise<void>>();
    const app = { get: (path: string, answer: never) => routes.set(path, answer) };
    const login = { issuer: "https://auth.example.net", id: "i", secret: "s", byAccount };
    const kept = new Map<string, unknown>([["do-login", { state: "x", verifier: "v", room: "/" }]]);
    const cookies = {
      read: (_request: unknown, name: string) => kept.get(name),
      write: (_reply: unknown, name: string, value: unknown) => kept.set(name, value),
    };
    const settings = { playUrl: "https://play.example.net", logOutUrl: "", login };
    addLogin(app as never, settings as never, cookies as never, async (account) => {
      told.push(account);
    });
    const reply = { clearCookie: () => reply, redirect: () => reply };
    await routes.get("/openid-callback")!({ query: { code: "c", state: "x" } }, reply);
    return kept.get("do-session");
  };
  assert.deepEqual(await whoIs(false), { who: "tess@example.net" });
  assert.deepEqual(told, []);
  assert.deepEqual(await whoIs(true), { who: "account-1" });
  assert.deepEqual(told, [{ sub: "account-1", email: "tess@example.net" }]);
});

test("the server asks the sign-in straight, and names the address people know it by", async (t) => {
  const asked: [string, unknown][] = [];
  t.mock.method(globalThis, "fetch", async (to: URL, { headers }: { headers: unknown }) => {
    asked.push([String(to), headers]);
    return Response.json({ authorization_endpoint: "https://auth.example.net/authorize" });
  });
  const routes = new Map<string, (request: unknown, reply: unknown) => Promise<void>>();
  const app = { get: (path: string, answer: never) => routes.set(path, answer) };
  const login = {
    issuer: "https://auth.example.net/game",
    internal: "http://sign-in:9000",
    id: "i",
  };
  const settings = { playUrl: "https://play.example.net", logOutUrl: "", login };
  addLogin(app as never, settings as never, { write: () => {} } as never, async () => {});
  let sent = "";
  await routes.get("/login-screen")!(
    { query: {} },
    { redirect: (_code: number, to: string) => (sent = to) },
  );
  assert.deepEqual(asked, [
    [
      "http://sign-in:9000/game/.well-known/openid-configuration",
      { "x-forwarded-host": "auth.example.net", "x-forwarded-proto": "https" },
    ],
  ]);
  assert.match(sent, /^https:\/\/auth\.example\.net\/authorize\?/u);
});

test("the game looks for the sign-in where the blueprint puts it, whatever the client ID is", () => {
  const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const issuer = /OPENID_CLIENT_ISSUER: .*\/application\/o\/(.+)\/$/mu.exec(
    read("docker-compose.yml"),
  );
  const [, application] = read("infra/authentik/blueprints/play-oidc.yaml").split(
    "authentik_core.application",
  );
  const slugs = [...application!.matchAll(/^ +slug: (.+)$/gmu)].map(([, slug]) => slug);
  assert.deepEqual(slugs, [issuer?.[1], issuer?.[1]]);
});
