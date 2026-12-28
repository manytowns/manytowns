import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import express, { type Request, type Response, type Router } from "express";
import type { SealedCookies } from "./cookies";
import { placesOn, sessions, type Session } from "./login.ts";
import { esc, page, PAGE_RULES } from "./page.ts";
import type { Settings } from "./settings";
import { isVisit } from "./visitors.ts";

/**
 * The login of a world that has no sign-in server: one person runs it and logs in with the password
 * in its settings, and everybody else comes in with a pass from another world (crossing.ts).
 *
 * It also stands where the sign-in server would, in front of our own screens on the app. address
 * (docker-compose.light.yml), which has cookies of its own:
 *
 *   app.   any page     the proxy asks /host-check, which sends whoever isn't known there on
 *   play.  /to-pages    knows the host, or asks for the password
 *   app.   /host-in     takes the note from there, and remembers them on this address too
 */
const APP_SESSION = "do-host";
const NOTE = "to-pages";
const NOTE_LASTS = 60;
const HOST_FOR = 30 * 24 * 60 * 60;
/** Wrong ones, by anybody. The host stays logged in meanwhile, where they were. */
const MOST_TRIES = 100;
const TRIES_LAST_MS = 60 * 60_000;

const digest = (text: string) => createHash("sha256").update(text).digest();
const text = (value: unknown) => (typeof value === "string" ? value : undefined);

export function addHostLogin(
  app: Router,
  { playUrl, pagesUrl, logOutUrl, siteName, sessionSecret, host }: Settings,
  cookies: SealedCookies,
  now: () => number = Date.now,
) {
  if (!host) throw new Error("HOST_PASSWORD is not set");
  const right = digest(host.password);
  /** A new password logs the host out everywhere. */
  const by = createHmac("sha256", sessionSecret).update(right).digest("base64url");
  const isHost = (session: Session | undefined) => session?.who === host.email && session.by === by;
  const login = sessions(
    app,
    cookies,
    logOutUrl,
    (session) => session.home !== undefined || isVisit(session) || isHost(session),
  );
  const placeOf = placesOn(playUrl, ["/leave", "/to-pages"]);
  /** One of our own screens, as a path. */
  const screenOf = (asked: unknown): string => {
    const typed = text(asked);
    if (!typed || !URL.canParse(typed, pagesUrl)) return "/";
    const url = new URL(typed, pagesUrl);
    return url.origin === new URL(pagesUrl).origin ? url.pathname + url.search : "/";
  };
  const ways = (reply: Response) =>
    reply.set({
      "cache-control": "no-store",
      "referrer-policy": "same-origin",
      "content-security-policy": PAGE_RULES,
    });

  const ask = (reply: Response, place: string, wrong = "", code = 200) =>
    void ways(reply)
      .status(code)
      .type("html")
      .send(
        page(
          siteName,
          `Log in to ${siteName}`,
          `<p>Only whoever runs this world has a login here. Everybody else comes in from a world where they have a
            character.</p>
          ${wrong ? `<p role="alert"><b>${esc(wrong)}</b></p>` : ""}
          <form method="post" action="/login-screen" class="ask">
            <input type="hidden" name="playUri" value="${esc(place)}">
            <input type="text" name="username" value="${esc(host.email)}" autocomplete="username" hidden>
            <label>Password<input name="password" type="password" maxlength="200" required autofocus
              autocomplete="current-password"></label>
            <div class="ways"><button class="main">Log in</button></div></form>`,
        ),
      );

  app.get("/login-screen", (request, reply) => {
    const place = placeOf(request.query.playUri);
    if (isHost(login.session(request))) return ways(reply).redirect(303, place);
    ask(reply, place);
  });

  let wrong = { count: 0, since: now() };
  app.post(
    "/login-screen",
    express.urlencoded({ extended: false, limit: "10kb" }),
    (request, reply) => {
      const place = placeOf(request.body?.playUri);
      // Nobody else's page may log somebody in here.
      if (request.headers.origin !== new URL(playUrl).origin) {
        return ask(reply, place, "That didn't work. Try again.", 403);
      }
      if (now() - wrong.since > TRIES_LAST_MS) wrong = { count: 0, since: now() };
      if (wrong.count >= MOST_TRIES) {
        const says = "Too many wrong passwords were tried here. Wait an hour, or restart the game.";
        return ask(reply, place, says, 429);
      }
      if (!timingSafeEqual(digest(text(request.body?.password) ?? ""), right)) {
        wrong.count += 1;
        const says = "That isn't it. The password is HOST_PASSWORD in the game's .env file.";
        return ask(reply, place, says, 403);
      }
      login.remember(reply, { who: host.email, by }, HOST_FOR);
      ways(reply).redirect(303, place);
    },
  );

  app.get("/to-pages", (request, reply) => {
    const go = screenOf(request.query.go);
    const session = login.session(request);
    if (!session) {
      const back = encodeURIComponent(`/to-pages?${new URLSearchParams({ go })}`);
      return ways(reply).redirect(303, `/login-screen?here=1&playUri=${back}`);
    }
    if (!isHost(session)) {
      return void ways(reply)
        .status(403)
        .type("html")
        .send(
          page(
            siteName,
            "Only the host has pages here",
            `<p>${
              isVisit(session)
                ? `You are visiting ${esc(siteName)} without an account.`
                : `You are a guest in ${esc(siteName)}. Your characters are in your own world.`
            }</p>
            <div class="ways"><a class="main" href="/">Back to ${esc(siteName)}</a></div>`,
          ),
        );
    }
    const pass = cookies.seal(NOTE, { by }, NOTE_LASTS);
    ways(reply).redirect(303, `${pagesUrl}/host-in?${new URLSearchParams({ go, pass })}`);
  });

  app.get("/host-in", (request, reply) => {
    const go = screenOf(request.query.go);
    const note = cookies.open<{ by: string }>(NOTE, text(request.query.pass) ?? "");
    if (note?.by === by) cookies.write(reply, APP_SESSION, { by }, HOST_FOR);
    // Without a good note they are asked again.
    ways(reply).redirect(303, pagesUrl + go);
  });
  app.get("/host-out", (_request, reply) => {
    ways(reply).clearCookie(APP_SESSION);
    reply.redirect(303, `${playUrl}/`);
  });

  /** For the proxy: who is asking for one of our own screens, in the words the sign-in server uses. */
  app.get("/host-check", (request: Request, reply) => {
    ways(reply);
    if (cookies.read<{ by: string }>(request, APP_SESSION)?.by === by) {
      // Known by their address alone, they keep what they have here if a sign-in server comes later.
      return void reply
        .set({
          "x-authentik-uid": host.email,
          "x-authentik-email": host.email,
          "x-authentik-username": host.email,
        })
        .send("ok");
    }
    const asked = text(request.headers["x-forwarded-uri"]) ?? "/";
    const at = URL.canParse(asked, pagesUrl) ? new URL(asked, pagesUrl).pathname : "/";
    if (host.openPages(at)) return void reply.send("ok");
    // What somebody typed into a form can't come along.
    const isPage = [undefined, "GET", "HEAD"].includes(text(request.headers["x-forwarded-method"]));
    const go = isPage ? screenOf(asked) : "/";
    reply.redirect(303, `${playUrl}/to-pages?${new URLSearchParams({ go })}`);
  });
  return login;
}
