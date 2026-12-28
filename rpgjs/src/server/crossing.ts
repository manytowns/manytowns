import express, { type Express, type Request, type Response } from "express";
import type { SealedCookies } from "./cookies";
import type { Login } from "./login";
import { esc, page, PAGE_RULES } from "./page.ts";
import type { Arriving, Leaving } from "./platform";
import type { Settings } from "./settings";
import type { VisitorsIn } from "./visitors";
import { useTicket } from "./visits.ts";
import { randomBytes } from "node:crypto";

/**
 * The way to another world and back, as browsers go it: from site to site, each at its own address.
 * What may happen is for our own server to say (packages/api/src/crossing/crossing.ts, which also
 * has the steps in order).
 */
const ON_THE_WAY = "do-crossing";
const TO_CROSS = 15 * 60;
/** The invite link they opened, until they come in with it. */
const INVITE = "do-invite";
const INVITE_LASTS = 24 * 60 * 60;

interface Started {
  state: string;
  from: string;
  back: string;
  room: string;
}
interface Platform {
  leave(asked: {
    who: string;
    to: string;
    from?: string;
    state?: string;
    hasAgreed?: boolean;
  }): Promise<Leaving>;
  welcomed(): Promise<{ address: string; name: string }[]>;
  arrive(asked: {
    from: string;
    state: string;
    pass: string;
    password?: string;
    invite?: string;
  }): Promise<Arriving>;
  invited(code: string): Promise<boolean>;
}

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

