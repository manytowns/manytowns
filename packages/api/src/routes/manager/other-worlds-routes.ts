/**
 * The worlds on other sites that staff know: which of them our doors lead to, and whose players may
 * come in here (../../crossing/crossing.ts).
 */
import { setTimeout } from "node:timers/promises";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { eq, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../../config.ts";
import { readFinds } from "../../crossing/finder.ts";
import {
  changeGate,
  LOCKS,
  newInviteCode,
  readGate,
  type Gate,
  type Lock,
} from "../../crossing/gate.ts";
import {
  askWorld,
  findOtherWorld,
  IS_HERE,
  listOtherWorlds,
  ownAddress,
  worldAddress,
  type OtherWorld,
} from "../../crossing/other-worlds.ts";
import { esc } from "../_layout.ts";
import { managerActor } from "./npc-runtimes-routes.ts";
import { managerLayout, managerPageMessage } from "./pages.ts";

const BASE = "/manager/other-worlds";
const LONGEST = 120;

type Draft = Pick<OtherWorld, "address" | "name" | "runBy" | "leadsThere" | "welcomes">;
interface Shown {
  own: string;
  setting?: string;
  mayChange: boolean;
}
const BLANK: Draft = { address: "", name: "", runBy: "", leadsThere: false, welcomes: false };
const NOTICES: Record<string, string> = {
  saved: "Saved.",
  invite: "Here is the invite link. Any older one has stopped working.",
  uninvite: "The invite link is gone. Whoever came in with it can still come back.",
  public: "It's public now. It takes a few minutes until others see it.",
  private: "It isn't public any more. It takes a few minutes until it is gone from the list.",
  deleted: "Taken off the list. Its doors are shut, and its players can't come in any more.",
};

const readDraft = (body: unknown): Draft => {
  const form = (body ?? {}) as Record<string, unknown>;
  const text = (name: string) =>
    typeof form[name] === "string"
      ? form[name]
          .replace(/[\s\p{Cc}\p{Cf}]+/gu, " ")
          .trim()
          .slice(0, LONGEST)
      : "";
  return {
    address: typeof form.address === "string" ? form.address.trim() : "",
    name: text("name"),
    runBy: text("runBy"),
    leadsThere: form.leadsThere === "true",
    welcomes: form.welcomes === "true",
  };
};

/** Nobody but whoever runs a world decides that others may find it. */
function renderListed(
  { isListed }: Gate,
  { own, setting, isSeen, mayChange }: Shown & { isSeen: boolean },
): string {
  const where = setting ? `the list of ${esc(setting)}` : "the list of worlds without a setting";
  const canBe = own.startsWith("https:") || IS_HERE.test(own);
  const now = !isListed
    ? "<b>Not public.</b> Only people who know its address can come here."
    : isSeen
      ? `<b>Public.</b> It stands in ${where}.`
      : `<b>Public, but not in ${where} yet.</b> That takes a few minutes${setting ? ", and needs somebody who keeps a list for this setting" : ""}.`;
  return `<div class="section-head"><h2>Is this world public?</h2></div>
  <p>${now}${canBe ? "" : " It needs an address with https:// before others can find it."}</p>
  ${isListed ? "" : `<p class="dim">Once it's public, anybody can read its name and address, who runs it, how many people are in it, and what guests need to come in.</p>`}
  ${
    mayChange
      ? `<form method="post" action="${BASE}/listed"><input type="hidden" name="isListed" value="${!isListed}">
    <button class="btn" type="submit">${isListed ? "Take it off the list" : "Make it public"}</button></form>`
      : ""
  }`;
}

/** `mayChange`: GMs read how it stands, and never the invite link. */
function renderGate(gate: Gate, { own, setting, mayChange }: Shown): string {
  const { lock, inviteCode, welcomesOfficial, showsOthers } = gate;
  const off = mayChange ? "" : " disabled";
  const pick = (value: Lock, label: string) =>
    `<label style="display:block"><input type="radio" name="lock" value="${value}"${lock === value ? " checked" : ""}${off}> ${label}</label>`;
  const tick = (name: string, isOn: boolean, label: string) =>
    `<label style="display:block"><input type="checkbox" name="${name}" value="true"${isOn ? " checked" : ""}${off}> ${label}</label>`;
  const button = (action: string, label: string, isDanger = false) =>
    `<form method="post" action="${BASE}/${action}" style="display:inline"><button class="mini-btn${isDanger ? " mini-btn-danger" : ""}" type="submit">${label}</button></form>`;
  return `<div class="section-head"><h2>Who may come in</h2>
    <p>For players from other worlds. Whoever has an account here just logs in.</p></div>
  <form method="post" action="${BASE}/gate" class="fields local-character-form">
    ${
      setting
        ? `<div class="field">${tick("welcomesOfficial", welcomesOfficial, `Players from every official world in ${esc(setting)} may come in`)}
      <span class="dim">The people who run the setting say which worlds are official. To let in only some, leave this off and add those above.</span></div>`
        : ""
    }
    <fieldset class="field" style="border:1px solid var(--do-line-2,currentColor);padding:.6rem .8rem"><legend class="flabel">They need</legend>
      ${pick("open", "Nothing else")}
      ${pick("password", "A password")}
      ${pick("invited", "An invite link")}</fieldset>
    <label class="field"><span class="flabel">${gate.passwordHash ? "New password" : "Password"}</span>
      <input name="password" maxlength="100" autocomplete="off" autocapitalize="none" spellcheck="false"${off}>
      <span class="dim">${gate.passwordHash ? "Leave it empty to keep the one you have. With a new one, guests are asked again." : "Guests type it once."} Don't use one you use anywhere else.</span></label>
    ${
      setting
        ? `<div class="field">${tick("showsOthers", showsOthers, `Show the other worlds in ${esc(setting)} in the Travel tab`)}
      <span class="dim">To leave out only one, add it above and tick neither box.</span></div>`
        : ""
    }
    ${mayChange ? '<div class="actions"><button class="btn-primary" type="submit">Save</button></div>' : ""}
  </form>
  ${
    mayChange
      ? `<div class="panel" style="margin:1rem 0"><h3>Invite link</h3>
    ${
      inviteCode
        ? `<p class="field"><input readonly aria-label="Invite link to send" value="${esc(own)}/invite/${esc(inviteCode)}" onfocus="this.select()" style="width:100%"></p>
      <p class="dim">Whoever opens it comes in, whatever is picked above, if their own world may send players here. After that they just walk in.</p>
      ${button("invite", "Make a new link")} ${button("uninvite", "Delete the link", true)}`
        : `<p class="dim">Send it to the people you want here. They open it once, and after that they just walk in.</p>${button("invite", "Make an invite link")}`
    }</div>`
      : ""
  }`;
}

const renderList = (
  worlds: readonly OtherWorld[],
  own: string,
  gate: string,
  keepsList: boolean,
  notice?: string,
) => `
  ${notice ? `<p class="ok-note">${esc(notice)}</p>` : ""}
  <div class="section-head"><h2>Other worlds</h2>
    <p>Places that somebody else hosts. For a way both ways, each side puts the other on its list. Yours is ${esc(own)}.</p></div>
  ${keepsList ? '<p><a href="/manager/world-list">The list of worlds you keep for others</a></p>' : ""}
  <p><a class="btn btn-primary" href="${BASE}/new">Add a world</a></p>
  <div class="table-wrap"><table>
    <thead><tr><th scope="col">World</th><th scope="col">Run by</th><th scope="col">Our doors lead there</th><th scope="col">Its players may come in</th></tr></thead>
    <tbody>${
      worlds
        .map(
          ({ address, name, runBy, leadsThere, welcomes }) => `<tr>
      <td><b class="row-name"><a href="${BASE}/edit?address=${encodeURIComponent(address)}">${esc(name)}</a></b><br><span class="dim">${esc(address)}</span></td>
      <td>${esc(runBy)}</td><td>${leadsThere ? "Yes" : "No"}</td><td>${welcomes ? "Yes" : "No"}</td></tr>`,
        )
        .join("") || '<tr><td colspan="4" class="dim">None yet.</td></tr>'
    }</tbody></table></div>
  ${gate}`;

function renderEditor(draft: Draft, isNew: boolean, error?: string, says?: string): string {
  const { address, name, runBy, leadsThere, welcomes } = draft;
  const tick = (field: string, isOn: boolean, label: string, help: string) =>
    `<div class="field"><label><input type="checkbox" name="${field}" value="true"${isOn ? " checked" : ""}> ${label}</label><br>
      <span class="dim">${help}</span></div>`;
  return `<p><a class="mini-link" href="${BASE}">← Other worlds</a></p>
  ${error ? `<p class="err-note" role="alert">${esc(error)}</p>` : ""}
  <div class="section-head"><h2>${isNew ? "Add a world" : esc(name)}</h2>${says ? `<p>${esc(says)}</p>` : ""}</div>
  <form method="post" action="${BASE}${isNew ? "/new" : "/edit"}" class="fields local-character-form">
    <label class="field"><span class="flabel">Its address</span>
      <input name="address" value="${esc(address)}" maxlength="300" required inputmode="url" placeholder="https://play.example.com"${isNew ? "" : " readonly"}>
      <span class="dim">${isNew ? "Where people play there, from the top of your browser." : "To change it, take this world off the list and add it again."}</span></label>
    <label class="field"><span class="flabel">Name</span>
      <input name="name" value="${esc(name)}" maxlength="${LONGEST}"${isNew ? "" : " required"}>
      ${isNew ? '<span class="dim">Leave it empty to use the name it gives itself.</span>' : ""}</label>
    <label class="field"><span class="flabel">Run by</span>
      <input name="runBy" value="${esc(runBy)}" maxlength="${LONGEST}" required>
      <span class="dim">Players read it before they go there: "[Name] is run by ..., not by us."</span></label>
    ${tick("leadsThere", leadsThere, "Our doors may lead there", "Draw the door in the map builder, and pick this world as where it leads. A player's name and look go along, and nothing else.")}
    ${tick("welcomes", welcomes, "Its players may come in here", "They need no account here. That world vouches for who they are, so tick it only for people you trust.")}
    <div class="actions"><button class="btn-primary" type="submit">Save</button></div>
  </form>
  ${
    isNew
      ? ""
      : `<div class="panel rail-danger" style="margin-top:1rem"><h2>Take it off the list</h2>
    <p>Doors on maps stay where they are, and say the way is shut. Its players can't enter another room here.</p>
    <form method="post" action="${BASE}/delete"><input type="hidden" name="address" value="${esc(address)}">
      <button class="mini-btn mini-btn-danger" type="submit">Take it off the list</button></form></div>`
  }`;
}

/** Register only inside the authenticated, origin-checked manager scope. */
export function registerOtherWorldsRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  ask: typeof askWorld = askWorld,
): void {
  const { otherWorlds } = schema;
  const own = ownAddress(config);
  const send = (reply: FastifyReply, title: string, body: string, code = 200) =>
    reply
      .header("Cache-Control", "no-store")
      .code(code)
      .type("text/html")
      .send(managerLayout(config, title, body, { current: "other-worlds" }));
  const go = (reply: FastifyReply, done: string) =>
    reply.header("Cache-Control", "no-store").code(303).redirect(`${BASE}?done=${done}`);
  /** A world let in vouches for people who have no account here. That is no GM's call. */
  const isStaff = (request: FastifyRequest): boolean =>
    !!(request as { staffPlayer?: { isStaff: boolean } }).staffPlayer?.isStaff;
  const staffOnly = async (request: FastifyRequest, reply: FastifyReply) => {
    if (isStaff(request)) return;
    const says = "Only staff can change which worlds are on this list.";
    await reply
      .code(403)
      .type("text/html")
      .send(managerPageMessage(config, "Staff only", says, "other-worlds"));
  };
  const log = (request: FastifyRequest, world: string, what: string) =>
    request.log.info({ actorPlayerId: managerActor(request).id, world }, what);

  app.get<{ Querystring: { done?: string } }>("/other-worlds", async (request, reply) => {
    const { query } = request;
    const done = String(query.done);
    const notice = Object.hasOwn(NOTICES, done) ? NOTICES[done] : undefined;
    const [worlds, gate, finds] = await Promise.all([
      listOtherWorlds(db),
      readGate(db),
      readFinds(db),
    ]);
    const shown = { own, setting: config.setting, mayChange: isStaff(request) };
    const isSeen = finds.worlds.some(({ address }) => address === own);
    const who = renderListed(gate, { ...shown, isSeen }) + renderGate(gate, shown);
    const keepsList = !!config.worldLists?.keepsList;
    return send(reply, "Other worlds", renderList(worlds, own, who, keepsList, notice));
  });
  app.post<{ Body: Record<string, unknown> | null }>(
    "/other-worlds/gate",
    { preHandler: staffOnly },
    async (request, reply) => {
      const said = request.body ?? {};
      const lock = LOCKS.find((one) => one === said.lock);
      const password = typeof said.password === "string" ? said.password.trim().slice(0, 100) : "";
      const before = await readGate(db);
      if (!lock || (lock === "password" && !password && !before.passwordHash)) {
        const says = "Type the password that guests need, then save again.";
        return reply
          .code(400)
          .type("text/html")
          .send(managerPageMessage(config, "No password yet", says, "other-worlds"));
      }
      await changeGate(db, {
        lock,
        ...(config.setting && {
          welcomesOfficial: said.welcomesOfficial === "true",
          showsOthers: said.showsOthers === "true",
        }),
        ...(password && { password }),
      });
      log(request, own, `who may come in from other worlds changed: ${lock}`);
      return go(reply, "saved");
    },
  );
  for (const [what, code] of [
    ["invite", newInviteCode],
    ["uninvite", () => null],
  ] as const) {
    app.post(`/other-worlds/${what}`, { preHandler: staffOnly }, async (request, reply) => {
      await changeGate(db, { inviteCode: code() });
      log(request, own, `invite link: ${what}`);
      return go(reply, what);
    });
  }
  app.get("/other-worlds/new", async (_request, reply) =>
    send(reply, "Add a world", renderEditor(BLANK, true)),
  );
  app.get<{ Querystring: { address?: string } }>("/other-worlds/edit", async ({ query }, reply) => {
    const world = await findOtherWorld(db, String(query.address));
    if (!world) return reply.code(303).redirect(BASE);
    const says = (await ask(world.address))
      ? "It answers now."
      : "It doesn't answer now, so nobody can go there or come from there.";
    return send(reply, world.name, renderEditor(world, false, undefined, says));
  });

  app.post<{ Body: { isListed?: unknown } | null }>(
    "/other-worlds/listed",
    { preHandler: staffOnly },
    async (request, reply) => {
      const isListed = request.body?.isListed === "true";
      await changeGate(db, { isListed });
      log(request, own, isListed ? "this world was made public" : "this world is private again");
      // The page shows how it went, unless the list is slow to answer.
      await Promise.race([app.lookForWorlds?.(), setTimeout(3000)]);
      return go(reply, isListed ? "public" : "private");
    },
  );

  app.post("/other-worlds/new", { preHandler: staffOnly }, async (request, reply) => {
    const draft = readDraft(request.body);
    const again = (error: string) =>
      send(reply, "Add a world", renderEditor(draft, true, error), 400);
    const address = worldAddress(draft.address, own);
    if (!address) {
      return again("That can't be another world's address. It has to start with https://.");
    }
    if (!draft.runBy) return again("Say who runs it.");
    if (await findOtherWorld(db, address)) return again("That world is on the list already.");
    const there = await ask(address);
    if (!there) {
      return again(
        "No Manytowns world answers there. Check the address, and that it is running this engine's version 0.1.8 or later.",
      );
    }
    const name = draft.name || readDraft({ name: there.name }).name || new URL(address).host;
    await db
      .insert(otherWorlds)
      .values({ ...draft, address, name })
      .onConflictDoNothing();
    log(request, address, "other world added");
    return go(reply, "saved");
  });

  app.post("/other-worlds/edit", { preHandler: staffOnly }, async (request, reply) => {
    const { address, ...draft } = readDraft(request.body);
    const world = await findOtherWorld(db, address);
    if (!world) return reply.code(303).redirect(BASE);
    if (!draft.name || !draft.runBy) {
      const error = "It needs a name, and who runs it.";
      return send(reply, world.name, renderEditor({ address, ...draft }, false, error), 400);
    }
    await db
      .update(otherWorlds)
      .set({ ...draft, updatedAt: new Date() })
      .where(eq(otherWorlds.address, address));
    log(request, address, "other world changed");
    return go(reply, "saved");
  });

  app.post("/other-worlds/delete", { preHandler: staffOnly }, async (request, reply) => {
    const { address } = readDraft(request.body);
    await db.delete(otherWorlds).where(eq(otherWorlds.address, address));
    log(request, address, "other world taken off the list");
    return go(reply, "deleted");
  });
}
