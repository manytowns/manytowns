import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import express from "express";
import { sealedCookies } from "../src/server/cookies.ts";
import { addCrossing } from "../src/server/crossing.ts";
import { addLogin } from "../src/server/login.ts";
import { giveTicket } from "../src/server/visits.ts";

/** A world on this computer. The pass is only words here: what one is worth is the platform's. */
async function world(siteName: string) {
  const app = express();
  const server = app.listen(0, "127.0.0.1");
  after(() => server.close());
  await new Promise((go) => server.once("listening", go));
  const playUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cookies = sealedCookies(siteName, false);
  const logOutUrl = "https://auth.example.net/out";
  const settings = { playUrl, siteName, logOutUrl, login: { issuer: "https://auth.example.net" } };
  const says = {
    leave: (async () => ({ refused: "No.", title: "No way" })) as (asked: any) => Promise<any>,
    welcomed: (async () => []) as () => Promise<{ address: string; name: string }[]>,
    arrive: (async () => ({ refused: "No.", title: "Bad pass" })) as (asked: any) => Promise<any>,
    invited: (async () => false) as (code: string) => Promise<boolean>,
  };
  const asked: any[] = [];
  const signIn = express.Router();
  const login = addLogin(signIn, settings as never, cookies, async () => {});
  addCrossing(app, settings as never, cookies, login, {
    leave: (what) => (asked.push(what), says.leave(what)),
    welcomed: () => says.welcomed(),
    arrive: (what) => (asked.push(what), says.arrive(what)),
    invited: (code) => says.invited(code),
  });
  signIn.stack.find(({ route }) => route?.path === "/login-screen")!.route!.stack[0]!.handle = ((
    _request: unknown,
    reply: express.Response,
  ) => reply.send("the sign-in")) as never;
  app.use(signIn);
  // As the sign-in would, for whoever has an account.
  app.get("/test-sign-in", (_request, reply) => {
    cookies.write(reply, "do-session", { who: "tess@example.net" }, 60);
    reply.send("in");
  });
  return { url: playUrl, says, asked };
}

/** Keeps cookies for each site, and shows each step instead of following it. */
function browser() {
  const jars = new Map<string, Map<string, string>>();
  return async (address: string, { form, ...rest }: RequestInit & { form?: object } = {}) => {
    const { origin } = new URL(address);
    const jar = jars.get(origin) ?? new Map<string, string>();
    jars.set(origin, jar);
    const headers = new Headers(rest.headers);
    headers.set("cookie", [...jar].map(([name, value]) => `${name}=${value}`).join("; "));
    if (form) headers.set("content-type", "application/x-www-form-urlencoded");
    const answer = await fetch(address, {
      ...{ redirect: "manual", ...rest, headers },
      ...(form && { method: "POST", body: new URLSearchParams(form as never) }),
    });
    for (const line of answer.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/u.exec(line)!;
      if (value) jar.set(name!, decodeURIComponent(value));
      else jar.delete(name!);
    }
    const to = answer.headers.get("location");
    return {
      status: answer.status,
      headers: answer.headers,
      to: to ? new URL(to, address) : undefined,
      text: await answer.text(),
    };
  };
}

test("somebody walks to another world, and home again to the room they left", async () => {
  const [town, farm] = [await world("The town"), await world("Ada's farm")];
  const go = browser();
  await go(`${town.url}/test-sign-in`);
  town.says.leave = async ({ to, state, from, hasAgreed }) => {
    if (state) return { go: `${farm.url}/arrive?pass=for-${state}` };
    if (!hasAgreed) return { ask: { address: farm.url, name: "Ada's <farm>", runBy: "Ada" } };
    const { pathname } = new URL(to);
    return {
      go: `${farm.url}/visit?${new URLSearchParams({ from: town.url, room: pathname, back: from })}`,
    };
  };
  farm.says.welcomed = async () => [{ address: town.url, name: "The town" }];
  farm.says.arrive = async ({ from, state, pass }) =>
    from === town.url && pass === `for-${state}` ? { who: "guest:x" } : { refused: "", title: "" };

  // The page of the game asks first, from the room the ticket is for.
  const visit = { who: "tess@example.net", address: `${town.url}/~/maps/square.wam`, room: "r" };
  const { ticket } = giveTicket(visit as never);
  const asked = await go(`${town.url}/leave`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: `${farm.url}/~/maps/barn.wam`, ticket }),
  });
  const warning = await go(town.url + JSON.parse(asked.text).go);
  assert.match(warning.text, /Ada's &lt;farm&gt;/u);
  assert.match(warning.text, /href="\/~\/maps\/square\.wam">Stay here/u);
  assert.equal(warning.headers.get("cache-control"), "no-store");
  assert.match(warning.headers.get("content-security-policy")!, /frame-ancestors 'none'/u);

  const form = { to: `${farm.url}/~/maps/barn.wam`, from: "/~/maps/square.wam" };
  // Another site's page can't say yes for them.
  const forged = await go(`${town.url}/leave/yes`, { form, headers: { origin: farm.url } });
  assert.equal(forged.status, 403);
  const yes = await go(`${town.url}/leave/yes`, { form, headers: { origin: town.url } });
  assert.equal(yes.to?.origin, farm.url);
  const visited = await go(yes.to!.href);
  assert.equal(visited.to?.pathname, "/leave");
  assert.equal(visited.to?.searchParams.get("to"), `${farm.url}/~/maps/barn.wam`);
  const passed = await go(visited.to!.href);
  const arrived = await go(passed.to!.href);
  assert.equal(arrived.to?.href, `${farm.url}/~/maps/barn.wam`);
  // The same link once more, or in another browser, opens nothing.
  assert.equal((await go(passed.to!.href)).status, 403);
  assert.equal((await browser()(passed.to!.href)).status, 403);

  farm.says.leave = async ({ who, to }) => (assert.equal(who, "guest:x"), { go: to });
  const home = await go(`${farm.url}/leave?to=${encodeURIComponent(`${town.url}/`)}`);
  assert.equal(home.to?.href, `${town.url}/~/maps/square.wam`);
  const other = await go(
    `${farm.url}/leave?to=${encodeURIComponent(`${town.url}/~/maps/mill.wam`)}`,
  );
  assert.equal(other.to?.pathname, "/~/maps/mill.wam");
  const out = await go(`${farm.url}/log-out`);
  assert.equal(out.to?.href, `${town.url}/~/maps/square.wam`);
});

