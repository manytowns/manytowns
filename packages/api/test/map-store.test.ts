import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import Fastify, { type FastifyInstance } from "fastify";
import { renderPlotClassificationManifest } from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { zipFiles } from "../src/map-builder/zip.ts";
import { MapFiles, storePath } from "../src/map-store/files.ts";
import { PatchRefused, applyPatch } from "../src/map-store/json-patch.ts";
import { Platform } from "../src/map-store/platform.ts";
import { buildMapStore } from "../src/map-store/server.ts";
import { BadZip, unzipFiles } from "@manytowns/wa-maps/src/unzip.ts";
import { registerReleaseAuthorityRoutes } from "../src/routes/release-authority.ts";

const TOKEN = "t".repeat(40);
const REGISTRY = "r".repeat(40);
const MUTATION = "m".repeat(40);
const auth = { authorization: `Bearer ${TOKEN}` };

const room = (more: object = {}) => ({
  version: "2.1.0",
  mapUrl: "./a.tmj",
  entities: {},
  areas: [],
  entityCollections: [],
  metadata: { name: "A" },
  ...more,
});
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const sha = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const shop = { vendor: { manytowns: { plotType: "shop" } } };

let root: string;
let freeze: string;
let store: FastifyInstance;
let authority: FastifyInstance;
/** What our own server was asked, in order, and the next answers that are not the usual one. */
let asked: string[];
let answers: Record<string, number[]>;
let reconciled: unknown[];

beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), "map-store-"));
  root = join(dir, "maps");
  freeze = join(dir, "deploy-freeze");
  asked = [];
  answers = {};
  reconciled = [];
  authority = Fastify();
  registerReleaseAuthorityRoutes(authority, {
    statusToken: "s".repeat(40),
    mutationToken: MUTATION,
    freezeFlagPath: freeze,
  });
  const platformFetch: typeof fetch = async (url, init) => {
    const { pathname } = new URL(String(url));
    asked.push(pathname.replace("/internal/", ""));
    const wrong = answers[pathname]?.shift();
    if (wrong) return new Response("no", { status: wrong });
    const headers = init!.headers as Record<string, string>;
    if (pathname.startsWith("/internal/mutations/")) {
      const answer = await authority.inject({
        method: "POST",
        url: pathname,
        headers,
        payload: String(init!.body),
      });
      return new Response(answer.body, { status: answer.statusCode });
    }
    expect(headers.Authorization).toBe(`Bearer ${REGISTRY}`);
    const body = JSON.parse(String(init!.body));
    if (pathname.endsWith("activate")) return Response.json({ rooms: body.rooms.length });
    reconciled.push(body);
    return Response.json({ observed: 1, inserted: 0, released: 0, violationCount: 0, more: 1 });
  };
  const files = new MapFiles(root);
  await files.open();
  store = buildMapStore({
    files,
    platform: new Platform(
      {
        url: "http://api.test",
        registryToken: REGISTRY,
        mutationToken: MUTATION,
        holderEpoch: "0b6f6d0e-6f0a-4b61-9f3f-0d6a5f2c1a11",
      },
      platformFetch,
    ),
    playUrl: "https://play.test",
    token: TOKEN,
    registryToken: REGISTRY,
    retryDelays: [1, 1],
  });
});

afterEach(async () => {
  await store.close();
  await authority.close();
  await rm(join(root, ".."), { recursive: true, force: true });
});

const put = async (path: string, value: Uint8Array | string) => {
  await mkdir(join(root, path, ".."), { recursive: true });
  await writeFile(join(root, path), value);
};
const read = (path: string) => readFile(join(root, path), "utf8");

async function send(method: "POST" | "PUT", url: string, form: FormData, headers = auth) {
  const request = new Request("http://maps.test", { method: "POST", body: form });
  return store.inject({
    method,
    url,
    headers: { ...headers, "content-type": request.headers.get("content-type")! },
    payload: Buffer.from(await request.arrayBuffer()),
  });
}

