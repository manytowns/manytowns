import type { FastifyInstance, FastifyReply } from "fastify";
import type { Db } from "@manytowns/db";
import type { AuthentikAdminClient } from "../authentik/admin-client.ts";
import type { ApiConfig } from "../config.ts";
import { findOrCreatePlayer } from "../identity.ts";
import { esc, layout } from "../routes/_layout.ts";
import type { PeopleRules } from "../game/people.ts";
import { deleteAccount, type Deletion } from "./delete-account.ts";
import { isService, SERVICES, type Service } from "./email-accounts.ts";

/** From the address, so it can be anything. */
interface Changed {
  connected?: unknown;
  removed?: unknown;
}

const PROBLEMS: Record<Exclude<Deletion, "deleted">, string> = {
  staff: "Staff accounts can't be deleted here.",
  banned: "You can't delete your account while you are banned.",
  home: "Give up your home in the game first.",
  "not-allowed": "You can't delete this account.",
  "try-again": "That didn't work, and nothing was deleted. Try again in a few minutes.",
};

/**
 * The sign-in server ends a new connection at our front page, wherever it started. This says that
 * it was on the Account page, and which service it is.
 */
const CONNECTING = "connecting";
const cookie = (value: string, seconds: number) =>
  `${CONNECTING}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax`;
export const CONNECTING_OVER = cookie("", 0);
export const connectingTo = (cookies = ""): Service | undefined =>
  cookies
    .split(";")
    .map((one) => one.trim())
    .filter((one) => one.startsWith(`${CONNECTING}=`))
    .map((one) => one.slice(CONNECTING.length + 1))
    .find(isService);

/**
 * Somebody's own account: their password, what else they sign in with, and deleting it all. Goes inside the login check of
 * routes/viewer.ts. Without the connection to the sign-in server it can't delete anything, and
 * says who can.
 */
