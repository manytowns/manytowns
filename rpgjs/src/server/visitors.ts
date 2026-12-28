import express, { type Express, type Request, type Response } from "express";
import { addressReader } from "./addresses.ts";
import type { Login, Session } from "./login";
import { esc, page, PAGE_RULES } from "./page.ts";
import type { LetIn, VisitorsPage } from "./platform";
import type { Settings } from "./settings";
import type { Theme } from "../../../packages/theme/src/index";

/**
 * People who try the game without an account, where the game has that turned on. Our own server makes
 * them and deletes them a day after they were last here (packages/api/src/visitors/visitors.ts). Here
 * is the page they start from, and which browser is whose.
 */
const VISITOR = "visitor:";
/** Longer than they are kept, so that somebody who comes back too late hears why. */
const REMEMBERED = 4 * 24 * 60 * 60;
const NAME_LENGTH = 80;

export const isVisit = (session: Session | undefined): boolean =>
  session?.who.startsWith(VISITOR) === true;

interface Platform {
  visitorsPage(asked: { address: string | null; who?: string }): Promise<VisitorsPage | null>;
  letVisitorIn(asked: { address: string | null; name: string; choice?: string }): Promise<LetIn>;
}

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

export function addVisitors(
  app: Express,
  { playUrl, siteName, host, trustedProxies }: Settings,
  login: Login,
  platform: Platform,
  theme?: Pick<Theme, "file">,
) {
  // The game's own style for these pages, over ours.
  const look = { name: "try", css: theme?.file("try.css") && "/theme/try.css" };
  const own = new URL(playUrl).origin;
  const addressOf = addressReader(trustedProxies);

  /** One of our rooms, as a path. */
  const roomOf = (asked: unknown): string => {
    const typed = text(asked);
    if (!typed || !URL.canParse(typed, own)) return "/";
    const url = new URL(typed, own);
    return url.origin === own && url.pathname.startsWith("/~/") ? url.pathname + url.hash : "/";
  };
  const show = (reply: Response, title: string, body: string, code = 200) =>
    void reply
      .status(code)
      .type("html")
      .send(page(siteName, title, body, look));
  const toLogin = (room: string) =>
    `/login-screen?${esc(String(new URLSearchParams({ here: "1", ...(room !== "/" && { playUri: room }) })))}`;
  const logIn = (room: string) =>
    `<a href="${toLogin(room)}">${host ? "I run this world" : "Log in to an account"}</a>`;
  const tryAt = (room: string, more: Record<string, string> = {}) =>
    `/try?${esc(String(new URLSearchParams({ ...(room !== "/" && { room }), ...more })))}`;

  const steps =
    (answer: (request: Request, reply: Response) => Promise<void>) =>
    async (request: Request, reply: Response) => {
      reply.set({
        "cache-control": "no-store",
        // To ourselves only: without it a browser wouldn't say where the form was sent from.
        "referrer-policy": "same-origin",
        "content-security-policy": PAGE_RULES,
      });
      try {
        await answer(request, reply);
      } catch (error) {
        console.error("Could not let a visitor in", error);
        const says = "Something went wrong on our side. Try again in a minute.";
        const again = `<div class="ways"><a class="main" href="/try">Try again</a></div>`;
        show(reply, "That didn't work", `<p>${says}</p>${again}`, 502);
      }
    };

  const full = (reply: Response, title: string, why: string, room: string) =>
    show(
      reply,
      title,
      `<p>${esc(why)}</p>
      <div class="ways"><a class="main" href="${tryAt(room)}">Try again</a>${logIn(room)}</div>`,
      429,
    );

  function form({ welcome, pick, name }: VisitorsPage, room: string): string {
    const choices = pick?.choices.map(
      ({ id, name: called, about, picture }, index) =>
        `<label class="choice" data-choice="${esc(id)}"><input type="radio" name="choice" value="${esc(id)}" ${index ? "" : "checked"}>
          ${picture ? `<img src="/theme/${picture.split("/").map(encodeURIComponent).join("/")}" alt="">` : ""}
          <span><b>${esc(called)}</b>${about ? `<br>${esc(about)}` : ""}</span></label>`,
    );
    return `${welcome ? `<p>${esc(welcome)}</p>` : ""}
      <p>You don't need an account. Your character is deleted a day after you were last here.</p>
      <form method="post" action="/try" class="ask">
        <input type="hidden" name="room" value="${esc(room)}">
        <label>Your character's name<input name="name" value="${esc(name)}" maxlength="${NAME_LENGTH}"
          autocomplete="off" spellcheck="false"></label>
        ${choices ? `<fieldset><legend>${esc(pick!.question)}</legend>${choices.join("")}</fieldset>` : ""}
        <div class="ways"><button class="main">I'm 18 or older, come in</button>${logIn(room)}</div></form>`;
  }

  app.get("/try", (request, reply, next) =>
    steps(async ({ query }) => {
      const room = roomOf(query.room);
      const session = login.session(request);
      // Whoever has a character here has nothing to try.
      if (session && !isVisit(session)) return reply.redirect(303, room);
      const about = await platform.visitorsPage({
        address: addressOf(request),
        who: session?.who,
      });
      if (!about) return next();
      if (about.me !== null && query.new === undefined) {
        return show(
          reply,
          "Welcome back",
          `<p>You were here before as <b>${esc(about.me)}</b>.</p>
          <div class="ways"><a class="main" href="${esc(room)}">Go on as ${esc(about.me)}</a>
            <a href="${tryAt(room, { new: "1" })}">Start as somebody new</a></div>`,
        );
      }
      if (about.full) return full(reply, "It's full right now", about.full, room);
      show(reply, `Try ${siteName}`, form(about, room));
    })(request, reply),
  );

  app.post(
    "/try",
    express.urlencoded({ extended: false, limit: "10kb" }),
    steps(async (request, reply) => {
      const room = roomOf(request.body?.room);
      // Nobody else's page may make them somebody new here.
      if (request.headers.origin !== own) {
        const again = `<div class="ways"><a class="main" href="${tryAt(room)}">Start again</a></div>`;
        return show(reply, "That didn't work", again, 403);
      }
      const session = login.session(request);
      if (session && !isVisit(session)) return reply.redirect(303, room);
      const answer = await platform.letVisitorIn({
        address: addressOf(request),
        name: text(request.body?.name) ?? "",
        choice: text(request.body?.choice),
      });
      if ("refused" in answer) return full(reply, answer.title, answer.refused, room);
      login.remember(reply, { who: answer.who }, REMEMBERED);
      reply.redirect(303, room);
    }),
  );

  return {
    /** The way in for the page that asks people who they are; none when the game has no visitors. */
    async way(room: string): Promise<{ href: string; welcome: string } | null> {
      const about = await platform.visitorsPage({ address: null }).catch(() => null);
      return about && { href: tryAt(room), welcome: about.welcome ?? "" };
    },
    /** They came into a room: counted from now again. */
    stay(request: Request, reply: Response): void {
      const session = login.session(request);
      if (session && isVisit(session)) login.remember(reply, session, REMEMBERED);
    },
  };
}
export type VisitorsIn = ReturnType<typeof addVisitors>;
