import type { FastifyInstance } from "fastify";
import { MapFiles } from "./files.ts";
import { Platform } from "./platform.ts";
import { buildMapStore } from "./server.ts";

function setting(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** Run the map store on its settings from the environment. */
export async function startMapStore(
  prepare?: (app: FastifyInstance, files: MapFiles) => void,
): Promise<void> {
  const files = new MapFiles(process.env.MAPS_DIR ?? "/maps");
  await files.open();
  const app = buildMapStore({
    files,
    platform: new Platform({
      url: setting("PLATFORM_API_URL"),
      registryToken: setting("REGISTRY_ACTIVATION_TOKEN"),
      mutationToken: setting("RELEASE_APPROVAL_MUTATION_TOKEN"),
      holderEpoch: setting("RELEASE_APPROVAL_MAP_STORAGE_HOLDER_EPOCH"),
    }),
    playUrl: setting("PLAY_URL"),
    token: setting("MAP_STORAGE_AUTHENTICATION_TOKEN"),
    registryToken: setting("REGISTRY_ACTIVATION_TOKEN"),
  });
  prepare?.(app, files);
  // Finish what is being written before the container stops.
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => void app.close().then(() => process.exit(0)));
  await app.listen({ port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? "0.0.0.0" });
}
