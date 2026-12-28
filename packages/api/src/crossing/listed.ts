/**
 * The list of a setting's worlds, in the one world that keeps it (`site.keepsList`). Other worlds
 * report in every two minutes. All a report says is an address: what stands in the list is what
 * answers there, so nobody can put words in another world's mouth.
 */
import { createHash } from "node:crypto";
import { and, asc, eq, lt, schema, sql, type Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import { LOCKS, type Lock } from "./gate.ts";
import {
  askWorld,
  IS_HERE,
  ownAddress,
  plainWords,
  worldAddress,
  type ReadPage,
} from "./other-worlds.ts";
import { readPublic } from "./read-public.ts";

const { listedWorlds } = schema;
export type ListedWorld = typeof listedWorlds.$inferSelect;
export type Standing = ListedWorld["standing"];

/** A world as other worlds read it in the list. */
export interface Found {
  address: string;
  name: string;
  /** Null when it doesn't say. */
  runBy: string | null;
  lock: Lock;
  /** Players from every official world of the setting may come in. */
  welcomesOfficial: boolean;
  people: number;
  isOfficial: boolean;
  /** It reported in a moment ago. An official one stays in the list without that. */
  isUp: boolean;
}
export interface WorldList {
  format: 1;
  setting: string | null;
  worlds: Found[];
  /** Addresses that staff here took off the list (markOf), so that no official world leads there. */
  leftOut: string[];
}
/** Says of an address only whether it is the one you know, so that nobody finds it by the list. */
export const markOf = (address: string): string =>
  createHash("sha256").update(address).digest("base64url");
export const MARK_LENGTH = 43;

export const QUIET_MS = 10 * 60_000;
const FORGOTTEN_MS = 7 * 24 * 60 * 60_000;
/** One address isn't asked more often, however many report it. */
const PAUSE_MS = 10_000;
const MOST_CHECKS_AT_ONCE = 100;
const MOST_WORLDS = 500;

/** What a world's own page says about it, for the list. */
export function aboutWorld(said: Record<string, unknown>): Omit<Found, "isOfficial" | "isUp"> {
  const { people } = said;
  return {
    address: String(said.address),
    name: plainWords(said.name) || new URL(String(said.address)).host,
    runBy: plainWords(said.runBy) || null,
    lock: LOCKS.find((lock) => lock === said.lock) ?? "open",
    welcomesOfficial: said.welcomesOfficial === true,
    people: Number.isSafeInteger(people) ? Math.min(Math.max(Number(people), 0), 9999) : 0,
  };
}

export function createWorldList(
  db: Db,
  { own, setting }: { own: string; setting: string | null },
  now: () => Date = () => new Date(),
  read: ReadPage | undefined = IS_HERE.test(own) ? undefined : readPublic,
) {
  const checked = new Map<string, number>();

  async function put(said: Record<string, unknown>, standing?: Standing): Promise<void> {
    const about = { ...aboutWorld(said), isListed: said.isListed === true, seenAt: now() };
    await db
      .insert(listedWorlds)
      .values({ ...about, standing })
      .onConflictDoUpdate({ target: listedWorlds.address, set: about });
  }

  return {
    /** The world that keeps the list is in it too once it is public, and is official unless its staff say otherwise. */
    putOwn: (said: Record<string, unknown>) =>
      put(said, setting === null ? "unofficial" : "official"),

    /** Somebody says there is a world at an address. "busy": too many did just now. */
    async report(typed: unknown): Promise<"seen" | "refused" | "busy"> {
      const address = worldAddress(typed, own);
      if (!address) return "refused";
      const at = now().getTime();
      for (const [one, when] of checked) if (at - when > PAUSE_MS) checked.delete(one);
      if (checked.has(address)) return "seen";
      if (checked.size >= MOST_CHECKS_AT_ONCE) return "busy";
      checked.set(address, at);
      const there = await askWorld(address, read);
      const isOurs = (there?.said.setting ?? null) === setting && there?.said.isListed === true;
      if (!there || !isOurs) {
        // It went to another setting, or isn't public any more. What staff said about it stays.
        if (there) {
          await db
            .update(listedWorlds)
            .set({ isListed: false })
            .where(eq(listedWorlds.address, address));
        }
        return "refused";
      }
      const isKnown = await db.query.listedWorlds.findFirst({
        where: eq(listedWorlds.address, address),
      });
      if (!isKnown && (await db.$count(listedWorlds)) >= MOST_WORLDS) return "busy";
      await put(there.said);
      return "seen";
    },

    /** Those nobody has heard from for a week, unless staff said something about them. */
    async sweep(): Promise<void> {
      await db
        .delete(listedWorlds)
        .where(
          and(
            eq(listedWorlds.standing, "unofficial"),
            lt(listedWorlds.seenAt, new Date(now().getTime() - FORGOTTEN_MS)),
          ),
        );
    },

    async list(): Promise<WorldList> {
      const rows = await db.query.listedWorlds.findMany({
        orderBy: [asc(sql`lower(${listedWorlds.name})`), asc(listedWorlds.address)],
      });
      const quiet = now().getTime() - QUIET_MS;
      return {
        ...{ format: 1, setting },
        leftOut: rows
          .filter(({ standing }) => standing === "hidden")
          .map(({ address }) => markOf(address)),
        worlds: rows
          .filter(({ standing, isListed }) => isListed && standing !== "hidden")
          .map(({ standing, seenAt, addedAt: _, isListed: _isListed, people, ...world }) => {
            const isUp = seenAt.getTime() > quiet;
            const isOfficial = standing === "official";
            return { ...world, people: isUp ? people : 0, isOfficial, isUp };
          })
          .filter(({ isUp, isOfficial }) => isUp || isOfficial),
      };
    },

    all: (): Promise<ListedWorld[]> =>
      db.query.listedWorlds.findMany({
        orderBy: [asc(sql`lower(${listedWorlds.name})`), asc(listedWorlds.address)],
      }),

    async stand(address: string, standing: Standing): Promise<void> {
      await db.update(listedWorlds).set({ standing }).where(eq(listedWorlds.address, address));
    },
  };
}
/** Null in a world that keeps no list. */
export const listKeptBy = (
  db: Db,
  config: Pick<ApiConfig, "playUrl" | "setting" | "worldLists">,
): WorldListKeeper | null =>
  config.worldLists?.keepsList
    ? createWorldList(db, { own: ownAddress(config), setting: config.setting ?? null })
    : null;
export type WorldListKeeper = ReturnType<typeof createWorldList>;
