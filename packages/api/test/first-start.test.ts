import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { schema } from "@manytowns/db";
import { REPO_ROOT } from "@manytowns/wa-maps/src/env.ts";
import { firstStart, type FirstStart } from "../src/first-start/first-start.ts";
import { unzipFiles } from "@manytowns/wa-maps/src/unzip.ts";
import { STARTER_TOWN_SLUG, starterTownPlan } from "../src/map-templates/starter-town.ts";
import type { NpcRuntimeIdentityAdmin } from "../src/routes/manager/npc-runtimes.ts";
import { config, db, startApiHarness, stopApiHarness } from "./support/api-harness.ts";

beforeAll(() => startApiHarness());
afterAll(stopApiHarness);

const path = `built/${STARTER_TOWN_SLUG}/${STARTER_TOWN_SLUG}.wam`;
const build = vi.fn(async () => ({
  buildId: "2026-01-01T00-00-00-000Z",
  rooms: [{ path, name: "Starter Town", description: "" }],
  doors: [],
}));
/** The sign-in server, as far as making an NPC goes. */
const createNpcIdentity = vi.fn(async (npc: { username: string; name: string }) => ({
  pk: 7,
  uid: "npc-uid",
  isActive: true,
  managedNpcMarker: "present",
  ...npc,
}));
const authentik = {
  createNpcIdentity,
  listUsers: async () => [],
} as unknown as NpcRuntimeIdentityAdmin;
const pictures = join(REPO_ROOT, "assets/map-sheets");
const list = readFileSync(join(pictures, "sheets.json"), "utf8");
/** A map store that has the shared pictures and no release. */
const uploads: unknown[] = [];
let props: Map<string, Buffer> | undefined;
const fetchImpl = (async (url: URL | string, init?: RequestInit) => {
  if (init?.method === "POST") {
    const form = init.body as FormData;
    uploads.push(form.get("directory"));
    const zip = Buffer.from(await (form.get("file") as File).arrayBuffer());
    props = unzipFiles(zip, 1024 * 1024);
    return new Response("");
  }
  if (props && String(url).endsWith("/version.json")) {
    return new Response(new Uint8Array(props.get("version.json")!));
  }
  return String(url).endsWith("/sheets.json")
    ? new Response(list)
    : new Response(null, { status: 404 });
}) as typeof fetch;

const ROBIN = {
  bodyType: "female",
  skinTint: "bronze",
  layers: {
    hair: { stem: "hair_curly_short", color: "dark brown" },
    clothes: { stem: "torso_clothes_longsleeve", color: "red" },
    neck: { stem: "neck_scarf", color: "white" },
    legs: { stem: "legs_pants", color: "gray" },
    shoes: { stem: "feet_boots_basic", color: "charcoal" },
  },
};

it("makes the town and somebody in it, and only once", async () => {
  const said: string[] = [];
  const start: FirstStart = {
    config,
    db,
    town: {
      slug: STARTER_TOWN_SLUG,
      plan: starterTownPlan(),
      greeter: { name: "Robin", x: 28, y: 19, lines: ["Hello.", "Welcome."], look: ROBIN },
    },
    pictures,
    say: (line) => said.push(line),
    build,
    authentik,
    fetchImpl,
  };
  await firstStart(start);
  const rooms = await db.select().from(schema.rooms);
  expect(rooms.find((room) => room.path === path)?.visibility).toBe("public");
  const [robin] = await db.select().from(schema.npcRuntimes);
  expect(robin).toMatchObject({ displayName: "Robin", enabled: true });
  expect(await db.select().from(schema.characterAppearance)).toEqual([
    expect.objectContaining({ characterId: robin!.characterId, ...ROBIN }),
  ]);

  await firstStart(start);
  expect(uploads).toEqual(["pictures/prop-collection"]);
  expect(build).toHaveBeenCalledTimes(1);
  expect(createNpcIdentity).toHaveBeenCalledTimes(1);
  expect(await db.select().from(schema.npcRuntimes)).toHaveLength(1);
  expect(said.slice(-3)).toEqual([
    "The map pictures are there.",
    "Starter Town is built.",
    "Somebody is in town to talk to.",
  ]);
});

it("needs to know who the first member of staff is", async () => {
  const nobody = { ...config, platformAdminEmails: [] };
  await expect(firstStart({ config: nobody } as unknown as FirstStart)).rejects.toThrow(
    /PLATFORM_ADMIN_EMAILS/u,
  );
});
