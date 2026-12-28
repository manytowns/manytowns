/** The worlds staff know, what they say about themselves, and the key this one signs with. */
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { asc, eq, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import type { WorldKey } from "./pass.ts";

export type OtherWorld = typeof schema.otherWorlds.$inferSelect;

export const ANSWERS_WITHIN_MS = 5000;
const LONGEST_ANSWER = 20_000;
/** On this computer only, for trying things out. */
export const IS_HERE = /^http:\/\/(?:[\w-]+\.)*localhost(?::\d+)?$/u;

export const ownAddress = (config: Pick<ApiConfig, "playUrl">): string =>
  new URL(config.playUrl).origin;

/**
 * Where a world is, from whatever address of it somebody has. Null when it can't be one: https shows
 * who answers there, so without it anybody on the way could say they are that world.
 */
export function worldAddress(typed: unknown, own: string): string | null {
  if (typeof typed !== "string") return null;
  const text = typed.trim();
  if (!URL.canParse(text)) return null;
  const { origin, protocol, username, password } = new URL(text);
  if (username || password || origin === own || origin.length > 200) return null;
  if (protocol === "https:") return origin;
  return IS_HERE.test(origin) && IS_HERE.test(own) ? origin : null;
}

export const listOtherWorlds = (db: Db): Promise<OtherWorld[]> =>
  db.query.otherWorlds.findMany({ orderBy: asc(schema.otherWorlds.name) });

export const findOtherWorld = (db: Db, address: string): Promise<OtherWorld | undefined> =>
  db.query.otherWorlds.findFirst({ where: eq(schema.otherWorlds.address, address) });

/** Words from another world, for a page of ours: one line, and not a long one. */
export const plainWords = (said: unknown, longest = 80): string =>
  typeof said === "string"
    ? said
        .replace(/[\s\p{Cc}\p{Cf}]+/gu, " ")
        .trim()
        .slice(0, longest)
        .trim()
    : "";

/** An answer in JSON, if it isn't too long. */
export async function readJson(body: AsyncIterable<Uint8Array>, longest = LONGEST_ANSWER) {
  const decoder = new TextDecoder();
  let text = "";
  for await (const part of body) {
    text += decoder.decode(part, { stream: true });
    // Leaving the loop closes the line.
    if (text.length > longest) throw new Error("The answer is too long");
  }
  return JSON.parse(text) as unknown;
}

/** Read with `readPublic` when the address comes from somebody who isn't staff. */
export type ReadPage = (address: string) => Promise<unknown>;
const readPage: ReadPage = async (address) => {
  const answer = await fetch(address, {
    // Whoever sends us on is not who staff put on the list.
    redirect: "error",
    signal: AbortSignal.timeout(ANSWERS_WITHIN_MS),
  });
  if (!answer.ok || !answer.body) throw new Error(`It answered ${answer.status}`);
  return readJson(answer.body);
};

/** What the world at an address says at /world.json; null when it doesn't answer as that world. */
export async function askWorld(
  address: string,
  read: ReadPage = readPage,
): Promise<{ name: string; key: string; said: Record<string, unknown> } | null> {
  try {
    const said = (await read(`${address}/world.json`)) as Record<string, unknown>;
    if (said.format !== 1 || said.address !== address) return null;
    const { name, key } = said;
    return typeof name === "string" && typeof key === "string" ? { name, key, said } : null;
  } catch {
    return null;
  }
}

/** Made the first time somebody asks for it. Two servers that start at once end up with the same. */
export async function worldKey(db: Db): Promise<WorldKey> {
  const found = await db.query.worldKeys.findFirst();
  if (found) return found;
  const { privateKey } = generateKeyPairSync("ed25519");
  await db
    .insert(schema.worldKeys)
    .values({
      privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url"),
      idSecret: randomBytes(32).toString("base64url"),
    })
    .onConflictDoNothing();
  return (await db.query.worldKeys.findFirst())!;
}