export function registerAccountPage(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  signIns: AuthentikAdminClient | undefined,
  game: Pick<PeopleRules, "accountDeleted">,
): void {
  const services = config.authentikPublicUrl ? (config.emailAccounts?.services ?? []) : [];

  /** Their connections to the services this site has. */
  const connectionsOf = async (sub: string) => {
    const user = (await signIns!.listUsers()).find(({ uid, uuid }) => uid === sub || uuid === sub);
    if (!user) return [];
    const all = await signIns!.listSourceConnections({ userPk: user.pk });
    return all.filter(({ userPk, sourceSlug }) => userPk === user.pk && isService(sourceSlug));
  };

  /** `changed` is what they just connected or removed. It is said only if it is true by now. */
  const otherWays = async (sub: string, problem: string, changed: Changed): Promise<string> => {
    if (!signIns || services.length === 0) return "";
    let connected: Set<string>;
    try {
      connected = new Set((await connectionsOf(sub)).map(({ sourceSlug }) => sourceSlug));
    } catch (error) {
      app.log.error({ err: error }, "The connected services could not be read");
      return `<h2>Other ways to log in</h2>
<p>These can't be shown right now. Try again in a few minutes.</p>`;
    }
    const row = (service: Service): string => {
      const name = SERVICES[service];
      const [to, label] = connected.has(service)
        ? ["disconnect", `Remove ${name}`]
        : ["connect", `Connect ${name}`];
      return `<form method="post" action="/account/${to}/${service}" target="_top">
  <button class="btn" type="submit">${label}</button></form>`;
    };
    const { connected: added, removed } = changed;
    let done = "";
    if (isService(added) && connected.has(added)) {
      done = `You can now log in with ${SERVICES[added]}.`;
    } else if (isService(removed) && !connected.has(removed)) {
      done = `${SERVICES[removed]} is removed.`;
    }
    return `<h2>Other ways to log in</h2>
${done ? `<p class="ok-note" role="status">${done}</p>` : ""}
${problem ? `<p class="err-note" role="alert">${esc(problem)}</p>` : ""}
${connected.size > 0 ? "<p>If you remove one, you can still log in with your email address. Choose a password first if you have none.</p>" : ""}
<div class="ways">${services.map(row).join("\n")}</div>`;
  };

  const send = async (
    reply: FastifyReply,
    player: { authentikSub: string; email: string; isStaff: boolean; isGm: boolean },
    problem = "",
    waysProblem = "",
    changed: Changed = {},
  ) =>
    reply
      .header("Cache-Control", "private, no-store")
      .type("text/html")
      .send(
        layout(
          config,
          "Your account",
          page(player.email, problem, await otherWays(player.authentikSub, waysProblem, changed)),
          {
            showStaffTools: player.isStaff || player.isGm,
          },
        ),
      );

  const page = (email: string, problem: string, ways: string): string => {
    const password = config.authentikPublicUrl
      ? `<p><a class="btn" href="${esc(new URL("/if/flow/reset-password/", config.authentikPublicUrl).toString())}" target="_top">${services.length > 0 ? "Choose a new password" : "Change password"}</a></p>`
      : "";
    const deletion = signIns
      ? `<p>This can't be undone. Your sign-in, email address and characters go.</p>
<form method="post" action="/account/delete" class="fields" target="_top">
  ${problem ? `<p class="err-note" role="alert">${esc(problem)}</p>` : ""}
  <label class="field"><span class="flabel">Type your email address</span>
    <input name="email" type="email" autocomplete="off" required></label>
  <div class="actions"><button class="btn mini-btn-danger" type="submit">Delete my account</button></div>
</form>`
      : `<p>Write to the address on the privacy page.</p>`;
    return `<style>.account{display:grid;gap:.75rem;justify-items:start}.account form{width:100%}.ways{display:flex;flex-wrap:wrap;gap:.75rem}.account .ways form{width:auto}</style>
<div class="account"><p>${esc(email)}</p>
${password}
${ways}
<h2>Delete your account</h2>
${deletion}
<p><a href="/privacy">Privacy</a></p></div>`;
  };

  app.get<{ Querystring: Changed }>("/account", async (request, reply) =>
    send(reply, await findOrCreatePlayer(db, request.identity!, config), "", "", request.query),
  );

  if (!signIns) return;

  app.post<{ Params: { service: string } }>("/account/connect/:service", async (request, reply) => {
    const { service } = request.params;
    if (!isService(service) || !services.includes(service)) return reply.callNotFound();
    return reply
      .header("Set-Cookie", cookie(service, 600))
      .redirect(new URL(`/source/oauth/login/${service}/`, config.authentikPublicUrl).toString());
  });

  app.post<{ Params: { service: string } }>(
    "/account/disconnect/:service",
    async (request, reply) => {
      const { service } = request.params;
      if (!isService(service) || !services.includes(service)) return reply.callNotFound();
      const player = await findOrCreatePlayer(db, request.identity!, config);
      try {
        for (const { pk, sourceSlug } of await connectionsOf(player.authentikSub)) {
          if (sourceSlug === service) await signIns.deleteSourceConnection(pk);
        }
      } catch (error) {
        request.log.error({ err: error }, "A connected service could not be removed");
        return send(reply.code(503), player, "", "That didn't work. Try again in a few minutes.");
      }
      return reply.redirect(`/account?removed=${service}`);
    },
  );

  app.post<{ Body: { email?: unknown } }>("/account/delete", async (request, reply) => {
    const player = await findOrCreatePlayer(db, request.identity!, config);
    const typed = typeof request.body?.email === "string" ? request.body.email : "";
    if (!player.email || typed.trim().toLowerCase() !== player.email) {
      return send(reply.code(400), player, "That isn't this account's email address.");
    }
    const outcome = await deleteAccount(
      db,
      signIns,
      player.id,
      (error, message) => request.log.error({ err: error }, message),
      { game },
    );
    if (outcome !== "deleted") {
      return send(reply.code(outcome === "try-again" ? 503 : 409), player, PROBLEMS[outcome]);
    }
    // The game's own way out: it forgets them and ends the sign-in.
    return reply.redirect(`${config.playUrl.replace(/\/+$/u, "")}/log-out`);
  });
}
