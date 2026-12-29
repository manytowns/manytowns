import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MARKUP_SOURCE_FOLDERS, SHIPPED_PACKS } from "@manytowns/wa-maps/packs/shipped.ts";
import {
  renderShippedAttributionEntries,
  shippedCreditFiles,
} from "@manytowns/wa-maps/src/attribution.ts";
import { REPO_ROOT } from "@manytowns/wa-maps/src/env.ts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  collectSharedSheets,
  installEngineSheets,
  installGameSheets,
  installSharedSheets,
  sharedSheets,
} from "../src/map-builder/shared-sheets.ts";
import { releasedArt } from "../src/map-builder/released-art.ts";
import { MapFiles } from "../src/map-store/files.ts";
import type { Platform } from "../src/map-store/platform.ts";
import { buildMapStore } from "../src/map-store/server.ts";

const TOKEN = "t".repeat(40);
const site = {
  internalMapStorageUrl: "http://maps.test",
  mapStorageAuthenticationToken: TOKEN,
  publicMapStorageUrl: "https://maps.example",
  playUrl: "https://play.example",
  appExternalUrl: "https://app.example",
};
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));

let folder: string;
let store: ReturnType<typeof buildMapStore>;

/** The real map storage, asked without a network. */
const ask: typeof fetch = async (input, init) => {
  const request = new Request(input instanceof URL ? input.href : input, init);
  const { pathname } = new URL(request.url);
  const answer = await store.inject({
    method: request.method as "GET" | "POST",
    url: pathname,
    headers: Object.fromEntries(request.headers),
    ...(request.body ? { payload: Buffer.from(await request.arrayBuffer()) } : {}),
  });
  return new Response(new Uint8Array(answer.rawPayload), { status: answer.statusCode });
};

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "shared-sheets-"));
  const files = new MapFiles(join(folder, "maps"));
  await files.open();
  store = buildMapStore({
    files,
    // Whatever asks for it runs.
    platform: { whileOpen: (work: () => unknown) => work() } as unknown as Platform,
    playUrl: site.playUrl,
    token: TOKEN,
    registryToken: "r".repeat(40),
  });
});
afterEach(async () => {
  await store.close();
  await rm(folder, { recursive: true, force: true });
});

async function write(files: ReadonlyMap<string, Buffer>, to: string): Promise<void> {
  for (const [path, content] of files) {
    await mkdir(dirname(join(to, path)), { recursive: true });
    await writeFile(join(to, path), content);
  }
}