test("a visit is only from a world that is welcome, and to rooms", async () => {
  const farm = await world("The farm");
  const go = browser();
  const town = "https://play.town.example";
  assert.equal((await go(`${farm.url}/visit?from=${town}`)).status, 403);
  farm.says.welcomed = async () => [{ address: town, name: "The town" }];
  const query = { from: town, room: "https://evil.example/~/x", back: "//evil.example/~/x" };
  const { to } = await go(`${farm.url}/visit?${new URLSearchParams(query)}`);
  assert.equal(to?.origin, town);
  assert.equal(to?.searchParams.get("to"), `${farm.url}/`);
  assert.equal(to?.searchParams.get("from"), null);
});

test("the sign-in offers the worlds that are welcome, and is there without them", async () => {
  const farm = await world("The farm");
  const go = browser();
  const room = encodeURIComponent(`${farm.url}/~/maps/barn.wam`);
  assert.equal((await go(`${farm.url}/login-screen?playUri=${room}`)).text, "the sign-in");
  farm.says.welcomed = async () => [{ address: "https://play.town.example", name: "The town" }];
  const { text } = await go(`${farm.url}/login-screen?playUri=${room}`);
  assert.match(text, /Come in from The town/u);
  assert.match(text, /room=%2F%7E%2Fmaps%2Fbarn\.wam/u);
  assert.equal((await go(`${farm.url}/login-screen?here=1`)).text, "the sign-in");
  farm.says.welcomed = () => Promise.reject(new Error("no answer"));
  assert.equal((await go(`${farm.url}/login-screen`)).text, "the sign-in");
});

test("a door that is shut says why, and whoever is signed out signs in and goes on", async () => {
  const town = await world("The town");
  const go = browser();
  const to = "https://play.farm.example/";
  const post = { method: "POST", headers: { "content-type": "application/json" } };
  const body = JSON.stringify({ to, ticket: "none" });
  assert.deepEqual(JSON.parse((await go(`${town.url}/leave`, { ...post, body })).text), {
    signIn: true,
  });
  const out = await go(`${town.url}/leave?to=${encodeURIComponent(to)}&state=abc`);
  assert.equal(out.to?.pathname, "/login-screen");
  const after = new URL(out.to!.searchParams.get("playUri")!, town.url);
  assert.equal(after.pathname, "/leave");
  assert.equal(after.searchParams.get("state"), "abc");
  await go(`${town.url}/test-sign-in`);
  assert.deepEqual(JSON.parse((await go(`${town.url}/leave`, { ...post, body })).text), {
    ...{ refused: "No.", title: "No way" },
  });
  town.says.leave = () => Promise.reject(new Error("down"));
  const down = await go(`${town.url}/leave?to=x`);
  assert.equal(down.status, 502);
  assert.match(down.text, /Try again in a minute/u);
});

test("a place with a password asks for it, and an invite is remembered on the way", async () => {
  const [town, farm] = [await world("The town"), await world("The farm")];
  farm.says.welcomed = async () => [{ address: town.url, name: "The town" }];
  const heard: { password?: string; invite?: string }[] = [];
  farm.says.arrive = async (asked) => {
    heard.push(asked);
    if (asked.password === "red barn") return { who: "guest:x" };
    return { askPassword: { isWrong: asked.password !== undefined, name: "The <farm>" } };
  };
  farm.says.invited = async (code) => code === "good";
  const go = browser();
  assert.equal((await go(`${farm.url}/invite/bad`)).status, 403);
  assert.equal((await go(`${farm.url}/invite/good`)).to?.pathname, "/login-screen");
  assert.match((await go(`${farm.url}/login-screen`)).text, /You're invited to The farm/u);

  await go(`${farm.url}/visit?${new URLSearchParams({ from: town.url })}`);
  const first = await go(`${farm.url}/arrive?pass=p`);
  assert.match(first.text, /The &lt;farm&gt; has a password/u);
  assert.match(first.text, /name="pass" value="p"/u);
  const type = (password: string, origin = farm.url) =>
    go(`${farm.url}/arrive`, { form: { pass: "p", password }, headers: { origin } });
  assert.equal((await type("red barn", town.url)).status, 403);
  assert.match((await type("blue")).text, /isn't it. Try again/u);
  assert.equal((await type("red barn")).status, 303);
  assert.deepEqual(
    heard.map(({ password, invite }) => [password, invite]),
    [
      [undefined, "good"],
      ["blue", "good"],
      ["red barn", "good"],
    ],
  );
  // Once in, both are used up.
  assert.match((await type("red barn")).text, /took too long/u);
});
