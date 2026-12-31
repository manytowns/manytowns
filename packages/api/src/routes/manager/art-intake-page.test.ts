import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { Db } from "@manytowns/db";
import type { ApiConfig } from "../../config.ts";
import type { PropPreparationContext } from "../../asset-registry/prop-preparation.ts";
import { registerArtIntakeRoutes } from "./art-intake-routes.ts";
import { renderArtIntakePage } from "./art-intake-page.ts";

const html = readFileSync(new URL("./art-sheet-review.html", import.meta.url), "utf8");
const script = /<script>([\s\S]*?)<\/script>/u.exec(html)![1]!;
const config = {
  brandName: "Manytowns",
  playUrl: "http://play.example.com",
  appExternalUrl: "http://app.example.com",
} as ApiConfig;

function reviewFunctions() {
  const nodes = new Map();
  const document = {
    documentElement: { outerHTML: "<!doctype html><html></html>" },
    getElementById: (id: string) => {
      if (!nodes.has(id)) nodes.set(id, {});
      return nodes.get(id);
    },
  };
  const context = {
    document,
    location: { protocol: "https:" },
    window: {},
    addEventListener() {},
    Blob,
    TextEncoder,
    setTimeout,
    crypto: webcrypto,
  };
  return runInNewContext(
    script +
      "\n({geometryErrors, safePath, isReviewEvidence, matchesPreparationSources, zipFiles, initialBox})",
    context,
  ) as {
    geometryErrors(sheet: object, width: number, height: number): string[];
    initialBox(tile: number, width: number, height: number): number[];
    safePath(path: unknown): boolean;
    isReviewEvidence(path: unknown): boolean;
    matchesPreparationSources(actual: object[], expected: object[]): boolean;
    zipFiles(files: { path: string; bytes: Uint8Array }[]): Blob;
  };
}

const sheet = () => ({
  schemaVersion: "art-sheet@1",
  id: "SMALL_SHELF",
  tile: 32,
  picture: "a".repeat(64),
  things: [
    {
      id: "SMALL_SHELF_FRONT",
      name: "Small shelf",
      at: [0, 0, 32, 64],
      stands: "floor",
      group: "Shelf",
      facing: "front",
      solid: ["#"],
    },
  ],
});

