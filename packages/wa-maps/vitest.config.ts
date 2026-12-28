import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

const maxWorkers = Math.max(1, Math.min(4, availableParallelism() - 1));

export default defineConfig({
  test: {
    // The map suite builds complete rooms in many files. Bounding its worker
    // pool prevents those integration-heavy workers from starving each other
    // (and Vitest's own RPC) when the workspace gate runs under host load; its
    // test budget reflects full-room compiler work rather than unit-test work.
    maxWorkers,
    pool: "forks",
    testTimeout: 15_000,
  },
});
