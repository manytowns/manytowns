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
import { readForm } from "../../read-form.ts";
import {
  drawPicture,
  MOST_PICTURE_BYTES,
  PICTURES,
  pictureUrl,
  sendPicture,
  type Picture,
} from "../../setting-pictures.ts";
import { esc } from "../_layout.ts";
import { listSettings, LOCK_WORDS, type Setting } from "../world-lists.ts";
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
const LONGEST = { name: 80, about: 200, notice: 1500 };

/** What the form for a setting has in it, as typed. */
interface Typed {
  /** The short name of the one being changed. Empty for a new one. */
  changes: string;
  name: string;
  setting: string;
  home: string;
  about: string;
  notice: string;
  isShown: boolean;
}
const NEW: Typed = {
  ...{ changes: "", name: "", setting: "", home: "", about: "", notice: "", isShown: true },
};
const typedOf = (one: Setting): Typed => ({
  ...{ changes: one.setting, name: one.name, setting: one.setting, isShown: one.isShown },
  ...{ home: one.home ?? "", about: one.about ?? "", notice: one.notice ?? "" },
});

const settingRow = (one: Setting): string => {
  const shown = !one.isShown ? "Only staff see it" : one.home ? "On the page" : "Coming soon";
  const pictures = PICTURES.filter((kind) => (kind === "banner" ? one.hasBanner : one.hasLogo))
    .map(
      (kind) =>
        `<img src="${pictureUrl(`${BASE}/settings`, one, kind)}" alt="Its ${kind}" style="max-width:160px;max-height:64px">`,
    )
    .join(" ");
  return `<tr><td><b>${esc(one.name)}</b><br><span class="dim">${esc(one.setting)}</span></td>
        <td>${shown}</td><td>${one.home ? esc(one.home) : '<span class="dim">None yet</span>'}</td>
        <td>${pictures || `<span class="dim">${one.home ? "Those of its world" : "None yet"}</span>`}</td>
        <td><div style="display:flex;gap:8px;flex-wrap:wrap"><a class="mini-btn" href="${BASE}?change=${esc(one.setting)}#setting" aria-label="Change ${esc(one.name)}">Change</a>
          <form method="post" action="${BASE}/settings/delete"><input type="hidden" name="setting" value="${esc(one.setting)}">
          <button class="mini-btn mini-btn-danger" type="submit" aria-label="Take ${esc(one.name)} off">Take it off</button></form></div></td></tr>`;
};

