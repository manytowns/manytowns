/** Child process for verify-hosting.ts only; never registered as an HTTP route. */
import dns from "node:dns";
import { pathToFileURL } from "node:url";

// Equivalent to a local test network's DNS aliases. Production address checks
// and all authentication still run unchanged. No non-local name is rewritten.
const lookup = dns.lookup;
dns.lookup = ((name, options, callback) => {
  const local = name.endsWith(".localhost") ? "localhost" : name;
  return Reflect.apply(lookup, dns, [local, options, callback]);
}) as typeof dns.lookup;

const root = process.env.HOSTING_ENGINE_ROOT!;
const source = (file: string) => import(pathToFileURL(`${root}/packages/api/src/${file}`).href);
const { createDb } = await import(pathToFileURL(`${root}/packages/db/src/index.ts`).href);
const { db, pool } = createDb(process.env.DATABASE_URL);
let app;
if (process.env.HOSTING_ROLE === "coordinator") {
  const { buildCoordinator } = await source("coordinator/app.ts");
  const { loadCoordinatorConfig } = await source("coordinator/config.ts");
  app = buildCoordinator({ config: loadCoordinatorConfig(), db });
} else {
  const { game } = await import(pathToFileURL(process.env.HOSTING_GAME_FILE!).href);
  const { configFor } = await source("start.ts");
  const { buildApp } = await source("app.ts");
  app = buildApp({ config: configFor(game), db, game });
}
await app.listen({ host: "127.0.0.1", port: Number(process.env.PORT) });
process.send?.({ ready: true });
process.on("message", async (message) => {
  if (message === "look") {
    await app.lookForWorlds?.();
    process.send?.({ looked: true });
  }
  if (message === "close") {
    await app.close();
    await pool.end();
    process.disconnect?.();
  }
});
