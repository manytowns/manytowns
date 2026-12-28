import { Readable } from "node:stream";
import type { Express, Request, Response } from "express";
import type { Settings } from "./settings";

const KEPT = [
  "accept",
  "authorization",
  "content-type",
  "cookie",
  "origin",
  "referer",
  "user-agent",
  "x-room-token",
];

/**
 * On a deploy Traefik sends these paths on this address to our own server and to the figures' one.
 * On one machine without Traefik this does it, only when AVATAR_URL is set.
 */
export function passOn(app: Express, { apiUrl, avatarUrl }: Settings): void {
  if (!avatarUrl) return;
  const to =
    (base: string, strip = "") =>
    async (request: Request, reply: Response) => {
      const headers = new Headers();
      for (const name of KEPT)
        if (request.headers[name]) headers.set(name, String(request.headers[name]));
      const sends = !["GET", "HEAD"].includes(request.method);
      const answer = await fetch(base + request.originalUrl.slice(strip.length), {
        method: request.method,
        headers,
        redirect: "manual",
        ...(sends ? { body: Readable.toWeb(request) as BodyInit, duplex: "half" } : {}),
      } as RequestInit);
      reply.status(answer.status);
      answer.headers.forEach((value, name) => {
        if (
          !["content-encoding", "content-length", "transfer-encoding", "set-cookie"].includes(name)
        )
          reply.set(name, value);
      });
      for (const cookie of answer.headers.getSetCookie()) reply.append("set-cookie", cookie);
      if (answer.body) Readable.fromWeb(answer.body as any).pipe(reply);
      else reply.end();
    };
  app.all(/^\/(demo(\/.*)?|editor-assets\/.*|version\.json)$/u, to(apiUrl));
  app.get(/^\/avatars\/.+/u, to(avatarUrl, "/avatars"));
}
