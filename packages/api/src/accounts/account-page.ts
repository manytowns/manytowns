import type { FastifyInstance, FastifyReply } from "fastify";
import type { Db } from "@manytowns/db";
import type { AuthentikAdminClient } from "../authentik/admin-client.ts";
import type { ApiConfig } from "../config.ts";
import { findOrCreatePlayer } from "../identity.ts";
import { esc, layout } from "../routes/_layout.ts";
import { deleteAccount, type Deletion } from "./delete-account.ts";

const PROBLEMS: Record<Exclude<Deletion, "deleted">, string> = {
  staff: "Staff accounts can't be deleted here.",
  banned: "You can't delete your account while you are banned.",
  home: "Give up your home in the game first.",
  "not-allowed": "You can't delete this account.",
  "try-again": "That didn't work, and nothing was deleted. Try again in a few minutes.",
};

/**
 * Somebody's own account: their password, and deleting it all. Goes inside the login check of
 * routes/viewer.ts. Without the connection to the sign-in server it can't delete anything, and
 * says who can.
 */
export function registerAccountPage(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  signIns: AuthentikAdminClient | undefined,
): void {
  const send = (
    reply: FastifyReply,
    player: { email: string; isStaff: boolean; isGm: boolean },
    problem = "",
  ) =>
    reply
      .header("Cache-Control", "private, no-store")
      .type("text/html")
      .send(
        layout(config, "Your account", page(player.email, problem), {
          showStaffTools: player.isStaff || player.isGm,
        }),
      );

  const page = (email: string, problem: string): string => {
    const password = config.authentikPublicUrl
      ? `<p><a class="btn" href="${esc(new URL("/if/flow/reset-password/", config.authentikPublicUrl).toString())}" target="_top">Change password</a></p>`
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
    return `<style>.account{display:grid;gap:.75rem;justify-items:start}.account form{width:100%}</style>
<div class="account"><p>${esc(email)}</p>
${password}
<h2>Delete your account</h2>
${deletion}
<p><a href="/privacy">Privacy</a></p></div>`;
  };

  app.get("/account", async (request, reply) =>
    send(reply, await findOrCreatePlayer(db, request.identity!, config)),
  );

  if (!signIns) return;
  app.post<{ Body: { email?: unknown } }>("/account/delete", async (request, reply) => {
    const player = await findOrCreatePlayer(db, request.identity!, config);
    const typed = typeof request.body?.email === "string" ? request.body.email : "";
    if (!player.email || typed.trim().toLowerCase() !== player.email) {
      return send(reply.code(400), player, "That isn't this account's email address.");
    }
    const outcome = await deleteAccount(db, signIns, player.id, (error, message) =>
      request.log.error({ err: error }, message),
    );
    if (outcome !== "deleted") {
      return send(reply.code(outcome === "try-again" ? 503 : 409), player, PROBLEMS[outcome]);
    }
    // The game's own way out: it forgets them and ends the sign-in.
    return reply.redirect(`${config.playUrl.replace(/\/+$/u, "")}/log-out`);
  });
}
