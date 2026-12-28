import { createServer, type Server } from "node:http";
import { pathToFileURL } from "node:url";
import type { NpcSessionLogger } from "./npc-session.js";
import { createRoomSessionLauncher } from "./room-session.js";
import { HttpRuntimeRepository } from "./runtime-repository.js";
import { loadSupervisorProcessConfig } from "./supervisor-config.js";
import {
  NpcSupervisor,
  sanitizeError,
  SystemSupervisorClock,
  type SupervisorLogger,
} from "./supervisor.js";

const logger: SupervisorLogger = {
  info: (message, details) => writeLog("info", message, details),
  warn: (message, details) => writeLog("warn", message, details),
  error: (message, details) => writeLog("error", message, details),
};

const sessionLogger: NpcSessionLogger = {
  info: (message) => logger.info(message),
  error: (message) => logger.error(message),
};

export function createSupervisorHealthServer(supervisor: NpcSupervisor): Server {
  return createServer((request, response) => {
    response.setHeader("cache-control", "no-store");
    response.setHeader("content-type", "application/json; charset=utf-8");
    if (request.method !== "GET" || request.url !== "/healthz") {
      response.statusCode = 404;
      response.end(JSON.stringify({ status: "not_found" }));
      return;
    }
    const health = supervisor.health();
    response.statusCode = health.healthy ? 200 : 503;
    response.end(JSON.stringify({ status: health.healthy ? "ok" : "unhealthy", ...health }));
  });
}

async function main(): Promise<void> {
  const config = loadSupervisorProcessConfig();
  const repository = new HttpRuntimeRepository(config.apiUrl, config.token);
  const launcher = createRoomSessionLauncher({
    game: { address: config.gameAddress, token: config.token },
    stage: repository,
    logger: sessionLogger,
  });
  const supervisor = new NpcSupervisor(repository, launcher, new SystemSupervisorClock(), logger, {
    cap: config.cap,
  });
  const server = createSupervisorHealthServer(supervisor);
  await listen(server, config.healthPort);
  logger.info("NPC supervisor health endpoint is listening.", {
    port: config.healthPort,
  });

  const controller = new AbortController();
  const stop = (signal: NodeJS.Signals): void => {
    logger.info("NPC supervisor received a shutdown signal.", { signal });
    controller.abort();
  };
  const onSigint = () => stop("SIGINT");
  const onSigterm = () => stop("SIGTERM");
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);
  try {
    await supervisor.run(controller.signal);
  } finally {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    await supervisor.shutdown();
    await close(server);
  }
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once("error", onError);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });
}

function close(server: Server): Promise<void> {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function writeLog(
  level: "info" | "warn" | "error",
  message: string,
  details?: Record<string, unknown>,
): void {
  const entry = JSON.stringify({
    at: new Date().toISOString(),
    level,
    message,
    ...(details ? { details } : {}),
  });
  if (level === "error") console.error(entry);
  else if (level === "warn") console.warn(entry);
  else console.log(entry);
}

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) {
  main().catch((error: unknown) => {
    logger.error("NPC supervisor stopped unexpectedly.", { error: sanitizeError(error) });
    process.exitCode = 1;
  });
}
