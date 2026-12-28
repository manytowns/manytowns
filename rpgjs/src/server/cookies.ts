import { createHmac, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";

/** Small notes kept in the visitor's own browser. They can read them, but not change them. */
export function sealedCookies(secret: string, secure: boolean) {
  const sign = (name: string, body: string) =>
    createHmac("sha256", secret).update(`rpgjs:${name}:${body}`).digest("base64url");
  /** A note as text, for somewhere else than a cookie. `name` says what it is for. */
  const seal = (name: string, value: object, seconds: number): string => {
    const until = Date.now() + seconds * 1000;
    const body = Buffer.from(JSON.stringify({ ...value, until })).toString("base64url");
    return `${body}.${sign(name, body)}`;
  };
  const open = <T>(name: string, sealed: string): T | undefined => {
    const [body = "", signature = ""] = sealed.split(".");
    const given = Buffer.from(signature);
    const right = Buffer.from(sign(name, body));
    if (!body || given.length !== right.length || !timingSafeEqual(given, right)) return undefined;
    const note = JSON.parse(Buffer.from(body, "base64url").toString()) as T & { until: number };
    return note.until > Date.now() ? note : undefined;
  };
  return {
    seal,
    open,
    write(reply: Response, name: string, value: object, seconds: number, path = "/"): void {
      reply.cookie(name, seal(name, value, seconds), {
        httpOnly: true,
        sameSite: "lax",
        secure,
        path,
        maxAge: seconds * 1000,
      });
    },
    read<T>(request: Request, name: string): T | undefined {
      const found = request.headers.cookie
        ?.split(/;\s*/u)
        .find((one) => one.startsWith(`${name}=`));
      return found ? open<T>(name, found.slice(name.length + 1)) : undefined;
    },
  };
}
export type SealedCookies = ReturnType<typeof sealedCookies>;
