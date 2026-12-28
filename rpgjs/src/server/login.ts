import { createHash, randomBytes } from "node:crypto";
import type { Request, Response, Router } from "express";
import type { SealedCookies } from "./cookies";
import type { Settings } from "./settings";
import { isVisit } from "./visitors.ts";

const SESSION = "do-session";
const ON_THE_WAY = "do-login";
/** Long enough for a whole game weekend. */
const SIGNED_IN = 4 * 24 * 60 * 60;
/** A guest's own world may have shut them out since, and is asked again after this. */
const GUEST_FOR = 12 * 60 * 60;
const TO_SIGN_IN = 15 * 60;

/** Who is in this browser. `home`: the room in another world that a guest came from. */
export interface Session {
  who: string;
  home?: string;
  /** With which password the host came in (host-login.ts). */
  by?: string;
}

interface Started {
  state: string;
  verifier: string;
  room: string;
}
interface Discovery {
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint: string;
}

/**
 * One of our own rooms, or the start. Never a way to send somebody to another site. `also`: pages of
 * ours besides rooms, such as "/leave", on the way to another world (crossing.ts), which is asked
 * about again there.
 */
export function placesOn(playUrl: string, also: readonly string[] = ["/leave"]) {
  const { origin } = new URL(playUrl);
  return (asked: unknown): string => {
    try {
      const url = new URL(String(asked), playUrl);
      const { pathname, hash, search } = url;
      if (url.origin !== origin) return "/";
      if (pathname.startsWith("/~/")) return pathname + hash;
      if (also.includes(pathname)) return pathname + search;
    } catch {
      // Not an address at all.
    }
    return "/";
  };
}

const secret = () => randomBytes(32).toString("base64url");

/**
 * The sign-in, at /login-screen and /openid-callback. Authentik knows the second (play-oidc.yaml).
 */
export function addLogin(
  app: Router,
  {
    playUrl,
    logOutUrl,
    login,
  }: Pick<Settings, "playUrl" | "logOutUrl"> & { login: NonNullable<Settings["login"]> },
  cookies: SealedCookies,
  signedIn: (account: { sub: string; email: string }) => Promise<void>,
) {
  const callback = `${playUrl}/openid-callback`;
  let found: Promise<Discovery> | undefined;
  const discover = () => {
    found ??= ask(`${login.issuer}/.well-known/openid-configuration`).then((answer) => {
      if (!answer.ok) throw new Error(`The login answered ${answer.status}`);
      return answer.json() as Promise<Discovery>;
    });
    found.catch(() => (found = undefined));
    return found;
  };
  /**
   * Between servers. The address it goes by may be for browsers only: whatever does HTTPS is in front
   * of all of us. So we go straight to it where we can, and say by which address people know it.
   */
  const ask = (address: string, { headers, ...rest }: RequestInit = {}) => {
    const known = new URL(login.issuer);
    return fetch(new URL(new URL(address).pathname, login.internal ?? known), {
      ...rest,
      headers: {
        ...(headers as Record<string, string>),
        ...(login.internal && {
          "x-forwarded-host": known.host,
          "x-forwarded-proto": known.protocol.slice(0, -1),
        }),
      },
    });
  };

  const roomOf = placesOn(playUrl);

  app.get("/login-screen", async (request, reply) => {
    const started: Started = {
      state: secret(),
      verifier: secret(),
      room: roomOf(request.query.playUri),
    };
    const { authorization_endpoint } = await discover();
    const to = new URL(authorization_endpoint);
    for (const [name, value] of Object.entries({
      client_id: login.id,
      redirect_uri: callback,
      response_type: "code",
      scope: "openid email profile",
      state: started.state,
      code_challenge: createHash("sha256").update(started.verifier).digest("base64url"),
      code_challenge_method: "S256",
    })) {
      to.searchParams.set(name, value);
    }
    cookies.write(reply, ON_THE_WAY, started, TO_SIGN_IN);
    reply.redirect(303, to.toString());
  });

  app.get("/openid-callback", async (request, reply) => {
    const started = cookies.read<Started>(request, ON_THE_WAY);
    reply.clearCookie(ON_THE_WAY);
    const { code, state } = request.query;
    // An old tab or a link from somewhere else: start over instead of a dead end.
    if (!started || state !== started.state || typeof code !== "string") {
      return reply.redirect(303, "/");
    }
    const { token_endpoint, userinfo_endpoint } = await discover();
    const token = await ask(token_endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${Buffer.from(`${encodeURIComponent(login.id)}:${encodeURIComponent(login.secret)}`).toString("base64")}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: callback,
        code_verifier: started.verifier,
      }),
    });
    if (!token.ok) throw new Error(`The login refused the code: ${token.status}`);
    const { access_token } = (await token.json()) as { access_token: string };
    const about = await ask(userinfo_endpoint, {
      headers: { authorization: `Bearer ${access_token}` },
    });
    if (!about.ok) throw new Error(`The login said nothing of them: ${about.status}`);
    const { sub, email } = (await about.json()) as { sub: string; email?: string };
    // Our server knows people by their email where there is one, else by their account.
    const who = login.byAccount ? sub : email || sub;
    // By their account alone it couldn't find what waits for them under their address.
    if (login.byAccount && email) await signedIn({ sub, email });
    cookies.write(reply, SESSION, { who }, SIGNED_IN);
    reply.redirect(303, started.room);
  });

  return sessions(app, cookies, logOutUrl);
}

/** Who is in each browser, and the way out. The game remembers people by itself, whatever signed them in. */
export function sessions(
  app: Router,
  cookies: SealedCookies,
  logOutUrl: string,
  /** Whether a session still counts. */
  holds: (session: Session) => boolean = () => true,
) {
  const session = (request: Request) => {
    const found = cookies.read<Session>(request, SESSION);
    return found && holds(found) ? found : undefined;
  };

  // Logging out starts here and then ends the sign-in too.
  app.get("/log-out", (request, reply) => {
    const home = session(request)?.home;
    const isVisiting = isVisit(session(request));
    reply.set("cache-control", "no-store").clearCookie(SESSION);
    // Neither a guest nor a visitor has an account here to be signed out of.
    reply.redirect(303, home ?? (isVisiting ? "/" : logOutUrl));
  });

  return {
    who: (request: Request) => session(request)?.who,
    session,
    /** Lets a guest from another world in. */
    begin: (reply: Response, guest: Required<Pick<Session, "who" | "home">>) =>
      cookies.write(reply, SESSION, guest, GUEST_FOR),
    remember: (reply: Response, one: Session, seconds: number) =>
      cookies.write(reply, SESSION, one, seconds),
    forget: (reply: Response) => reply.clearCookie(SESSION),
  };
}
export type Login = ReturnType<typeof sessions>;
