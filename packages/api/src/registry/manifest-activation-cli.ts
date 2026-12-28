import { pathToFileURL } from "node:url";
import { createDb } from "@manytowns/db";
import { loadReleaseFreezeConfig } from "../config.ts";
import { withReleaseStaffMutation } from "../release-freeze.ts";
import {
  activateRoomManifest,
  ManifestActivationError,
  MAX_ROOM_MANIFEST_BYTES,
  parseRoomManifest,
} from "./manifest-activation.ts";

class ManifestCliInputError extends Error {
  constructor() {
    super("Invalid room manifest input.");
    this.name = "ManifestCliInputError";
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.byteLength;
    if (bytes > MAX_ROOM_MANIFEST_BYTES) throw new ManifestCliInputError();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<void> {
  const parsed = parseRoomManifest(await readStdin());
  if (!parsed.ok) throw new ManifestCliInputError();

  const { db, pool } = createDb(process.env.DATABASE_URL);
  try {
    const result = await withReleaseStaffMutation(loadReleaseFreezeConfig(), () =>
      activateRoomManifest(db, parsed.manifest),
    );
    process.stdout.write(
      `${JSON.stringify({
        schemaVersion: "room-manifest-activation@1",
        manifestCount: result.manifestCount,
        matchedCount: result.matchedCount,
        createdCount: result.created.length,
        orphanedCount: result.orphaned.length,
      })}\n`,
    );
  } finally {
    await pool.end();
  }
}

const entrypoint = process.argv[1];
if (entrypoint && import.meta.url === pathToFileURL(entrypoint).href) {
  main().catch((error: unknown) => {
    const code =
      error instanceof ManifestActivationError
        ? error.code
        : error instanceof ManifestCliInputError
          ? "invalid-manifest"
          : "unexpected-error";
    console.error(`Room manifest activation failed (${code}); no room paths were logged.`);
    process.exitCode = 1;
  });
}
