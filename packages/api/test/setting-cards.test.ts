import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { Db } from "@manytowns/db";
import type { ApiConfig } from "../src/config.ts";
import type { WorldListKeeper } from "../src/crossing/listed.ts";
import type { Kind } from "../src/setting-files.ts";
import { registerWorldListRoutes, type Setting } from "../src/routes/world-lists.ts";

const config = {
  brandName: "Manytowns",
  playUrl: "https://play.example.com",
  appExternalUrl: "https://app.example.com",
  hasAboutPage: true,
  worldLists: { keepsList: true },
} as ApiConfig;

const setting = (change: Partial<Setting> = {}): Setting => ({
  setting: "mill-valley",
  name: "The mill valley",
  home: null,
  about: "Stories beside the river, with room for a chapter or troupe.",
  site: "https://www.chapter.example.com/setting",
  siteWords: "About the mill valley",
  notice: "Example art notice (https://art.example.com/credits).",
  isShown: true,
  look: {},
  page: null,
  updatedAt: new Date("2026-01-01T00:00:00Z"),
  has: new Set(),
  ...change,
});

const read = async (settings: readonly Setting[]) => {
  const rows = settings.map(({ has: _has, ...row }) => row);
  const files = settings.flatMap(({ setting, has }) => [...has].map((kind) => ({ setting, kind })));
  const db = {
    query: { listedSettings: { findMany: async () => rows } },
    select: () => ({ from: async () => files }),
  } as unknown as Db;
  const app = Fastify();
  registerWorldListRoutes(app, config, db, {} as WorldListKeeper);
  try {
    return await app.inject({ url: "/settings" });
  } finally {
    await app.close();
  }
};

describe("setting directory cards", () => {
  it.each([
    { kinds: ["banner", "front"], classes: "setting layered" },
    { kinds: ["banner"], classes: "setting" },
    { kinds: ["front"], classes: "setting plain" },
    { kinds: [], classes: "setting plain" },
  ] satisfies { kinds: Kind[]; classes: string }[])(
    "uses $classes for artwork $kinds",
    async ({ kinds, classes }) => {
      const { statusCode, body } = await read([setting({ has: new Set(kinds) })]);
      expect(statusCode).toBe(200);
      expect(body).toContain(`<section id="setting-mill-valley" class="${classes}"`);
      expect(body).toContain('href="/settings/mill-valley">Explore this setting</a>');
      if (kinds.includes("banner")) {
        expect(body).toContain("/settings/mill-valley/banner-1767225600000.webp");
      }
      if (classes.includes("layered")) {
        expect(body).toContain("/settings/mill-valley/front-1767225600000.webp");
      } else {
        expect(body).not.toContain("/settings/mill-valley/front-");
      }
    },
  );

  it("offers optional breaks before a domain suffix while preserving two-label hosts", async () => {
    const site = "https://www.chapter.example.com/setting?part=1&view=2";
    const { body } = await read([setting({ site })]);
    expect(body).toContain(
      '<a href="https://www.chapter.example.com/setting?part=1&amp;view=2" rel="noopener">About the mill valley</a>',
    );
    expect(body).toContain("About the mill valley</a><br>chapter.<wbr>example.com</p>");
    expect(body).not.toContain("<br>www.");
    const { body: shortHost } = await read([setting({ site: "https://www.mill.example/setting" })]);
    expect(shortHost).toContain(
      '<a href="https://www.mill.example/setting" rel="noopener">About the mill valley</a><br>mill.example</p>',
    );
  });

  it("preserves long host labels around the domain's optional breaks", async () => {
    const first = "a".repeat(63);
    const second = "b".repeat(63);
    for (const [host, shown] of [
      [`${first}.example.com`, `${first}.<wbr>example.com`],
      [`${first}.${second}`, `${first}.${second}`],
      [`${first}.${second}.example.com`, `${first}.<wbr>${second}.<wbr>example.com`],
    ]) {
      const site = `https://${host}/setting`;
      const { statusCode, body } = await read([setting({ site })]);
      expect(statusCode, host).toBe(200);
      expect(body).toContain(
        `<a href="${site}" rel="noopener">About the mill valley</a><br>${shown}</p>`,
      );
    }
  });

  it("escapes card text and website links while retaining complete art credits", async () => {
    const { body } = await read([
      setting({
        name: 'The "mill" <valley>',
        about: 'A <script>alert("story")</script> & a gathering.',
        site: "https://chapter.example.com/setting?part=1&view=2",
        siteWords: "About <the valley> & its makers",
        has: new Set(["banner", "front", "logo"]),
        notice:
          "Background by <makers> & millers.\n[People credits](https://art.example.com/people.txt?part=1&license=share-alike).",
      }),
    ]);
    expect(body).toContain('alt="The &quot;mill&quot; &lt;valley&gt;"');
    expect(body).toContain(
      "A &lt;script&gt;alert(&quot;story&quot;)&lt;/script&gt; &amp; a gathering.",
    );
    expect(body).toContain(
      '<a href="https://chapter.example.com/setting?part=1&amp;view=2" rel="noopener">About &lt;the valley&gt; &amp; its makers</a>',
    );
    expect(body).toContain("Background by &lt;makers&gt; &amp; millers.");
    expect(body).toContain(
      '<a href="https://art.example.com/people.txt?part=1&amp;license=share-alike" rel="noopener">People credits</a>.',
    );
    expect(body).toContain("Full credits");
    expect(body).not.toContain("<script>");
    expect(body).not.toContain("<valley>");
    expect(body).not.toContain("<makers>");
  });
});
