import { defineConfig } from "drizzle-kit";

/** For `db:generate:engine`: the migrations of a database with only the engine's tables. */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/engine/index.ts",
  out: "./migrations/engine",
  strict: true,
  verbose: true,
});
