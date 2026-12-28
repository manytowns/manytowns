import { createHash, randomBytes } from "node:crypto";
import type { Express, Response } from "express";
import type { SealedCookies } from "./cookies";
import type { Settings } from "./settings";

const SESSION = "do-session";
const ON_THE_WAY = "do-login";
/** Long enough for a whole game weekend. */
const SIGNED_IN = 4 * 24 * 60 * 60;
const TO_SIGN_IN = 15 * 60;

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

const secret = () => randomBytes(32).toString("base64url");

/**
 * The sign-in, at /login-screen and /openid-callback. Authentik knows the second (play-oidc.yaml).
 */
export function addLogin(
  app: Express,
  { playUrl, logOutUrl, login }: Settings,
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

  /** One of our own rooms, or the start. Never a way to send somebody to another site. */
  const roomOf = (asked: unknown): string => {
    try {
      const url = new URL(String(asked), playUrl);
      if (url.origin === new URL(playUrl).origin && url.pathname.startsWith("/~/")) {
        return url.pathname + url.hash;
      }
    } catch {
      // Not an address at all.
    }
    return "/";
  };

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

  // The game remembers people by itself, so logging out starts here and then ends the sign-in too.
  app.get("/log-out", (_request, reply) => {
    reply.set("cache-control", "no-store").clearCookie(SESSION);
    reply.redirect(303, logOutUrl);
  });

  return {
    who: (request: Parameters<SealedCookies["read"]>[0]) =>
      cookies.read<{ who: string }>(request, SESSION)?.who,
    forget: (reply: Response) => reply.clearCookie(SESSION),
  };
}
