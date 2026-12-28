import { createDb, type Db } from "@manytowns/db";
import { buildApp } from "./app.ts";
import { loadConfig, type ApiConfig } from "./config.ts";
import type { Game } from "./game/game.ts";

/** The settings, with what the game calls itself. */
export function configFor({ site }: Pick<Game, "site">): ApiConfig {
  const config = loadConfig();
  if (!site) return config;
  const { name, tagline, setting, worldLists, hasAboutPage, isFree } = site;
  return {
    ...config,
    ...{ brandName: name, worldName: name, brandTagline: tagline },
    ...{ setting, worldLists, hasAboutPage, isFree },
  };
}

/**
 * Runs the server with one game. A game's own server file is this call and nothing else. A game
 * with settings of its own reads them with the engine's (`loadConfig`) and hands them in; one with
 * tables of its own opens the database itself too, so its queries can reach them.
 */
export async function startServer(game: Game): Promise<void>;
export async function startServer<Config extends ApiConfig>(
  game: Game<Config>,
  config: Config,
  db?: Db,
): Promise<void>;
export async function startServer(
  game: Game,
  config: ApiConfig = configFor(game),
  db: Db = createDb(config.databaseUrl).db,
): Promise<void> {
  const app = buildApp({ config, db, game });
  try {
    await app.listen({ port: config.port, host: config.host });
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
}
