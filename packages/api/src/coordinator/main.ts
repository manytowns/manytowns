import { createDb } from "@manytowns/db";
import { buildCoordinator } from "./app.ts";
import { loadCoordinatorConfig } from "./config.ts";

const config = loadCoordinatorConfig();
const { db, pool } = createDb(config.databaseUrl);
const app = buildCoordinator({ config, db });
app.addHook("onClose", async () => {
  await pool.end();
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void app.close();
  });
}
try {
  await pool.query("select 1");
  await app.listen({ port: config.port, host: config.host });
} catch (error) {
  app.log.error(error, "Coordinator startup failed");
  await app.close();
  process.exitCode = 1;
}
