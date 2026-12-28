import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import express from "express";
import { addressReader } from "../src/server/addresses.ts";
import { sealedCookies } from "../src/server/cookies.ts";
import { addCrossing } from "../src/server/crossing.ts";
import { forgetWhenAsked, isCopy, readFolders } from "../src/server/forget-rooms.ts";
import { addHostLogin } from "../src/server/host-login.ts";
import { sessions } from "../src/server/login.ts";
import type { VisitorsPage } from "../src/server/platform.ts";
import { addVisitors } from "../src/server/visitors.ts";
import { roomId } from "../src/world/room.ts";

const PAGE: VisitorsPage = {
  welcome: "Ten minutes in a <small> town.",
  pick: {
    question: "Who are you?",
    choices: [
      { id: "miller", name: "Millers" },
      { id: "cook", name: "Cooks", about: "They feed the town." },
    ],
  },
  ...{ name: "Ash", me: null, full: null },
};

async function start(
  change: { page?: VisitorsPage | null; host?: boolean; worlds?: object[]; css?: boolean } = {},
) {
  const app = express();
  const server = app.listen(0, "127.0.0.1");
  after(() => server.close());
  await new Promise((go) => server.once("listening", go));
  const playUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const says = {
    page: change.page === undefined ? PAGE : change.page,
    letIn: { who: "visitor:one" } as object,
  };
  const asked: any[] = [];
  const cookies = sealedCookies("secret", false);
  const settings = {
    ...{
      playUrl,
      pagesUrl: "http://app.example",
      siteName: "The town",
      trustedProxies: "127.0.0.1",
    },
    ...{ logOutUrl: "https://auth.example/out", sessionSecret: "secret" },
    ...(change.host && {
      host: {
        email: "ada@example.com",
        password: "a long enough password",
        openPages: () => false,
      },
    }),
  } as never;
  const signIn = express.Router();
  const login = change.host
    ? addHostLogin(signIn, settings, cookies)
    : sessions(signIn, cookies, "https://auth.example/out");
  const visitors = addVisitors(
    app,
    settings,
    login,
    {
      visitorsPage: async (what) => (asked.push(what), says.page),
      letVisitorIn: async (what) => (asked.push(what), says.letIn as never),
    },
    { file: () => (change.css ? { path: "/try.css", type: "text/css" } : undefined) },
  );
  addCrossing(
    app,
    settings,
    cookies,
    login,
    { welcomed: async () => change.worlds ?? [] } as never,
    visitors,
  );
  signIn.get("/login-screen", (_request, reply) => reply.send("the sign-in"));
  app.use(signIn);
  app.get("/test-sign-in", (_request, reply) => {
    login.remember(reply, { who: "tess@example.com" }, 60);
    reply.send("in");
  });
  app.get("/who", (request, reply) => {
    visitors.stay(request, reply);
    reply.send(login.who(request) ?? "nobody");
  });
  let cookie = "";
  const go = async (path: string, form?: object, headers: object = { origin: playUrl }) => {
    const answer = await fetch(playUrl + path, {
      redirect: "manual",
      headers: { cookie, "x-forwarded-for": "198.51.100.7", ...headers },
      ...(form && { method: "POST", body: new URLSearchParams({ ...form }) }),
    });
    for (const line of answer.headers.getSetCookie()) cookie = line.split(";")[0]!;
    return {
      code: answer.status,
      to: answer.headers.get("location"),
      set: answer.headers.getSetCookie(),
      text: await answer.text(),
    };
  };
  return { go, says, asked };
}

test("a game gives the page its own style, and its choices pictures", async () => {
  const plain = await (await start()).go("/try");
  assert.doesNotMatch(plain.text, /try\.css|<img/u);
  const [first, second] = PAGE.pick!.choices;
  const choices = [{ ...first!, picture: "try/the mill #1.png" }, second!];
  const page = { ...PAGE, pick: { ...PAGE.pick!, choices } };
  const { go, says } = await start({ css: true, page });
  const styled = (await go("/try")).text;
  assert.match(styled, /<\/style>\s*<link rel="stylesheet" href="\/theme\/try\.css">/u);
  assert.match(styled, /<body class="try">/u);
  assert.match(styled, /data-choice="miller"/u);
  assert.equal(styled.match(/<img/gu)?.length, 1);
  assert.match(styled, /<img src="\/theme\/try\/the%20mill%20%231\.png" alt="">/u);
  says.page = { ...page, full: "Come back later." };
  assert.match((await go("/try")).text, /theme\/try\.css/u);
});

test("somebody comes in from the page, to the room they asked for, and is remembered", async () => {
  const { go, asked } = await start();
  const page = await go("/try?room=/~/maps/square.wam%23well");
  assert.match(page.text, /Ten minutes in a &lt;small&gt; town\./u);
  assert.match(page.text, /value="Ash"/u);
  assert.match(page.text, /value="miller" checked/u);
  assert.match(page.text, /They feed the town\./u);
  const form = { room: "/~/maps/square.wam#well", name: "Tess", choice: "cook" };
  const inside = await go("/try", form);
  assert.equal(inside.code, 303);
  assert.equal(inside.to, "/~/maps/square.wam#well");
  assert.deepEqual(asked.at(-1), { address: "198.51.100.7", name: "Tess", choice: "cook" });
  const again = await go("/who");
  assert.equal(again.text, "visitor:one");
  assert.equal(again.set.length, 1);
});