function upload(directory: string, files: Record<string, Uint8Array>, predecessor?: unknown) {
  const form = new FormData();
  form.set("directory", directory);
  form.set("file", new Blob([new Uint8Array(zipFiles(new Map(Object.entries(files))))]), "a.zip");
  if (predecessor !== undefined) form.set("predecessorWamDigests", JSON.stringify(predecessor));
  return send("POST", "/upload", form);
}

const patch = (url: string, steps: unknown, headers: object = auth) =>
  store.inject({
    method: "PATCH",
    url,
    headers: { ...headers, "content-type": "application/json-patch+json" },
    payload: JSON.stringify(steps),
  });

const world = (
  rooms: Record<string, object>,
  plots: Record<string, "shop"> = {},
): Record<string, Buffer> => ({
  ...Object.fromEntries(
    Object.entries(rooms).flatMap(([name, wam]) => [
      [`${name}.tmj`, bytes({ name })],
      [`${name}.wam`, bytes(wam)],
    ]),
  ),
  "metadata/plot-classification.json": renderPlotClassificationManifest({
    schemaVersion: "plot-classification-manifest@1",
    rooms: Object.entries(plots).map(([name, plotType]) => ({
      path: `maps/${name}.wam`,
      plotType,
    })),
  }),
});
const predecessor = (rooms: Record<string, object> = {}) => ({
  schemaVersion: "world-predecessor-wam-digests@1",
  wams: Object.entries(rooms).map(([name, wam]) => ({
    path: `maps/${name}.wam`,
    sha256: sha(bytes(wam)),
  })),
});

describe("reading maps", () => {
  it("hands a file to anybody, for the game's pages, and asks each time whether it changed", async () => {
    await put("maps/a.wam", bytes(room()));
    const first = await store.inject("/maps/a.wam?v=2");
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual(room());
    expect(first.headers).toMatchObject({
      "access-control-allow-origin": "https://play.test",
      "cache-control": "no-cache",
      "content-type": "application/json; charset=utf-8",
    });
    const headers = { "if-none-match": `W/${first.headers.etag}` };
    expect((await store.inject({ url: "/maps/a.wam", headers })).statusCode).toBe(304);
    await patch("/maps/a.wam", [{ op: "replace", path: "/metadata/name", value: "B" }]);
    const again = await store.inject({ url: "/maps/a.wam", headers });
    expect(again.json().metadata.name).toBe("B");
  });

  it.each([
    "/../freeze",
    "/maps/%2e%2e/%2e%2e/deploy-freeze",
    "/maps/..%2f..%2fdeploy-freeze",
    "/.staging/x",
    "/__cache.json",
    "/maps/__cache.json",
    "/maps/none.png",
    "/maps/sub",
  ])("has nothing at %s", async (url) => {
    await put("__cache.json", "{}");
    await put("maps/__cache.json", "{}");
    await put("maps/sub/a.png", "x");
    await writeFile(freeze, "x");
    expect((await store.inject(url)).statusCode).toBe(404);
  });

  it("lists every room for our own server only", async () => {
    await put("maps/a.wam", bytes(room()));
    await put("maps/broken.wam", "{");
    await put("built/b/b.wam", bytes(room({ metadata: undefined })));
    expect((await store.inject("/maps")).statusCode).toBe(401);
    expect((await store.inject({ url: "/maps", headers: auth })).json().maps).toEqual({
      "built/b/b.wam": { mapUrl: "./a.tmj", metadata: {} },
      "maps/a.wam": { mapUrl: "./a.tmj", metadata: { name: "A" } },
      "maps/broken.wam": {},
    });
  });

  it("names the released rooms' digests, and leaves built maps out", async () => {
    await put("maps/b.wam", bytes(room()));
    await put("maps/B.wam", "2");
    await put("built/b/b.wam", bytes(room()));
    const url = "/internal/published-wam-digests";
    expect((await store.inject({ url, headers: auth })).statusCode).toBe(403);
    const headers = { authorization: `Bearer ${REGISTRY}` };
    expect((await store.inject({ url, headers })).json()).toEqual({
      schemaVersion: "published-plot-claim-reconciliation@1",
      wams: [
        { path: "maps/B.wam", sha256: sha(Buffer.from("2")) },
        { path: "maps/b.wam", sha256: sha(bytes(room())) },
      ],
    });
  });

  it("is unwell without any maps", async () => {
    expect((await store.inject("/healthz")).statusCode).toBe(503);
    await put("maps/a.wam", bytes(room()));
    expect((await store.inject("/healthz")).statusCode).toBe(200);
  });
});

