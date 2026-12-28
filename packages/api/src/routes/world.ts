/**
 * What a world says about itself to anybody who asks, at /world.json on the game's own address, so
 * that worlds of one setting can be found (crossing/finder.ts).
 *
 * All of it is only this world's word, and nothing here may ever say that it is an official one.
 * Whoever keeps a list decides that, by the address: they ask it over https, which shows who answers.
 */
import type { FastifyInstance } from "fastify";
import engine from "../../package.json" with { type: "json" };
import type { ApiConfig } from "../config.ts";
import type { Lock } from "../crossing/gate.ts";
import { plainWords } from "../crossing/other-worlds.ts";

const LONGEST = 40;
const SETTING = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export const isSetting = (setting: string): boolean =>
  setting.length <= LONGEST && SETTING.test(setting);

export interface WorldPage {
  /** Goes up when what is here changes its meaning. New facts may be added without that. */
  format: 1;
  name: string;
  /** Worlds that say the same are in one setting. Null: it is a world by itself. */
  setting: string | null;
  /** Where people play, without a path. One world may answer at several. */
  address: string;
  /** The engine's version. */
  engine: string;
  /** What the passes this world gives its players are checked with (crossing/pass.ts). */
  key: string;
  /** Who runs it. Null: it doesn't say. */
  runBy: string | null;
  /** It wants to stand in the list of its setting. */
  isListed: boolean;
  /** What guests need besides a pass. */
  lock: Lock;
  /** Players from every official world of its setting may come in. */
  welcomesOfficial: boolean;
  /** How many are in it now. */
  people: number;
}
/** What changes while it runs. */
export type WorldNow = Pick<WorldPage, "key" | "isListed" | "lock" | "welcomesOfficial" | "people">;

export function worldPage(
  config: Pick<ApiConfig, "brandName" | "setting" | "playUrl" | "worldLists">,
): Omit<WorldPage, keyof WorldNow> {
  const setting = config.setting ?? null;
  if (setting !== null && !isSetting(setting)) {
    throw new Error(
      `A game's setting is 1 to ${LONGEST} small letters, digits and single dashes, such as "old-mill".`,
    );
  }
  const address = new URL(config.playUrl).origin;
  return {
    ...{ format: 1, name: config.brandName, setting, address, engine: engine.version },
    runBy: plainWords(config.worldLists?.runBy) || null,
  };
}

export function registerWorldRoute(
  app: FastifyInstance,
  config: Parameters<typeof worldPage>[0],
  now: () => Promise<WorldNow>,
): () => Promise<WorldPage> {
  const page = worldPage(config);
  const said = async (): Promise<WorldPage> => ({ ...page, ...(await now()) });
  app.get("/world.json", async (_request, reply) =>
    reply.header("cache-control", "no-store").send(await said()),
  );
  return said;
}
