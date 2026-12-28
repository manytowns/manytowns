import { parentPort, workerData } from "node:worker_threads";
import { useGameRooms } from "@manytowns/wa-maps/src/game-rooms.ts";
import { buildMap, BuildMapError, type BuildMapJob, type BuiltMap } from "./build-map.ts";

/** What a build sends back. An error's cause is for the log, not for the page. */
export type BuildMapAnswer = { built: BuiltMap } | { refused: string; cause: string };

function because(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause === undefined ? error.message : `${error.message} (${because(error.cause)})`;
}

if (parentPort) {
  let answer: BuildMapAnswer;
  try {
    const job = workerData as BuildMapJob;
    useGameRooms(job.game);
    answer = { built: await buildMap(job) };
  } catch (error) {
    if (!(error instanceof BuildMapError)) throw error;
    answer = { refused: error.message, cause: because(error.cause ?? error) };
  }
  parentPort.postMessage(answer);
}
