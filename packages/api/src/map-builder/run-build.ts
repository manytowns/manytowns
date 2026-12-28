import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { BuildMapError, type BuildMapJob, type BuiltMap } from "./build-map.ts";
import type { BuildMapAnswer } from "./build-map-worker.ts";

const BUILD_DEADLINE_MS = 180_000;
/** The thread runs TypeScript the way the API itself is run. */
const TYPESCRIPT = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

/**
 * Build a map on its own thread. Drawing a town and its shadows takes a few
 * seconds, and nobody else's request should wait for that.
 */
export function buildMapInWorker(job: BuildMapJob): Promise<BuiltMap> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./build-map-worker.ts", import.meta.url), {
      workerData: job,
      execArgv: ["--import", TYPESCRIPT],
    });
    const deadline = setTimeout(() => {
      reject(new BuildMapError("Building the map took too long. Nothing more will happen to it."));
      void worker.terminate();
    }, BUILD_DEADLINE_MS);
    worker.once("message", (answer: BuildMapAnswer) => {
      clearTimeout(deadline);
      if ("built" in answer) resolve(answer.built);
      else reject(new BuildMapError(answer.refused, { cause: new Error(answer.cause) }));
    });
    worker.once("error", (error) => {
      clearTimeout(deadline);
      reject(error);
    });
    // Settling twice does nothing, so this only speaks when nothing else has.
    worker.once("exit", (code) => {
      clearTimeout(deadline);
      reject(new Error(`the map build stopped with code ${code} and no answer`));
    });
  });
}