export function addCrossing(
  app: Express,
  { playUrl, siteName, host }: Settings,
  cookies: SealedCookies,
  login: Login,
  platform: Platform,
  visitors?: VisitorsIn,
) {
  const own = new URL(playUrl).origin;

  /** A room on a site, as a path. Nothing else there is a place to send somebody to. */
  const pathOn = (site: string, asked: unknown): string | undefined => {
    if (typeof asked !== "string" || !URL.canParse(asked, site)) return undefined;
    const url = new URL(asked, site);
    if (url.origin !== site || !url.pathname.startsWith("/~/")) return undefined;
    return url.pathname + url.hash;
  };

  const show = (reply: Response, title: string, body: string, code = 200) =>
    void reply
      .status(code)
      .type("html")
      .send(page(siteName, title, body));
  const refuse = (
    reply: Response,
    title: string,
    why: string,
    back = "/",
    label = `Back to ${siteName}`,
  ) =>
    show(
      reply,
      title,
      `<p>${esc(why)}</p><div class="ways"><a class="main" href="${esc(back)}">${esc(label)}</a></div>`,
      403,
    );

  /** Every page here is about one person at one moment, and a pass may stand in its address. */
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
        console.error("Could not cross to another world", error);
        const says = "Something went wrong on our side. Try again in a minute.";
        show(reply, "That didn't work", `<p>${says}</p>`, 502);
      }
    };

  /** For somebody who goes home: the room they left from, when the door names no other. */
  function homeward(request: Request, go: string): string {
    const home = login.session(request)?.home;
    const to = new URL(go);
    return home && new URL(home).origin === to.origin && to.pathname === "/" ? home : go;
  }

  async function leave(
    request: Request,
    reply: Response,
    asked: { to?: string; from?: string; state?: string; hasAgreed?: boolean },
  ): Promise<void> {
    const { to = "", state, hasAgreed } = asked;
    const from = pathOn(own, asked.from);
    const here = new URLSearchParams({ to, ...(from && { from }), ...(state && { state }) });
    const who = login.who(request);
    if (!who) {
      const after = encodeURIComponent(`/leave?${here}`);
      return reply.redirect(303, `/login-screen?here=1&playUri=${after}`);
    }
    const answer = await platform.leave({ who, to, from, state, hasAgreed });
    if ("refused" in answer) return refuse(reply, answer.title, answer.refused, from);
    if ("go" in answer) return reply.redirect(303, homeward(request, answer.go));
    const { name, runBy, address } = answer.ask;
    const hidden = [...here].map(
      ([key, value]) => `<input type="hidden" name="${key}" value="${esc(value)}">`,
    );
    show(
      reply,
      `You are leaving ${siteName}`,
      `<p><b>${esc(name)}</b> is run by ${esc(runBy)}, not by us. It is at ${esc(new URL(address).host)}.</p>
      <ul>
        <li>Your character's name and look go with you. Nothing else does.</li>
        <li>What happens there doesn't count here.</li>
        <li>Whoever runs it can see and hear what is said there.</li>
        <li>Never type your password for ${esc(siteName)} there.</li>
      </ul>
      <div class="ways"><form method="post" action="/leave/yes">${hidden.join("")}
        <button class="main">I'm 18 or older, take me there</button></form>
        <a href="${esc(from ?? "/")}">Stay here</a></div>`,
    );
  }

  /** Somebody stepped into a door that leads there. The page they are on asks before it goes. */
  app.post("/leave", express.json({ limit: "10kb" }), async (request, reply) => {
    reply.set("cache-control", "no-store");
    const who = login.who(request);
    const to = text(request.body?.to) ?? "";
    const from = pathOn(own, useTicket(request.body?.ticket)?.address);
    if (!who) return void reply.json({ signIn: true });
    const answer = await platform.leave({ who, to, from });
    if ("ask" in answer) {
      const query = new URLSearchParams({ to, ...(from && { from }) });
      return void reply.json({ go: `/leave?${query}` });
    }
    reply.json("go" in answer ? { go: homeward(request, answer.go) } : answer);
  });

  app.get(
    "/leave",
    steps((request, reply) => {
      const { to, from, state } = request.query;
      return leave(request, reply, { to: text(to), from: text(from), state: text(state) });
    }),
  );

  app.post(
    "/leave/yes",
    express.urlencoded({ extended: false, limit: "10kb" }),
    steps(async (request, reply) => {
      // Nobody else's page may say yes for them.
      if (request.headers.origin !== own) {
        return refuse(reply, "That didn't work", "Go back to the door and try again.");
      }
      const { to, from, state } = (request.body ?? {}) as Record<string, unknown>;
      const asked = { to: text(to), from: text(from), state: text(state) };
      await leave(request, reply, { ...asked, hasAgreed: true });
    }),
  );

  app.get(
    "/visit",
    steps(async ({ query }, reply) => {
      const world = (await platform.welcomed()).find(({ address }) => address === query.from);
      if (!world) {
        return refuse(reply, "You can't come in", "Players from there aren't let in here.");
      }
      const from = world.address;
      const back = pathOn(from, query.back) ?? "/";
      const room = pathOn(own, query.room) ?? "/";
      const state = randomBytes(24).toString("base64url");
      cookies.write(reply, ON_THE_WAY, { state, from, back, room } satisfies Started, TO_CROSS);
      const to = new URL("/leave", from);
      to.searchParams.set("to", own + room);
      if (back !== "/") to.searchParams.set("from", back);
      to.searchParams.set("state", state);
      reply.redirect(303, to.href);
    }),
  );

  async function arrive(request: Request, reply: Response, asked: Record<string, unknown>) {
    const started = cookies.read<Started>(request, ON_THE_WAY);
    if (!started) {
      return refuse(reply, "That took too long", "Set out again from the start.");
    }
    const { from, state, back, room } = started;
    const pass = text(asked.pass) ?? "-";
    const answer = await platform.arrive({
      ...{ from, state, pass, password: text(asked.password) },
      invite: cookies.read<{ code: string }>(request, INVITE)?.code,
    });
    if ("askPassword" in answer) {
      const { isWrong, name } = answer.askPassword;
      return show(
        reply,
        `${name} has a password`,
        `<p>Whoever runs this place can tell you. It isn't the password you log in with anywhere.</p>
          ${isWrong ? '<p role="alert"><b>That isn\'t it. Try again.</b></p>' : ""}
          <form method="post" action="/arrive" class="ask"><input type="hidden" name="pass" value="${esc(pass)}">
            <label>Password of this place<input name="password" maxlength="100" required autofocus
              autocomplete="off" autocapitalize="none" spellcheck="false"></label>
            <div class="ways"><button class="main">Come in</button>
              <a href="${esc(from + back)}">Go back</a></div></form>`,
        isWrong ? 403 : 200,
      );
    }
    reply.clearCookie(ON_THE_WAY);
    if ("refused" in answer) {
      return refuse(reply, answer.title, answer.refused, from + back, "Go back");
    }
    reply.clearCookie(INVITE);
    login.begin(reply, { who: answer.who, home: from + back });
    reply.redirect(303, room);
  }
  app.get(
    "/arrive",
    steps((request, reply) => arrive(request, reply, { pass: request.query.pass })),
  );
  app.post(
    "/arrive",
    express.urlencoded({ extended: false, limit: "20kb" }),
    steps(async (request, reply) => {
      if (request.headers.origin !== own) {
        return refuse(reply, "That didn't work", "Set out again from the start.");
      }
      await arrive(request, reply, request.body ?? {});
    }),
  );

  /** Remembered on the way: they still have to come from a world that vouches for them. */
  app.get(
    "/invite/:code",
    steps(async ({ params }, reply) => {
      const code = String(params.code);
      if (!(await platform.invited(code))) {
        return refuse(
          reply,
          "This invite doesn't work any more",
          "Ask whoever sent it to you for a new one.",
        );
      }
      cookies.write(reply, INVITE, { code }, INVITE_LASTS);
      reply.redirect(303, "/login-screen");
    }),
  );

  /** Before the sign-in: somebody may have a character in a world that is welcome here, or need none. */
  app.get("/login-screen", (request, reply, next) => {
    if (request.query.here) return next();
    return steps(async ({ query }, reply) => {
      // Whoever has an account here must get in, also when this list can't be read.
      const room = pathOn(own, query.playUri);
      const [worlds, trying] = await Promise.all([
        platform.welcomed().catch(() => []),
        visitors?.way(room ?? "/"),
      ]);
      if (!worlds.length && !trying) return next();
      const ways = worlds.map(({ address, name }) => {
        const visit = new URLSearchParams({ from: address, ...(room && { room }) });
        return `<a ${trying ? "" : 'class="main" '}href="/visit?${esc(String(visit))}">Come in from ${esc(name)}</a>`;
      });
      const login = new URLSearchParams({ here: "1", ...(room && { playUri: room }) });
      const says = trying
        ? trying.welcome
        : `Come in with your character from another world${host ? "" : ", or log in to an account you have here"}.`;
      const isInvited = cookies.read(request, INVITE) !== undefined;
      show(
        reply,
        isInvited ? `You're invited to ${siteName}` : siteName,
        `${says ? `<p>${esc(says)}</p>` : ""}
        <div class="ways">${trying ? `<a class="main" href="${trying.href}">Try it without an account</a>` : ""}${ways.join("")}<a href="/login-screen?${esc(String(login))}">${host ? "I run this world" : "Log in here"}</a></div>`,
      );
    })(request, reply);
  });
}