describe("changing one room", () => {
  const prop = [{ op: "add", path: "/entities/one", value: { x: 1 } }];

  it("needs the token", async () => {
    await put("maps/a.wam", bytes(room()));
    const wrong = { authorization: `Bearer ${REGISTRY}` };
    expect((await patch("/maps/a.wam", prop, wrong)).statusCode).toBe(401);
    expect(JSON.parse(await read("maps/a.wam"))).toEqual(room());
    expect(asked).toEqual([]);
  });

  it("changes all of it or nothing", async () => {
    await put("maps/a.wam", bytes(room()));
    expect((await patch("/maps/a.wam", prop)).statusCode).toBe(200);
    const late = [...prop, { op: "test", path: "/entities", value: {} }];
    expect((await patch("/maps/a.wam", late)).statusCode).toBe(409);
    expect(JSON.parse(await read("maps/a.wam")).entities).toEqual({ one: { x: 1 } });
    expect(await readdir(join(root, ".staging"))).toEqual([]);
  });

  it("makes changes one at a time, so none is lost", async () => {
    await put("maps/a.wam", bytes(room()));
    const names = Array.from({ length: 20 }, (_, index) => `prop-${index}`);
    await Promise.all(
      names.map((name) =>
        patch("/maps/a.wam", [{ op: "add", path: `/entities/${name}`, value: {} }]),
      ),
    );
    expect(Object.keys(JSON.parse(await read("maps/a.wam")).entities)).toHaveLength(20);
  });

  it("refuses while an update is being put in", async () => {
    await put("maps/a.wam", bytes(room()));
    await writeFile(freeze, "");
    const answer = await patch("/maps/a.wam", prop);
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toEqual({ error: "freeze_active" });
    expect(JSON.parse(await read("maps/a.wam"))).toEqual(room());
  });

  it("changes nothing when our own server can't be asked", async () => {
    await put("maps/a.wam", bytes(room()));
    answers["/internal/mutations/begin"] = [500];
    expect((await patch("/maps/a.wam", prop)).statusCode).toBe(503);
    expect(JSON.parse(await read("maps/a.wam"))).toEqual(room());
  });

  it.each([
    [[{ op: "remove", path: "/mapUrl" }], 400],
    [[{ op: "replace", path: "/areas", value: {} }], 400],
    [[{ op: "add", path: "/entities/one", value: 1 }], 400],
    [[{ op: "add", path: "/vendor", value: shop.vendor }], 409],
    [[{ op: "move", path: "/areas", from: "/entities" }], 400],
    [[], 400],
  ])("refuses %j", async (steps, status) => {
    await put("maps/a.wam", bytes(room()));
    expect((await patch("/maps/a.wam", steps)).statusCode).toBe(status);
    expect(JSON.parse(await read("maps/a.wam"))).toEqual(room());
  });

  it("keeps a shop a shop", async () => {
    await upload("maps", world({ a: room(shop) }, { a: "shop" }), predecessor());
    expect((await patch("/maps/a.wam", prop)).statusCode).toBe(200);
    const gone = await patch("/maps/a.wam", [{ op: "remove", path: "/vendor" }]);
    expect(gone.json()).toEqual({ error: "plot_marker_changed" });
  });

  it("puts a new room in, never over another", async () => {
    const form = new FormData();
    form.set("file", new Blob([JSON.stringify(room())]), "room.wam");
    expect((await send("PUT", "/maps/new.wam", form)).statusCode).toBe(200);
    expect((await send("PUT", "/maps/new.wam", form)).statusCode).toBe(409);
    expect((await send("PUT", "/maps/new.js", form)).statusCode).toBe(400);
    expect((await patch("/maps/none.wam", prop)).statusCode).toBe(404);
  });
});

