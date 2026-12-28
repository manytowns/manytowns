/**
 * The list of a setting's worlds, for other worlds (/worlds.json) and for people (/worlds), in the
 * world that keeps it. In the one that keeps the list of the worlds without a setting there is also
 * the directory of settings: /settings.json. All of it is public, on the game's own address.
 */
import type { FastifyInstance } from "fastify";
import { asc, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import type { Found, WorldListKeeper } from "../crossing/listed.ts";
import { THEME_URL } from "../theme.ts";
import { esc, layout } from "./_layout.ts";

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
  return `<li class="panel"><h3><a href="${esc(address)}" rel="noopener">${esc(name)}</a></h3>
    <p>${facts.join(" · ")}<br><span class="dim">${esc(new URL(address).host)}</span></p></li>`;
};
const rows = (worlds: readonly Found[]) =>
  `<ul style="list-style:none;padding:0;display:grid;gap:12px;overflow-wrap:anywhere">${worlds.map(row).join("")}</ul>`;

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
    const [{ worlds }, settings] = await Promise.all([
      keeper.list(),
      isDirectory ? listSettings(db) : [],
    ]);
    const official = worlds.filter(({ isOfficial }) => isOfficial);
    const others = worlds.filter(({ isOfficial }) => !isOfficial);
    const body = `<p>${
      isDirectory
        ? "Worlds that people host with Manytowns. Whoever runs one makes its rules."
        : `Places to play in the setting of ${esc(config.brandName)}.`
    }</p>
    ${
      settings.length
        ? `<h2>Settings</h2><p>Many worlds can share one setting. Each has a list of its own.</p>
      <ul>${settings.map(({ name, home }) => `<li><a href="${esc(home)}/worlds">${esc(name)}</a></li>`).join("")}</ul>`
        : ""
    }
    ${official.length ? `<h2>Official</h2>${rows(official)}` : ""}
    ${
      others.length
        ? isDirectory
          ? `<h2>Worlds</h2>${rows(others)}`
          : `<h2>Unofficial</h2><p>Players host these themselves. What happens there doesn't count in the official ones.</p>${rows(others)}`
        : ""
    }
    ${worlds.length ? "" : "<p>None is open now.</p>"}`;
    return reply
      .header("cache-control", "no-store")
      .header(
        "content-security-policy",
        "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      )
      .type("text/html")
      .send(
        // On the game's own address the look is served by the game (rpgjs/src/server/theme.ts).
        layout(config, "Worlds", body, { showHeader: false }).replaceAll(THEME_URL, "/theme"),
      );
  });

  if (!isDirectory) return;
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
