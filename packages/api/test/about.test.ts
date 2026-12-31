import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import type { ApiConfig } from "../src/config.ts";
import { registerAboutRoute } from "../src/routes/about.ts";
import { PICK } from "../src/routes/about-fire.ts";
import { floorBody } from "../src/routes/game-floor.ts";
import type { Setting } from "../src/routes/world-lists.ts";

const root = new URL("../../../", import.meta.url);
const config = {
  brandName: "The <Old> Mill",
  playUrl: "https://play.mill.example/",
  appExternalUrl: "https://app.mill.example/",
} as ApiConfig;

const read = async (
  change: Partial<ApiConfig> = {},
  ways: NonNullable<Parameters<typeof registerAboutRoute>[2]> = {},
) => {
  const app = Fastify();
  registerAboutRoute(app, { ...config, ...change }, ways);
  const answer = await app.inject({ url: "/about" });
  await app.close();
  return answer;
};

const setting = (change: Partial<Setting> = {}): Setting => ({
  setting: "mill-valley",
  name: "The mill valley",
  home: "https://play.mill.example",
  about: "A valley with a mill.",
  site: null,
  siteWords: null,
  notice: null,
  isShown: true,
  look: {},
  updatedAt: new Date("2026-01-01T00:00:00Z"),
  has: new Set(),
  ...change,
});

