import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    env: {
      MANYTOWNS_TEST_LPC_MANIFEST_PATH: fileURLToPath(
        new URL("./test/fixtures/lpc-collection.json", import.meta.url),
      ),
      MANYTOWNS_TEST_PROP_MANIFEST_PATH: fileURLToPath(
        new URL("./test/fixtures/prop-asset-manifest.json", import.meta.url),
      ),
      MANYTOWNS_TEST_PROP_TAXONOMY_PATH: fileURLToPath(
        new URL("./test/fixtures/prop-presentation-taxonomy.json", import.meta.url),
      ),
    },
    hookTimeout: 60_000,
    // Vitest runs test FILES in parallel by default. Without this, suites that
    // each create and drop their own throwaway database (and roles) run concurrently and collide — the observed symptom
    // was internal Postgres errors (XX000) from `DROP OWNED BY` racing itself.
    // State the intent directly rather than relying on a pool side effect.
    fileParallelism: false,
    pool: "forks",
  },
});
