import { existsSync } from "node:fs";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { ApiConfig } from "../src/config.ts";
import { sendPublicPage } from "../src/routes/public-page.ts";
import { settingPage } from "../src/routes/setting-page.ts";
import type { Setting } from "../src/routes/world-lists.ts";
import { settingPageProfileFixture } from "./support/setting-page-profile-fixture.ts";

const root = new URL("../../../", import.meta.url);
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
  home: "https://play.mill.example",
  about: "Stories beside the river, with room for a chapter or troupe.",
  site: "https://mill.example/setting",
  siteWords: "About the mill valley",
  notice: "Example art notice (https://mill.example/art).",
  isShown: true,
  look: {},
  page: null,
  updatedAt: new Date("2026-01-01T00:00:00Z"),
  has: new Set(),
  ...change,
});

const read = async (one = setting()) => {
  const app = Fastify();
  app.get("/settings/:setting", (_request, reply) =>
    sendPublicPage(reply, config, settingPage(one)),
  );
  const response = await app.inject({ url: `/settings/${one.setting}` });
  await app.close();
  return response;
};

describe("a setting's organizer page", () => {
  it("shows the setting's explicit evidence and inquiry path without a public demo promise", async () => {
    const page = settingPageProfileFixture();
    page.network = {
      title: "Evaluate this across an organization",
      text: "An organization-wide evaluation is a separate conversation.",
      button: "Discuss an organization evaluation",
    };
    const { body, headers } = await read(setting({ page }));
    expect(body).toContain(page.headline);
    expect(body).toContain(page.hero.alt);
    expect(body).toContain('href="/settings/mill-valley/contact"');
    expect(body).toContain('href="/settings/mill-valley/network"');
    expect(body).not.toContain("<script");
    expect(body).not.toContain('href="#organizers"');
    expect(headers["content-security-policy"]).toContain(
      "img-src 'self' https://play.mill.example https://play.example.com;",
    );
    expect(headers["content-security-policy"]).toContain("form-action 'none'");
    for (const [, fragment] of body.matchAll(/href="#([^" ]+)"/gu)) {
      expect(body, `Missing target for #${fragment}`).toContain(`id="${fragment}"`);
    }
  });

  it("keeps legacy image links honest, profile words escaped and setting credits complete", async () => {
    const page = settingPageProfileFixture();
    page.headline = 'A "shared" <world>';
    page.proof[0]!.text = "A <script> is a word here & no markup runs.";
    const { body } = await read(setting({ page }));
    expect(body).toContain("A &quot;shared&quot; &lt;world&gt;");
    expect(body).toContain("A &lt;script&gt; is a word here &amp; no markup runs.");
    expect(body).toContain('href="https://play.example.com/theme/chapter/scene.webp"');
    expect(body).toContain(`aria-label="View image: ${page.hero.alt}"`);
    expect(body).toContain(">View image</a>");
    expect(body).not.toContain("Full image");
    expect(body).not.toContain("View full image");
    expect(body).toContain("Example art notice");
    expect(body).not.toContain("<script>");
  });

  it("links each cropped image to its separate full view with escaped addresses and labels", async () => {
    const page = settingPageProfileFixture();
    page.hero.src = "/theme/chapter/detail.webp?part=scene&v=1";
    page.hero.fullSrc = "https://images.example.com/scene-full.webp?part=scene&v=2";
    page.hero.alt = 'A "shared" scene & its staff panel';
    page.proof[1]!.image!.fullSrc = "/theme/chapter/review-full.webp";
    const { body, headers } = await read(setting({ page }));
    const fullAddress = "https://images.example.com/scene-full.webp?part=scene&amp;v=2";
    expect(body).toContain(
      `<a href="${fullAddress}" aria-label="View full image: A &quot;shared&quot; scene &amp; its staff panel"><img src="/theme/chapter/detail.webp?part=scene&amp;v=1"`,
    );
    expect(body).toContain(`<a href="${fullAddress}">Full image</a>`);
    expect(body).toContain(
      '<a href="/theme/chapter/review-full.webp" aria-label="View full image: A staff review form"><img src="/theme/chapter/review.webp"',
    );
    expect(body).toContain('<a href="/theme/chapter/review-full.webp">Full image</a>');
    expect(body).not.toContain('<img src="https://images.example.com/');
    expect(headers["content-security-policy"]).not.toContain("https://images.example.com");
  });

  it("keeps organizer and player paths usable without a script", async () => {
    const { statusCode, body, headers } = await read();
    expect(statusCode).toBe(200);
    expect(headers["cache-control"]).toBe("no-store");
    expect(headers["content-security-policy"]).toContain("default-src 'none'");
    expect(headers["content-security-policy"]).toContain("form-action 'none'");
    expect(headers["content-security-policy"]).not.toContain("script-src");
    expect(body).not.toContain("<script");
    expect(body).toContain('href="#organizers"');
    expect(body).toContain('href="#players"');
    for (const [, fragment] of body.matchAll(/href="#([^" ]+)"/gu)) {
      expect(body, `Missing target for #${fragment}`).toContain(`id="${fragment}"`);
    }
    expect(body).not.toContain("github.com/manytowns/anytown");
  });

  it("identifies this setting in the page and shared-link metadata", async () => {
    const { body } = await read();
    expect(body).toContain("The mill valley");
    expect(body).toContain(
      '<meta property="og:url" content="https://play.example.com/settings/mill-valley">',
    );
    expect(body).toMatch(/<meta property="og:description" content="[^"]{20,}">/u);
  });

  it("escapes the setting's text and keeps complete notices and their links", async () => {
    const notice = `${"Art and terms belong to the makers. ".repeat(35)}https://mill.example/art END OF NOTICE.`;
    const { body } = await read(
      setting({
        name: 'Mill <b>valley</b> "and" friends',
        about: 'A <script>alert("story")</script> & rules.',
        siteWords: "About <b>the setting</b>",
        notice,
      }),
    );
    expect(body).toContain("Mill &lt;b&gt;valley&lt;/b&gt; &quot;and&quot; friends");
    expect(body).toContain("A &lt;script&gt;alert(&quot;story&quot;)&lt;/script&gt; &amp; rules.");
    expect(body).toContain("About &lt;b&gt;the setting&lt;/b&gt;");
    expect(body).toContain("END OF NOTICE.");
    expect(body).toContain('href="https://mill.example/art"');
    expect(body).not.toContain('<script>alert("story")</script>');
    expect(body).not.toContain("<b>the setting</b>");
    expect(body).toContain("Art and terms belong to the makers. ".repeat(35));
  });

  it.each([
    ["ordinary", null],
    ["profile", settingPageProfileFixture()],
  ] as const)("keeps named HTTPS and balanced credit links on the %s page", async (_kind, page) => {
    const credits = "https://art.example.com/people_(edited).txt?part=people&license=share-alike";
    const notice = [
      "Art by millers.",
      `[People & <makers> credits](${credits}).`,
      "Source: (https://art.example.com/source_(edited)).",
      "[Unsafe](javascript:alert(1)) [Private](https://name:secret@example.com/credits)",
      "[Plain](http://art.example.com/credits) <img src=x onerror=alert(1)>",
    ].join("\n");
    const { body, headers } = await read(setting({ page, notice }));
    expect(body).toContain(
      `<a href="${credits.replaceAll("&", "&amp;")}" rel="noopener">People &amp; &lt;makers&gt; credits</a>.`,
    );
    expect(body).toContain(
      'Source: (<a href="https://art.example.com/source_(edited)" rel="noopener">https://art.example.com/source_(edited)</a>).',
    );
    expect(body).toContain("[Unsafe](javascript:alert(1))");
    expect(body).toContain("[Private](https://name:secret@example.com/credits)");
    expect(body).toContain("[Plain](http://art.example.com/credits)");
    expect(body).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(body).not.toContain('href="javascript:');
    expect(body).not.toContain('href="https://name:secret@');
    expect(body).not.toContain('href="http://art.example.com/credits"');
    expect(body).not.toContain("<img src=x");
    expect(headers["content-security-policy"]).toContain("default-src 'none'");
    expect(headers["content-security-policy"]).toContain("form-action 'none'");
    expect(headers["content-security-policy"]).not.toContain("script-src");
  });

  it("uses the supplied website label and offers existing worlds separately", async () => {
    const { body } = await read();
    expect(body).toContain('href="https://mill.example/setting"');
    expect(body).toContain("About the mill valley");
    expect(body).toContain('href="https://play.mill.example/worlds"');
    expect(body).toContain('href="https://play.mill.example"');
  });

  it("keeps an address in the introduction readable without an injected mail script", async () => {
    const { body } = await read(setting({ about: "Ask your group at host@example.com." }));
    expect(body).toMatch(
      /<!--email_off-->[\s\S]*<p class="lead">Ask your group at host@example\.com\.<\/p>[\s\S]*<!--\/email_off-->/u,
    );
  });

  it("keeps a coming-soon setting useful without inventing a world entry", async () => {
    const { body } = await read(setting({ home: null }));
    expect(body).toContain("World list coming soon");
    expect(body).toContain('href="#organizers"');
    expect(body).toContain('href="https://mill.example/setting"');
    expect(body).not.toContain('href="null');
    expect(body).not.toContain('href="https://play.mill.example');
    expect(body).not.toContain('/theme/logo.webp" alt="The mill valley');
  });

  it("uses versioned setting artwork and retains its font license", async () => {
    const { body } = await read(
      setting({ has: new Set(["banner", "phone", "logo", "font", "license"]) }),
    );
    expect(body).toContain("/settings/mill-valley/banner-1767225600000.webp");
    expect(body).toContain("/settings/mill-valley/logo-1767225600000.webp");
    expect(body).toContain("/settings/mill-valley/font-1767225600000.woff2");
    expect(body).toContain("/settings/mill-valley/license-1767225600000.txt");
  });

  it("keeps a separately credited foreground over the same wide artwork on every screen", async () => {
    const notice = "Background by millers.\n[People credits](https://art.example.com/people.txt).";
    const { body } = await read(setting({ has: new Set(["banner", "front"]), notice }));
    const scene = /<div class="setting-art-scene">([\s\S]*?)<\/div>/u.exec(body)?.[1];
    expect(scene).toContain('src="/settings/mill-valley/banner-1767225600000.webp"');
    expect(scene).toContain('alt="Artwork for The mill valley"');
    expect(scene).toContain('<picture class="setting-art-front" aria-hidden="true">');
    expect(scene).toContain('src="/settings/mill-valley/front-1767225600000.webp" alt=""');
    expect(scene).not.toContain("<source");
    expect(body).toContain("Background by millers.");
    expect(body).toContain(
      '<a href="https://art.example.com/people.txt" rel="noopener">People credits</a>.',
    );
  });

  it("switches both separate artwork layers to their matching phone versions", async () => {
    const { body } = await read(
      setting({ has: new Set(["banner", "front", "phone", "phone-front"]) }),
    );
    const scene = /<div class="setting-art-scene">([\s\S]*?)<\/div>/u.exec(body)?.[1];
    expect(scene).toContain(
      '<source media="(max-width:600px)" srcset="/settings/mill-valley/phone-1767225600000.webp">',
    );
    expect(scene).toContain('src="/settings/mill-valley/banner-1767225600000.webp"');
    expect(scene).toContain(
      '<picture class="setting-art-front" aria-hidden="true"><source media="(max-width:600px)" srcset="/settings/mill-valley/phone-front-1767225600000.webp">',
    );
    expect(scene).toContain('src="/settings/mill-valley/front-1767225600000.webp" alt=""');
  });

  it("keeps a wide foreground away from an authored phone image without its own foreground", async () => {
    const { body } = await read(setting({ has: new Set(["banner", "front", "phone"]) }));
    const foreground =
      /<picture class="setting-art-front wide-only" aria-hidden="true">([\s\S]*?)<\/picture>/u.exec(
        body,
      )?.[1];
    expect(foreground).toContain('src="/settings/mill-valley/front-1767225600000.webp" alt=""');
    expect(foreground).not.toContain("<source");
    expect(body).not.toContain("/settings/mill-valley/phone-front-");
  });

  it("shows a phone foreground only beside its authored phone background", async () => {
    const { body } = await read(setting({ has: new Set(["banner", "phone", "phone-front"]) }));
    const foreground =
      /<picture class="setting-art-front phone-only" aria-hidden="true">([\s\S]*?)<\/picture>/u.exec(
        body,
      )?.[1];
    expect(foreground).toContain(
      'src="/settings/mill-valley/phone-front-1767225600000.webp" alt=""',
    );
    expect(body).not.toContain('src="/settings/mill-valley/front-');
  });

  it.each([
    { has: new Set(["banner", "phone"] as const) },
    { home: null, has: new Set(["front", "phone", "phone-front"] as const) },
  ])("keeps a page without a usable foreground and its credits intact", async (change) => {
    const { body } = await read(setting(change));
    expect(body).not.toContain('<picture class="setting-art-front');
    expect(body).toContain("Example art notice");
    expect(body).toContain('href="https://mill.example/art"');
    expect(body).toContain('href="#organizers"');
    if (change.home === null) {
      expect(body).toContain("Your group brings the people.");
      expect(body).not.toContain('class="setting-art-scene"');
    } else {
      expect(body).toContain('src="/settings/mill-valley/banner-1767225600000.webp"');
    }
  });

  it("keeps a mark-only font out of the heading while retaining its license", () => {
    const fonts = new Set(["font", "license"] as const);
    const heading = settingPage(setting({ has: fonts }));
    const markOnly = settingPage(setting({ has: fonts, look: { isFontForMark: true } }));
    expect(heading.body).toMatch(/--setting-font\s*:/u);
    expect(markOnly.body).not.toMatch(/--setting-font\s*:/u);
    expect(markOnly.body).toContain("/settings/mill-valley/font-1767225600000.woff2");
    expect(markOnly.body).toContain("/settings/mill-valley/license-1767225600000.txt");
  });

  it("offers no player shortcut when neither a home nor a setting website exists", () => {
    const page = settingPage(setting({ home: null, site: null, siteWords: null }));
    expect(page.actions).toContain('href="#organizers"');
    expect(page.actions).not.toContain('href="#players"');
    expect(page.actions).not.toContain("Find a world");
    expect(page.body).not.toContain('href="null');
  });

  it("keeps all illustrative engine pictures available in the theme", async () => {
    const { body } = await read(setting({ home: null, site: null, siteWords: null }));
    const pictures = [...body.matchAll(/\/theme\/((?:about|art)\/[^"')? ]+)/gu)].map(
      ([, path]) => path!,
    );
    expect(pictures.length).toBeGreaterThan(0);
    for (const path of new Set(pictures)) {
      expect(existsSync(new URL(`packages/theme/manytowns/${path}`, root)), path).toBe(true);
    }
  });
});