describe("/about", () => {
  it("can be read by anybody, with pictures that are there", async () => {
    const { statusCode, body } = await read();
    expect(statusCode).toBe(200);
    expect(body).toContain("The &lt;Old&gt; Mill");
    expect(body).toContain(`href="/login-screen">Log in to play<`);
    const pictures = [...body.matchAll(/\/theme\/(about\/[^")]+)/gu)].map(([, path]) => path!);
    // Every picture in the folder is on the page, and none that isn't there.
    expect([...new Set(pictures.map((path) => path.slice("about/".length)))].sort()).toEqual(
      readdirSync(new URL("packages/theme/manytowns/about/", root)).sort(),
    );
    pictures.push(...[...body.matchAll(/\/theme\/(art\/[^")]+)/gu)].map(([, path]) => path!));
    for (const path of pictures) {
      expect(existsSync(new URL(`packages/theme/manytowns/${path}`, root)), path).toBe(true);
    }
  });

  it("offers to try it first where people can come in without an account", async () => {
    const { body } = await read({}, { canTry: true });
    expect(body).toMatch(/<a\b[^>]*href="\/try"[^>]*>[^<]+<\/a>/u);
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

  it("shows only published settings, with escaped text and links to their directory entries", async () => {
    const published = setting({
      name: "Mill <b>valley</b>",
      about: "A <script>story</script> & rules.",
      notice: "Art by <b>a miller</b> (https://mill.example/art).",
      has: new Set(["banner", "logo"]),
    });
    const hidden = setting({ setting: "hidden-place", name: "Hidden place", isShown: false });
    const settings = vi.fn(async () => [published, hidden]);
    const app = Fastify();
    registerAboutRoute(app, { ...config, worldLists: { keepsList: true } }, { settings });
    const { body, statusCode, headers } = await app.inject({ url: "/about" });
    settings.mockResolvedValueOnce([{ ...published, isShown: false }, hidden]);
    const afterHiding = await app.inject({ url: "/about" });
    await app.close();
    expect(statusCode).toBe(200);
    expect(settings).toHaveBeenCalledTimes(2);
    expect(headers["cache-control"]).toBe("no-store");
    expect(body).toContain("Mill &lt;b&gt;valley&lt;/b&gt;");
    expect(body).toContain("A &lt;script&gt;story&lt;/script&gt; &amp; rules.");
    expect(body).toContain("Art by &lt;b&gt;a miller&lt;/b&gt;");
    expect(body).toContain('href="https://mill.example/art"');
    expect(body).not.toContain("<script>story</script>");
    expect(body).not.toContain("Hidden place");
    expect(body).toContain('href="/settings#setting-mill-valley"');
    expect(body).toMatch(/src="\/settings\/mill-valley\/banner-\d+\.webp"/u);
    expect(body).toMatch(/src="\/settings\/mill-valley\/logo-\d+\.webp"/u);
    expect(afterHiding.statusCode).toBe(200);
    expect(afterHiding.headers["cache-control"]).toBe("no-store");
    expect(afterHiding.body).not.toContain("Mill &lt;b&gt;valley&lt;/b&gt;");
    expect(afterHiding.body).not.toContain("Hidden place");
    expect(afterHiding.body).not.toMatch(/\/settings\/mill-valley\/banner-\d+\.webp/u);
  });

  it("limits examples after publication filtering and keeps each displayed notice", async () => {
    const records = [
      setting({ setting: "hidden-place", name: "Hidden place", isShown: false }),
      ...["first", "second", "third", "fourth"].map((key) =>
        setting({ setting: key, name: `${key} setting`, notice: `${key}: full notice` }),
      ),
    ];
    const { body } = await read(
      { worldLists: { keepsList: true } },
      { settings: async () => records },
    );
    expect([...body.matchAll(/class="setting-preview"/gu)]).toHaveLength(3);
    for (const key of ["first", "second", "third"]) {
      expect(body).toContain(`${key}: full notice`);
    }
    expect(body).not.toContain("fourth setting");
    expect(body).not.toContain("Hidden place");
    expect(body).toContain('href="/settings"');
  });

  it("can show a setting that has no world yet", async () => {
    const { body, statusCode } = await read(
      { worldLists: { keepsList: true } },
      { settings: async () => [setting({ name: "A place being made", home: null })] },
    );
    expect(statusCode).toBe(200);
    expect(body).toContain("A place being made");
    expect(body).toContain('href="/settings#setting-mill-valley"');
    expect(body).not.toContain('href="null/worlds"');
  });

  it("does not read the settings list outside its directory", async () => {
    const settings = vi.fn(async () => [setting()]);
    await read({}, { settings });
    await read({ setting: "mill-valley", worldLists: { keepsList: true } }, { settings });
    expect(settings).not.toHaveBeenCalled();
  });

  it("keeps the creator and player paths available when the directory cannot be read", async () => {
    const { statusCode, body, headers } = await read(
      { worldLists: { keepsList: true } },
      {
        canTry: true,
        settings: async () => {
          throw new Error("The directory is unavailable");
        },
      },
    );
    expect(statusCode).toBe(200);
    expect(headers["cache-control"]).toBe("no-store");
    expect(body).toContain('href="#create-a-setting"');
    expect(body).toContain('href="/settings"');
    expect(body).toContain('href="/try"');
    expect(body).not.toContain("The directory is unavailable");
  });

  it("answers the game's home-page probe without waiting for the directory", async () => {
    const settings = vi.fn(() => new Promise<readonly Setting[]>(() => {}));
    const app = Fastify();
    registerAboutRoute(app, { ...config, worldLists: { keepsList: true } }, { settings });
    const answer = await app.inject({ method: "HEAD", url: "/about" });
    await app.close();
    expect(answer.statusCode).toBe(200);
    expect(answer.body).toBe("");
    expect(settings).not.toHaveBeenCalled();
  });

  it("still serves the page when optional setting examples never finish loading", async () => {
    const { statusCode, body } = await read(
      { worldLists: { keepsList: true } },
      { settings: () => new Promise<readonly Setting[]>(() => {}) },
    );
    expect(statusCode).toBe(200);
    expect(body).toContain('href="#create-a-setting"');
    expect(body).toContain('href="/settings"');
  });

  it("offers a working path for builders alongside the player links", async () => {
    const { body } = await read({}, { canTry: true });
    const fragments = [...body.matchAll(/href="#([^"]+)"/gu)].map(([, id]) => id!);
    expect(fragments).toContain("create-a-setting");
    for (const id of fragments) expect(body).toContain(`id="${id}"`);
    expect(body).toContain('id="run-your-own"');
    expect(body).toContain('href="/try"');
    expect(body).toContain('href="/login-screen"');
    expect(body).toContain('href="https://github.com/manytowns/anytown"');
  });

  it("offers setting authors, local groups and players distinct paths in the introduction", async () => {
    const { body } = await read({ worldLists: { keepsList: true } }, { canTry: true });
    const introduction = body.slice(0, body.indexOf('<main class="town">'));
    for (const path of ["#create-a-setting", "/settings", "/try", "/login-screen"]) {
      expect(introduction).toContain(`href="${path}"`);
    }
    expect(introduction).toContain('id="see-fire"');
    expect(introduction).toContain('id="see-builder"');
    expect(introduction).toContain('for="see-fire"');
    expect(introduction).toContain('for="see-builder"');
  });

  it("allows only its own scripts and the demo's voice and door recordings", async () => {
    const { body, headers } = await read();
    const scripts = [...body.matchAll(/<script>([\s\S]*?)<\/script>/gu)].map(
      ([, script]) => script!,
    );
    expect(scripts).toHaveLength(2);
    const sources = scripts.map(
      (script) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`,
    );
    const policy = String(headers["content-security-policy"]);
    expect(policy).toContain(`default-src 'none'; script-src ${sources.join(" ")};`);
    expect(policy).toContain(
      "connect-src https://play.mill.example/theme/voice-demo/hall-v4.mp3 https://play.mill.example/theme/voice-demo/reader-v4.mp3 https://play.mill.example/theme/voice-demo/friend-v4.mp3 https://play.mill.example/theme/voice-demo/volunteer-left-v1.mp3 https://play.mill.example/theme/voice-demo/volunteer-right-v3.mp3 https://play.mill.example/theme/voice-demo/door-open.mp3 https://play.mill.example/theme/voice-demo/door-close.mp3 https://play.mill.example/theme/voice-demo/fire-v1.mp3 https://play.mill.example/theme/voice-demo/wind-v1.mp3;",
    );
    expect(policy).toContain("form-action 'none'");
    expect(policy).not.toContain("connect-src 'self'");
    expect(policy).not.toContain("media-src");
    expect(body).toContain("/theme/voice-demo/volunteer-left-v1.mp3");
    expect(body).toContain("/theme/voice-demo/volunteer-right-v3.mp3");
    expect(body).not.toContain("/theme/voice-demo/volunteer-right-v2.mp3");
    expect(body).toContain("I can help tomorrow.");
    expect(body).toContain("I'll bring my tools.");
    expect(body).toContain("Left volunteer:");
    expect(body).toContain("Right volunteer:");
  });

  it("shows parallel scenes before authoring details and links to the optional recording", async () => {
    const { body } = await read();
    const scene = body.indexOf('id="several-scenes"');
    expect(scene).toBeGreaterThan(body.indexOf('<main class="town">'));
    expect(scene).toBeLessThan(body.indexOf('id="a-setting-adds"'));
    expect(body).toContain('href="#several-scenes"');
    expect(body).toContain("A town can hold more than one conversation.");
    expect(body).not.toContain('id="voice-door"');
    expect(body).not.toContain('id="voice-listen"');
    expect(body).toContain('id="voice-door-hotspot"');
    expect(body.indexOf('id="voice-play-icon"')).toBeLessThan(
      body.indexOf('id="voice-play-label"'),
    );
    expect(body).toContain('id="voice-speaking-volunteer-right"');
    expect(body).not.toMatch(/<audio[^>]*\bautoplay\b/u);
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

  it("puts the Help fragment inside the disclosure so a browser can reveal the instructions", async () => {
    const { body } = await read();
    expect(body).toMatch(/<details class="first-visit">[\s\S]*?<ol class="steps" id="steps">/u);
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
