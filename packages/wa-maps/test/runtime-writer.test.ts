import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { afterEach, describe, expect, it } from "vitest";
import { shippedAttributionEntries, shippedCreditFiles } from "../src/attribution.ts";
import { stampBuildId, writeMapRuntimeArtifacts } from "../src/build-lib.ts";
import { NO_GAME_ROOMS, useGameRooms, type GameRooms } from "../src/game-rooms.ts";
import { NPC_DRIVER_GLOBAL, NPC_DRIVER_SCRIPT_NAME } from "../client/npc-driver-script.ts";
import { NPC_MOVEMENT_DRIVER_GLOBAL } from "../client/npc-movement-driver-script.ts";

/** A game with a script of its own in every room. */
const GAME: GameRooms = {
  ...NO_GAME_ROOMS,
  town: "millbrook",
  scripts: ['function scene() { const SCENE_CHANGED = "scene"; WA.event.on(SCENE_CHANGED); }'],
};
useGameRooms(GAME);

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** The least a room needs to be given what action mode draws on. */
const blankMap = (over: object = {}) => ({
  width: 1,
  height: 1,
  nextlayerid: 2,
  layers: [{ id: 1, type: "objectgroup", name: "floorLayer", objects: [] }],
  tilesets: [] as object[],
  ...over,
});

/** The room events a script listens to; NPC speech belongs to the test room's driver alone. */
const listeners = (script: string) => script.match(/WA\.event\.on\([^)]*\)/gu);

