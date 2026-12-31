import { generateKeyPairSync } from "node:crypto";
import { eq, schema } from "@manytowns/db";
import Fastify from "fastify";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createCrossing } from "../../src/crossing/crossing.ts";
import { createFinder, readFinds } from "../../src/crossing/finder.ts";
import { changeGate, newInviteCode, readGate } from "../../src/crossing/gate.ts";
import { createWorldList, markOf, type Found } from "../../src/crossing/listed.ts";
import { publicHalf, writePass, type WorldKey } from "../../src/crossing/pass.ts";
import { listSettings, registerWorldListRoutes } from "../../src/routes/world-lists.ts";
import { registerWorldListManagerRoutes } from "../../src/routes/manager/world-list-routes.ts";
import { parseManagerForm } from "../../src/routes/manager.ts";
import { TEST_PROXY_ASSERTION_HEADERS } from "../internal-secret-fixture.ts";
import { createReadyCharacter } from "../support/api-fixtures.ts";
import { settingPageProfileFixture } from "../support/setting-page-profile-fixture.ts";
import { app, config as plain, db, PLAY } from "../support/api-harness.ts";

const FARM = "http://play.farm.localhost";
const CITY = "http://play.city.localhost";
const config = { ...plain, setting: "mill-valley" };
const { listedWorlds, listedSettings, otherWorlds, players, worldFinds, worldGate, worldGuests } =
  schema;