describe("uploading a built map", () => {
  it("replaces its folder and no other, and keeps rooms the upload has only the drawing of", async () => {
    await put("built/one/one.wam", bytes(room({ mapUrl: "./kept.tmj" })));
    await put("built/one/old.wam", bytes(room()));
    await put("built/one/old.png", "x");
    await put("built/two/two.wam", bytes(room()));
    const answer = await upload("built/one", { "one.tmj": bytes({}), "art/new.png": bytes(1) });
    expect(answer.body).toBe("File successfully uploaded.");
    expect(await new MapFiles(root).list("built")).toEqual([
      "built/one/art/new.png",
      "built/one/one.tmj",
      "built/one/one.wam",
      "built/two/two.wam",
    ]);
    expect(JSON.parse(await read("built/one/one.wam")).mapUrl).toBe("./kept.tmj");
    expect(asked).toEqual(["mutations/begin", "mutations/end"]);
  });

  it.each(["", ".", "built", "built/../maps", "maps/", "maps/demo", "/maps", "built/a/b", "other"])(
    "has no folder %j to upload to",
    async (directory) => {
      await put("maps/a.wam", bytes(room()));
      expect((await upload(directory, { "a.tmj": bytes({}) })).statusCode).toBe(400);
      expect(await read("maps/a.wam")).toBeTruthy();
    },
  );

  it.each([
    "../a.png",
    "/a.png",
    "a/../../b.png",
    ".hidden",
    "a\\b.png",
    "a%2fb.png",
    "__cache.json",
  ])("refuses a file called %j", async (name) => {
    await put("built/one/one.wam", bytes(room()));
    expect((await upload("built/one", { [name]: bytes(1) })).statusCode).toBe(400);
    expect(await read("built/one/one.wam")).toBeTruthy();
  });

  it("keeps a picture, and takes one built map away when asked", async () => {
    await upload("pictures/ab12", { "map.png": bytes(1) });
    expect((await store.inject("/pictures/ab12/map.png")).statusCode).toBe(200);
    await put("built/town-1/town-1.wam", bytes(room()));
    await put("built/town-2/town-2.wam", bytes(room()));
    const remove = (url: string, headers: object = auth) =>
      store.inject({ method: "DELETE", url, headers: { ...headers } });
    expect((await remove("/built/town-1", {})).statusCode).toBe(401);
    for (const url of ["/built", "/built/..", "/built/%2e%2e", "/built/%2e%2e%2fmaps", "/maps"])
      expect((await remove(url)).statusCode).toBeGreaterThanOrEqual(400);
    expect((await remove("/built/town-1")).statusCode).toBe(204);
    expect((await remove("/built/town-1")).statusCode).toBe(204);
    expect(await new MapFiles(root).list("built")).toEqual(["built/town-2/town-2.wam"]);
  });

  it("tells only our own programs an owner's email address", async () => {
    const owned = (ownerId: string | null) => ({
      id: String(ownerId),
      properties: [{ type: "personalAreaPropertyData", ownerId }],
    });
    const file = bytes(room({ areas: [owned("ada@example.com"), owned("sub-1"), owned(null)] }));
    await put("maps/a.wam", file);
    const get = (headers: Record<string, string> = {}, method: "GET" | "HEAD" = "GET") =>
      store.inject({ method, url: "/maps/a.wam", headers });
    for (const token of [TOKEN, REGISTRY])
      expect((await get({ authorization: `Bearer ${token}` })).rawPayload).toEqual(file);
    const ours = (await get(auth)).headers.etag as string;
    for (const headers of [{}, { authorization: "Bearer wrong" }, { "if-none-match": ours }]) {
      const answer = await get(headers as Record<string, string>);
      expect(answer.statusCode).toBe(200);
      expect(Number(answer.headers["content-length"])).toBe(answer.rawPayload.length);
      const owners = answer.json().areas.map((area: any) => area.properties[0].ownerId);
      expect(owners).toEqual(["hidden", "sub-1", null]);
      expect(await get({ "if-none-match": answer.headers.etag as string })).toMatchObject({
        statusCode: 304,
      });
    }
    expect((await get({}, "HEAD")).headers["content-length"]).toBe(
      (await get()).headers["content-length"],
    );
    expect(await read("maps/a.wam")).toBe(file.toString());
  });

  it("refuses a room that isn't one", async () => {
    const answer = await upload("built/one", { "one.wam": bytes({ mapUrl: "x" }) });
    expect(answer.json()).toEqual({ error: "invalid_wam" });
    expect(existsSync(join(root, "built"))).toBe(false);
  });
});