describe("side-effect-bounded map runtime writer", () => {
  it("writes the production runtime subset beneath an injected root only", () => {
    const root = mkdtempSync(join(tmpdir(), "manytowns-runtime-writer-"));
    temporaryRoots.push(root);
    const messages: string[] = [];

    writeMapRuntimeArtifacts({
      root,
      rooms: [{ path: "lobby/module-lobby", tmj: { exact: "tmj" }, wam: { exact: "wam" } }],
      processed: [],
      lobbyDoors: [],
      mainAttributionBytes: Buffer.from("captured main attribution\n", "utf8"),
      creditEntries: [],
      creditSourceBytes: new Map(),
      log: (message) => messages.push(message),
    });

    expect(readFileSync(join(root, "lobby/module-lobby.tmj"), "utf8")).toBe(
      JSON.stringify({ exact: "tmj" }, null, 1),
    );
    expect(readFileSync(join(root, "lobby/module-lobby.wam"), "utf8")).toBe(
      JSON.stringify({ exact: "wam" }, null, 1),
    );
    expect(existsSync(join(root, "lobby/module-lobby.js"))).toBe(true);
    expect(existsSync(join(root, "lobby/tilesets/synthetic.png"))).toBe(true);
    expect(existsSync(join(root, "ATTRIBUTION.md"))).toBe(true);
    expect(messages).toEqual(["built lobby/module-lobby (.tmj + .wam)"]);

    // These belong to the complete writeDist/deployment wrapper, not this seam.
    expect(existsSync(join(root, "BUILD_ID"))).toBe(false);
    expect(existsSync(join(root, "DO_NOT_UPLOAD"))).toBe(false);
    expect(existsSync(join(root, "wokas"))).toBe(false);
  });

  it("composes the chat panel opener onto the lobby script only when a panel URL is given", () => {
    const withoutRoot = mkdtempSync(join(tmpdir(), "manytowns-runtime-writer-"));
    const withRoot = mkdtempSync(join(tmpdir(), "manytowns-runtime-writer-"));
    temporaryRoots.push(withoutRoot, withRoot);
    const base = {
      rooms: [] as never[],
      processed: [] as never[],
      lobbyDoors: [],
      mainAttributionBytes: Buffer.from("x\n", "utf8"),
      creditEntries: [],
      creditSourceBytes: new Map(),
      log: () => {},
    };

    writeMapRuntimeArtifacts({ ...base, root: withoutRoot });
    const plain = readFileSync(join(withoutRoot, "lobby/module-lobby.js"), "utf8");
    expect(plain).not.toContain("openCoWebSite");

    writeMapRuntimeArtifacts({
      ...base,
      root: withRoot,
      chatPanelUrl: "http://app.manytowns.localhost/chat/panel",
    });
    const composed = readFileSync(join(withRoot, "lobby/module-lobby.js"), "utf8");
    // the lobby script survives verbatim, with the opener appended
    expect(composed.startsWith(plain)).toBe(true);
    expect(composed).toContain("http://app.manytowns.localhost/chat/panel");
    expect(composed).toContain("WA.nav.openCoWebSite(CHAT_PANEL_URL, true,");
  });

  it("versions generated room-script references with the active build id", () => {
    const root = mkdtempSync(join(tmpdir(), "manytowns-runtime-writer-versioned-script-"));
    temporaryRoots.push(root);
    const room = {
      path: "demo/mainstreet",
      tmj: blankMap({
        tilesets: [{ image: "tilesets/synthetic.png", firstgid: 1, tilecount: 64 }],
      }),
      wam: { mapUrl: "./mainstreet.tmj" },
    };
    stampBuildId([room], "BID-3");

    writeMapRuntimeArtifacts({
      root,
      rooms: [room],
      processed: [],
      lobbyDoors: [],
      chatPanelUrl: "http://app.manytowns.localhost/chat/panel",
      buildId: "BID-3",
      mainAttributionBytes: Buffer.from("captured\n"),
      creditEntries: [],
      log: () => {},
    });

    const tmj = JSON.parse(readFileSync(join(root, "demo/mainstreet.tmj"), "utf8")) as {
      properties: { name: string; value: string }[];
      tilesets: { image: string }[];
    };
    expect(tmj.properties.find((property) => property.name === "script")?.value).toBe(
      "mainstreet.BID-3.js",
    );
    expect(tmj.tilesets[0]?.image).toBe("tilesets/synthetic.BID-3.png");
    expect(existsSync(join(root, "demo/mainstreet.BID-3.js"))).toBe(true);
    expect(tmj.tilesets[1]?.image).toBe("tilesets/scene-marks.BID-3.png");
    expect(existsSync(join(root, "demo/tilesets/scene-marks.BID-3.png"))).toBe(true);
    expect(existsSync(join(root, "demo/tilesets/synthetic.BID-3.png"))).toBe(true);
  });

  it("writes Millbrook's NPC runtime and panel opener as one stable room script", () => {
    const root = mkdtempSync(join(tmpdir(), "manytowns-runtime-writer-millbrook-script-"));
    temporaryRoots.push(root);
    const room = {
      path: "millbrook",
      tmj: blankMap({
        properties: [{ name: "script", type: "string", value: "millbrook.js" }],
      }),
      wam: { mapUrl: "./millbrook.tmj" },
    };

    writeMapRuntimeArtifacts({
      root,
      rooms: [room],
      processed: [],
      lobbyDoors: [],
      inEveryRoom: GAME,
      chatPanelUrl: "http://app.manytowns.localhost/chat/panel",
      mainAttributionBytes: Buffer.from("captured\n"),
      creditEntries: [],
      log: () => {},
    });

    const script = readFileSync(join(root, "millbrook.js"), "utf8");
    expect(script).toContain('const NPCS_URL = "http://app.manytowns.localhost/chat/npcs.json"');
    expect(script).toContain(NPC_MOVEMENT_DRIVER_GLOBAL);
    expect(script).not.toContain("dystopia:npc:speech:v1");
    expect(listeners(script)).toEqual([
      "WA.event.on(KEY_GIVEN)",
      "WA.event.on(NOISE)",
      "WA.event.on(DOORS_CHANGED)",
      "WA.event.on(TOUCHED)",
      "WA.event.on(NPC_CHANGED)",
      "WA.event.on(CHANGED)",
      "WA.event.on(SCENE_CHANGED)",
    ]);
    expect(script).toContain("WA.nav.openCoWebSite(CHAT_PANEL_URL, true,");
    const tmj = JSON.parse(readFileSync(join(root, "millbrook.tmj"), "utf8")) as {
      properties: { name: string; value: unknown }[];
    };
    expect(tmj.properties.filter((property) => property.name === "script")).toEqual([
      { name: "script", type: "string", value: "millbrook.js" },
    ]);
  });

  it("writes injected immutable credit bytes without reopening live sources", () => {
    const root = mkdtempSync(join(tmpdir(), "manytowns-runtime-writer-snapshot-"));
    temporaryRoots.push(root);
    const creditEntries = shippedAttributionEntries()
      .filter((entry) => entry.creditsFile)
      .slice(0, 2);
    const creditSourceBytes = new Map(
      creditEntries.map((entry) => {
        const sourcePath = `assets/${entry.folder}/${entry.creditsFile!}`;
        return [sourcePath, Buffer.from(`captured:${sourcePath}`, "utf8")] as const;
      }),
    );

    writeMapRuntimeArtifacts({
      root,
      rooms: [],
      processed: [],
      lobbyDoors: [],
      mainAttributionBytes: Buffer.from("captured main attribution\n", "utf8"),
      creditEntries,
      creditSourceBytes,
      log: () => {},
    });

    expect(readFileSync(join(root, "ATTRIBUTION.md"), "utf8")).toBe("captured main attribution\n");
    for (const entry of creditEntries) {
      const sourcePath = `assets/${entry.folder}/${entry.creditsFile!}`;
      expect(readFileSync(join(root, "credits", entry.folder, entry.creditsFile!), "utf8")).toBe(
        `captured:${sourcePath}`,
      );
    }
  });

  it("writes every file in a multi-notice closure exactly once", () => {
    const root = mkdtempSync(join(tmpdir(), "manytowns-runtime-writer-multi-credit-"));
    temporaryRoots.push(root);
    const windows = shippedAttributionEntries().find(
      (entry) => entry.folder === "lpc-windows-doors",
    )!;
    const creditFiles = shippedCreditFiles([windows]);
    const creditSourceBytes = new Map(
      creditFiles.map((file) => [file.sourcePath, Buffer.from(file.targetPath)] as const),
    );

    expect(creditFiles).toHaveLength(2);
    writeMapRuntimeArtifacts({
      root,
      rooms: [],
      processed: [],
      lobbyDoors: [],
      mainAttributionBytes: Buffer.from("captured\n"),
      creditEntries: [windows],
      creditSourceBytes,
      log: () => {},
    });

    for (const file of creditFiles) {
      expect(readFileSync(join(root, ...file.targetPath.split("/")), "utf8")).toBe(file.targetPath);
    }
  });

  it("packages the NPC driver only when the isolated range is emitted", () => {
    const root = mkdtempSync(join(tmpdir(), "manytowns-runtime-writer-npc-"));
    temporaryRoots.push(root);

    writeMapRuntimeArtifacts({
      root,
      rooms: [{ path: "test/spatial-bot", tmj: {}, wam: {} }],
      processed: [],
      lobbyDoors: [],
      mainAttributionBytes: Buffer.from("captured\n"),
      creditEntries: [],
      log: () => {},
    });

    const scriptPath = join(root, "test", NPC_DRIVER_SCRIPT_NAME);
    expect(existsSync(scriptPath)).toBe(true);
    const script = readFileSync(scriptPath, "utf8");
    expect(script).toContain(NPC_DRIVER_GLOBAL);
    expect(script).not.toContain(NPC_MOVEMENT_DRIVER_GLOBAL);
  });

  it("gives a folder the sheets its maps use, and the lobby every one", () => {
    const root = mkdtempSync(join(tmpdir(), "manytowns-runtime-writer-sheets-"));
    temporaryRoots.push(root);
    const sheet = (name: string) => ({
      name,
      image: `tilesets/${name}.png`,
      firstgid: 1,
      tilecount: 1,
    });
    const room = (path: string, sheets: string[]) => ({
      path,
      tmj: blankMap({ tilesets: sheets.map(sheet) }),
      wam: {},
    });
    const rooms = [
      room("town", ["trees"]),
      room("mill/ground", ["walls"]),
      room("mill/loft", ["trees"]),
      room("lobby/module-lobby", ["walls"]),
      room("test/range", []),
    ];
    stampBuildId(rooms, "BID-4");

    writeMapRuntimeArtifacts({
      root,
      rooms,
      processed: ["trees", "walls", "unused"].map((name) => ({
        name,
        png: new PNG({ width: 2, height: 2 }),
      })),
      lobbyDoors: [],
      buildId: "BID-4",
      mainAttributionBytes: Buffer.from("captured\n"),
      creditEntries: [],
      log: () => {},
    });

    const sheetsIn = (folder: string) =>
      readdirSync(join(root, folder, "tilesets"))
        .map((file) => file.replace(".BID-4.png", ""))
        .sort();
    expect(sheetsIn(".")).toEqual(["synthetic", "trees"]);
    expect(sheetsIn("mill")).toEqual(["synthetic", "trees", "walls"]);
    expect(sheetsIn("lobby")).toEqual(["synthetic", "trees", "unused", "walls"]);
    expect(sheetsIn("test")).toEqual(["synthetic"]);
  });

  it("fails closed when an injected credit authority omits a writer consumer", () => {
    const root = mkdtempSync(join(tmpdir(), "manytowns-runtime-writer-incomplete-"));
    temporaryRoots.push(root);

    expect(() =>
      writeMapRuntimeArtifacts({
        root,
        rooms: [],
        processed: [],
        lobbyDoors: [],
        mainAttributionBytes: Buffer.from("captured\n"),
        creditSourceBytes: new Map(),
        log: () => {},
      }),
    ).toThrow(/immutable credit source snapshot is missing assets\//);
  });
});
