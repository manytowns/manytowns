import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    hookTimeout: 60_000,
    // Migration suites create and upgrade complete disposable databases. They
    // can legitimately exceed Vitest's unit-test default under the full
    // workspace gate while remaining far below the hook budget.
    testTimeout: 15_000,
    // Tests share one throwaway database created in beforeAll.
    // Vitest runs test FILES in parallel by default. Without this, suites that
    // each create and drop their own throwaway database (and roles) run concurrently and collide — the observed symptom
    // was internal Postgres errors (XX000) from `DROP OWNED BY` racing itself.
    // State the intent directly rather than relying on a pool side effect.
    fileParallelism: false,
    pool: "forks",
  },
});
