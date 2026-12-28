/**
 * The list of a setting's worlds, for other worlds (/worlds.json) and for people (/worlds), in the
 * world that keeps it. In the one that keeps the list of the worlds without a setting there is also
 * the directory of settings: /settings for people, /settings.json for worlds. All of it is public, on the game's own address.
 */
import type { FastifyInstance } from "fastify";
import { asc, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import type { Found, WorldListKeeper } from "../crossing/listed.ts";
import { esc } from "./_layout.ts";
import { sendPublicPage } from "./public-page.ts";

export const listSettings = (db: Db) =>
  db.query.listedSettings.findMany({ orderBy: asc(schema.listedSettings.name) });

export const LOCK_WORDS = {
  open: "",
  password: "Needs a password",
  invited: "By invitation",
} as const;
export const peopleHere = (people: number): string =>
  people === 0 ? "Nobody there now" : people === 1 ? "1 person there now" : `${people} there now`;

const row = ({ address, name, runBy, lock, people, isUp }: Found): string => {
  const facts = [
    runBy ? `Run by ${esc(runBy)}` : "",
    isUp ? peopleHere(people) : "Closed now",
    LOCK_WORDS[lock],
  ].filter(Boolean);
  return `<li class="panel"><h3 style="margin-top:0"><a href="${esc(address)}" rel="noopener">${esc(name)}</a></h3>
    <p>${facts.join(" · ")}<br><span class="dim">${esc(new URL(address).host)}</span></p></li>`;
};
const rows = (worlds: readonly Found[]) =>
  `<ul style="display:grid;gap:12px">${worlds.map(row).join("")}</ul>`;

/** Only what can stand in a page's rules about where its pictures come from. */
const PLAIN_ADDRESS = /^https?:\/\/[a-z0-9.-]+(:\d+)?$/u;

const SETTINGS_STYLE = `<style>
  .settings{display:grid;gap:1.5rem}
  .settings li{border:1px solid var(--do-line);border-radius:8px;overflow:hidden;background:var(--do-panel)}
  .settings .banner{display:flex;align-items:center;min-height:15rem;padding:1.5rem;background:linear-gradient(90deg,var(--do-black),var(--do-panel-2)) right/cover}
  .settings .banner:hover{text-decoration:none}
  .settings .banner:focus-visible{outline-offset:-4px}
  .settings .banner img{display:block;width:min(264px,70%);max-height:12rem;object-fit:contain;object-position:left;image-rendering:pixelated}
  .settings .under{display:flex;flex-wrap:wrap;gap:.75rem 1.25rem;align-items:center;padding:1rem 1.5rem}
  .settings .under div{flex:1 1 12rem}
  .settings h3{margin:0}
</style>`;

/** A setting with the picture and logo of its home, as people see them where they log in there. */
const settingCard = ({ name, home }: { name: string; home: string }): string => {
  const art = PLAIN_ADDRESS.test(home)
    ? ` style="background-image:linear-gradient(90deg,var(--do-black) 10%,transparent 65%),url('${home}/theme/sign-in.webp')"`
    : "";
  return `<li><a class="banner" href="${esc(home)}" rel="noopener" tabindex="-1" aria-hidden="true"${art}>
      <img src="${esc(home)}/theme/logo.webp" alt="" width="264"></a>
    <div class="under"><div><h3>${esc(name)}</h3><span class="dim">${esc(new URL(home).host)}</span></div>
      <a href="${esc(home)}/worlds" rel="noopener">Its other worlds</a>
      <a class="btn btn-primary" href="${esc(home)}" rel="noopener">Go to ${esc(name)}</a></div></li>`;
};

export function registerWorldListRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  keeper: WorldListKeeper,
): void {
  const isDirectory = !config.setting;

  app.get("/worlds.json", async (_request, reply) =>
    reply.header("cache-control", "no-store").send(await keeper.list()),
  );
  app.post<{ Body: { address?: unknown } | null }>(
    "/worlds.json",
    { bodyLimit: 1000 },
    async ({ body }, reply) => {
      reply.header("cache-control", "no-store");
      if ((await keeper.report(body?.address)) === "busy") {
        return reply.code(503).header("retry-after", "120").send({ error: "Try again later." });
      }
      // Also when it was refused: a world that can't be listed can still see the others.
      return keeper.list();
    },
  );

  app.get("/worlds", async (_request, reply) => {
    const { worlds } = await keeper.list();
    const official = worlds.filter(({ isOfficial }) => isOfficial);
    const others = worlds.filter(({ isOfficial }) => !isOfficial);
    const body = `${official.length ? `<section><h2>Official</h2>${rows(official)}</section>` : ""}
    ${
      others.length
        ? isDirectory
          ? rows(others)
          : `<section><h2>Unofficial</h2><p>Players host these themselves. What happens there doesn't count in the official ones.</p>${rows(others)}</section>`
        : ""
    }
    ${worlds.length ? "" : "<p>None are open now.</p>"}`;
    return sendPublicPage(reply, config, {
      path: "/worlds",
      title: isDirectory ? "Towns" : "Worlds",
      lead: isDirectory
        ? `Towns that people host with Manytowns, without a setting. Whoever runs one makes its rules.`
        : `Places to play in the setting of ${esc(config.brandName)}.`,
      body,
      cache: "no-store",
    });
  });

  if (!isDirectory) return;
  /** Staff add one on their page for the list, so no other page has to change when they do. */
  app.get("/settings", async (_request, reply) => {
    const settings = await listSettings(db);
    return sendPublicPage(reply, config, {
      path: "/settings",
      title: "Supported settings",
      lead: `Each of these is a world of its own to play in, with its own rules, made with Manytowns.`,
      body: settings.length
        ? `${SETTINGS_STYLE}<ul class="settings">${settings.map(settingCard).join("")}</ul>`
        : "<p>None are listed yet.</p>",
      picturesFrom: settings.map(({ home }) => home).filter((home) => PLAIN_ADDRESS.test(home)),
      cache: "no-store",
    });
  });
  app.get("/settings.json", async (_request, reply) =>
    reply.header("cache-control", "no-store").send({
      format: 1,
      settings: (await listSettings(db)).map(({ setting, name, home }) => ({
        setting,
        name,
        home,
      })),
    }),
  );
}
