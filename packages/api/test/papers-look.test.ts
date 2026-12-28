import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, expect, it, vi } from "vitest";
import type { ApiConfig } from "../src/config.ts";
import type { Papers } from "../src/papers.ts";

const PLAIN_DESK = "background:var(--desk);";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** The Post Office's screens of a game with this look. */
async function papersOf(theme: object, files: Record<string, string> = {}) {
  const game = mkdtempSync(join(tmpdir(), "papers-look-"));
  for (const folder of ["fonts", "letters"]) mkdirSync(join(game, folder));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(game, name), text);
  writeFileSync(join(game, "theme.json"), JSON.stringify(theme));
  vi.stubEnv("THEME_DIR", game);
  vi.resetModules();
  const { registerPaperRoutes } = await import("../src/routes/papers.ts");
  const app = Fastify();
  registerPaperRoutes(app, { playUrl: "http://play.test" } as ApiConfig, {
    resolveSession: async () => null,
    papers: {} as Papers,
    mayReport: async () => true,
  });
  const get = (url: string) => app.inject({ method: "GET", url });
  return { get, page: (await get("/chat/papers")).body };
}

it("lies on our wood, in our handwriting, when a game says nothing", async () => {
  const { page } = await papersOf({});
  expect(page).toContain('url("/chat/papers/desk.png") 0 0/var(--desk-size)');
  expect(page).toContain("--desk-size:288px 192px");
  expect(page).toContain("--on-desk-picked:#fff1d6");
  expect(page).toContain('font-family:"Kalam";src:url("/chat/papers/kalam.woff2")');
  expect(page).not.toContain(PLAIN_DESK);
});

it("has a game's colors, fonts, pictures and names", async () => {
  const { get, page } = await papersOf(
    {
      screens: {
        colors: { deskInk: "#123456" },
        fonts: { deskHeading: { family: "Sign", fallback: "serif", weight: 400 } },
        shape: { deskSize: "cover" },
      },
      letters: {
        names: { crow: "</script>" },
        hands: { kalam: { file: "fonts/runes.woff2", sizeAdjust: "120%" } },
      },
    },
    { "fonts/runes.woff2": "x", "letters/desk.webp": "a desk of their own" },
  );
  expect(page).toContain("--desk-ink:#123456");
  expect(page).toContain('--desk-heading-font:"Sign", serif');
  expect(page).toContain("--desk-size:cover");
  expect(page).toContain(
    'font-family:"Kalam";src:url("/assets/theme/fonts/runes.woff2");size-adjust:120%',
  );
  const look = /<script id="papers-look" type="application\/json">(.*?)<\/script>/u.exec(page)![1]!;
  expect(JSON.parse(look)).toEqual({ names: { crow: "</script>" } });

  const desk = await get("/chat/papers/desk.png");
  expect([desk.headers["content-type"], desk.body]).toEqual(["image/webp", "a desk of their own"]);
  expect((await get("/chat/papers/s-plain.png")).headers["content-type"]).toBe("image/png");
});

it("has no wood under the color a game picks for its desk", async () => {
  const { page } = await papersOf({ screens: { colors: { desk: "#20303a" } } });
  expect(page).toContain("--desk:#20303a");
  expect(page).toContain(PLAIN_DESK);
});
