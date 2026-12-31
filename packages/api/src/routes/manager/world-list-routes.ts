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
import { MOST_SETTING_PAGE_BYTES, readSettingPageProfile } from "../../setting-page-profile.ts";
import {
  fileUrl,
  IN_FRONT,
  isPicture,
  isSameShape,
  KINDS,
  MOST_FORM_BYTES,
  readFile,
  saveFiles,
  sendFile,
  storedFile,
  type Kind,
} from "../../setting-files.ts";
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
const LONGEST = { name: 80, about: 300, siteWords: 60, notice: 1500 };
const COLORS = ["dark", "ink", "mark", "link"] as const;
const COLOR = /^#[0-9a-f]{6}$/u;

/** What the form for a setting has in it, as typed. */
interface Typed {
  /** The short name of the one being changed. Empty for a new one. */
  changes: string;
  name: string;
  setting: string;
  home: string;
  about: string;
  site: string;
  siteWords: string;
  notice: string;
  page: string;
  isShown: boolean;
  look: Setting["look"];
}
const NEW: Typed = {
  ...{ changes: "", name: "", setting: "", home: "", about: "", notice: "", page: "" },
  ...{ site: "", siteWords: "" },
  ...{ isShown: true, look: {} },
};
const typedOf = (one: Setting): Typed => ({
  ...{ changes: one.setting, name: one.name, setting: one.setting, isShown: one.isShown },
  ...{ home: one.home ?? "", about: one.about ?? "", notice: one.notice ?? "" },
  ...{ look: one.look, site: one.site ?? "", siteWords: one.siteWords ?? "" },
  page: one.page ? JSON.stringify(one.page, null, 2) : "",
});

const websiteOf = (typed: string): string | null => {
  if (!URL.canParse(typed)) return null;
  const { protocol, username, password, href } = new URL(typed);
  return protocol === "https:" && !username && !password ? href : null;
};
const linesOf = (said: unknown, longest: number): string =>
  typeof said === "string"
    ? said
        .split(/\r?\n/u)
        .map((line) => plainWords(line, longest))
        .filter(Boolean)
        .join("\n")
        .slice(0, longest)
    : "";

const settingRow = (one: Setting): string => {
  const shown = !one.isShown ? "Only staff see it" : one.home ? "On the page" : "Coming soon";
  const pictures = KINDS.filter((kind) => isPicture(kind) && one.has.has(kind))
    .map(
      (kind) =>
        `<img src="${fileUrl(`${BASE}/settings`, one, kind)}" alt="Its ${kind}" style="max-width:160px;max-height:64px">`,
    )
    .join(" ");
  return `<tr><td><b>${esc(one.name)}</b><br><span class="dim">${esc(one.setting)}</span></td>
        <td>${shown}</td><td>${one.home ? esc(one.home) : '<span class="dim">None yet</span>'}</td>
        <td>${pictures || `<span class="dim">${one.home ? "Those of its world" : "None yet"}</span>`}</td>
        <td><div style="display:flex;gap:8px;flex-wrap:wrap"><a class="mini-btn" href="${BASE}?change=${esc(one.setting)}#setting" aria-label="Change ${esc(one.name)}">Change</a>
          <form method="post" action="${BASE}/settings/delete"><input type="hidden" name="setting" value="${esc(one.setting)}">
          <button class="mini-btn mini-btn-danger" type="submit" aria-label="Take ${esc(one.name)} off">Take it off</button></form></div></td></tr>`;
};

const WHAT: Record<Kind, { label: string; hint: string }> = {
  banner: {
    label: "Picture",
    hint: "About 10 wide to 3 high, without lettering. Keep what matters in the middle: the name stands at the left and the words at the right.",
  },
  logo: { label: "Lettering", hint: "Its name as a picture, on a clear background." },
  phone: {
    label: "Picture for phones",
    hint: "About as high as wide. Without it, the middle of the other one shows.",
  },
  front: {
    label: "Picture in front",
    hint: "Laid on the picture, so in the same shape, and see-through around what it shows. The two stay separate files, for art whose licenses don't allow one picture. Name its makers under credits.",
  },
  "phone-front": {
    label: "Picture in front, for phones",
    hint: "Goes with the picture for phones, and has the same shape as that one.",
  },
  panel: {
    label: "Panel behind the words",
    hint: "A square, cut in thirds: the corners stay, the rest stretches. Without it, the panel is dark.",
  },
  post: { label: "Posts under the panel", hint: "A narrow piece that repeats downward." },
  font: { label: "Font", hint: "A WOFF2 file, and its license below." },
  license: {
    label: "The font's license",
    hint: "A text file. It has to allow passing the font on, and people can read it from the page.",
  },
};
const COLOR_LABELS: Record<(typeof COLORS)[number], string> = {
  dark: "Dark color behind the lettering",
  ink: "Color of the words on its own panel",
  mark: 'Color of "Coming soon" on its own panel',
  link: "Color of links on its own panel",
};
const notTaken = (kind: Kind): string => {
  const what = `"${WHAT[kind].label}"`;
  if (isPicture(kind)) return `${what} has to be a PNG, JPEG or WebP picture of up to 8 MB.`;
  return kind === "font"
    ? `${what} has to be a WOFF2 file of up to 512 KB.`
    : `${what} has to be a text file of up to 64 KB.`;
};
const LOOK_KINDS = KINDS.filter((kind) => kind !== "banner" && kind !== "logo");

