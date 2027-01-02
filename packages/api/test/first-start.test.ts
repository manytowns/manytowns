import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eq, schema } from "@manytowns/db";
import { REPO_ROOT } from "@manytowns/wa-maps/src/env.ts";
import { firstStart, type FirstStart } from "../src/first-start/first-start.ts";
import { unzipFiles } from "@manytowns/wa-maps/src/unzip.ts";
import { blankPlan } from "@manytowns/wa-maps/src/plan/edit.ts";
import type { NpcRuntimeIdentityAdmin } from "../src/routes/manager/npc-runtimes.ts";
import type { BuildMapJob } from "../src/map-builder/build-map.ts";
import { AuthentikAdminError } from "../src/authentik/admin-client.ts";
import { config, db, startApiHarness, stopApiHarness } from "./support/api-harness.ts";

beforeEach(async () => {
  await startApiHarness();
  build.mockClear();
  createNpcIdentity.mockClear();
  uploads.length = 0;
  props = undefined;
});
afterEach(stopApiHarness);

const slug = "first-map";
const path = `built/${slug}/${slug}.wam`;
const build = vi.fn(async ({ slug, plan }: BuildMapJob) => ({
  buildId: "2026-01-01T00-00-00-000Z",
  rooms: [{ path: `built/${slug}/${slug}.wam`, name: plan.name, description: "" }],
  doors: [],
}));
/** The sign-in server, as far as making an NPC goes. */
const createNpcIdentity = vi.fn(async (npc: { username: string; name: string }) => ({
  pk: 7,
  uid: `${npc.username}-uid`,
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

const asking = (slug = "first-map"): FirstStart => ({
  config,
  db,
  pictures,
  build,
  authentik,
  fetchImpl,
  say: () => {},
  town: {
    slug,
    plan: blankPlan("First map", 30, 20),
    greeter: { name: "Robin", x: 6, y: 6, lines: ["Hello.", "Welcome."], look: ROBIN },
  },
});

async function retirePeople() {
  const people = await db.select().from(schema.npcRuntimes);
  await db.delete(schema.npcRuntimes);
  for (const { playerId } of people) {
    await db
      .update(schema.players)
      .set({ retiredAt: new Date() })
      .where(eq(schema.players.id, playerId));
  }
}

it("makes the town and somebody in it, and only once", async () => {
  const said: string[] = [];
  const start: FirstStart = {
    config,
    db,
    town: {
      slug,
      plan: blankPlan("First map", 30, 20),
      greeter: { name: "Robin", x: 6, y: 6, lines: ["Hello.", "Welcome."], look: ROBIN },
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
    "First map is built.",
    "The town is already set up. Its people stay as they are.",
  ]);
});

it("keeps the last greeter retired, without changing their identity or appearance", async () => {
  await firstStart(asking());
  await retirePeople();
  const players = await db.select().from(schema.players).where(eq(schema.players.isNpc, true));
  const appearance = await db.select().from(schema.characterAppearance);
  const calls = createNpcIdentity.mock.calls.length;
  await firstStart(asking());
  expect(await db.select().from(schema.npcRuntimes)).toEqual([]);
  expect(await db.select().from(schema.players).where(eq(schema.players.isNpc, true))).toEqual(
    players,
  );
  expect(await db.select().from(schema.characterAppearance)).toEqual(appearance);
  expect(createNpcIdentity).toHaveBeenCalledTimes(calls);
});

it.each([true, false])(
  "keeps an existing world's absent greeter absent (built: %s)",
  async (built) => {
    const start = asking("existing-map");
    const storedPlan = start.town.plan as unknown as Record<string, unknown>;
    const [before] = await db
      .insert(schema.mapPlans)
      .values({
        slug: start.town.slug,
        name: start.town.plan.name,
        plan: storedPlan,
        ...(built && { builtPlan: storedPlan, builtVersion: 1, builtAt: new Date() }),
      })
      .returning();
    const calls = createNpcIdentity.mock.calls.length;
    await firstStart(start);
    expect(await db.select().from(schema.npcRuntimes)).toEqual([]);
    const [after] = await db
      .select()
      .from(schema.mapPlans)
      .where(eq(schema.mapPlans.id, before!.id));
    expect(after).toMatchObject({ id: before!.id, slug: before!.slug, plan: before!.plan });
    if (built) expect(after).toEqual(before);
    expect(
      await db
        .select()
        .from(schema.playerAdminAudit)
        .where(eq(schema.playerAdminAudit.correlationId, before!.id)),
    ).toEqual([]);
    expect(createNpcIdentity).toHaveBeenCalledTimes(calls);
  },
);

it("retries a fresh failed map build without replacing its saved plan or duplicating setup", async () => {
  const start = asking("retry-map");
  build.mockRejectedValueOnce(new Error("build unavailable"));
  await expect(firstStart(start)).rejects.toThrow("build unavailable");
  const [pending] = await db
    .select()
    .from(schema.mapPlans)
    .where(eq(schema.mapPlans.slug, start.town.slug));
  expect(pending?.builtVersion).toBeNull();
  await firstStart(start);
  const [done] = await db
    .select()
    .from(schema.mapPlans)
    .where(eq(schema.mapPlans.slug, start.town.slug));
  expect(done?.id).toBe(pending!.id);
  expect(done?.plan).toEqual(pending!.plan);
  expect(done?.builtVersion).toBe(1);
  expect(await db.select().from(schema.npcRuntimes)).toHaveLength(1);
  const receipts = await db
    .select()
    .from(schema.playerAdminAudit)
    .where(eq(schema.playerAdminAudit.correlationId, done!.id));
  expect(receipts.map(({ action, outcome }) => ({ action, outcome }))).toEqual([
    { action: "engine.first-start", outcome: "requested" },
    { action: "engine.first-start", outcome: "succeeded" },
  ]);
});

it("retries a fresh greeter failure after the map was built", async () => {
  const start = asking("retry-greeter");
  delete start.town.greeter!.look;
  createNpcIdentity.mockRejectedValueOnce(
    new AuthentikAdminError("create", "Request rejected", 400),
  );
  await expect(firstStart(start)).rejects.toThrow("could not be made");
  const calls = build.mock.calls.length;
  expect(await db.select().from(schema.npcRuntimes)).toEqual([]);
  await firstStart(start);
  expect(build).toHaveBeenCalledTimes(calls);
  expect(await db.select().from(schema.npcRuntimes)).toHaveLength(1);
});

it("keeps an ambiguous identity failure blocked instead of creating another account", async () => {
  const start = asking("uncertain-greeter");
  delete start.town.greeter!.look;
  createNpcIdentity.mockRejectedValueOnce(new Error("sign-in reply lost"));
  await expect(firstStart(start)).rejects.toThrow("rollback-unconfirmed");
  await expect(firstStart(start)).rejects.toThrow("rollback-unconfirmed");
  expect(createNpcIdentity).toHaveBeenCalledTimes(1);
  expect(await db.select().from(schema.npcRuntimes)).toEqual([]);
});

it("serializes concurrent fresh starts and creates one greeter", async () => {
  const start = asking("parallel-map");
  const calls = createNpcIdentity.mock.calls.length;
  await Promise.all([firstStart(start), firstStart(start)]);
  expect(
    await db.select().from(schema.mapPlans).where(eq(schema.mapPlans.slug, start.town.slug)),
  ).toHaveLength(1);
  expect(await db.select().from(schema.npcRuntimes)).toHaveLength(1);
  expect(createNpcIdentity).toHaveBeenCalledTimes(calls + 1);
});

it("does not add a greeter later when fresh setup intentionally had none", async () => {
  const start = asking("quiet-map");
  delete start.town.greeter;
  await firstStart(start);
  await firstStart(asking("quiet-map"));
  expect(await db.select().from(schema.npcRuntimes)).toEqual([]);
  expect(createNpcIdentity).not.toHaveBeenCalled();
});

it("needs to know who the first member of staff is", async () => {
  const nobody = { ...config, platformAdminEmails: [] };
  await expect(firstStart({ config: nobody } as unknown as FirstStart)).rejects.toThrow(
    /PLATFORM_ADMIN_EMAILS/u,
  );
});