describe("publishing the world", () => {
  const before = { a: room() };
  const after = world({ a: room(shop), b: room() }, { a: "shop" });
  beforeEach(async () => {
    await put("maps/a.wam", bytes(before.a));
    await put("maps/gone.png", "x");
  });

  it("takes the artists' credits under the folder names they came with", async () => {
    const credits = "credits/lpc-revised-upstream/Objects/Small Items/Ores & Ingots/Credits.txt";
    const answer = await upload(
      "maps",
      { ...after, [credits]: Buffer.from("By") },
      predecessor(before),
    );
    expect(answer.statusCode).toBe(200);
    const url = `/maps/${credits.split("/").map(encodeURIComponent).join("/")}`;
    expect((await store.inject({ url })).body).toBe("By");
  });

  it("lets people into its rooms first, then swaps the folder and settles homes and shops", async () => {
    const answer = await upload("maps", after, predecessor(before));
    expect(answer.json()).toEqual({
      schemaVersion: "world-publication-result@1",
      plotClaims: { observed: 1, inserted: 0, released: 0, violationCount: 0 },
    });
    expect(asked).toEqual([
      "mutations/begin",
      "registry/activate",
      "plot-claims/reconcile",
      "mutations/end",
    ]);
    expect(existsSync(join(root, "maps/gone.png"))).toBe(false);
    const headers = { authorization: `Bearer ${REGISTRY}` };
    const url = "/internal/published-wam-digests";
    expect(reconciled).toEqual([(await store.inject({ url, headers })).json()]);
  });

  it("refuses when somebody changed a room since the release was made", async () => {
    await patch("/maps/a.wam", [{ op: "add", path: "/entities/one", value: {} }]);
    const answer = await upload("maps", after, predecessor(before));
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toEqual({ error: "world_predecessor_wam_digests_not_live" });
    expect(asked).not.toContain("registry/activate");
  });

  it.each([
    [409, 409],
    [503, 503],
  ])("writes nothing when the room list answers %i", async (said, status) => {
    answers["/internal/registry/activate"] = [said];
    expect((await upload("maps", after, predecessor(before))).statusCode).toBe(status);
    expect(existsSync(join(root, "maps/gone.png"))).toBe(true);
  });

  it("asks again to settle homes and shops, and can finish that later", async () => {
    answers["/internal/plot-claims/reconcile"] = [503];
    expect((await upload("maps", after, predecessor(before))).statusCode).toBe(200);
    answers["/internal/plot-claims/reconcile"] = [503, 503, 503];
    const current = { a: room(shop), b: room() };
    const late = await upload("maps", after, predecessor(current));
    expect(late.json()).toEqual({ error: "plot_claims_not_settled" });

    const finish = (more: object = {}) =>
      store.inject({
        method: "POST",
        url: "/internal/reconcile-published-plot-claims",
        headers: auth,
        payload: {
          schemaVersion: "world-publication-reconciliation@1",
          publishedWams: {
            schemaVersion: "published-plot-claim-reconciliation@1",
            wams: predecessor(current).wams,
          },
          predecessorWams: predecessor(before),
          plotClassificationSha256: sha(after["metadata/plot-classification.json"]!),
          ...more,
        },
      });
    expect((await finish()).json().plotClaims.observed).toBe(1);
    expect((await finish({ plotClassificationSha256: "0".repeat(64) })).json().error).toBe(
      "published_plot_classification_candidate_not_live",
    );
    expect((await finish({ extra: 1 })).statusCode).toBe(400);
    await put("maps/a.wam", bytes(room()));
    expect((await finish()).json().error).toBe("published_plot_claim_candidate_not_live");
  });

  it("refuses a release with something missing", async () => {
    const { "b.wam": _wam, ...noRoom } = after;
    const { "metadata/plot-classification.json": _plots, ...noPlots } = after;
    const wrongPlots = world({ a: room() }, { a: "shop" });
    for (const files of [noRoom, noPlots, wrongPlots])
      expect((await upload("maps", files, predecessor(before))).statusCode).toBe(400);
    for (const digests of [undefined, {}, { ...predecessor(before), more: 1 }])
      expect((await upload("maps", after, digests)).json().error).toBe(
        "invalid_predecessor_wam_digests",
      );
    expect(asked).toEqual([]);
  });

  it("says so when a release is too big", async () => {
    const response = await store.inject({
      method: "POST",
      url: "/upload",
      headers: {
        ...auth,
        "content-type": "multipart/form-data; boundary=x",
        "content-length": "536870913",
      },
      payload: "x",
    });
    expect(response.statusCode).toBe(413);
    expect(response.json().message).toContain("over 512 MB");
  });

  it("refuses the retired ceremony", async () => {
    const answer = await store.inject({
      method: "POST",
      url: "/upload",
      headers: { ...auth, "x-manytowns-release-approval-id": "x" },
    });
    expect(answer.json()).toEqual({ error: "canonical_publication_retired" });
  });

  it("lets nobody past the fence before what is being written is written", async () => {
    const order: string[] = [];
    const publishing = upload("maps", after, predecessor(before)).then(() => order.push("maps"));
    while (!asked.includes("mutations/begin")) await new Promise((next) => setImmediate(next));
    const fence = { method: "POST", url: "/internal/plot-claims/settlement-fence" } as const;
    const passed = await store.inject({ ...fence, headers: auth });
    order.push("fence");
    await publishing;
    expect(passed.statusCode).toBe(204);
    expect(existsSync(join(root, "maps/b.wam"))).toBe(true);
    expect(order).toEqual(["maps", "fence"]);
    const full = await store.inject({ ...fence, headers: auth, payload: {} });
    expect(full.statusCode).toBe(400);
  });
});