export function registerWorldListCases() {
  describe("the list of a setting's worlds", () => {
    let now = new Date("2030-01-01T12:00:00Z");
    const later = (minutes: number) => (now = new Date(now.getTime() + minutes * 60_000));
    const says: Record<string, object | undefined> = {};
    const asked = vi.fn(async (url: string) => {
      const said = says[new URL(url).origin];
      if (!said) throw new Error("Nobody there");
      return said;
    });
    const page = (address: string, change: object = {}) => ({
      ...{ format: 1, address, name: "The farm", key: "k", setting: "mill-valley" },
      ...{ isListed: true, runBy: "Ada", lock: "open", welcomesOfficial: true, people: 2 },
      ...change,
    });
    const keep = (setting: string | null = "mill-valley") =>
      createWorldList(db, { own: PLAY, setting }, () => now, asked);

    beforeEach(async () => {
      await db.delete(listedWorlds);
      asked.mockClear();
      for (const address of Object.keys(says)) delete says[address];
      says[FARM] = page(FARM);
    });

    it("holds what answers at the address, never what a report says", async () => {
      const keeper = keep();
      expect(await keeper.report(`${FARM}/anything?x=1`)).toBe("seen");
      expect((await keeper.list()).worlds).toEqual([
        {
          ...{ address: FARM, name: "The farm", runBy: "Ada", lock: "open", people: 2 },
          ...{ welcomesOfficial: true, isOfficial: false, isUp: true },
        },
      ]);
      for (const typed of [CITY, PLAY, "nonsense", null, { address: FARM }]) {
        expect(await keeper.report(typed)).toBe("refused");
      }
    });

    it("asks an address once a minute, however many report it", async () => {
      const keeper = keep();
      await Promise.all(Array.from({ length: 20 }, () => keeper.report(FARM)));
      expect(asked).toHaveBeenCalledTimes(1);
      later(2);
      await keeper.report(FARM);
      expect(asked).toHaveBeenCalledTimes(2);
    });

    it("leaves out worlds of another setting, hidden ones and quiet ones", async () => {
      const keeper = keep();
      says[CITY] = page(CITY, { setting: "elsewhere" });
      expect(await keeper.report(CITY)).toBe("refused");
      says[CITY] = page(CITY, { isListed: false });
      later(2);
      expect(await keeper.report(CITY)).toBe("refused");
      await keeper.report(FARM);
      expect((await keeper.list()).worlds).toHaveLength(1);
      later(2);
      says[FARM] = page(FARM, { isListed: false });
      await keeper.report(FARM);
      expect((await keeper.list()).worlds).toHaveLength(0);
      later(2);
      says[FARM] = page(FARM);
      await keeper.report(FARM);
      expect((await keeper.list()).worlds).toHaveLength(1);
      later(11);
      expect((await keeper.list()).worlds).toHaveLength(0);
      later(8 * 24 * 60);
      await keeper.sweep();
      expect(await keeper.all()).toHaveLength(0);
    });

    it("has nobody in it who isn't public, also not an official one or its keeper", async () => {
      const keeper = keep();
      await keeper.putOwn(page(PLAY, { isListed: false }));
      await keeper.report(FARM);
      await keeper.stand(FARM, "official");
      expect((await keeper.list()).worlds).toMatchObject([{ address: FARM }]);
      later(2);
      says[FARM] = page(FARM, { isListed: false });
      await keeper.report(FARM);
      expect((await keeper.list()).worlds).toEqual([]);
      later(2);
      says[FARM] = page(FARM);
      await keeper.report(FARM);
      await keeper.putOwn(page(PLAY));
      expect((await keeper.list()).worlds).toMatchObject(
        [
          { address: PLAY, isOfficial: true },
          { address: FARM, isOfficial: true },
        ].sort((a, b) => a.address.localeCompare(b.address)),
      );
    });

    it("keeps what staff said about a world, whatever it reports", async () => {
      const keeper = keep();
      says[FARM] = page(FARM, { isOfficial: true, standing: "official" });
      await keeper.report(FARM);
      expect((await keeper.list()).worlds[0]!.isOfficial).toBe(false);
      await keeper.stand(FARM, "official");
      later(30);
      expect((await keeper.list()).worlds).toMatchObject([
        { isOfficial: true, isUp: false, people: 0 },
      ]);
      await keeper.stand(FARM, "hidden");
      await keeper.report(FARM);
      later(8 * 24 * 60);
      await keeper.sweep();
      const list = await keeper.list();
      expect(list.worlds).toHaveLength(0);
      expect(list.leftOut).toEqual([markOf(FARM)]);
      expect(await keeper.all()).toHaveLength(1);
    });

    it("has pages for worlds and for people, and staff who mark what is official", async () => {
      const pages = Fastify();
      const keeper = keep();
      registerWorldListRoutes(pages, config, db, keeper);
      says[FARM] = page(FARM, { name: "Farm <i>", lock: "password" });
      const answer = await pages.inject({
        ...{ method: "POST", url: "/worlds.json", payload: { address: FARM } },
      });
      expect(answer.json()).toMatchObject({ format: 1, setting: "mill-valley" });
      expect(answer.json().worlds).toHaveLength(1);
      const body = (await pages.inject({ url: "/worlds" })).body;
      expect(body).toContain("Farm &lt;i&gt;");
      expect(body).toContain("Needs a password");
      expect((await pages.inject({ url: "/settings.json" })).statusCode).toBe(404);
      expect((await pages.inject({ url: "/settings" })).statusCode).toBe(404);
      expect((await pages.inject({ url: "/settings/mill-valley" })).statusCode).toBe(404);
      expect(body).toContain("The setting's staff decide what counts in official play.");
      expect(body).not.toContain("doesn't count in the official ones");

      let isStaff = false;
      const staff = Fastify();
      staff.addContentTypeParser(
        "application/x-www-form-urlencoded",
        { parseAs: "string" },
        (_request, text, done) => done(null, parseManagerForm(String(text))),
      );
      staff.addHook("preHandler", async (request) => {
        Object.assign(request, { staffPlayer: { id: "a", isStaff } });
      });
      registerWorldListManagerRoutes(staff, config, db, keeper);
      const stand = (standing: string) =>
        staff.inject({
          ...{ method: "POST", url: "/world-list/stand" },
          headers: { "content-type": "application/x-www-form-urlencoded" },
          payload: String(new URLSearchParams({ address: FARM, standing })),
        });
      expect((await stand("official")).statusCode).toBe(403);
      isStaff = true;
      expect((await stand("king")).statusCode).toBe(400);
      expect((await stand("official")).statusCode).toBe(303);
      expect((await keeper.list()).worlds[0]!.isOfficial).toBe(true);
      expect((await staff.inject({ url: "/world-list" })).body).toContain("Farm &lt;i&gt;");
      await Promise.all([pages.close(), staff.close()]);
    });

    it("is the directory of settings where the world has none", async () => {
      await db.delete(listedSettings);
      await db
        .insert(listedSettings)
        .values({ setting: "mill-valley", name: "Mill Valley", home: FARM });
      const pages = Fastify();
      const directory = { ...config, setting: undefined, worldLists: { keepsList: true } };
      registerWorldListRoutes(pages, directory, db, keep(null));
      expect((await pages.inject({ url: "/settings.json" })).json()).toEqual({
        ...{ format: 1, settings: [{ setting: "mill-valley", name: "Mill Valley", home: FARM }] },
      });
      expect((await pages.inject({ url: "/worlds" })).body).toContain(`href="/settings"`);
      const page = await pages.inject({ url: "/settings" });
      expect(page.body).toContain('href="/settings/mill-valley"');
      expect(page.body).toContain("Explore this setting");
      expect(page.body).toContain(`href="${FARM}/worlds"`);
      expect(page.body).not.toContain("/about");
      // Its picture and logo come from its own home, and from nowhere else.
      expect(page.body).toContain(`url('${FARM}/theme/sign-in.webp')`);
      expect(page.body).toContain(`src="${FARM}/theme/logo.webp"`);
      expect(page.headers["content-security-policy"]).toContain(`img-src 'self' ${FARM};`);
      const odd = "https://a;script-src'*";
      await db.update(listedSettings).set({ home: odd });
      const guarded = await pages.inject({ url: "/settings" });
      expect(guarded.headers["content-security-policy"]).toContain("img-src 'self';");
      expect(guarded.body).not.toContain("url('https:");
      const guardedDetail = await pages.inject({ url: "/settings/mill-valley" });
      expect(guardedDetail.statusCode).toBe(200);
      expect(guardedDetail.headers["content-security-policy"]).toContain("img-src 'self';");
      expect(guardedDetail.body).not.toContain("url('https:");
      expect(guardedDetail.body).not.toContain("https://a;script-src");
      await pages.close();
    });

    it("gives a published setting its own organizer page and honest player links", async () => {
      await db.delete(listedSettings);
      const site = "https://mill.example/event?from=group&kind=troupe";
      await db.insert(listedSettings).values({
        setting: "mill-valley",
        name: "Mill <b>",
        home: FARM,
        about: "A valley for a troupe.\nIts own stories.",
        site,
        siteWords: "About the event <i>",
        notice: "Art <script> by a miller (https://mill.example/art).",
      });
      const directory = { ...config, setting: undefined, worldLists: { keepsList: true } };
      const pages = Fastify();
      registerWorldListRoutes(pages, directory, db, keep(null));
      const detail = await pages.inject({ url: "/settings/mill-valley" });
      expect(detail.statusCode).toBe(200);
      expect(detail.headers["cache-control"]).toBe("no-store");
      expect(detail.headers["content-security-policy"]).toContain(`img-src 'self' ${FARM};`);
      expect(detail.body).toContain(`property="og:url" content="${PLAY}/settings/mill-valley"`);
      expect(detail.body).toContain('href="/settings" aria-current="location"');
      expect(detail.body).toContain("Mill &lt;b&gt;");
      expect(detail.body).not.toContain("Mill <b>");
      expect(detail.body).toContain("A valley for a troupe.");
      expect(detail.body).toContain("Its own stories.");
      expect(detail.body).toContain(`href="${FARM}/worlds"`);
      expect(detail.body).toContain(`href="${site.replaceAll("&", "&amp;")}"`);
      expect(detail.body).toContain("About the event &lt;i&gt;");
      expect(detail.body).toContain("Art &lt;script&gt; by a miller");
      expect(detail.body).toContain('href="https://mill.example/art"');
      expect(detail.body).not.toContain("Art <script> by a miller");
      // This is server-rendered guidance, not a remote availability probe or world registration.
      expect(asked).not.toHaveBeenCalled();
      const head = await pages.inject({ method: "HEAD", url: "/settings/mill-valley" });
      expect(head.statusCode).toBe(200);
      expect(head.body).toBe("");
      await pages.close();
    });

    it("keeps hidden and unknown setting pages indistinguishable, including after publication", async () => {
      await db.delete(listedSettings);
      await db.insert(listedSettings).values({
        setting: "mill-valley",
        name: "A hidden valley",
        home: FARM,
        about: "Not public yet.",
        isShown: false,
      });
      const directory = { ...config, setting: undefined, worldLists: { keepsList: true } };
      const pages = Fastify();
      registerWorldListRoutes(pages, directory, db, keep(null));
      const hidden = await pages.inject({ url: "/settings/mill-valley" });
      const unknown = await pages.inject({ url: "/settings/elsewhere" });
      expect(hidden.statusCode).toBe(404);
      expect(unknown.statusCode).toBe(404);
      expect(hidden.headers["cache-control"]).toBe("no-store");
      expect(unknown.headers["cache-control"]).toBe("no-store");
      expect(hidden.body).toBe(unknown.body);
      expect(hidden.body).not.toContain("A hidden valley");
      await db.update(listedSettings).set({ isShown: true });
      expect((await pages.inject({ url: "/settings/mill-valley" })).statusCode).toBe(200);
      await db.update(listedSettings).set({ isShown: false });
      const removed = await pages.inject({ url: "/settings/mill-valley" });
      expect(removed.statusCode).toBe(404);
      expect(removed.headers["cache-control"]).toBe("no-store");
      expect(removed.body).toBe(unknown.body);
      expect((await pages.inject({ url: "/settings" })).body).not.toContain("A hidden valley");
      await pages.close();
    });

    it("shows a setting that is coming soon, with pictures of its own", async () => {
      await db.delete(listedSettings);
      const directory = { ...config, setting: undefined, worldLists: { keepsList: true } };
      const pages = Fastify();
      registerWorldListRoutes(pages, directory, db, keep(null));
      const staff = Fastify();
      staff.addHook("onRequest", async (request) => {
        Object.assign(request, { staffPlayer: { id: "p", isStaff: true } });
      });
      registerWorldListManagerRoutes(staff, directory, db, keep(null));
      const save = async (fields: Record<string, string | Blob>) => {
        const form = new FormData();
        for (const [name, value] of Object.entries(fields)) form.set(name, value);
        const sent = new Response(form);
        return staff.inject({
          ...{ method: "POST", url: "/world-list/settings" },
          headers: { "content-type": sent.headers.get("content-type")! },
          payload: Buffer.from(await sent.arrayBuffer()),
        });
      };
      const read = async () => (await pages.inject({ url: "/settings" })).body;
      const picture = new Blob([
        new Uint8Array(
          await sharp({ create: { width: 3000, height: 900, channels: 3, background: "#456" } })
            .png()
            .toBuffer(),
        ),
      ]);
      const mill = {
        name: "Mill <b>",
        setting: "mill-valley",
        about: "A quiet valley.\nOf millers.",
      };

      // Kept to staff until they show it, its pictures too.
      expect((await save({ ...mill, banner: picture })).statusCode).toBe(303);
      expect(await read()).toContain("None are listed yet.");
      const banner = "/settings/mill-valley/banner.webp";
      expect((await pages.inject({ url: banner })).statusCode).toBe(404);
      expect((await pages.inject({ url: "/settings/mill-valley" })).statusCode).toBe(404);
      expect((await staff.inject({ url: `/world-list${banner}` })).statusCode).toBe(200);

      // Adding it again doesn't write over it. What was typed stays in the form.
      const twice = await save(mill);
      expect(twice.statusCode).toBe(400);
      expect(twice.body).toContain("A quiet valley.\nOf millers.</textarea>");

      const changes = { ...mill, changes: "mill-valley", isShown: "yes" };
      expect(
        (await save({ ...changes, notice: "Art by a miller (https://mill.example/art)." }))
          .statusCode,
      ).toBe(303);
      const page = await read();
      expect(page).toContain('id="setting-mill-valley"');
      expect(page).toContain("Coming soon");
      expect(page).toContain("Mill &lt;b&gt;");
      expect(page).toContain("<p>A quiet valley.</p><p>Of millers.</p>");
      expect(page).toContain(`(<a href="https://mill.example/art" rel="noopener">`);
      expect(page).not.toContain("<details>");
      expect(page).toMatch(/--scene:url\('\/settings\/mill-valley\/banner-\d+\.webp'\)/u);
      const firstBanner = page.match(/\/settings\/mill-valley\/banner-\d+\.webp/u)![0];
      expect((await pages.inject({ url: firstBanner })).statusCode).toBe(200);
      expect(page).not.toContain("See its towns");
      const detail = await pages.inject({ url: "/settings/mill-valley" });
      expect(detail.statusCode).toBe(200);
      expect(detail.body).toMatch(/coming soon/iu);
      expect(detail.body).toContain("Mill &lt;b&gt;");
      expect(detail.body).toContain(firstBanner);
      expect(detail.body).toContain("Art by a miller");
      expect(detail.body).not.toContain(`href="${FARM}/worlds"`);
      expect(detail.body).not.toContain("Start with Anytown");
      const shown = await pages.inject({ url: banner });
      expect(shown.headers["content-type"]).toBe("image/webp");
      expect((await sharp(shown.rawPayload).metadata()).width).toBe(1920);
      expect((await pages.inject({ url: "/settings/mill-valley/logo.webp" })).statusCode).toBe(404);
      expect((await pages.inject({ url: "/settings/mill-valley/banner" })).statusCode).toBe(404);
      // Worlds would look for its list, and there is none.
      expect((await pages.inject({ url: "/settings.json" })).json().settings).toEqual([]);
      expect((await staff.inject({ url: "/world-list?change=mill-valley" })).body).toContain(
        "Art by a miller",
      );

      // A second picture lies on the first, only with it and in its shape, and stays its own file.
      const clear = async (width: number, height: number) => {
        const background = { r: 200, g: 90, b: 20, alpha: 0 };
        const drawn = sharp({ create: { width, height, channels: 4, background } });
        return new Blob([new Uint8Array(await drawn.png().toBuffer())]);
      };
      expect(page).not.toContain("--front:");
      expect((await save({ ...changes, front: await clear(900, 900) })).body).toContain(
        "has to have the same shape",
      );
      expect((await save({ ...changes, front: await clear(1000, 300) })).statusCode).toBe(303);
      const layered = await read();
      const front = "/settings/mill-valley/front.webp";
      expect(layered).toMatch(/--scene:url\('\/settings\/mill-valley\/banner-\d+\.webp'\)/u);
      expect((await pages.inject({ url: firstBanner })).statusCode).toBe(404);
      expect(layered).toMatch(/--front:url\('\/settings\/mill-valley\/front-\d+\.webp'\)/u);
      // Phones see the wide picture too, so also what is in front of it.
      expect(layered).toMatch(/--phone-front:url\('\/settings\/mill-valley\/front-\d+\.webp'\)/u);
      const seen = await sharp((await pages.inject({ url: front })).rawPayload).metadata();
      expect(seen).toMatchObject({ width: 1000, hasAlpha: true });
      expect((await save({ ...changes, "drop-banner": "yes" })).statusCode).toBe(400);
      expect((await save({ ...changes, "phone-front": await clear(9, 9) })).statusCode).toBe(400);
      // With a picture of their own, the wide one's people would stand in the wrong place.
      expect((await save({ ...changes, phone: await clear(600, 560) })).statusCode).toBe(303);
      expect(await read()).not.toContain("--phone-front:");
      const forPhones = { ...changes, "phone-front": await clear(1200, 1120) };
      expect((await save(forPhones)).statusCode).toBe(303);
      expect(await read()).toMatch(
        /--phone-front:url\('\/settings\/mill-valley\/phone-front-\d+\.webp'\)/u,
      );
      const without = { "drop-front": "yes", "drop-phone": "yes", "drop-phone-front": "yes" };
      expect((await save({ ...changes, ...without })).statusCode).toBe(303);
      expect(await read()).not.toContain("front:url(");

      // Many makers fold up under a short line.
      const many = "Art by millers.\n\nWheel by Ada (https://mill.example/a).\nSails by <Bo>.";
      expect((await save({ ...changes, notice: many })).statusCode).toBe(303);
      const folded = await read();
      expect(folded).toContain(`<div class="notice"><p>Art by millers.</p><details>`);
      expect(folded).toContain(`href="https://mill.example/a"`);
      expect(folded).toContain("<p>Sails by &lt;Bo&gt;.</p></details>");

      // Separate art can keep its full license at a named, keyboard-accessible link.
      const credits = "https://art.example.com/people_(edited).txt?part=people&license=share-alike";
      const linkedNotice = [
        "Art by millers.",
        `[People & <makers> credits](${credits}).`,
        "[Unsafe](javascript:alert(1)) [Private](https://name:secret@example.com/credits)",
        "[Plain](http://art.example.com/credits) <img src=x onerror=alert(1)>",
        "Source: https://art.example.com/source_(edited).",
      ].join("\n");
      expect((await save({ ...changes, notice: linkedNotice })).statusCode).toBe(303);
      const linked = await read();
      expect(linked).toContain('<div class="notice"><p>Art by millers.</p>');
      expect(linked).toContain(
        `<a href="${credits.replaceAll("&", "&amp;")}" rel="noopener">People &amp; &lt;makers&gt; credits</a>.`,
      );
      expect(linked).toContain(
        '<a href="https://art.example.com/source_(edited)" rel="noopener">https://art.example.com/source_(edited)</a>.',
      );
      expect(linked).toContain("[Unsafe](javascript:alert(1))");
      expect(linked).toContain("[Private](https://name:secret@example.com/credits)");
      expect(linked).toContain("[Plain](http://art.example.com/credits)");
      expect(linked).toContain("&lt;img src=x onerror=alert(1)&gt;");
      expect(linked).not.toContain('href="javascript:');
      expect(linked).not.toContain('href="https://name:secret@');
      expect(linked).not.toContain('href="http://art.example.com/credits"');
      expect(linked).not.toContain("<img src=x");

      // A website is named, so that it isn't taken for a way into the game.
      const site = "https://www.mill.example/event";
      expect((await save({ ...changes, site })).statusCode).toBe(400);
      expect((await save({ ...changes, site: "javascript:a", siteWords: "A" })).statusCode).toBe(
        400,
      );
      expect((await save({ ...changes, site, siteWords: "About the event" })).statusCode).toBe(303);
      expect(await read()).toContain(
        `<a href="${site}" rel="noopener">About the event</a><br>mill.example`,
      );

      // A font only comes with its license, and a color is only a color.
      const font = new Blob(["wOF2 and its letters"]);
      expect((await save({ ...changes, font })).statusCode).toBe(400);
      expect((await save({ ...changes, dark: "red;}" })).statusCode).toBe(400);
      const styled = { ...changes, font, license: new Blob(["Pass it on."]), ink: "#2B1f17" };
      expect((await save(styled)).statusCode).toBe(303);
      expect(await read()).toContain("--ink:#2b1f17");
      const withFont = await pages.inject({ url: "/settings/mill-valley" });
      expect(withFont.body).toMatch(/\/settings\/mill-valley\/font-\d+\.woff2/u);
      expect(withFont.body).toMatch(/\/settings\/mill-valley\/license-\d+\.txt/u);
      expect((await pages.inject({ url: "/settings/mill-valley/license.txt" })).body).toBe(
        "Pass it on.",
      );
      expect((await save({ ...changes, "drop-license": "yes" })).statusCode).toBe(400);

      // Only pictures, and not a drawing that can name other files.
      const drawing = new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>`]);
      expect((await save({ ...changes, logo: drawing })).statusCode).toBe(400);
      expect((await save({ ...changes, home: "http://mill.example" })).statusCode).toBe(400);

      // Once it has a world, and without a picture of its own again.
      const open = { ...changes, home: FARM, "drop-banner": "yes" };
      expect((await save(open)).statusCode).toBe(303);
      expect(await read()).toContain(`--scene:url('${FARM}/theme/sign-in.webp')`);
      expect(await read()).not.toContain("Coming soon");
      expect((await pages.inject({ url: "/settings.json" })).json().settings).toHaveLength(1);
      await Promise.all([pages.close(), staff.close()]);
    });

    it("lets staff import a checked organizer page without changing public discovery JSON", async () => {
      await db.delete(listedSettings);
      const profile = settingPageProfileFixture();
      const directory = { ...config, setting: undefined, worldLists: { keepsList: true } };
      const staff = Fastify();
      staff.addHook("onRequest", async (request) => {
        Object.assign(request, { staffPlayer: { id: "p", isStaff: true } });
      });
      registerWorldListManagerRoutes(staff, directory, db, keep(null));
      const pages = Fastify();
      registerWorldListRoutes(pages, directory, db, keep(null));
      const save = async (fields: Record<string, string>) => {
        const form = new FormData();
        for (const [name, value] of Object.entries(fields)) form.set(name, value);
        const sent = new Response(form);
        return staff.inject({
          method: "POST",
          url: "/world-list/settings",
          headers: { "content-type": sent.headers.get("content-type")! },
          payload: Buffer.from(await sent.arrayBuffer()),
        });
      };
      const values = {
        name: "Mill Valley",
        setting: "mill-valley",
        home: FARM,
        isShown: "yes",
        page: JSON.stringify(profile),
      };
      expect((await save(values)).statusCode).toBe(303);
      expect((await listSettings(db))[0]!.page).toEqual(profile);
      expect((await pages.inject({ url: "/settings.json" })).json()).toEqual({
        format: 1,
        settings: [{ setting: "mill-valley", name: "Mill Valley", home: FARM }],
      });
      const form = await staff.inject({ url: "/world-list?change=mill-valley" });
      expect(form.body).toContain("Page content as JSON");
      expect(form.body).toContain("&quot;headline&quot;");
      expect(form.body).toContain(profile.headline);
      const changes = { ...values, changes: "mill-valley" };
      const broken = await save({ ...changes, page: '{"format":' });
      expect(broken.statusCode).toBe(400);
      expect(broken.body).toContain("valid JSON");
      expect((await listSettings(db))[0]!.page).toEqual(profile);
      const unsafe = { ...profile, hero: { ...profile.hero, src: "javascript:bad" } };
      expect((await save({ ...changes, page: JSON.stringify(unsafe) })).statusCode).toBe(400);
      expect((await listSettings(db))[0]!.page).toEqual(profile);
      // An old form that has no profile field does not silently remove the page.
      const { page: _page, ...without } = changes;
      expect((await save(without)).statusCode).toBe(303);
      expect((await listSettings(db))[0]!.page).toEqual(profile);
      // Explicitly clearing it restores the ordinary page without changing the setting.
      expect((await save({ ...changes, page: "" })).statusCode).toBe(303);
      expect((await listSettings(db))[0]!.page).toBeNull();
      // Unexpected data already in the database cannot bypass the same boundary.
      await db.update(listedSettings).set({ page: unsafe });
      expect((await listSettings(db))[0]!.page).toBeNull();
      expect((await pages.inject({ url: "/settings/mill-valley" })).body).not.toContain(
        "javascript:bad",
      );
      await Promise.all([staff.close(), pages.close()]);
    });

    it("is found through the directory, and holds while it is down", async () => {
      const told: [string, string | undefined][] = [];
      let isUp = true;
      let isInList = false;
      let isListed = false;
      const found: Found = {
        ...{ address: CITY, name: "City", runBy: null, lock: "open", welcomesOfficial: false },
        ...{ people: 0, isOfficial: true, isUp: true },
      };
      const get = async (url: string, options?: RequestInit) => {
        if (options?.body) isInList = isListed;
        told.push([url, options?.body as string | undefined]);
        if (!isUp) throw new Error("down");
        return url.endsWith("/settings.json")
          ? { settings: [null, { setting: "mill-valley", home: FARM }] }
          : {
              setting: "mill-valley",
              worlds: isInList ? [found, { ...found, address: PLAY }] : [found],
            };
      };
      const warn = vi.fn();
      const directory = "http://play.directory.localhost";
      const make = (worldLists: object) =>
        createFinder(
          db,
          { ...config, worldLists: { directory, ...worldLists } },
          { said: async () => ({ isListed }), keeper: null, warn, get },
        );
      // Until its host makes it public, it says nothing about itself.
      await make({ settingHome: CITY }).lookNow();
      expect(told).toEqual([[`${CITY}/worlds.json`, undefined]]);
      told.length = 0;
      isListed = true;
      const finder = make({});
      await finder.lookNow();
      expect(told).toEqual([
        [`${directory}/settings.json`, undefined],
        [`${FARM}/worlds.json`, JSON.stringify({ address: PLAY })],
      ]);
      expect((await readFinds(db)).worlds).toEqual([found, { ...found, address: PLAY }]);
      isUp = false;
      await finder.lookNow();
      await finder.lookNow();
      expect(warn).toHaveBeenCalledTimes(1);
      expect((await readFinds(db)).worlds).toEqual([found, { ...found, address: PLAY }]);
      isUp = true;
      told.length = 0;
      // Private again: the list hears it once, to take it off, and then nothing.
      isListed = false;
      for (let look = 0; look < 3; look += 1) await finder.lookNow();
      const toList = told.filter(([url]) => url === `${FARM}/worlds.json`);
      expect(toList.map(([, body]) => body !== undefined)).toEqual([true, false, false]);
    });
  });

  describe("worlds found in a list", () => {
    const cityKey: WorldKey = {
      privateKey: generateKeyPairSync("ed25519")
        .privateKey.export({ format: "der", type: "pkcs8" })
        .toString("base64url"),
      idSecret: "the city's",
    };
    const state = "a-state-of-our-very-own";
    const crossing = () =>
      createCrossing(db, config, {}, async () => ({ name: "City", key: publicHalf(cityKey) }));
    const finds = async (...worlds: Partial<Found>[]) => {
      const set = {
        keeper: CITY,
        heardAt: new Date(),
        worlds: worlds.map((world) => ({
          ...{ address: CITY, name: "City", runBy: "Bo", lock: "open", people: 4 },
          ...{ welcomesOfficial: false, isOfficial: false, isUp: true },
          ...world,
        })),
      };
      await db
        .insert(worldFinds)
        .values(set)
        .onConflictDoUpdate({ target: worldFinds.isOnly, set });
    };
    const passFor = (id: string) =>
      writePass(cityKey, {
        ...{ from: CITY, to: PLAY, state, id: id.repeat(43), name: "Ruth" },
        look: { bodyType: "female", skinTint: "bronze", layers: {} },
      });
    const come = (id: string, more: object = {}) =>
      crossing().arrive({ from: CITY, state, pass: passFor(id), ...more });
    const guest = async (id: string) =>
      (await db.query.players.findFirst({
        where: eq(players.authentikSub, `guest:${CITY}:${id.repeat(43)}`),
      }))!;
    const who = `finder-${crypto.randomUUID()}@example.test`;

    beforeAll(async () => {
      const [player] = await db
        .insert(players)
        .values({ authentikSub: who, email: who, displayName: "Finder" })
        .returning();
      await createReadyCharacter(player!.id, "Tess");
    });
    beforeEach(async () => {
      await db.delete(otherWorlds);
      await db.delete(worldGate);
      await db.delete(worldGuests);
    });
    afterAll(async () => {
      await db.delete(otherWorlds);
      await db.delete(worldGate);
      await db.delete(worldFinds);
    });

    it("may be walked to only from an official world, and only when they let its players in", async () => {
      const go = async () =>
        "ask" in (await crossing().leave({ who, to: `${FARM}/` })) ? "asks" : "refuses";
      const farm = { address: FARM, name: "Farm", runBy: null, welcomesOfficial: true };
      await finds(farm);
      expect(await go()).toBe("refuses");
      await finds(farm, { address: PLAY, isOfficial: true });
      expect(await go()).toBe("asks");
      const { worlds } = await crossing().others({ authentikSub: who });
      expect(worlds).toMatchObject([{ address: FARM, canWalk: true, people: 4 }]);
      // Our own staff have the last word.
      await db
        .insert(otherWorlds)
        .values({ address: FARM, name: "Farm", runBy: "Ada", leadsThere: false, welcomes: false });
      expect(await go()).toBe("refuses");
      expect((await crossing().others({ authentikSub: who })).worlds).toEqual([]);
      await db.delete(otherWorlds);
      await changeGate(db, { showsOthers: false });
      expect(await go()).toBe("refuses");
      expect((await crossing().others({ authentikSub: who })).worlds).toEqual([]);
    });

    it("may be private, and then an official world's players get there by its address", async () => {
      const asks = vi.fn(async (address: string) => ({
        ...{ name: "Farm", key: "k" },
        said: { address, setting: "mill-valley", welcomesOfficial: true, runBy: "Ada", ...says },
      }));
      let says: object = {};
      const go = async () => {
        const there = createCrossing(db, config, {}, async () => null, asks);
        const answer = await there.leave({ who, to: `${FARM}/` });
        return "ask" in answer ? answer.ask.runBy : "refuses";
      };
      await finds();
      expect(await go()).toBe("refuses");
      expect(asks).not.toHaveBeenCalled();
      await finds({ address: PLAY, isOfficial: true });
      expect(await go()).toBe("Ada");
      says = { welcomesOfficial: false };
      expect(await go()).toBe("refuses");
      says = { setting: "elsewhere" };
      expect(await go()).toBe("refuses");
      // The people who run the setting took it off.
      says = {};
      await db.update(worldFinds).set({ leftOut: [markOf(FARM)] });
      expect(await go()).toBe("refuses");
      await db.update(worldFinds).set({ leftOut: [] });
      await changeGate(db, { showsOthers: false });
      expect(await go()).toBe("refuses");
    });

    it("send their players here only if they are official and we said so", async () => {
      await finds({ isOfficial: true });
      expect(await come("a")).toHaveProperty("refused");
      await changeGate(db, { welcomesOfficial: true });
      expect(await crossing().welcomed()).toEqual([{ address: CITY, name: "City" }]);
      expect(await come("a")).toHaveProperty("who");
      const player = await guest("a");
      expect(await crossing().whyNotHere(player)).toBeNull();
      expect(await crossing().others(player)).toEqual({
        ...{ home: { address: CITY, name: "City" }, worlds: [] },
      });
      // Off the official list, they are out, and can still go home.
      await finds({ isOfficial: false });
      expect(await crossing().welcomed()).toEqual([]);
      expect(await crossing().whyNotHere(player)).toHaveProperty("refused");
      expect(await crossing().leave({ who: player.authentikSub, to: `${CITY}/` })).toEqual({
        go: `${CITY}/`,
      });
    });

    it("the password is asked once, and again when it changes", async () => {
      await finds({ isOfficial: true });
      await changeGate(db, { welcomesOfficial: true, lock: "password", password: "red barn" });
      expect((await readGate(db)).passwordHash).not.toContain("barn");
      expect(await come("b")).toMatchObject({ askPassword: { isWrong: false } });
      expect(await come("b", { password: "blue" })).toMatchObject({
        askPassword: { isWrong: true },
      });
      expect(await guest("b")).toBeUndefined();
      expect(await come("b", { password: " red barn " })).toHaveProperty("who");
      expect(await come("b")).toHaveProperty("who");
      expect(await crossing().whyNotHere(await guest("b"))).toBeNull();
      // Saved again without a new one, it stays.
      await changeGate(db, { lock: "password" });
      expect(await come("b")).toHaveProperty("who");
      await changeGate(db, { password: "green barn" });
      expect(await crossing().whyNotHere(await guest("b"))).toHaveProperty("refused");
      expect(await come("b")).toHaveProperty("askPassword");
    });

    it("an invite lets somebody in once and from then on, also after it is gone", async () => {
      await finds({ isOfficial: true });
      const inviteCode = newInviteCode();
      await changeGate(db, { welcomesOfficial: true, lock: "invited", inviteCode });
      expect(await crossing().isInvited(inviteCode)).toBe(true);
      expect(await come("c")).toHaveProperty("refused");
      expect(await come("c", { invite: "x".repeat(24) })).toHaveProperty("refused");
      expect(await come("c", { invite: inviteCode })).toHaveProperty("who");
      await changeGate(db, { inviteCode: null });
      expect(await crossing().isInvited(inviteCode)).toBe(false);
      expect(await come("c")).toHaveProperty("who");
      expect(await come("d", { invite: inviteCode })).toHaveProperty("refused");
      // It is no way round whose players may come at all.
      await changeGate(db, { inviteCode, welcomesOfficial: false });
      expect(await come("d", { invite: inviteCode })).toHaveProperty("refused");
    });

    it("staff choose who may come in, and GMs never see the invite link", async () => {
      const as = async (flags: { isStaff: boolean; isGm: boolean }) => {
        const sub = `gate-${crypto.randomUUID()}`;
        await db
          .insert(players)
          .values({ authentikSub: sub, email: "", displayName: "Keeper", ...flags });
        const headers = {
          ...{ ...TEST_PROXY_ASSERTION_HEADERS, "x-authentik-uid": sub },
          ...{ origin: plain.appExternalUrl, host: new URL(plain.appExternalUrl).host },
        };
        return {
          read: () => app.inject({ url: "/manager/other-worlds", headers }),
          send: (what: string, form: Record<string, string>) =>
            app.inject({
              ...{ method: "POST", url: `/manager/other-worlds/${what}` },
              headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
              payload: String(new URLSearchParams(form)),
            }),
        };
      };
      const [staff, gm] = [
        await as({ isStaff: true, isGm: false }),
        await as({ isStaff: false, isGm: true }),
      ];
      expect((await gm.send("gate", { lock: "open" })).statusCode).toBe(403);
      expect((await gm.send("invite", {})).statusCode).toBe(403);
      expect((await staff.send("gate", { lock: "password" })).statusCode).toBe(400);
      const typed = { lock: "password", password: "red barn" };
      expect((await staff.send("gate", typed)).statusCode).toBe(303);
      expect((await staff.send("invite", {})).statusCode).toBe(303);
      const { lock, inviteCode, isListed } = await readGate(db);
      expect(lock).toBe("password");
      expect(isListed).toBe(false);
      expect((await gm.send("listed", { isListed: "true" })).statusCode).toBe(403);
      expect((await staff.read()).body).toContain("Not public.");
      await staff.send("listed", { isListed: "true" });
      expect((await readGate(db)).isListed).toBe(true);
      expect((await staff.read()).body).toContain("Take it off the list");
      await staff.send("listed", { isListed: "false" });
      expect((await readGate(db)).isListed).toBe(false);
      expect((await staff.read()).body).toContain(`/invite/${inviteCode}`);
      const seen = (await gm.read()).body;
      expect(seen).not.toContain(inviteCode);
      expect(seen).not.toContain("red barn");
      await staff.send("uninvite", {});
      expect((await readGate(db)).inviteCode).toBeNull();
    });
  });
}
