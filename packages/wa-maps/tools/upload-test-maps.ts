import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readRootEnv } from "../src/env.ts";
import { buildTestRoom } from "../src/rooms/test-room.ts";
import { buildSpatialBotTestRoom } from "../src/rooms/test/spatial-bot.ts";
import { emitNpcDriverScript, NPC_DRIVER_SCRIPT_NAME } from "../client/npc-driver-script.ts";
import { writeSyntheticPng } from "../src/synthetic-pack.ts";
import { assertRoomValid } from "../src/validate.ts";

const TEST_UPLOAD_DIRECTORY = "maps/test";

if (process.env.ALLOW_TEST_MAP_UPLOAD !== "1") {
  throw new Error(
    "Refusing to upload test maps without ALLOW_TEST_MAP_UPLOAD=1. " +
      "This replaces the complete maps/test namespace.",
  );
}

const env = readRootEnv();
const token = process.env.MAP_STORAGE_AUTHENTICATION_TOKEN ?? env.MAP_STORAGE_AUTHENTICATION_TOKEN;
if (!token) {
  throw new Error("MAP_STORAGE_AUTHENTICATION_TOKEN is required to upload test maps.");
}

const protocol = process.env.PROTOCOL ?? env.PROTOCOL ?? "http";
const appDomain = process.env.APP_DOMAIN ?? env.APP_DOMAIN ?? "app.manytowns.localhost";
const mapsDomain = process.env.MAPS_DOMAIN ?? env.MAPS_DOMAIN ?? "maps.manytowns.localhost";
const playDomain = process.env.PLAY_DOMAIN ?? env.PLAY_DOMAIN ?? "play.manytowns.localhost";
const viewerUrl = `${protocol}://${appDomain}/characters`;
const generator = buildTestRoom(viewerUrl);
const spatialBot = buildSpatialBotTestRoom({ backUrl: "../lobby/module-lobby.wam" });
assertRoomValid("test/generator-test", generator.tmj, generator.wam);
assertRoomValid("test/spatial-bot", spatialBot.tmj, spatialBot.wam);

const stage = mkdtempSync(join(tmpdir(), "manytowns-test-maps-"));
const archive = `${stage}.zip`;
try {
  mkdirSync(join(stage, "tilesets"), { recursive: true });
  writeJson(join(stage, "generator-test.tmj"), generator.tmj);
  writeJson(join(stage, "generator-test.wam"), generator.wam);
  writeJson(join(stage, "spatial-bot.tmj"), spatialBot.tmj);
  writeJson(join(stage, "spatial-bot.wam"), spatialBot.wam);
  writeFileSync(join(stage, NPC_DRIVER_SCRIPT_NAME), emitNpcDriverScript());
  writeSyntheticPng(join(stage, "tilesets", "synthetic.png"));
  execFileSync("zip", ["-qr", archive, "."], { cwd: stage });

  const mapStorageUrl = process.env.MAP_STORAGE_URL ?? `${protocol}://${mapsDomain}`;
  const playBase = `${protocol}://${playDomain}`;
  const form = new FormData();
  form.append("file", new Blob([readFileSync(archive)]), "test-maps.zip");
  form.append("directory", TEST_UPLOAD_DIRECTORY);
  const response = await fetch(`${mapStorageUrl}/upload`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  if (!response.ok) {
    throw new Error(`Test-map upload failed: HTTP ${response.status}\n${await response.text()}`);
  }
  console.log(
    `Uploaded isolated test maps to ${playBase}/~/${TEST_UPLOAD_DIRECTORY}/ ` +
      "without touching player-facing map directories.",
  );
} finally {
  rmSync(stage, { recursive: true, force: true });
  rmSync(archive, { force: true });
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}