test("nobody is sent to another site, and no other site's page can send the form", async () => {
  const { go, asked } = await start();
  for (const room of ["https://elsewhere.example/~/a", "//elsewhere.example/~/a", "/leave?to=x"]) {
    assert.equal((await go("/try", { room, name: "Tess" })).to, "/", room);
  }
  asked.length = 0;
  const forged = await go("/try", { name: "Tess" }, { origin: "https://elsewhere.example" });
  assert.equal(forged.code, 403);
  assert.deepEqual(asked, []);
});

test("somebody who was here goes on as who they were, or starts over", async () => {
  const { go, says, asked } = await start();
  await go("/try", { name: "Tess" });
  // Also while nobody new can come in.
  says.page = { ...PAGE, me: "Tess <3", full: "Later." };
  const back = await go("/try?room=/~/maps/square.wam");
  assert.equal(asked.at(-1).who, "visitor:one");
  assert.match(back.text, /href="\/~\/maps\/square\.wam">Go on as Tess &lt;3/u);
  assert.match((await go("/try?new=1")).text, /Later\./u);
  assert.equal((await go("/log-out")).to, "/");
  assert.equal((await go("/who")).text, "nobody");
});

test("says so when it is full, and lets nobody in", async () => {
  const { go, says } = await start({ page: { ...PAGE, full: "Come back at noon." } });
  const page = await go("/try");
  assert.equal(page.code, 429);
  assert.match(page.text, /Come back at noon\./u);
  says.letIn = { title: "It's full right now", refused: "Come back at noon." };
  assert.equal((await go("/try", { name: "Tess" })).code, 429);
  assert.equal((await go("/who")).text, "nobody");
});

test("whoever has an account goes on with it", async () => {
  const { go, asked } = await start();
  await go("/test-sign-in");
  assert.equal((await go("/try?room=/~/a")).to, "/~/a");
  assert.equal((await go("/try", { room: "/~/a", name: "Tess" })).to, "/~/a");
  assert.deepEqual(asked, []);
  assert.equal((await go("/who")).text, "tess@example.com");
});

test("the way in is offered beside the log-in, only where the game has it on", async () => {
  const { go } = await start();
  const ways = await go("/login-screen?playUri=/~/maps/square.wam");
  assert.match(ways.text, /class="main" href="\/try\?room=[^"]+">Try it without an account/u);
  assert.match(ways.text, /Ten minutes in a &lt;small&gt; town\./u);
  assert.equal((await go("/login-screen?here=1")).text, "the sign-in");

  const off = await start({ page: null });
  assert.equal((await off.go("/login-screen")).text, "the sign-in");
  assert.equal((await off.go("/try")).code, 404);

  const world = { address: "https://farm.example", name: "The farm" };
  const both = await (await start({ worlds: [world] })).go("/login-screen");
  assert.match(both.text, /<a href="\/visit[^"]+">Come in from The farm/u);
});

test("works in a world with only a host, whose own pages stay shut", async () => {
  const { go } = await start({ host: true });
  assert.match((await go("/login-screen")).text, /I run this world/u);
  await go("/try", { name: "Tess" });
  assert.equal((await go("/who")).text, "visitor:one");
  const pages = await go("/to-pages");
  assert.equal(pages.code, 403);
  assert.match(pages.text, /You are visiting The town without an account/u);
});

test("tells households apart by the address our own servers vouch for", () => {
  const read = addressReader("203.0.113.0/24, 172.17.0.1");
  const from = (forwarded: string | undefined, peer = "::ffff:172.18.0.2") =>
    read({ headers: { "x-forwarded-for": forwarded }, socket: { remoteAddress: peer } } as never);
  assert.equal(from("198.51.100.7"), "198.51.100.7");
  // What the browser wrote itself stands before what our servers add.
  assert.equal(from("192.0.2.66, 198.51.100.7, 203.0.113.9, 172.17.0.1"), "198.51.100.7");
  assert.equal(from(undefined, "198.51.100.7"), "198.51.100.7");
  assert.equal(from("2001:db8:1:2:aaaa::1"), from("2001:0db8:1:2::9"));
  assert.notEqual(from("2001:db8:1:2::1"), from("2001:db8:1:3::1"));
  assert.equal(from("2001:db8::1"), "2001:db8:0:0");
  // Everybody seems to come from here: it says nothing about any of them.
  for (const own of ["172.20.0.1", "10.1.2.3", "fd00::1", "nonsense", undefined])
    assert.equal(from(own), null, own);
});

test("only copies can be forgotten, and only by our own server", async () => {
  const folder = "maps/visits/0b0e8f8e-0000-4000-8000-000000000001/";
  assert.deepEqual(readFolders({ under: [folder] }), [roomId(folder)]);
  for (const under of [
    ["maps/"],
    ["maps/visits/"],
    [`${folder}maps/`],
    [7],
    "maps/visits/a/",
    null,
  ])
    assert.equal(readFolders({ under }), null);
  assert.ok(isCopy(roomId(`${folder}maps/square.wam`)));
  assert.ok(!isCopy(roomId("maps/square.wam")));

  const app = express();
  const gone: boolean[] = [];
  forgetWhenAsked(app, { apiToken: "token" }, (isGone) => {
    gone.push(isGone(roomId(`${folder}maps/square.wam`)), isGone(roomId("maps/square.wam")));
  });
  const server = app.listen(0, "127.0.0.1");
  after(() => server.close());
  await new Promise((go) => server.once("listening", go));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/forget-rooms`;
  const ask = (authorization: string) =>
    fetch(url, {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ under: [folder] }),
    });
  assert.equal((await ask("wrong")).status, 401);
  assert.deepEqual(gone, []);
  assert.equal((await ask("token")).status, 204);
  assert.deepEqual(gone, [true, false]);
});