describe("art intake pages", () => {
  it("offers existing individual art and pack preparation with their real scopes", () => {
    const page = renderArtIntakePage();
    expect(page).toContain('href="/manager/assets/add/prop"');
    expect(page).toContain('href="/manager/assets/add/pack"');
    expect(page).toContain("Your upload stays yours in Added art");
    expect(page).toContain("Player submissions wait for staff review");
    expect(page).toContain("A reviewed pack is not active art");
  });

  it("reuses the existing upload module with manager-session URLs and no game iframe", async () => {
    const app = Fastify();
    registerArtIntakeRoutes(app, config, {} as Db);
    const page = await app.inject("/assets/add/prop");
    await app.close();
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('data-context="manager"');
    expect(page.body).toContain("/chat/mod/rp-art.js");
    expect(page.body).not.toContain("/iframe_api.js");
    expect(page.body).toContain("players can place their own approved art");
  });

  it("keeps pack files local under a hash-bound script policy", async () => {
    const app = Fastify();
    registerArtIntakeRoutes(app, config, {} as Db);
    const page = await app.inject("/assets/add/pack");
    await app.close();
    const expected = createHash("sha256").update(script).digest("base64");
    expect(page.headers["content-security-policy"]).toContain(`script-src 'sha256-${expected}'`);
    expect(page.headers["content-security-policy"]).toContain("connect-src 'none'");
    expect(page.headers["cache-control"]).toBe("private, no-store");
    expect(page.body).toContain("Export review bundle");
    expect(page.body).toContain("does not start a build");
    expect(page.body).not.toMatch(/\bfetch\s*\(/u);
  });

  it("resolves the chosen collection and pack without trusting query labels", async () => {
    const context: PropPreparationContext = {
      collection: { id: "sample", label: "Sample collection" },
      sourceRevision: "a".repeat(64),
      selectedPackId: "shelves",
      packs: [
        {
          id: "shelves",
          label: "Small <shelves>",
          sourceRevision: "b".repeat(64),
          preparedCount: 2,
          sources: [],
        },
      ],
    };
    const app = Fastify();
    registerArtIntakeRoutes(app, config, {} as Db, {
      resolve: (query) =>
        (query as { collection?: string }).collection === "sample"
          ? { ok: true, context }
          : { ok: false, statusCode: 409, message: "Internal revision detail" },
    });
    const chosen = await app.inject("/assets/add/pack?collection=sample");
    expect(chosen.statusCode).toBe(200);
    expect(chosen.body).toContain("<h1>Review Small &lt;shelves&gt;</h1>");
    expect(chosen.body).toContain("data-preparation=");
    expect(chosen.body).not.toContain("<h1>Review Small <shelves></h1>");
    expect(chosen.headers["content-security-policy"]).toContain("connect-src 'none'");
    context.selectedPackId = undefined;
    const collection = await app.inject("/assets/add/pack?collection=sample");
    expect(collection.body).toContain("Choose a pack to review.");
    expect(collection.body).toContain(`pack=shelves&amp;revision=${"b".repeat(64)}`);
    const stale = await app.inject("/assets/add/pack?collection=stale");
    expect(stale.statusCode).toBe(409);
    expect(stale.body).toContain("Return to Props and start again.");
    expect(stale.body).not.toContain("Internal revision detail");
    await app.close();
  });

  it("checks every original source baseline while allowing source order to differ", () => {
    const { matchesPreparationSources } = reviewFunctions();
    const sources = [
      { key: "sheet:a", definitionSha256: "a".repeat(64), imageSha256: "b".repeat(64) },
      { key: "sheet:b", definitionSha256: "c".repeat(64), imageSha256: "d".repeat(64) },
    ];
    expect(matchesPreparationSources([...sources].reverse(), sources)).toBe(true);
    expect(matchesPreparationSources(sources.slice(1), sources)).toBe(false);
    expect(matchesPreparationSources([...sources, sources[0]!], sources)).toBe(false);
    expect(
      matchesPreparationSources(
        [{ ...sources[0], definitionSha256: "e".repeat(64) }, sources[1]!],
        sources,
      ),
    ).toBe(false);
    expect(
      matchesPreparationSources(
        [{ ...sources[0], imageSha256: "e".repeat(64) }, sources[1]!],
        sources,
      ),
    ).toBe(false);
  });

  it("preserves valid stable definitions and rejects out-of-bounds geometry and collision", () => {
    const { geometryErrors } = reviewFunctions();
    const original = sheet();
    const snapshot = JSON.stringify(original);
    expect(geometryErrors(original, 32, 64)).toEqual([]);
    expect(JSON.stringify(original)).toBe(snapshot);
    expect(
      geometryErrors(
        { ...original, things: [{ ...original.things[0], at: [16, 0, 32, 64] }] },
        32,
        64,
      ).join(" "),
    ).toContain("inside the source");
    expect(
      geometryErrors(
        { ...original, things: [{ ...original.things[0], solid: ["##"] }] },
        32,
        64,
      ).join(" "),
    ).toContain("collision");
    expect(
      geometryErrors(
        { ...original, things: [original.things[0], original.things[0]] },
        32,
        64,
      ).join(" "),
    ).toContain("unique stable ID");
  });

  it("starts a keyboard-created box inside the source even when smaller than one tile", () => {
    const { initialBox, geometryErrors } = reviewFunctions();
    expect(initialBox(32, 64, 64)).toEqual([0, 0, 32, 32]);
    const original = sheet();
    const at = initialBox(32, 16, 12);
    expect(at).toEqual([0, 0, 16, 12]);
    expect(
      geometryErrors({ ...original, things: [{ ...original.things[0], at }] }, 16, 12),
    ).toEqual([]);
  });

  it("refuses unsafe bundle paths", () => {
    const { safePath } = reviewFunctions();
    for (const path of [
      "../sheet.png",
      "/sheet.png",
      "C:\\sheet.png",
      "a/../sheet.png",
      "a\u0000.png",
    ])
      expect(safePath(path)).toBe(false);
    expect(safePath("Shelves/Small shelf.sheet.json")).toBe(true);
  });

  it("retains only named review evidence at its original safe path", () => {
    const { isReviewEvidence } = reviewFunctions();
    for (const path of [
      "about.json",
      "pack/lineage.json",
      "pack/omissions.json",
      "source-baseline.json",
    ])
      expect(isReviewEvidence(path)).toBe(true);
    for (const path of [
      "../omissions.json",
      "/lineage.json",
      "pack/private.json",
      "pack/approvals.json",
    ])
      expect(isReviewEvidence(path)).toBe(false);
  });

  it("writes an ordinary ZIP readable by the existing platform tools", async () => {
    const { zipFiles } = reviewFunctions();
    const value = JSON.stringify(sheet());
    const archive = await zipFiles([
      { path: "Shelves/Small shelf.sheet.json", bytes: new TextEncoder().encode(value) },
    ]).arrayBuffer();
    const result = spawnSync(
      "python3",
      [
        "-c",
        "import sys,io,zipfile,json; z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); print(json.dumps({'names':z.namelist(),'sheet':json.loads(z.read(z.namelist()[0])),'bad':z.testzip()}))",
      ],
      { input: Buffer.from(archive), encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      names: ["Shelves/Small shelf.sheet.json"],
      sheet: sheet(),
      bad: null,
    });
  });
});
