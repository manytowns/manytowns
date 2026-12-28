import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import express from "express";
import { sealedCookies } from "../src/server/cookies.ts";
import { addHostLogin } from "../src/server/host-login.ts";

const PLAY = "http://play.farm.localhost";
const APP = "http://app.farm.localhost";
const PASSWORD = "a long enough password";
let now = Date.now();

const stops: (() => void)[] = [];
after(() => stops.forEach((stop) => stop()));

/** A world with a host, and a browser on its two addresses. */
async function start(password = PASSWORD) {
  const app = express();
  const cookies = sealedCookies("the secret of this world", false);
  const settings = {
    ...{ playUrl: PLAY, pagesUrl: APP, siteName: "Ada's Farm", logOutUrl: `${APP}/host-out` },
    sessionSecret: "the secret of this world",
    host: {
      ...{ email: "ada@example.com", password },
      openPages: (path: string) => path === "/chat/panel",
    },
  };
  const login = addHostLogin(app, settings as never, cookies, () => now);
  app.get("/guest", (_request, reply) => {
    login.begin(reply, {
      who: "guest:http://play.city.localhost:1",
      home: "http://play.city.localhost/~/a",
    });
    reply.send("in");
  });
  const server = app.listen(0);
  stops.push(() => server.close());
  await new Promise((done) => server.once("listening", done));
  const { port } = server.address() as AddressInfo;
  return port;
}
function browser(
  port: number,
  jars: Record<string, Map<string, string>> = { play: new Map(), app: new Map() },
) {
  return async (url: string, { form, headers = {} }: { form?: object; headers?: object } = {}) => {
    const { host, pathname, search } = new URL(url);
    const jar = jars[host.split(".")[0]!]!;
    const answer = await fetch(`http://127.0.0.1:${port}${pathname}${search}`, {
      redirect: "manual",
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), ...headers },
      ...(form && { method: "POST", body: new URLSearchParams({ ...form }) }),
    });
    for (const set of answer.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/u.exec(set)!;
      if (value) jar.set(name!, value);
      else jar.delete(name!);
    }
    return {
      code: answer.status,
      to: answer.headers.get("location"),
      who: answer.headers.get("x-authentik-email"),
      text: await answer.text(),
    };
  };
}
type Browser = ReturnType<typeof browser>;
const logIn = (go: Browser, password: string, origin = PLAY) =>
  go(`${PLAY}/login-screen`, { form: { password, playUri: "/" }, headers: { origin } });
const asks = (go: Browser, uri: string, method = "GET") =>
  go(`${APP}/host-check`, { headers: { "x-forwarded-uri": uri, "x-forwarded-method": method } });

test("the host logs in once, and is known on both addresses", async () => {
  const go = browser(await start());
  const first = await asks(go, "/manager/maps?q=1");
  assert.equal(first.to, `${PLAY}/to-pages?go=%2Fmanager%2Fmaps%3Fq%3D1`);
  const toLogin = await go(first.to!);
  assert.match(toLogin.to!, /^\/login-screen\?/u);

  assert.equal((await logIn(go, "wrong")).code, 403);
  assert.equal((await logIn(go, PASSWORD, "https://elsewhere.example")).code, 403);
  assert.equal((await go(first.to!)).to, toLogin.to);
  assert.equal((await logIn(go, PASSWORD)).code, 303);

  const note = (await go(first.to!)).to!;
  assert.equal(new URL(note).origin, APP);
  assert.equal((await go(note)).to, `${APP}/manager/maps?q=1`);
  const known = await asks(go, "/manager/maps");
  assert.deepEqual([known.code, known.who], [200, "ada@example.com"]);

  await go(`${APP}/host-out`);
  assert.equal((await asks(go, "/manager/maps")).code, 303);
});

test("a guest loads what the town shows in itself, and none of the host's pages", async () => {
  const go = browser(await start());
  await go(`${PLAY}/guest`);
  const open = await asks(go, "/chat/panel");
  assert.deepEqual([open.code, open.who], [200, null]);
  assert.equal((await asks(go, "/chat/panel/../../manager")).code, 303);
  const refused = await go(`${PLAY}/to-pages?go=/manager`);
  assert.equal(refused.code, 403);
  assert.match(refused.text, /You are a guest in Ada&#39;s Farm|You are a guest in Ada's Farm/u);
});

test("nothing leads to another site, and what was typed into a form isn't sent on", async () => {
  const go = browser(await start());
  await logIn(go, PASSWORD);
  for (const away of ["https://elsewhere.example/", "//elsewhere.example", "javascript:alert(1)"]) {
    const { to } = await go(`${PLAY}/to-pages?${new URLSearchParams({ go: away })}`);
    assert.match(to!, new RegExp(`^${APP}/host-in\\?go=%2F&`, "u"), away);
  }
  const bad = await go(`${APP}/host-in?go=/manager&pass=made-up`);
  assert.equal(bad.to, `${APP}/manager`);
  assert.equal((await asks(go, "/manager")).code, 303);
  assert.equal((await asks(go, "/manager/x", "POST")).to, `${PLAY}/to-pages?go=%2F`);
});

test("a new password logs the host out everywhere", async () => {
  const jars = { play: new Map(), app: new Map() };
  const go = browser(await start(), jars);
  await logIn(go, PASSWORD);
  await go((await go(`${PLAY}/to-pages?go=/manager`)).to!);
  assert.equal((await asks(go, "/manager")).code, 200);

  const same = browser(await start("another password altogether"), jars);
  assert.equal((await asks(same, "/manager")).code, 303);
  assert.match((await same(`${PLAY}/to-pages?go=/manager`)).to!, /^\/login-screen/u);
});

test("guessing stops after a while, and an hour later the host can try again", async () => {
  const go = browser(await start());
  for (let one = 0; one < 100; one += 1) await logIn(go, `guess ${one}`);
  assert.equal((await logIn(go, PASSWORD)).code, 429);
  now += 61 * 60_000;
  assert.equal((await logIn(go, PASSWORD)).code, 303);
});