describe("the files on disk", () => {
  it("puts the new folder in when it was stopped between taking the old out and that", async () => {
    await put(".staging/job/target", "maps");
    await put(".staging/job/old/a.wam", "old");
    await put(".staging/job/new/a.wam", "new");
    await put(".staging/half/new/b.wam", "half");
    await new MapFiles(root).open();
    expect(await read("maps/a.wam")).toBe("new");
    expect(await readdir(join(root, ".staging"))).toEqual([]);
  });

  it("leaves a folder that is in place alone", async () => {
    await put("maps/a.wam", "live");
    await put(".staging/job/target", "maps");
    await put(".staging/job/new/a.wam", "unfinished");
    await new MapFiles(root).open();
    expect(await read("maps/a.wam")).toBe("live");
  });

  // Both staging passes flush thousands of files to disk, which can take time on a busy disk.
  it("puts in thousands of files, or none when one can't be written", async () => {
    await put("maps/a.wam", "live");
    const files = new Map(
      Array.from({ length: 2_000 }, (_, at) => [`props/${at % 7}/${at}.txt`, Buffer.from(`${at}`)]),
    );
    const store = new MapFiles(root);
    await store.open();
    // A file where a folder of the same name is needed.
    const broken = new Map([...files, ["props/3", Buffer.from("in the way")]]);
    await expect(store.replaceFolder("maps", broken)).rejects.toThrow();
    expect(await read("maps/a.wam")).toBe("live");
    expect(await readdir(join(root, ".staging"))).toEqual([]);

    await store.replaceFolder("maps", files);
    for (const at of [0, 31, 32, 1_999])
      expect(await read(`maps/props/${at % 7}/${at}.txt`)).toBe(`${at}`);
    expect((await readdir(join(root, "maps"), { recursive: true })).length).toBe(2_000 + 1 + 7);
  }, 60_000);

  it("knows its own paths", () => {
    expect(storePath("maps/millbrook.2026-12-25T06-42-33-718Z-1zlm3.js")).toBeTruthy();
    for (const path of ["", "a//b", "a/", "a/..", " a", "a ", "&a", "a?b", "\u0000", "é"])
      expect(storePath(path)).toBeNull();
  });
});