const settingForm = (typed: Typed, has: ReadonlySet<Kind>): string => {
  const file = (kind: Kind) => {
    const { label, hint } = WHAT[kind];
    const takes = isPicture(kind)
      ? "image/png,image/jpeg,image/webp"
      : kind === "font"
        ? ".woff2"
        : ".txt,text/plain";
    return `<label class="field"><span class="flabel">${label}</span><input type="file" name="${kind}" accept="${takes}">
        <span class="dim">${hint}${has.has(kind) ? " It has one now, which stays if you pick nothing." : ""}</span></label>${
          has.has(kind)
            ? `<label><input type="checkbox" name="drop-${kind}" value="yes"> Take this one away: ${label.toLowerCase()}</label>`
            : ""
        }`;
  };
  const { look } = typed;
  const hasLook = Object.keys(look).length > 0 || LOOK_KINDS.some((kind) => has.has(kind));
  return `<form id="setting" method="post" action="${BASE}/settings" enctype="multipart/form-data" class="fields local-character-form">
      <h3>${typed.changes ? `Change ${esc(typed.name || typed.changes)}` : "Add a setting"}</h3>
      <input type="hidden" name="changes" value="${esc(typed.changes)}">
      <label class="field"><span class="flabel">Name</span><input name="name" maxlength="${LONGEST.name}" required value="${esc(typed.name)}"></label>
      <label class="field"><span class="flabel">Short name</span><input name="setting" maxlength="40" required placeholder="old-mill" autocapitalize="none" value="${esc(typed.setting)}"${typed.changes ? " readonly" : ""}>
        <span class="dim">${typed.changes ? "It can't change, because its worlds are found by it." : "Small letters, digits and dashes, just as its worlds write it."}</span></label>
      <label class="field"><span class="flabel">Address of the world that keeps its list</span>
        <input name="home" maxlength="300" inputmode="url" placeholder="https://play.example.com" value="${esc(typed.home)}">
        <span class="dim">Leave this empty while none of its towns can be visited yet. The page then says "Coming soon".</span></label>
      <label class="field"><span class="flabel">What it is</span><textarea name="about" rows="3" maxlength="${LONGEST.about}">${esc(typed.about)}</textarea>
        <span class="dim">A sentence or two about the setting, which can hold many towns. A new line starts a smaller one.</span></label>
      <label class="field"><span class="flabel">Website about it</span><input name="site" maxlength="300" inputmode="url" placeholder="https://www.example.com" value="${esc(typed.site)}">
        <span class="dim">Only if it has one, such as that of the event it belongs to. Not a way into the game.</span></label>
      <label class="field"><span class="flabel">Words that lead to the website</span><input name="siteWords" maxlength="${LONGEST.siteWords}" placeholder="About the event" value="${esc(typed.siteWords)}"></label>
      ${file("banner")}
      ${file("logo")}
      <p class="dim">Pictures are PNG, JPEG or WebP, up to 8 MB each. A setting with a world shows that world's own until you give it others.</p>
      <details${hasLook ? " open" : ""}><summary class="mini-btn">More of its own look</summary><div class="fields" style="margin-top:1rem">
      ${LOOK_KINDS.map(file).join("\n      ")}
      ${COLORS.map(
        (name) =>
          `<label class="field"><span class="flabel">${esc(COLOR_LABELS[name])}</span><input name="${name}" maxlength="7" pattern="#[0-9a-fA-F]{6}" placeholder="#1a171a" autocapitalize="none" value="${esc(look[name] ?? "")}"></label>`,
      ).join("\n      ")}
      <label><input type="checkbox" name="isStamped" value="yes"${look.isStamped ? " checked" : ""}> Stamp "Coming soon" on at a slant</label>
      <label><input type="checkbox" name="isFontForMark" value="yes"${look.isFontForMark ? " checked" : ""}> Use the font only for "Coming soon"</label>
      </div></details>
      <label class="field"><span class="flabel">Notice or credits</span><textarea name="notice" rows="3" maxlength="${LONGEST.notice}">${esc(typed.notice)}</textarea>
        <span class="dim">Small print under it, such as who made the picture. An address that starts with https:// becomes a link. When it is long, make the first line a short one: the lines after it open with "Full credits".</span></label>
      <details${typed.page ? " open" : ""}><summary class="mini-btn">Organizer page</summary><div class="fields" style="margin-top:1rem">
        <label class="field"><span class="flabel">Page content as JSON</span><textarea name="page" rows="18" maxlength="${MOST_SETTING_PAGE_BYTES}" spellcheck="false">${esc(typed.page)}</textarea>
        <span class="dim">Paste the format 1 page prepared by this setting's makers, including its screenshots and demo request choices. Use plain text and HTTPS image addresses. It is checked before saving. Leave it empty to use the ordinary setting page.</span></label>
      </div></details>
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
    ${settingForm(typed, asked?.has ?? new Set())}`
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
    ({ params }, reply) => sendFile(reply, db, params, { forStaff: true }),
  );
  app.post(
    "/world-list/settings",
    { preHandler: staffOnly, bodyLimit: MOST_FORM_BYTES },
    async (request, reply) => {
      const form = await readForm(request);
      if (!form) return show(reply, { error: "That didn't arrive whole. Try again." });
      const typed: Typed = {
        changes: plainWords(form.get("changes")),
        name: plainWords(form.get("name"), LONGEST.name),
        setting: plainWords(form.get("setting")),
        home: plainWords(form.get("home"), 300),
        about: linesOf(form.get("about"), LONGEST.about),
        site: plainWords(form.get("site"), 300),
        siteWords: plainWords(form.get("siteWords"), LONGEST.siteWords),
        notice: linesOf(form.get("notice"), LONGEST.notice),
        page: typeof form.get("page") === "string" ? String(form.get("page")) : "",
        isShown: form.has("isShown"),
        look: {
          ...Object.fromEntries(
            COLORS.map((one) => [one, plainWords(form.get(one)).toLowerCase()]).filter(
              ([, is]) => is,
            ),
          ),
          ...(form.has("isStamped") ? { isStamped: true } : {}),
          ...(form.has("isFontForMark") ? { isFontForMark: true } : {}),
        },
      };
      const hasFiles = KINDS.some((kind) => (form.get(kind) as File | null)?.size);
      const refuse = (error: string) =>
        show(reply, { error: hasFiles ? `${error} Then pick its files again.` : error, typed });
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
      const site = typed.site ? websiteOf(typed.site) : null;
      if (typed.site && !site) return refuse("The website's address has to start with https://.");
      if (!site !== !typed.siteWords) {
        return refuse("Give the website both its address and the words that lead there.");
      }
      if (COLORS.some((one) => typed.look[one] && !COLOR.test(typed.look[one]))) {
        return refuse("A color is a # and six digits or letters a to f, such as #1a171a.");
      }
      const files: Partial<Record<Kind, Buffer | null>> = {};
      for (const kind of KINDS) {
        const sent = form.get(kind);
        if (sent instanceof File && sent.size > 0) {
          const read = await readFile(kind, sent);
          if (!read) return refuse(notTaken(kind));
          files[kind] = read;
        } else if (form.has(`drop-${kind}`)) files[kind] = null;
      }
      const before = changes
        ? (await listSettings(db)).find((one) => one.setting === short)
        : undefined;
      let page = before?.page ?? null;
      if (form.has("page")) {
        page = null;
        if (typed.page.trim()) {
          if (Buffer.byteLength(typed.page, "utf8") > MOST_SETTING_PAGE_BYTES) {
            return refuse("The organizer page can be up to 32 KB. Shorten it and try again.");
          }
          let value: unknown;
          try {
            value = JSON.parse(typed.page);
          } catch {
            return refuse("The organizer page has to be valid JSON. Check it and try again.");
          }
          page = readSettingPageProfile(value);
          if (!page) {
            return refuse(
              "The organizer page has to be a format 1 page with plain text and safe image addresses, up to 32 KB.",
            );
          }
        }
      }
      const willHave = (kind: Kind) =>
        files[kind] === undefined ? before?.has.has(kind) === true : files[kind] !== null;
      if (willHave("font") && !willHave("license")) {
        return refuse(
          "Give the font's license too, as a text file. Without one we can't pass it on.",
        );
      }
      for (const { front, behind } of IN_FRONT) {
        if (!willHave(front)) continue;
        const [over, under] = await Promise.all(
          [front, behind].map((kind) => files[kind] ?? storedFile(db, short, kind)),
        );
        const names = `"${WHAT[front].label}"`;
        if (!willHave(behind) || !under) {
          return refuse(
            `${names} needs "${WHAT[behind].label}" behind it. Add that, or take both away.`,
          );
        }
        if (over && !(await isSameShape(over, under))) {
          return refuse(
            `${names} has to have the same shape as "${WHAT[behind].label}", or they don't fit on each other.`,
          );
        }
      }
      const { about, notice, isShown, look } = typed;
      const set = {
        ...{ name, home, isShown, look, about: about || null, notice: notice || null },
        ...{ site, siteWords: site && typed.siteWords },
        page,
        updatedAt: new Date(),
      };
      const isSaved = await db.transaction(async (tx) => {
        const saved = changes
          ? await tx
              .update(listedSettings)
              .set(set)
              .where(eq(listedSettings.setting, short))
              .returning({ setting: listedSettings.setting })
          : await tx
              .insert(listedSettings)
              .values({ setting: short, ...set })
              .onConflictDoNothing()
              .returning({ setting: listedSettings.setting });
        if (saved.length) await saveFiles(tx, short, files);
        return saved.length > 0;
      });
      if (!isSaved) {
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