const settingForm = (typed: Typed, has: Record<Picture, boolean>): string => {
  const picture = (kind: Picture, label: string, hint: string) =>
    `<label class="field"><span class="flabel">${label}</span><input type="file" name="${kind}" accept="image/png,image/jpeg,image/webp">
        <span class="dim">${hint}${has[kind] ? " It has one now, which stays if you pick nothing." : ""}</span></label>${
          has[kind]
            ? `<label><input type="checkbox" name="drop-${kind}" value="yes"> Take its ${kind} away</label>`
            : ""
        }`;
  return `<form id="setting" method="post" action="${BASE}/settings" enctype="multipart/form-data" class="fields local-character-form">
      <h3>${typed.changes ? `Change ${esc(typed.name || typed.changes)}` : "Add a setting"}</h3>
      <input type="hidden" name="changes" value="${esc(typed.changes)}">
      <label class="field"><span class="flabel">Name</span><input name="name" maxlength="${LONGEST.name}" required value="${esc(typed.name)}"></label>
      <label class="field"><span class="flabel">Short name</span><input name="setting" maxlength="40" required placeholder="old-mill" autocapitalize="none" value="${esc(typed.setting)}"${typed.changes ? " readonly" : ""}>
        <span class="dim">${typed.changes ? "It can't change, because its worlds are found by it." : "Small letters, digits and dashes, just as its worlds write it."}</span></label>
      <label class="field"><span class="flabel">Address of the world that keeps its list</span>
        <input name="home" maxlength="300" inputmode="url" placeholder="https://play.example.com" value="${esc(typed.home)}">
        <span class="dim">Leave this empty while nobody can visit it yet. The page then says "Coming soon".</span></label>
      <label class="field"><span class="flabel">One line about it</span><input name="about" maxlength="${LONGEST.about}" value="${esc(typed.about)}"></label>
      ${picture("banner", "Banner", "A PNG, JPEG or WebP of up to 8 MB. Without a logo it shows whole. With one, the logo stands on its left and its top and bottom are cut.")}
      ${picture("logo", "Logo", "On a clear background.")}
      <label class="field"><span class="flabel">Notice or credits</span><textarea name="notice" rows="3" maxlength="${LONGEST.notice}">${esc(typed.notice)}</textarea>
        <span class="dim">Small print under it, such as who made the picture.</span></label>
      <label><input type="checkbox" name="isShown" value="yes"${typed.isShown ? " checked" : ""}> Show it to everybody</label>
      <div class="actions"><button class="btn-primary" type="submit">Save</button>${typed.changes ? `<a class="mini-link" href="${BASE}">Cancel</a>` : ""}</div></form>`;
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

  async function show(
    reply: FastifyReply,
    said: { notice?: string; error?: string; typed?: Typed; change?: string } = {},
  ) {
    const [worlds, settings] = await Promise.all([keeper.all(), setting ? [] : listSettings(db)]);
    const now = Date.now();
    const asked = settings.find((one) => one.setting === (said.typed?.changes ?? said.change));
    const typed = said.typed ?? (asked ? typedOf(asked) : NEW);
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
      <p>Which settings there are, and which world keeps each one's list. Worlds find their setting here by its short name. <a href="${esc(own)}/settings">See the public page</a></p></div>
    <div class="table-wrap"><table>
      <thead><tr><th scope="col">Setting</th><th scope="col">Now</th><th scope="col">Its list is kept at</th><th scope="col">Pictures of its own</th><th scope="col"><span class="sr-only">Change</span></th></tr></thead>
      <tbody>${
        settings.map(settingRow).join("") || '<tr><td colspan="5" class="dim">None yet.</td></tr>'
      }</tbody></table></div>
    ${settingForm(typed, { banner: asked?.hasBanner ?? false, logo: asked?.hasLogo ?? false })}`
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

  app.get<{ Querystring: { done?: string; change?: string } }>(
    "/world-list",
    ({ query }, reply) => {
      const done = String(query.done);
      return show(reply, {
        notice: Object.hasOwn(NOTICES, done) ? NOTICES[done] : undefined,
        change: String(query.change),
      });
    },
  );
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

  app.addContentTypeParser("multipart/form-data", { parseAs: "buffer" }, (_request, body, done) =>
    done(null, body),
  );
  app.get<{ Params: { setting: string; file: string } }>(
    "/world-list/settings/:setting/:file",
    ({ params }, reply) => sendPicture(reply, db, params, { forStaff: true }),
  );
  app.post(
    "/world-list/settings",
    { preHandler: staffOnly, bodyLimit: PICTURES.length * MOST_PICTURE_BYTES + 64 * 1024 },
    async (request, reply) => {
      const form = await readForm(request);
      if (!form) return show(reply, { error: "That didn't arrive whole. Try again." });
      const typed: Typed = {
        changes: plainWords(form.get("changes")),
        name: plainWords(form.get("name"), LONGEST.name),
        setting: plainWords(form.get("setting")),
        home: plainWords(form.get("home"), 300),
        about: plainWords(form.get("about"), LONGEST.about),
        notice: plainWords(form.get("notice"), LONGEST.notice),
        isShown: form.has("isShown"),
      };
      const hasFiles = PICTURES.some((kind) => (form.get(kind) as File | null)?.size);
      const refuse = (error: string) =>
        show(reply, { error: hasFiles ? `${error} Then pick its pictures again.` : error, typed });
      const { changes, name } = typed;
      const short = changes || typed.setting;
      const home = typed.home ? worldAddress(typed.home, own) : null;
      if (!name) return refuse("Give the setting a name.");
      if (!isSetting(short)) {
        return refuse(
          'The short name is small letters, digits and single dashes, such as "old-mill".',
        );
      }
      if (typed.home && !home) {
        return refuse(
          "That can't be another world's address. It has to start with https://. Leave it empty while there is none.",
        );
      }
      const pictures: Partial<Record<Picture, Buffer | null>> = {};
      for (const kind of PICTURES) {
        const sent = form.get(kind);
        if (sent instanceof File && sent.size > 0) {
          const drawn =
            sent.size <= MOST_PICTURE_BYTES
              ? await drawPicture(kind, new Uint8Array(await sent.arrayBuffer()))
              : null;
          if (!drawn) {
            return refuse(`The ${kind} has to be a PNG, JPEG or WebP picture of up to 8 MB.`);
          }
          pictures[kind] = drawn;
        } else if (form.has(`drop-${kind}`)) pictures[kind] = null;
      }
      const { about, notice, isShown } = typed;
      const set = {
        ...{ name, home, isShown, about: about || null, notice: notice || null },
        ...{ ...pictures, updatedAt: new Date() },
      };
      const saved = changes
        ? await db
            .update(listedSettings)
            .set(set)
            .where(eq(listedSettings.setting, short))
            .returning({ setting: listedSettings.setting })
        : await db
            .insert(listedSettings)
            .values({ setting: short, ...set })
            .onConflictDoNothing()
            .returning({ setting: listedSettings.setting });
      if (!saved.length) {
        return changes
          ? show(reply, {
              error: "Somebody took that setting off in the meantime. Save again to add it anew.",
              typed: { ...typed, changes: "" },
            })
          : refuse("There is a setting with that short name already. Press Change beside it.");
      }
      log(request, { setting: short, home, isShown }, "a setting was put in the directory");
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