describe("zips", () => {
  it("reads what we pack, squeezed files too", () => {
    const files = new Map([["a/b.txt", Buffer.from("hello")]]);
    expect(unzipFiles(zipFiles(files), 100)).toEqual(files);
    const text = Buffer.from("a".repeat(500));
    const packed = deflateRawSync(text);
    const zip = zipFiles(new Map([["a", packed]]));
    const plain = zipFiles(new Map([["a", text]]));
    const directory = zip.length - 22 - 47;
    // Say it is squeezed, and the sum and size of what comes out.
    zip.writeUInt16LE(8, directory + 10);
    plain.copy(zip, directory + 16, plain.length - 22 - 47 + 16, plain.length - 22 - 47 + 20);
    zip.writeUInt32LE(text.length, directory + 24);
    expect(unzipFiles(zip, 1_000).get("a")).toEqual(text);
    expect(() => unzipFiles(zip, 499)).toThrow(BadZip);
    zip.writeUInt32LE(10, directory + 24);
    expect(() => unzipFiles(zip, 1_000)).toThrow(BadZip);
  });

  it("reads only what is asked for", () => {
    const zip = zipFiles(
      new Map([
        ["a.wam", Buffer.from("hello")],
        ["b.png", Buffer.from("a picture")],
      ]),
    );
    expect([...unzipFiles(zip, 5, (name) => name.endsWith(".wam")).keys()]).toEqual(["a.wam"]);
  });

  it("refuses a damaged one", () => {
    const zip = zipFiles(new Map([["a", Buffer.from("hello")]]));
    for (const bad of [zip.subarray(0, 40), zip.subarray(20), Buffer.alloc(0), Buffer.from("x")])
      expect(() => unzipFiles(bad, 100)).toThrow(BadZip);
    zip[32] = 0;
    expect(() => unzipFiles(zip, 100)).toThrow("a is damaged");
  });
});

describe("a patch", () => {
  const file = { list: [1, 2], a: { "b/c": 1 } };
  it("follows the standard and leaves the file it was given alone", () => {
    const now = applyPatch(file, [
      { op: "add", path: "/list/1", value: 9 },
      { op: "add", path: "/list/-", value: 3 },
      { op: "remove", path: "/list/0" },
      { op: "replace", path: "/a/b~1c", value: 2 },
    ]);
    expect(now).toEqual({ list: [9, 2, 3], a: { "b/c": 2 } });
    expect(file).toEqual({ list: [1, 2], a: { "b/c": 1 } });
  });
  it.each(["/none", "/list/2", "/list/01", "/list/-", "/__proto__/x", "/list/length", "/a/b/c"])(
    "refuses to replace %s",
    (path) => {
      expect(() => applyPatch(file, [{ op: "replace", path, value: 1 }])).toThrow(PatchRefused);
    },
  );
});
