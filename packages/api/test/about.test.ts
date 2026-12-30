import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { ApiConfig } from "../src/config.ts";
import { registerAboutRoute } from "../src/routes/about.ts";
import { PICK } from "../src/routes/about-fire.ts";
import { floorBody } from "../src/routes/game-floor.ts";

const root = new URL("../../../", import.meta.url);
const config = {
  brandName: "The <Old> Mill",
  playUrl: "https://play.mill.example/",
  appExternalUrl: "https://app.mill.example/",
} as ApiConfig;

const read = async (change: Partial<ApiConfig> = {}, ways: { canTry?: boolean } = {}) => {
  const app = Fastify();
  registerAboutRoute(app, { ...config, ...change }, ways);
  const answer = await app.inject({ url: "/about" });
  await app.close();
  return answer;
};

describe("/about", () => {
  it("can be read by anybody, with pictures that are there", async () => {
    const { statusCode, body } = await read();
    expect(statusCode).toBe(200);
    expect(body).toContain("The &lt;Old&gt; Mill");
    expect(body).toContain(`href="/login-screen">Log in to play<`);
    const pictures = [...body.matchAll(/\/theme\/(about\/[^")]+)/gu)].map(([, path]) => path!);
    // Every picture in the folder is on the page, and none that isn't there.
    expect(pictures.map((path) => path.slice("about/".length)).sort()).toEqual(
      readdirSync(new URL("packages/theme/manytowns/about/", root)).sort(),
    );
    pictures.push(...[...body.matchAll(/\/theme\/(art\/[^")]+)/gu)].map(([, path]) => path!));
    for (const path of pictures) {
      expect(existsSync(new URL(`packages/theme/manytowns/${path}`, root)), path).toBe(true);
    }
  });

  it("offers to try it first where people can come in without an account", async () => {
    const { body } = await read({}, { canTry: true });
    expect(body).toContain(`btn-primary enter" href="/try">Try it without an account<`);
    expect(body).toContain(`href="/login-screen">Log in to play<`);
    expect((await read()).body).not.toContain("/try");
  });

  it("says that it is free only where the game says so", async () => {
    expect((await read({ isFree: true })).body).toContain("Free to play.");
    expect((await read()).body).not.toContain("Free to play");
  });

  it("has a picture and a sentence for whoever shares a link to it", async () => {
    const { body } = await read();
    expect(body).toContain(
      `<meta property="og:image" content="https://play.mill.example/theme/about/link.png">`,
    );
    expect(body).toContain(`<meta property="og:url" content="https://play.mill.example/about">`);
    expect(body).toMatch(/<meta property="og:description" content="[^"]{20,}">/u);
  });

  it("says which art is made with AI, and where an artist can write", async () => {
    const { body } = await read();
    expect(body).toContain("made with AI tools");
    expect(body).toMatch(/AI art ourselves as a placeholder/u);
    // Between the marks that keep Cloudflare from hiding it.
    expect(body).toMatch(
      /<!--email_off-->[\s\S]*href="mailto:art@manytowns\.com"[\s\S]*<!--\/email_off-->/u,
    );
    expect(body).toContain(`href="https://app.mill.example/chat/credits">Credits page<`);
  });

  it("leads to the settings only where the directory is kept", async () => {
    const worldLists = { keepsList: true };
    expect((await read({ worldLists })).body).toContain(`href="/settings"`);
    expect((await read()).body).not.toContain("/settings");
    expect((await read({ worldLists, setting: "mill-valley" })).body).not.toContain("/settings");
  });

  it("may run its own script and no other, and the script can send nothing", async () => {
    const { body, headers } = await read();
    const scripts = [...body.matchAll(/<script>([\s\S]*?)<\/script>/gu)].map(
      ([, script]) => script!,
    );
    expect(scripts).toHaveLength(1);
    const hash = createHash("sha256").update(scripts[0]!).digest("base64");
    const policy = String(headers["content-security-policy"]);
    expect(policy).toContain(`default-src 'none'; script-src 'sha256-${hash}';`);
    expect(policy).toContain("form-action 'none'");
    expect(policy).not.toContain("connect-src");
  });

  it("is let past the sign-in on the game's address, for reading only", () => {
    const compose = readFileSync(new URL("docker-compose.yml", root), "utf8");
    expect(compose).toContain(
      'about-page.rule: "Host(`${PLAY_DOMAIN}`) && Path(`/about`) && Method(`GET`)"',
    );
  });

  it("is linked from Help only in a town that has it", () => {
    expect(floorBody("guide", "https://play.mill.example/about")).toContain(
      `data-about="https://play.mill.example/about"`,
    );
    expect(floorBody("guide")).not.toContain("data-about");
  });
});

describe("the answers at the fire", () => {
  const pick = new Function(`${PICK} return pick;`)() as (
    typed: string,
    used: Set<unknown>,
  ) => { who: string; says: string };
  const answer = (typed: string) => pick(typed, new Set()).says;

  it("fit what was typed", () => {
    expect(answer("I have the key")).toBe("I wondered when you'd say so.");
    expect(answer("I don\u2019t have it")).toBe("Nobody said it was you.");
    expect(answer("Was it you, OTIS?")).toContain("I was here all evening");
    expect(answer("Hello!")).toContain("Evening.");
    expect(answer("  ")).toContain("Quiet, aren't you?");
    expect(answer("Pourquoi pas ?")).toContain("Good question.");
  });

  it("never pass for a person", () => {
    for (const asked of ["Are you real?", "is this an AI", "are you a bot", "are these people"]) {
      expect(answer(asked)).toContain("written lines");
    }
  });

  it("don't come twice, whatever is typed", () => {
    for (const typed of ["key", "asdf", "", "I have the key"]) {
      const used = new Set();
      const said = [1, 2, 3].map(() => pick(typed, used).says);
      expect(new Set(said).size).toBe(3);
    }
  });
});
