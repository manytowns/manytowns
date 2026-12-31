/**
 * The list of a setting's worlds, for other worlds (/worlds.json) and for people (/worlds), in the
 * world that keeps it. In the one that keeps the list of the worlds without a setting there is also
 * the directory of settings: /settings for people, with those that are still coming, and /settings.json for
 * worlds, with those that have a world. All of it is public, on the game's own address.
 */
import type { FastifyInstance } from "fastify";
import { asc, schema, sql, type Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import type { Found, WorldListKeeper } from "../crossing/listed.ts";
import { fileUrl, sendFile, type Kind } from "../setting-files.ts";
import { esc } from "./_layout.ts";
import { sendPublicPage } from "./public-page.ts";

/** Those with a world first. Which files each has, without the files. */
export async function listSettings(db: Db) {
  const { listedSettings, listedSettingFiles } = schema;
  const [settings, files] = await Promise.all([
    db.query.listedSettings.findMany({
      orderBy: [sql`${listedSettings.home} is null`, asc(sql`lower(${listedSettings.name})`)],
    }),
    db
      .select({ setting: listedSettingFiles.setting, kind: listedSettingFiles.kind })
      .from(listedSettingFiles),
  ]);
  return settings.map((one) => ({
    ...one,
    has: new Set<Kind>(
      files.filter((file) => file.setting === one.setting).map(({ kind }) => kind),
    ),
  }));
}
export type Setting = Awaited<ReturnType<typeof listSettings>>[number];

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

/**
 * Lettering at the left, a panel with the words at the right, and the picture behind both. On a narrow
 * card they stand under each other, with the picture between them. A setting changes only the values.
 */
const SETTINGS_STYLE = `<style>
  .settings{display:grid;gap:1.5rem}
  .settings li{container:setting/inline-size}
  .settings .setting{margin:0}
  .setting{position:relative;isolation:isolate;display:flex;align-items:center;justify-content:space-between;gap:1.5rem;min-height:18rem;padding:1.5rem;
    box-sizing:border-box;overflow:hidden;border-radius:8px;image-rendering:pixelated;
    background:linear-gradient(90deg,var(--dark) 8%,transparent 50%),var(--front,none) center/cover,var(--scene) center/cover var(--dark)}
  .setting.plain{background:linear-gradient(90deg,var(--dark),var(--do-panel-2))}
  .setting h3{margin:0;flex:0 1 352px;min-width:0}
  .setting h3.words{flex:1 1 0;font:400 clamp(2rem,7cqw,3.4rem)/1 var(--font-display);color:var(--do-amber)}
  .setting h3 img{display:block;image-rendering:auto;width:100%;height:auto;max-height:14rem;object-fit:contain;object-position:left}
  .sign{position:relative;flex:0 1 19rem;box-sizing:border-box;padding:1.75rem 1.75rem 1.5rem;text-align:center;font-size:1.0625rem;line-height:1.35;
    background:color-mix(in srgb,var(--do-black) 90%,transparent);border:1px solid var(--do-line);border-radius:8px}
  .sign p{margin:0 0 .5rem;text-wrap:balance;overflow-wrap:anywhere}
  .sign p+p{font-size:.875rem}
  .sign .coming{display:inline-block;margin-top:.35rem;font-size:1.25rem;line-height:1;color:var(--do-amber)}
  .sign .stamp{padding:.5rem .7rem .3rem;text-transform:uppercase;letter-spacing:.06em;border:3px double currentColor;rotate:-3deg}
  .sign .site{margin:.9rem 0 0;font-size:.875rem}
  .sign .btn{margin:.35rem 0 .75rem}
  .sign.own{color:var(--ink);background:none;border:0 solid transparent;border-radius:0;border-image:var(--panel) 33.3334% fill/32px/0 stretch}
  .sign.own .coming{color:var(--mark)}
  .sign.own a:not(.btn){color:var(--link);text-decoration:underline}
  .sign.posts::before{content:"";position:absolute;z-index:-1;inset:-.75rem 2.5rem -4rem;
    background:var(--post) left/16px auto repeat-y,var(--post) right/16px auto repeat-y}
  .settings .notice{margin:.6rem 0 0;font-size:.85rem;color:var(--do-dim)}
  .settings .notice p{margin:0;overflow-wrap:anywhere}
  .settings .notice summary{width:fit-content;padding:.35rem 0;color:var(--do-ink);text-decoration:underline;cursor:pointer}
  .settings .notice p+p{margin-top:.5rem}
  .fonts{margin-top:1.5rem;font-size:.85rem;color:var(--do-dim)}
  /* The panel covers the middle here, so the picture moves over: its middle shows beside the panel. */
  @container setting (min-width:640px) and (max-width:899px){
    .setting:not(.plain){background-position:0 0,63% 50%,63% 50%}
  }
  @container setting (max-width:639px){
    .setting{flex-direction:column;gap:0;min-height:0;padding:1rem 1rem 2.5rem;
      background:linear-gradient(180deg,var(--dark),transparent 9rem),linear-gradient(180deg,transparent 60cqw,var(--dark) 93cqw),
        var(--phone-front,none) top/auto 93.4cqw no-repeat,var(--phone,var(--scene)) top/auto 93.4cqw no-repeat var(--dark)}
    .setting.plain{padding-bottom:1rem}
    .setting h3{flex:none;width:220px;min-height:calc(65cqw - 1rem)}
    .setting h3 img{max-height:6.5rem;object-position:center}
    .setting h3.words{flex:none;width:100%;min-height:0;padding:1.5rem 0;text-align:center}
    .setting:not(.plain) h3.words{min-height:calc(65cqw - 1rem)}
    .sign{flex:none;width:100%;max-width:21rem}
  }
</style>`;

/**
 * A setting with its picture and lettering: those staff gave it here, or else those of its home, as
 * people see them where they log in there. With none, its name stands large in their place.
 */
const settingCard = (setting: Setting): string => {
  const { name, home, about, site, siteWords, notice, look, has } = setting;
  const itsHome = home !== null && PLAIN_ADDRESS.test(home) ? home : null;
  const own = (kind: Kind) => (has.has(kind) ? fileUrl("/settings", setting, kind) : null);
  const scene = own("banner") ?? (itsHome && `${itsHome}/theme/sign-in.webp`);
  const logo = own("logo") ?? (itsHome && `${itsHome}/theme/logo.webp`);
  const panel = own("panel");
  const phone = own("phone");
  const front = own("banner") && own("front");
  const pictures = {
    ...{ scene, front, phone, panel, post: own("post") },
    // Without a picture for phones they see the wide one, and then what belongs in front of that.
    "phone-front": phone ? own("phone-front") : front,
  };
  const style = [
    `--dark:${look.dark ?? "var(--do-black)"}`,
    `--ink:${look.ink ?? "var(--do-ink)"}`,
    `--mark:${look.mark ?? "currentColor"}`,
    `--link:${look.link ?? "inherit"}`,
    ...Object.entries(pictures).flatMap(([value, url]) =>
      url ? [`--${value}:url('${url}')`] : [],
    ),
  ].join(";");
  const font = has.has("font") ? ` style="font-family:'${fontOf(setting)}',var(--font-body)"` : "";
  const sign = `<div class="sign${panel ? " own" : ""}${panel && pictures.post ? " posts" : ""}"${look.isFontForMark ? "" : font}>
      ${(about ?? "")
        .split("\n")
        .filter(Boolean)
        .map((line) => `<p>${esc(line)}</p>`)
        .join("")}${
        home
          ? `<a class="btn btn-primary" href="${esc(home)}/worlds" rel="noopener">See its towns</a>
      <p>or go straight to<br><a href="${esc(home)}" rel="noopener">${esc(new URL(home).host)}</a></p>`
          : `<span class="coming${look.isStamped ? " stamp" : ""}"${look.isFontForMark ? font : ""}>Coming soon</span>`
      }${
        // It names the website, so that nobody takes it for a way into the game.
        site && siteWords
          ? `<p class="site"><a href="${esc(site)}" rel="noopener">${esc(siteWords)}</a><br>${esc(new URL(site).host.replace(/^www\./u, ""))}</p>`
          : ""
      }</div>`;
  return `<li><section id="setting-${esc(setting.setting)}" class="setting${scene ? "" : " plain"}" style="${style}">
    ${logo ? `<h3><img src="${esc(logo)}" alt="${esc(name)}" width="352"></h3>` : `<h3 class="words">${esc(name)}</h3>`}
    ${sign}</section>${notice ? smallPrint(notice, name) : ""}</li>`;
};

/** The first line, with the rest folded under it: some art has many makers, and all have to be named. */
const smallPrint = (notice: string, name: string): string => {
  const [first = "", ...rest] = notice.split("\n").map((line) => `<p>${withLinks(line)}</p>`);
  return `<div class="notice">${first}${
    rest.length
      ? `<details><summary aria-label="Full credits of ${esc(name)}">Full credits</summary>${rest.join("")}</details>`
      : ""
  }</div>`;
};

/** A setting's makers' notice belongs wherever the setting is shown. */
export const settingNotice = (notice: string | null): string =>
  notice ? `<p class="notice">${withLinks(notice)}</p>` : "";

/** Credits can name a link, or leave its HTTPS address in the words. */
const withLinks = (text: string): string => {
  const links = /\[([^\]\r\n]+)\]\(((?:[^\s<>"()]|\([^()\s<>"\r\n]*\))*)\)|(https:\/\/[^\s"<>]+)/gu;
  let shown = "";
  let after = 0;
  for (const found of text.matchAll(links)) {
    const [whole, label, named, bare] = found;
    let address = named ?? bare ?? "";
    let ending = "";
    if (bare) {
      // Keep sentence punctuation outside a bare link, but retain balanced URL parentheses.
      address = bare.replace(/[.,;:!?]+$/u, "");
      while (address.endsWith(")") && address.split(")").length > address.split("(").length)
        address = address.slice(0, -1);
      ending = bare.slice(address.length);
    }
    shown += esc(text.slice(after, found.index));
    try {
      const url = new URL(address);
      if (url.protocol !== "https:" || url.username || url.password) throw new Error();
      shown += `<a href="${esc(address)}" rel="noopener">${esc(label ?? address)}</a>${esc(ending)}`;
    } catch {
      shown += esc(whole);
    }
    after = found.index + whole.length;
  }
  return shown + esc(text.slice(after));
};

const fontOf = ({ setting }: Setting): string => `setting-${setting}`;
/** The lettering that settings bring, and the licenses it is passed on under. */
const fontsOf = (settings: readonly Setting[]): { style: string; licenses: string } => {
  const withFont = settings.filter(({ has }) => has.has("font"));
  return {
    style: `<style>${withFont
      .map(
        (one) =>
          `@font-face{font-family:"${fontOf(one)}";src:url("${fileUrl("/settings", one, "font")}") format("woff2");font-display:swap}`,
      )
      .join("")}</style>`,
    licenses: withFont.length
      ? `<p class="fonts">Font licenses: ${withFont
          .map((one) => `<a href="${fileUrl("/settings", one, "license")}">${esc(one.name)}</a>`)
          .join(" · ")}</p>`
      : "",
  };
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
    const settings = (await listSettings(db)).filter(({ isShown }) => isShown);
    const fonts = fontsOf(settings);
    return sendPublicPage(reply, config, {
      path: "/settings",
      title: "Supported settings",
      lead: `A setting has its own stories and rules. It can hold many towns, run by different people: official ones, and places that players make themselves.`,
      body: settings.length
        ? `${SETTINGS_STYLE}${fonts.style}<ul class="settings">${settings.map(settingCard).join("")}</ul>${fonts.licenses}`
        : "<p>None are listed yet.</p>",
      picturesFrom: settings.flatMap(({ home }) =>
        home && PLAIN_ADDRESS.test(home) ? [home] : [],
      ),
      cache: "no-store",
    });
  });
  app.get("/settings.json", async (_request, reply) =>
    reply.header("cache-control", "no-store").send({
      format: 1,
      settings: (await listSettings(db)).flatMap(({ setting, name, home, isShown }) =>
        home && isShown ? [{ setting, name, home }] : [],
      ),
    }),
  );
  app.get<{ Params: { setting: string; file: string } }>(
    "/settings/:setting/:file",
    ({ params }, reply) => sendFile(reply, db, params, { forStaff: false }),
  );
}
