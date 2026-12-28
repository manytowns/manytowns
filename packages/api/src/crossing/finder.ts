/**
 * How this world finds the others of its setting, and is found: it reports in to whoever keeps the
 * list, and reads the list there. While that is down, the last list holds.
 *
 * The keeper is the setting's home page. Which one that is stands in the directory of settings, or
 * in the game itself (`site.settingHome`). The directory also keeps the list of the worlds that are
 * in no setting.
 */
import { schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import { LOCKS } from "./gate.ts";
import {
  aboutWorld,
  MARK_LENGTH,
  type Found,
  type WorldList,
  type WorldListKeeper,
} from "./listed.ts";
import { ANSWERS_WITHIN_MS, IS_HERE, ownAddress, readJson, worldAddress } from "./other-worlds.ts";

/** Whose page has the settings, unless a game names another. */
export const DIRECTORY = "https://play.manytowns.com";

const EVERY_MS = 2 * 60_000;
const FIRST_AFTER_MS = 10_000;
const HOME_LASTS_MS = 60 * 60_000;
const LONGEST_LIST = 500_000;
const MOST_WORLDS = 1000;

/** As it was last read. `heardAt` is null when it never was. */
export interface Finds {
  worlds: Found[];
  /** Which addresses the keeper's staff took off (markOf). */
  leftOut: string[];
  heardAt: Date | null;
}

/** Only what reads as a world, from what somebody else's list says. */
export function readWorlds(said: unknown, own: string): Found[] {
  const worlds = (said as { worlds?: unknown } | null)?.worlds;
  if (!Array.isArray(worlds)) throw new Error("That is no list of worlds");
  const found = new Map<string, Found>();
  for (const one of worlds.slice(0, MOST_WORLDS) as (Record<string, unknown> | null)[]) {
    if (!one || typeof one !== "object" || !LOCKS.some((lock) => lock === one.lock)) continue;
    const address = one.address === own ? own : worldAddress(one.address, own);
    if (!address || address !== one.address) continue;
    const { isOfficial, isUp } = one;
    found.set(address, {
      ...aboutWorld(one),
      ...{ isOfficial: isOfficial === true, isUp: isUp === true },
    });
  }
  return [...found.values()];
}

export async function readFinds(db: Db): Promise<Finds> {
  const row = await db.query.worldFinds.findFirst();
  return row
    ? { worlds: row.worlds as Found[], leftOut: row.leftOut, heardAt: row.heardAt }
    : { worlds: [], leftOut: [], heardAt: null };
}

/** A keeper that moved can send us on: whoever has its address decides where to. */
async function ask(address: string, options: RequestInit = {}): Promise<unknown> {
  const answer = await fetch(address, {
    ...options,
    signal: AbortSignal.timeout(ANSWERS_WITHIN_MS * 2),
  });
  if (!answer.ok || !answer.body) throw new Error(`${address} answered ${answer.status}`);
  return readJson(answer.body, LONGEST_LIST);
}

export function createFinder(
  db: Db,
  config: Pick<ApiConfig, "playUrl" | "setting" | "worldLists">,
  {
    said,
    keeper,
    warn,
    get = ask,
  }: {
    /** What we say at /world.json. */
    said: () => Promise<Record<string, unknown>>;
    /** When this world keeps the list itself. */
    keeper: WorldListKeeper | null;
    warn: (error: unknown, message: string) => void;
    get?: typeof ask;
  },
) {
  const own = ownAddress(config);
  const { settingHome, directory = DIRECTORY } = config.worldLists ?? {};
  let home: { address: string | null; until: number } | undefined;
  let isDown = false;
  // A world on this computer only can't be found, so it asks nobody outside.
  const isHere = IS_HERE.test(own);
  const mayLook =
    (isHere || own.startsWith("https:")) &&
    (!!keeper || isHere === IS_HERE.test(settingHome ?? directory));

  /** Null: the directory doesn't know our setting. */
  async function homeOfSetting(): Promise<string | null> {
    if (!config.setting) return directory;
    if (settingHome) return settingHome;
    if (home && Date.now() < home.until) return home.address;
    const { settings } = (await get(`${directory}/settings.json`)) as { settings?: unknown };
    if (!Array.isArray(settings)) throw new Error("The directory has no settings");
    const found = settings.find((one) => one?.setting === config.setting);
    const address = worldAddress(found?.home, own);
    home = { address, until: Date.now() + (address ? HOME_LASTS_MS : EVERY_MS * 5) };
    return address;
  }

  async function look(): Promise<void> {
    const says = await said();
    const isListed = says.isListed === true;
    if (keeper) {
      await keeper.putOwn(says);
      await keeper.sweep();
      return save(own, await keeper.list());
    }
    const from = await homeOfSetting();
    if (!from) return;
    // Still in the list when we don't want to be: the keeper has to hear that too.
    const wasListed = (await readFinds(db)).worlds.some(({ address }) => address === own);
    const heard = await get(
      `${from}/worlds.json`,
      isListed || wasListed
        ? {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ address: own }),
          }
        : {},
    );
    if (((heard as { setting?: unknown } | null)?.setting ?? null) !== (config.setting ?? null)) {
      throw new Error(`${from} keeps the list of another setting`);
    }
    const { leftOut } = heard as { leftOut?: unknown };
    await save(from, {
      worlds: readWorlds(heard, own),
      leftOut: (Array.isArray(leftOut) ? leftOut : [])
        .filter((mark) => typeof mark === "string" && mark.length === MARK_LENGTH)
        .slice(0, MOST_WORLDS),
    });
  }
  async function save(from: string, { worlds, leftOut }: Pick<WorldList, "worlds" | "leftOut">) {
    const set = { keeper: from, worlds, leftOut, heardAt: new Date() };
    await db
      .insert(schema.worldFinds)
      .values(set)
      .onConflictDoUpdate({ target: schema.worldFinds.isOnly, set });
  }

  /** Once now. What goes wrong is said once, not every two minutes. */
  async function lookNow(): Promise<void> {
    if (!mayLook) return;
    try {
      await look();
      isDown = false;
    } catch (error) {
      home = undefined;
      if (!isDown) warn(error, "the list of worlds can't be read; the last one holds");
      isDown = true;
    }
  }

  return {
    lookNow,
    /** From now on. */
    start(): () => void {
      let timer = setTimeout(async function again() {
        await lookNow();
        // Not all worlds at the same moment.
        timer = setTimeout(again, EVERY_MS * (0.9 + Math.random() * 0.2)).unref();
      }, FIRST_AFTER_MS).unref();
      return () => clearTimeout(timer);
    },
  };
}

declare module "fastify" {
  interface FastifyInstance {
    /** Has the list hear at once that this world is public, or isn't any more. */
    lookForWorlds?(): Promise<void>;
  }
}