describe("the map pictures every site may have", () => {
  const { sheets, sources } = sharedSheets();

  it("leave out what was drawn for one setting", () => {
    expect(sheets).toContain("lpcr-terrain");
    expect(sheets.filter((name) => /wreck|ruined/u.test(name))).toEqual([]);
    expect(SHIPPED_PACKS.length).toBeGreaterThan(sheets.length);
    expect(sources.every(({ shippable, committable }) => shippable && committable)).toBe(true);
  });

  it("are here with a line and a credits file for every set they were made from", async () => {
    const here = new URL("../../../assets/map-sheets/", import.meta.url);
    expect(await readFile(new URL("ATTRIBUTION.md", here), "utf8")).toBe(
      renderShippedAttributionEntries(sources),
    );
    const folders = sources.map(({ folder }) => folder);
    expect(folders).toEqual(expect.arrayContaining(MARKUP_SOURCE_FOLDERS));
    for (const { targetPath } of shippedCreditFiles(sources)) {
      expect((await readFile(new URL(encodeURI(targetPath), here), "utf8")).length).toBeGreaterThan(
        0,
      );
    }
  });

  it("are what a new site's maps are drawn from, with their credits beside them", async () => {
    const files = await collectSharedSheets({
      sheet: async (name) => Buffer.from(`picture of ${name}`),
      file: async (path) => Buffer.from(`credits at ${path}`),
    });
    expect(files.get("ATTRIBUTION.md")!.toString()).toContain("lpc-terrains");
    await expect(releasedArt(site, ask)).rejects.toThrow("404");

    await write(files, join(folder, "sheets"));
    await installSharedSheets(site, join(folder, "sheets"), ask);
    const art = await releasedArt(site, ask);
    for (const name of sheets) {
      expect(await (await ask(art(name))).text()).toBe(`picture of ${name}`);
    }
  });

  it("are joined by the sheets of a game's props, and those of maps built before stay", async () => {
    const shared = { version: "0123456789abcdef", sheets: ["lpcr-terrain"] };
    await write(
      new Map([["pictures/map-sheets/sheets.json", bytes(shared)]]),
      join(folder, "maps"),
    );
    const game = "test-mill-sheets";
    const own = join(REPO_ROOT, "games", game, "map-sheets");
    const make = async (version: string) => {
      await rm(own, { recursive: true, force: true });
      const list = bytes({ version, sheets: ["props-mill"] });
      const picture = Buffer.from(`the mill in ${version}`);
      const files = [
        ["sheets.json", list] as const,
        [`tilesets/props-mill.${version}.png`, picture] as const,
      ];
      await write(new Map(files), own);
      return installGameSheets(site, { game }, ask);
    };
    try {
      expect(await make("1".repeat(16))).toBe(true);
      const before = (await releasedArt(site, ask))("props-mill");
      expect(await make("1".repeat(16))).toBe(false);
      expect(await make("2".repeat(16))).toBe(true);
      const art = await releasedArt(site, ask);
      expect(await (await ask(art("props-mill"))).text()).toBe(`the mill in ${"2".repeat(16)}`);
      expect(await (await ask(before)).text()).toBe(`the mill in ${"1".repeat(16)}`);
      expect(art("lpcr-terrain").pathname).toBe(
        `/pictures/map-sheets/tilesets/lpcr-terrain.${shared.version}.png`,
      );
    } finally {
      await rm(join(REPO_ROOT, "games", game), { recursive: true, force: true });
    }
  });

  it("are joined by a setting's sheets too, and a sheet the game has as well is the game's", async () => {
    await write(
      new Map([
        [
          "pictures/map-sheets/sheets.json",
          bytes({ version: "0123456789abcdef", sheets: ["lpcr-terrain"] }),
        ],
      ]),
      join(folder, "maps"),
    );
    const [setting, game] = ["test-setting-sheets", "test-farm-sheets"] as const;
    const make = async (whose: string, version: string, sheets: string[]) => {
      const own = join(REPO_ROOT, "games", whose, "map-sheets");
      await rm(own, { recursive: true, force: true });
      const pictures = sheets.map(
        (name) => [`tilesets/${name}.${version}.png`, Buffer.from(`${name} of ${whose}`)] as const,
      );
      await write(new Map([["sheets.json", bytes({ version, sheets })], ...pictures]), own);
    };
    const under = { game: setting, sheets: [], catalog: [] };
    const drawn = async (name: string) => (await ask((await releasedArt(site, ask))(name))).text();
    try {
      await make(setting, "1".repeat(16), ["props-mill"]);
      await make(game, "2".repeat(16), ["props-barn"]);
      expect(await installGameSheets(site, { game, setting: under }, ask)).toBe(true);
      expect(await installGameSheets(site, { game, setting: under }, ask)).toBe(false);
      expect(await drawn("props-mill")).toBe(`props-mill of ${setting}`);
      expect(await drawn("props-barn")).toBe(`props-barn of ${game}`);
      // A new version of the setting's alone.
      await make(setting, "3".repeat(16), ["props-mill", "props-well"]);
      expect(await installGameSheets(site, { game, setting: under }, ask)).toBe(true);
      expect(await drawn("props-well")).toBe(`props-well of ${setting}`);
      // The game leaves its setting and keeps one of its sheets.
      await make(game, "4".repeat(16), ["props-mill"]);
      await installGameSheets(site, { game }, ask);
      expect(await drawn("props-mill")).toBe(`props-mill of ${game}`);
    } finally {
      for (const whose of [setting, game]) {
        await rm(join(REPO_ROOT, "games", whose), { recursive: true, force: true });
      }
    }
  });

  it("are joined by those of the engine's packs that a game turns on", async () => {
    await write(
      new Map([
        [
          "pictures/map-sheets/sheets.json",
          bytes({ version: "0123456789abcdef", sheets: ["lpcr-terrain"] }),
        ],
      ]),
      join(folder, "maps"),
    );
    const bare = {
      game: "test-no-props-of-its-own",
      sheets: [],
      themes: [{ game: "themes/offices", sheets: [], catalog: [] }],
    };
    expect(await installGameSheets(site, bare, ask)).toBe(true);
    expect(await installGameSheets(site, bare, ask)).toBe(false);
    const art = await releasedArt(site, ask);
    const { pathname } = art("props-authored-offices-wood");
    expect(pathname).toMatch(/^\/pictures\/theme-offices-sheets-[a-f0-9]{16}\/tilesets\//u);
    expect((await ask(art("props-authored-offices-wood"))).status).toBe(200);
  });

  it("are joined by those made of the pictures a host dropped in, and need nothing of the game's", async () => {
    await write(
      new Map([
        [
          "pictures/map-sheets/sheets.json",
          bytes({ version: "0123456789abcdef", sheets: ["lpcr-terrain"] }),
        ],
      ]),
      join(folder, "maps"),
    );
    // One of the engine's packs stands in for it.
    const dropped = { game: "themes/offices", sheets: [], catalog: [] };
    const bare = { game: "test-no-props-of-its-own", sheets: [] };
    expect(await installGameSheets(site, bare, ask)).toBe(false);
    expect(await installGameSheets(site, { ...bare, dropped }, ask)).toBe(true);
    const { pathname } = (await releasedArt(site, ask))("props-authored-offices-wood");
    expect(pathname).toMatch(/^\/pictures\/dropped-sheets-[a-f0-9]{16}\/tilesets\//u);
  });

  it("come to a site that has them again when an update brings others, and those before stay", async () => {
    const from = join(folder, "sheets");
    const bring = async (version: string, sheets: string[]) => {
      await rm(from, { recursive: true, force: true });
      const pictures = sheets.map(
        (name) => [`tilesets/${name}.${version}.png`, Buffer.from(`${name} ${version}`)] as const,
      );
      await write(new Map([["sheets.json", bytes({ version, sheets })], ...pictures]), from);
      return installEngineSheets(site, from, ask);
    };
    const drawn = async (name: string) => (await ask((await releasedArt(site, ask))(name))).text();
    const [one, two, three] = ["1", "2", "3"].map((digit) => digit.repeat(16)) as [
      string,
      string,
      string,
    ];
    expect(await bring(one, ["trees"])).toBe(true);
    expect(await bring(one, ["trees"])).toBe(false);
    const before = (await releasedArt(site, ask))("trees");
    expect(before.pathname).toBe(`/pictures/map-sheets/tilesets/trees.${one}.png`);

    expect(await bring(two, ["trees", "streets"])).toBe(true);
    expect(await bring(two, ["trees", "streets"])).toBe(false);
    expect(await drawn("streets")).toBe(`streets ${two}`);
    expect(await (await ask(before)).text()).toBe(`trees ${one}`);

    expect(await bring(three, ["trees", "streets"])).toBe(true);
    expect(await drawn("trees")).toBe(`trees ${three}`);
    // Back to the version it started with.
    expect(await bring(one, ["trees"])).toBe(true);
    expect(await drawn("trees")).toBe(`trees ${one}`);
  });

  it("get new names when a picture changes, since browsers keep the old ones", async () => {
    const version = async (sheet: string) => {
      const files = await collectSharedSheets({
        sheet: async () => Buffer.from(sheet),
        file: async () => Buffer.from("credits"),
      });
      return (JSON.parse(files.get("sheets.json")!.toString()) as { version: string }).version;
    };
    expect(await version("one")).toBe(await version("one"));
    expect(await version("one")).not.toBe(await version("two"));
  });

  it("give way to a world release", async () => {
    await write(
      new Map([
        ["maps/lobby/module-lobby.wam", bytes({ mapUrl: "./module-lobby.tmj", areas: [] })],
        [
          "maps/lobby/module-lobby.tmj",
          bytes({ properties: [{ name: "buildId", value: "release-1" }] }),
        ],
        ["pictures/map-sheets/sheets.json", bytes({ version: "0123456789abcdef" })],
      ]),
      join(folder, "maps"),
    );
    const art = await releasedArt(site, ask);
    expect(art("lpcr-terrain").pathname).toBe("/maps/lobby/tilesets/lpcr-terrain.release-1.png");
  });
});
