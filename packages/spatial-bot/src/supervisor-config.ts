import { BotConfigurationError } from "./bot-errors.js";

export interface SupervisorProcessConfig {
  apiUrl: string;
  token: string;
  cap: number;
  healthPort: number;
  /** Where the game listens for NPCs. */
  gameAddress: string;
}

export function loadSupervisorProcessConfig(
  env: NodeJS.ProcessEnv = process.env,
): SupervisorProcessConfig {
  const apiUrl = required(env.NPC_SUPERVISOR_API_URL, "NPC_SUPERVISOR_API_URL");
  const token = required(env.NPC_SUPERVISOR_TOKEN, "NPC_SUPERVISOR_TOKEN");
  assertHttpUrl(apiUrl, "NPC_SUPERVISOR_API_URL");
  const gameAddress = env.NPC_SUPERVISOR_GAME_ADDRESS || "game:50051";
  if (!/^[a-z0-9.-]+:\d+$/iu.test(gameAddress)) {
    throw new BotConfigurationError("NPC_SUPERVISOR_GAME_ADDRESS must be host:port.");
  }
  return {
    apiUrl,
    token,
    cap: positiveInteger(env.NPC_SUPERVISOR_CAP, 20, "NPC_SUPERVISOR_CAP"),
    healthPort: port(env.NPC_SUPERVISOR_HEALTH_PORT, 8080),
    gameAddress,
  };
}

function required(value: string | undefined, name: string): string {
  if (!value || value.trim().length === 0) {
    throw new BotConfigurationError(`${name} is required.`);
  }
  return value;
}

function positiveInteger(value: string | undefined, fallback: number, name: string): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new BotConfigurationError(`${name} must be a positive integer.`);
  }
  return parsed;
}

function port(value: string | undefined, fallback: number): number {
  const parsed = positiveInteger(value, fallback, "NPC_SUPERVISOR_HEALTH_PORT");
  if (parsed > 65_535) {
    throw new BotConfigurationError("NPC_SUPERVISOR_HEALTH_PORT must be at most 65535.");
  }
  return parsed;
}

function assertHttpUrl(value: string, name: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch (error) {
    throw new BotConfigurationError(`${name} must be an absolute HTTP URL.`, { cause: error });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new BotConfigurationError(`${name} must use HTTP or HTTPS.`);
  }
  if (parsed.username || parsed.password) {
    throw new BotConfigurationError(`${name} must not contain credentials.`);
  }
}
