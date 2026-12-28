// Walks sign-up, log-in and reset on the local try-out server (see compose.yml here), and
// tries to get past them. Mail goes to Mailpit on this machine, never to a real address.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const AUTH = "http://localhost:9000";
const MAIL = "http://localhost:8025";
const run = Date.now().toString(36);
const at = (name) => `${name}-${run}@example.test`;
const GOOD = "lantern orchard forty-two";

/** Clears the counts of sign-ups whose name is like this. */
const forget = (like) =>
  execFileSync("docker", [
    "compose",
    "-f",
    new URL("compose.yml", import.meta.url).pathname,
    "exec",
    "-T",
    "db",
    "psql",
    "-qU",
    "authentik",
    "-c",
    `DELETE FROM django_postgres_cache_cacheentry WHERE cache_key LIKE '${like}'`,
  ]);

/** One browser: its cookies, and the flow it is in. */
class Browser {
  cookies = new Map();
  async go(url, options = {}) {
    const headers = { ...options.headers };
    if (this.cookies.size) {
      headers.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    }
    const csrf = this.cookies.get("authentik_csrf");
    if (csrf) headers["x-authentik-csrf"] = csrf;
    const answer = await fetch(url, { ...options, headers, redirect: "manual" });
    for (const line of answer.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const cut = pair.indexOf("=");
      this.cookies.set(pair.slice(0, cut), pair.slice(cut + 1));
    }
    return answer;
  }
  async step(options) {
    const url = `${AUTH}/api/v3/flows/executor/${this.flow}/?query=${encodeURIComponent(this.query)}`;
    let answer = await this.go(url, options);
    for (let hops = 0; answer.status === 302 && hops < 10; hops += 1) answer = await this.go(url);
    return answer.json();
  }
  open(flow, query = "") {
    this.flow = flow;
    this.query = query;
    return this.step();
  }
  send(body) {
    return this.step({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }
  async who() {
    const answer = await this.go(`${AUTH}/api/v3/core/users/me/`);
    return answer.ok ? (await answer.json()).user.username : undefined;
  }
  /** Opens a mailed link and passes its "continue" step, as a person would. */
  async follow(link) {
    const url = new URL(link);
    const first = await this.open(
      url.pathname.split("/").filter(Boolean).at(-1),
      url.search.slice(1),
    );
    if (first.component !== "ak-stage-consent") return first;
    return this.send({ component: "ak-stage-consent", token: first.token });
  }
}

const admin = async (path, options = {}) => {
  const answer = await fetch(`${AUTH}/api/v3/${path}`, {
    ...options,
    headers: { authorization: "Bearer tryout-token", "content-type": "application/json" },
  });
  assert.ok(answer.ok, `${path}: ${answer.status} ${answer.ok ? "" : await answer.text()}`);
  return answer.status === 204 ? undefined : answer.json();
};
const account = async (email) =>
  (await admin(`core/users/?username=${encodeURIComponent(email)}`)).results[0];

const mails = async (to) => {
  const found = await (
    await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)
  ).json();
  return found.messages;
};
/** Waits for this address to have had `count` mails; gives the newest, and its link. */
const mail = async (to, count = 1) => {
  for (let tries = 0; tries < 40; tries += 1) {
    const list = await mails(to);
    if (list.length >= count) {
      const full = await (await fetch(`${MAIL}/api/v1/message/${list[0].ID}`)).json();
      return { subject: full.Subject, text: full.Text, link: full.Text.match(/http\S+/)?.[0] };
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new Error(`no mail ${count} for ${to}`);
};

const askToJoin = async (browser, email, over_18 = true) => {
  await browser.open("sign-up");
  return browser.send({ component: "ak-stage-prompt", email, over_18 });
};
const password = (value, again = value) => ({
  component: "ak-stage-prompt",
  password: value,
  password_repeat: again,
});
const logIn = async (email, secret) => {
  const browser = new Browser();
  await browser.open("log-in");
  const answer = await browser.send({
    component: "ak-stage-identification",
    uid_field: email,
    password: secret,
  });
  return { browser, answer, who: await browser.who() };
};
const askToReset = async (email) => {
  const browser = new Browser();
  await browser.open("reset-password");
  return browser.send({ component: "ak-stage-identification", uid_field: email });
};
const join = async (email, secret = GOOD) => {
  await askToJoin(new Browser(), email);
  const browser = new Browser();
  await browser.follow((await mail(email)).link);
  await browser.send(password(secret));
  assert.equal(await browser.who(), email);
};
const words = (challenge) => JSON.stringify(challenge.response_errors ?? challenge);

const checks = {
  "sign-up: address, link, password, logged in": async () => {
    const email = at("tess");
    const first = new Browser();
    const sent = await askToJoin(first, email.toUpperCase());
    assert.equal(sent.component, "ak-stage-email", words(sent));
    const waiting = await account(email);
    assert.equal(waiting.is_active, false);
    assert.equal(waiting.path, "users/email");
    const { link, subject } = await mail(email);
    assert.equal(subject, "Confirm your email");
    const phone = new Browser();
    const choose = await phone.follow(link);
    assert.equal(choose.component, "ak-stage-prompt", words(choose));
    assert.match(words(await phone.send(password("short"))), /at least 10 characters/);
    assert.match(words(await phone.send(password(GOOD, "other words"))), /match/);
    await phone.send(password(GOOD));
    assert.equal(await phone.who(), email);
    const made = await account(email);
    assert.equal(made.is_active, true);
    assert.equal(made.type, "external");
    assert.ok(made.attributes.email_confirmed_at && made.attributes.over_18_at);
    assert.deepEqual(
      Object.keys(made.attributes).sort(),
      ["email_confirmed_at", "over_18_at"],
      "nothing else is kept",
    );
    // The browser that asked is still only waiting, and the link is spent.
    assert.equal(await first.who(), undefined);
    const again = await new Browser().follow(link);
    assert.notDeepEqual(
      again.fields?.map((field) => field.field_key),
      ["password", "password_repeat"],
    );
    assert.equal((await logIn(email, GOOD)).who, email);
    assert.equal((await logIn(email, "wrong words here")).who, undefined);
  },
  "sign-up: 18 and over only": async () => {
    const email = at("young");
    assert.match(words(await askToJoin(new Browser(), email, false)), /18 or older/);
    assert.equal(await account(email), undefined);
  },
  "sign-up: can't log in before confirming": async () => {
    const email = at("early");
    await askToJoin(new Browser(), email);
    assert.equal((await logIn(email, "")).who, undefined);
  },
  "sign-up: asking twice, either link works once": async () => {
    const email = at("twice");
    await askToJoin(new Browser(), email);
    const one = await mail(email);
    await askToJoin(new Browser(), email);
    await mail(email, 2);
    const slow = new Browser();
    const other = (await mail(email, 2)).link;
    await slow.follow(other);
    const quick = new Browser();
    await quick.follow(one.link);
    await quick.send(password(GOOD));
    assert.equal(await quick.who(), email);
    const late = await slow.send(password("a stranger's own words"));
    assert.equal(late.component, "ak-stage-access-denied", words(late));
    assert.equal(await slow.who(), undefined);
    assert.equal((await logIn(email, GOOD)).who, email);
  },
  "sign-up: a taken address looks the same, and keeps its account": async () => {
    const email = at("taken");
    await join(email);
    const before = await account(email);
    const nosy = new Browser();
    const seen = await askToJoin(nosy, email);
    const fresh = await askToJoin(new Browser(), at("fresh"));
    const shape = (screen) =>
      JSON.stringify(screen)
        .replaceAll(run, "")
        .replaceAll(/taken|fresh/g, "");
    assert.equal(shape(seen), shape(fresh));
    const note = await mail(email, 2);
    assert.equal(note.subject, "You already have an account");
    assert.equal(note.link, undefined);
    assert.equal(await nosy.who(), undefined);
    const after = await account(email);
    assert.equal(after.pk, before.pk);
    assert.equal(after.is_active, true);
  },
  "sign-up: someone staff switched off stays off": async () => {
    const email = at("banned");
    await join(email);
    const user = await account(email);
    await admin(`core/users/${user.pk}/`, { method: "PATCH", body: '{"is_active":false}' });
    assert.equal((await askToJoin(new Browser(), email)).component, "ak-stage-email");
    assert.equal((await mail(email, 2)).subject, "You already have an account");
    assert.equal((await askToReset(email)).component, "ak-stage-email");
    assert.equal((await logIn(email, GOOD)).who, undefined);
    const after = await account(email);
    assert.equal(after.is_active, false);
    assert.equal(after.pk, user.pk);
    assert.equal((await mails(email)).length, 2);
  },
  "reset: switched off between the link and the password": async () => {
    const email = at("late");
    await join(email);
    await askToReset(email);
    const browser = new Browser();
    await browser.follow((await mail(email, 2)).link);
    const user = await account(email);
    await admin(`core/users/${user.pk}/`, { method: "PATCH", body: '{"is_active":false}' });
    await browser.send(password("another set of words"));
    assert.equal(await browser.who(), undefined);
    assert.equal((await account(email)).is_active, false);
  },
  "sign-up: a flood of tries stops": async () => {
    const email = at("flood");
    for (let tries = 0; tries < 3; tries += 1) await askToJoin(new Browser(), email);
    assert.match(words(await askToJoin(new Browser(), email)), /Too many tries/);
  },
  "reset: a new password replaces the old one": async () => {
    const email = at("reset");
    await join(email);
    const old = await logIn(email, GOOD);
    await askToReset(email);
    const browser = new Browser();
    const { link } = await mail(email, 2);
    await browser.follow(link);
    await browser.send(password("quite different words"));
    assert.equal(await browser.who(), email);
    assert.equal((await logIn(email, GOOD)).who, undefined);
    assert.equal((await logIn(email, "quite different words")).who, email);
    assert.equal(await old.browser.who(), undefined, "older log-ins end");
    const again = await new Browser().follow(link);
    assert.equal(again.component, "ak-stage-identification");
  },
  "reset: unknown and staff addresses look the same and get no mail": async () => {
    const known = at("known");
    await join(known);
    const nobody = at("nobody");
    const shape = (screen) =>
      JSON.stringify(screen)
        .replaceAll(run, "")
        .replaceAll(/known|nobody|admin/g, "");
    const real = shape(await askToReset(known));
    assert.equal(shape(await askToReset(nobody)), real);
    const staff = await askToReset("admin@example.test");
    assert.equal(staff.component, "ak-stage-email");
    await mail(known, 2);
    assert.equal((await mails(nobody)).length, 0);
    assert.equal((await mails("admin@example.test")).length, 0);
  },
};

const lock = async () => {
  const email = at("locked");
  await askToJoin(new Browser(), email);
  const { link } = await mail(email);
  const flow = (await admin("flows/instances/default-source-authentication/")).pk;
  const source = await admin("sources/plex/", {
    method: "POST",
    body: JSON.stringify({
      name: "Another sign-in",
      slug: "another-sign-in",
      enabled: false,
      client_id: "x",
      plex_token: "x",
      authentication_flow: flow,
    }),
  });
  try {
    const closed = await new Browser().open("sign-up");
    assert.equal(closed.component, "ak-stage-access-denied", words(closed));
    const browser = new Browser();
    const late = await browser.follow(link);
    assert.equal(late.component, "ak-stage-access-denied", words(late));
    await browser.send(password(GOOD));
    assert.equal(await browser.who(), undefined);
    assert.equal((await account(email)).is_active, false);
  } finally {
    await admin(`sources/all/${source.slug}/`, { method: "DELETE" });
  }
};

/** Fills the day with one address, clearing the count by the hour each time. */
const fullDay = async () => {
  const seen = [];
  for (let tries = 0; tries <= 60 && !seen.at(-1)?.includes("tomorrow"); tries += 1) {
    if (tries % 3 === 0) forget("%email-accounts%address%");
    if (tries % 15 === 0) forget("%email-accounts%ip%");
    seen.push(words(await askToJoin(new Browser(), at("day"))));
  }
  assert.match(seen.at(-1), /full for today/);
  // Somebody who has an account can still reset.
  assert.equal((await askToReset(at("tess"))).component, "ak-stage-email");
};

const only = process.argv[2];
let failed = 0;
const check = async (name, body) => {
  if (only && !name.includes(only)) return;
  try {
    await body();
    console.log(`ok    ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}\n      ${String(error.message).slice(0, 700)}`);
  }
};

// The try-out runs from one address, so the hourly count per address would stop it.
forget("%email-accounts%");
for (const [name, body] of Object.entries(checks)) await check(name, body);
await check("the lock: any other sign-in source closes sign-up, even part way", lock);
await check("sign-up: a full day closes it, and not resets", fullDay);
process.exit(failed ? 1 : 0);
