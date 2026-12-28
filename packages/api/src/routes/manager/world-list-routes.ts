/**
 * For staff of the world that keeps its setting's list: which worlds are official, and which stand
 * in no list at all. Without a setting it is the directory's: which settings there are.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { eq, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../../config.ts";
import {
  QUIET_MS,
  type ListedWorld,
  type Standing,
  type WorldListKeeper,
} from "../../crossing/listed.ts";
import { ownAddress, plainWords, worldAddress } from "../../crossing/other-worlds.ts";
import { esc } from "../_layout.ts";
import { listSettings, LOCK_WORDS } from "../world-lists.ts";
import { isSetting } from "../world.ts";
import { managerActor } from "./npc-runtimes-routes.ts";
import { managerLayout, managerPageMessage } from "./pages.ts";

const BASE = "/manager/world-list";
const STANDINGS: readonly { standing: Standing; label: string }[] = [
  { standing: "official", label: "Official" },
  { standing: "unofficial", label: "Unofficial" },
  { standing: "hidden", label: "Off the list" },
];
const NOTICES: Record<string, string> = {
  saved: "Saved. Other worlds hear it within a few minutes.",
  deleted: "That setting is off the directory.",
};

const worldRow = (world: ListedWorld, hasSetting: boolean, now: number): string => {
  const { address, name, runBy, lock, standing, seenAt, isListed } = world;
  const isUp = now - seenAt.getTime() < QUIET_MS;
  const picks = STANDINGS.filter((one) => hasSetting || one.standing !== "official")
    .map(
      (one) =>
        `<option value="${one.standing}"${one.standing === standing ? " selected" : ""}>${
          hasSetting || one.standing === "hidden" ? one.label : "On the list"
        }</option>`,
    )
    .join("");
  return `<tr><td><b class="row-name"><a href="${esc(address)}" target="_blank" rel="noopener noreferrer">${esc(name)}</a></b><br><span class="dim">${esc(address)}</span></td>
    <td>${esc(runBy ?? "It doesn't say")}</td>
    <td>${!isListed ? "Not public, so not in the list" : isUp ? "Open" : `Quiet since ${seenAt.toISOString().slice(0, 16).replace("T", " ")} UTC`}${lock === "open" ? "" : `<br><span class="dim">${LOCK_WORDS[lock]}</span>`}</td>
    <td><form method="post" action="${BASE}/stand" style="display:flex;gap:8px;flex-wrap:wrap">
      <input type="hidden" name="address" value="${esc(address)}">
      <select name="standing" aria-label="${esc(name)} is">${picks}</select>
      <button class="mini-btn" type="submit">Save</button></form></td></tr>`;
};

export function registerWorldListManagerRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  keeper: WorldListKeeper,
): void {
  const { listedSettings } = schema;
  const own = ownAddress(config);
  const { setting } = config;

  async function show(reply: FastifyReply, said: { notice?: string; error?: string } = {}) {
    const [worlds, settings] = await Promise.all([keeper.all(), setting ? [] : listSettings(db)]);
    const now = Date.now();
    const body = `<p><a class="mini-link" href="/manager/other-worlds">← Other worlds</a></p>
    ${said.notice ? `<p class="ok-note">${esc(said.notice)}</p>` : ""}
    ${said.error ? `<p class="err-note" role="alert">${esc(said.error)}</p>` : ""}
    <div class="section-head"><h2>${setting ? `Worlds in ${esc(setting)}` : "Worlds without a setting"}</h2>
      <p>${
        setting
          ? "Worlds of this setting report in here once whoever runs them makes them public. Mark the ones that are official. Their players can then walk into unofficial places with their character."
          : "Worlds without a setting report in here once whoever runs them makes them public."
      } <a href="${esc(own)}/worlds">See the public page</a></p></div>
    <div class="table-wrap"><table>
      <thead><tr><th scope="col">World</th><th scope="col">Run by</th><th scope="col">Now</th><th scope="col">It is</th></tr></thead>
      <tbody>${worlds.map((world) => worldRow(world, !!setting, now)).join("") || '<tr><td colspan="4" class="dim">None has reported in yet.</td></tr>'}</tbody></table></div>
    ${
      setting
        ? ""
        : `<div class="section-head"><h2>Settings</h2>
      <p>Which settings there are, and which world keeps each one's list. Worlds find their setting here by its short name.</p></div>
    <div class="table-wrap"><table>
      <thead><tr><th scope="col">Setting</th><th scope="col">Short name</th><th scope="col">Its list is kept at</th><th scope="col"><span class="sr-only">Change</span></th></tr></thead>
      <tbody>${
        settings
          .map(
            (
              one,
            ) => `<tr><td><b>${esc(one.name)}</b></td><td>${esc(one.setting)}</td><td>${esc(one.home)}</td>
        <td><form method="post" action="${BASE}/settings/delete"><input type="hidden" name="setting" value="${esc(one.setting)}">
          <button class="mini-btn mini-btn-danger" type="submit" aria-label="Take ${esc(one.name)} off">Take it off</button></form></td></tr>`,
          )
          .join("") || '<tr><td colspan="4" class="dim">None yet.</td></tr>'
      }</tbody></table></div>
    <form method="post" action="${BASE}/settings" class="fields local-character-form">
      <h3>Add or change a setting</h3>
      <label class="field"><span class="flabel">Name</span><input name="name" maxlength="80" required></label>
      <label class="field"><span class="flabel">Short name</span><input name="setting" maxlength="40" required placeholder="old-mill" autocapitalize="none">
        <span class="dim">Small letters, digits and dashes, just as its worlds write it.</span></label>
      <label class="field"><span class="flabel">Address of the world that keeps its list</span>
        <input name="home" maxlength="300" required inputmode="url" placeholder="https://play.example.com"></label>
      <div class="actions"><button class="btn-primary" type="submit">Save</button></div></form>`
    }`;
    return reply
      .header("Cache-Control", "no-store")
      .code(said.error ? 400 : 200)
      .type("text/html")
      .send(managerLayout(config, "The list of worlds", body, { current: "other-worlds" }));
  }
  const staffOnly = async (request: FastifyRequest, reply: FastifyReply) => {
    const { staffPlayer } = request as { staffPlayer?: { isStaff: boolean } };
    if (staffPlayer?.isStaff) return;
    await reply
      .code(403)
      .type("text/html")
      .send(
        managerPageMessage(
          config,
          "Staff only",
          "Only staff can change this list.",
          "other-worlds",
        ),
      );
  };
  const go = (reply: FastifyReply, done: string) =>
    reply.header("Cache-Control", "no-store").code(303).redirect(`${BASE}?done=${done}`);
  const log = (request: FastifyRequest, about: object, what: string) =>
    request.log.info({ actorPlayerId: managerActor(request).id, ...about }, what);

  app.get<{ Querystring: { done?: string } }>("/world-list", ({ query }, reply) => {
    const done = String(query.done);
    return show(reply, { notice: Object.hasOwn(NOTICES, done) ? NOTICES[done] : undefined });
  });
  app.post<{ Body: Record<string, unknown> | null }>(
    "/world-list/stand",
    { preHandler: staffOnly },
    async (request, reply) => {
      const { address, standing } = request.body ?? {};
      const picked = STANDINGS.find((one) => one.standing === standing)?.standing;
      if (typeof address !== "string" || !picked || (picked === "official" && !setting)) {
        return show(reply, { error: "Pick what that world is." });
      }
      await keeper.stand(address, picked);
      log(request, { world: address, standing: picked }, "a world's standing in the list changed");
      return go(reply, "saved");
    },
  );
  if (setting) return;

  app.post<{ Body: Record<string, unknown> | null }>(
    "/world-list/settings",
    { preHandler: staffOnly },
    async (request, reply) => {
      const said = request.body ?? {};
      const name = plainWords(said.name);
      const short = plainWords(said.setting);
      const home = worldAddress(said.home, own);
      if (!name) return show(reply, { error: "Give the setting a name." });
      if (!isSetting(short)) {
        return show(reply, {
          error: 'The short name is small letters, digits and single dashes, such as "old-mill".',
        });
      }
      if (!home) {
        return show(reply, {
          error: "That can't be another world's address. It has to start with https://.",
        });
      }
      const set = { name, home, updatedAt: new Date() };
      await db
        .insert(listedSettings)
        .values({ setting: short, ...set })
        .onConflictDoUpdate({ target: listedSettings.setting, set });
      log(request, { setting: short, home }, "a setting was put in the directory");
      return go(reply, "saved");
    },
  );
  app.post<{ Body: Record<string, unknown> | null }>(
    "/world-list/settings/delete",
    { preHandler: staffOnly },
    async (request, reply) => {
      const short = plainWords(request.body?.setting);
      await db.delete(listedSettings).where(eq(listedSettings.setting, short));
      log(request, { setting: short }, "a setting was taken off the directory");
      return go(reply, "deleted");
    },
  );
}
