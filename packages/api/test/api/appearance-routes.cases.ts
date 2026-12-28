import type { LookGuide } from "../../src/game/people.ts";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, schema, sql } from "@manytowns/db";
import { getCatalog } from "../../src/lpc-catalog.ts";
import {
  STARTER_DRAB_VARIANTS,
  STARTER_NATURAL_HAIR_VARIANTS,
} from "../../src/appearance-generator.ts";
import {
  changeStaffCharacterAppearance,
  STAFF_APPEARANCE_AUDIT_ACTION,
} from "../../src/player-management/appearance.ts";
import { platformPlayerKey } from "../../src/player-management/types.ts";
import { TEST_PROXY_ASSERTION_HEADERS } from "../internal-secret-fixture.ts";
import { lookGuides } from "../support/test-town.ts";
import { app, AVATAR_TOKEN, config, db } from "../support/api-harness.ts";

async function waitForActiveAppearanceInsert(): Promise<boolean> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const result = await db.execute<{ active: boolean }>(sql`
      SELECT EXISTS (
        SELECT 1
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid <> pg_backend_pid()
          AND state = 'active'
          AND query ILIKE '%insert into "character_appearance"%'
      ) AS active
    `);
    if (result.rows[0]?.active) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

/** Few enough tints that one outside them shows. */
const GUIDE = {
  bodyBase: "human",
  defaultTint: "olive",
  allowedTints: ["olive"],
  physrepNotes: "Green rot pallor.",
  markerBody: "undead_ribs",
} as const satisfies LookGuide;

export function registerAppearanceRouteCases() {
  describe("character creator", () => {
    let charId: string;
    let playerId: string;
    const headers = {
      ...TEST_PROXY_ASSERTION_HEADERS,
      "x-authentik-uid": "creator@example.com",
      "x-authentik-email": "creator@example.com",
      "x-authentik-username": "Creator",
      origin: config.appExternalUrl,
    };

    beforeEach(async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(
          async () => new Response("avatar service unavailable", { status: 503 }),
        ),
      );
      await db
        .delete(schema.playerCharacterSelections)
        .where(eq(schema.playerCharacterSelections.characterId, charId));
      await db
        .delete(schema.characterAppearance)
        .where(eq(schema.characterAppearance.characterId, charId));
    });

    beforeAll(async () => {
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: "creator@example.com",
          email: "creator@example.com",
          displayName: "Creator",
        })
        .returning();
      const [character] = await db
        .insert(schema.characters)
        .values({ playerId: player!.id, name: "Rot Walker" })
        .returning();
      playerId = player!.id;
      charId = character!.id;
      lookGuides.set(charId, GUIDE);
    });

    const save = (payload: string) =>
      app.inject({
        method: "POST",
        url: `/characters/${charId}/appearance`,
        headers: {
          ...headers,
          "content-type": "application/x-www-form-urlencoded",
        },
        payload,
      });

    it("live preview is authed, owns-character, and degrades gracefully", async () => {
      // No identity headers -> rejected (same forward-auth boundary as save).
      const unauth = await app.inject({
        method: "POST",
        url: `/characters/${charId}/preview`,
        headers: { "content-type": "application/json", origin: config.appExternalUrl },
        payload: { bodyType: "male" },
      });
      expect(unauth.statusCode).toBe(401);
      // Owned character, but the avatar service is absent in tests -> a graceful
      // 5xx, never a 200 with a bogus body and never a crash (and writes nothing).
      const res = await app.inject({
        method: "POST",
        url: `/characters/${charId}/preview`,
        headers: { ...headers, "content-type": "application/json" },
        payload: {
          bodyType: "female",
          skinTint: "olive",
          torso_stem: "torso_clothes_tshirt",
          hair_stem: "hair_afro",
        },
      });
      expect([502, 504]).toContain(res.statusCode);
      // preview must NOT persist — no appearance row written by a preview call.
      const row = await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, charId),
      });
      expect(row).toBeUndefined();
    });

    it("prefills a deterministic unsaved starter and persists only after acceptance", async () => {
      const [first, repeated] = await Promise.all([
        app.inject({ method: "GET", url: `/characters/${charId}/appearance.json`, headers }),
        app.inject({ method: "GET", url: `/characters/${charId}/appearance.json`, headers }),
      ]);
      expect(first.statusCode).toBe(200);
      expect(repeated.statusCode).toBe(200);
      expect(repeated.body).toBe(first.body);
      const starter = first.json() as {
        bodyType: string;
        bodyBase: string;
        skinTint: string;
        layers: Record<string, { stem: string; color: string }>;
        markerBody: string | null;
        appearanceUpdatedAt: string | null;
      };
      expect(starter).toMatchObject({
        bodyType: "male",
        bodyBase: "human",
        skinTint: "olive",
        markerBody: "undead_ribs",
        appearanceUpdatedAt: null,
      });
      expect(Object.keys(starter.layers).sort()).toEqual([
        "clothes",
        "eye_color",
        "hair",
        "legs",
        "shoes",
      ]);

      const naturalHair = new Set<string>(STARTER_NATURAL_HAIR_VARIANTS);
      const drab = new Set<string>(STARTER_DRAB_VARIANTS);
      const registryRows = await db.query.assetRegistry.findMany();
      const registryByStem = new Map(registryRows.map((row) => [row.manifestKey, row]));
      for (const [slot, selection] of Object.entries(starter.layers)) {
        const item = getCatalog().items[selection.stem];
        expect(item).toMatchObject({ typeName: slot });
        expect(item!.supportedBodyTypes).toContain("male");
        expect(item!.variants).toContain(selection.color);
        expect(registryByStem.get(selection.stem)).toMatchObject({
          assetType: "avatar_layer",
          availabilityState: "live",
          moderationState: "live",
          healthStatus: "healthy",
          tier: "public",
        });
        if (slot === "hair") expect(naturalHair.has(selection.color)).toBe(true);
        if (slot === "clothes" || slot === "legs" || slot === "shoes") {
          const hasDrabVariant = item!.variants.some((variant) => drab.has(variant));
          if (hasDrabVariant) expect(drab.has(selection.color)).toBe(true);
        }
      }
      await expect(
        db.query.characterAppearance.findFirst({
          where: eq(schema.characterAppearance.characterId, charId),
        }),
      ).resolves.toBeUndefined();

      const accepted = await app.inject({
        method: "POST",
        url: `/characters/${charId}/appearance`,
        headers: { ...headers, "content-type": "application/json" },
        payload: {
          bodyType: starter.bodyType,
          skinTint: starter.skinTint,
          layers: starter.layers,
          show_markers: starter.markerBody ? "on" : "",
        },
      });
      expect(accepted.statusCode).toBe(302);
      await expect(
        db.query.characterAppearance.findFirst({
          where: eq(schema.characterAppearance.characterId, charId),
        }),
      ).resolves.toMatchObject({
        bodyType: starter.bodyType,
        bodyBase: starter.bodyBase,
        skinTint: starter.skinTint,
        layers: starter.layers,
        markerBody: starter.markerBody,
      });
    });

    it("keeps a tint the game picked consistent through starter, save, and thumbnail", async () => {
      lookGuides.set(charId, {
        ...GUIDE,
        defaultTint: "pale_green",
        allowedTints: ["pale_green"],
      });
      try {
        const response = await app.inject({
          method: "GET",
          url: `/characters/${charId}/appearance.json`,
          headers,
        });
        expect(response.statusCode).toBe(200);
        const starter = response.json() as {
          bodyType: string;
          skinTint: string;
          layers: Record<string, { stem: string; color: string }>;
          markerBody: string | null;
        };
        expect(starter.skinTint).toBe("pale_green");

        const accepted = await app.inject({
          method: "POST",
          url: `/characters/${charId}/appearance`,
          headers: { ...headers, "content-type": "application/json" },
          payload: {
            bodyType: starter.bodyType,
            skinTint: starter.skinTint,
            layers: starter.layers,
            show_markers: starter.markerBody ? "on" : "",
          },
        });
        expect(accepted.statusCode).toBe(302);
        await expect(
          db.query.characterAppearance.findFirst({
            where: eq(schema.characterAppearance.characterId, charId),
          }),
        ).resolves.toMatchObject({ skinTint: "pale_green" });

        const fetchMock = vi.mocked(fetch);
        fetchMock.mockClear();
        const thumbnail = await app.inject({
          method: "GET",
          url:
            `/creator/item-preview?characterId=${charId}&stem=body&bodyType=male` +
            "&skinTint=pale_green&color=pale_green",
          headers,
        });
        expect(thumbnail.statusCode).toBe(502);
        expect(String(fetchMock.mock.calls[0]?.[0])).toContain("skinTint=pale_green");
      } finally {
        lookGuides.set(charId, GUIDE);
      }
    });

    it("advances an owner appearance revision even when the wall clock is behind", async () => {
      const futureRevision = new Date(Date.now() + 60_000);
      await db.insert(schema.characterAppearance).values({
        characterId: charId,
        bodyBase: "human",
        bodyType: "male",
        skinTint: "olive",
        layers: {},
        paletteClass: "wasteland_grime",
        matchesPhysrep: true,
        updatedAt: futureRevision,
      });

      const response = await save(
        new URLSearchParams({ bodyType: "female", skinTint: "olive" }).toString(),
      );
      expect(response.statusCode).toBe(302);
      const appearance = await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, charId),
      });
      expect(appearance!.updatedAt.getTime()).toBeGreaterThan(futureRevision.getTime());
    });

    it("settles an owner's first save alongside a staff reset without a lock cycle", async () => {
      const nonce = crypto.randomUUID();
      const ownerSub = `appearance-lock-owner-${nonce}`;
      const ownerHeaders = {
        ...TEST_PROXY_ASSERTION_HEADERS,
        "x-authentik-uid": ownerSub,
        "x-authentik-email": `${ownerSub}@example.test`,
        "x-authentik-username": "Appearance lock owner",
        origin: config.appExternalUrl,
      };
      const [gm, owner] = await db
        .insert(schema.players)
        .values([
          {
            authentikSub: `appearance-lock-gm-${nonce}`,
            email: `appearance-lock-gm-${nonce}@example.test`,
            displayName: "Appearance lock GM",
            isGm: true,
          },
          {
            authentikSub: ownerSub,
            email: `${ownerSub}@example.test`,
            displayName: "Appearance lock owner",
          },
        ])
        .returning();
      const [character] = await db
        .insert(schema.characters)
        .values({
          playerId: owner!.id,
          name: "First appearance lock target",
        })
        .returning();

      await db.execute(
        sql.raw(`
          CREATE FUNCTION appearance_first_insert_pause() RETURNS trigger
          LANGUAGE plpgsql AS $$
          BEGIN
            PERFORM pg_sleep(1.5);
            RETURN NEW;
          END;
          $$;
          CREATE TRIGGER "000_appearance_first_insert_pause"
          AFTER INSERT ON character_appearance
          FOR EACH ROW EXECUTE FUNCTION appearance_first_insert_pause();
        `),
      );

      const inFlight: Promise<unknown>[] = [];
      try {
        const ownerSaveStartedAt = Date.now();
        const ownerSave = Promise.resolve(
          app.inject({
            method: "POST",
            url: `/characters/${character!.id}/appearance`,
            headers: { ...ownerHeaders, "content-type": "application/json" },
            payload: { bodyType: "female", skinTint: "olive", layers: {} },
          }),
        );
        inFlight.push(ownerSave);
        expect(await waitForActiveAppearanceInsert()).toBe(true);

        const staffReset = changeStaffCharacterAppearance(db, {
          actorPlayerId: gm!.id,
          characterId: character!.id,
          expectedTargetPlayerId: owner!.id,
          reason: "Resolve the first-save concurrency test",
          change: { kind: "reset" },
          now: () => new Date("2000-01-01T00:00:00.000Z"),
        });
        inFlight.push(staffReset);
        const [ownerResponse, staffResult] = await Promise.all([ownerSave, staffReset]);
        expect(ownerResponse.statusCode).toBe(302);
        expect(staffResult).toMatchObject({ ok: true, notice: "Appearance reset to default." });
        if (!staffResult.ok) throw new Error("staff_reset_failed");
        expect(staffResult.appearance.updatedAt.getTime()).toBeGreaterThan(ownerSaveStartedAt);
        const audit = await db.query.playerAdminAudit.findFirst({
          where: and(
            eq(schema.playerAdminAudit.actorPlayerId, gm!.id),
            eq(schema.playerAdminAudit.action, STAFF_APPEARANCE_AUDIT_ACTION),
            eq(schema.playerAdminAudit.reason, "Resolve the first-save concurrency test"),
          ),
        });
        expect(audit).toMatchObject({
          createdAt: new Date("2000-01-01T00:00:00.000Z"),
          before: {
            appearanceUpdatedAt: expect.any(String),
            appearance: { bodyType: "female", skinTint: "olive" },
          },
          after: { appearanceUpdatedAt: staffResult.appearance.updatedAt.toISOString() },
        });
        const auditedBefore = audit!.before as { appearanceUpdatedAt: string };
        expect(new Date(auditedBefore.appearanceUpdatedAt).getTime()).toBeLessThan(
          staffResult.appearance.updatedAt.getTime(),
        );
      } finally {
        await Promise.allSettled(inFlight);
        await db.execute(
          sql.raw(`
            DROP TRIGGER IF EXISTS "000_appearance_first_insert_pause" ON character_appearance;
            DROP FUNCTION IF EXISTS appearance_first_insert_pause();
          `),
        );
      }
    }, 15_000);

    it("marks ownership-dependent and internal appearance misses non-cacheable", async () => {
      const missingId = "00000000-0000-4000-8000-000000000001";
      for (const path of [
        `/characters/${missingId}/appearance`,
        `/characters/${missingId}/appearance.json`,
      ]) {
        const response = await app.inject({ method: "GET", url: path, headers });
        expect(response.statusCode).toBe(404);
        expect(response.headers["cache-control"]).toBe("private, no-store");
      }

      const internal = await app.inject({
        method: "GET",
        url: `/internal/appearance/${missingId}`,
        headers: { authorization: AVATAR_TOKEN },
      });
      expect(internal.statusCode).toBe(404);
      expect(internal.headers["cache-control"]).toBe("private, no-store");
    });

    it("validates creator thumbnails before forwarding the internal avatar token", async () => {
      const fetchMock = vi.fn<typeof fetch>(
        async () =>
          new Response(Buffer.from("preview-png"), {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const rejected = await app.inject({
        method: "GET",
        url: "/creator/item-preview?stem=..%2F..%2Fprivate&bodyType=male",
        headers,
      });
      expect(rejected.statusCode).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();

      const catalogEntry = Object.entries(getCatalog().items).find(
        ([, item]) => item.supportedBodyTypes.includes("male") && item.variants.length > 0,
      );
      expect(catalogEntry).toBeDefined();
      const [stem, item] = catalogEntry!;
      const accepted = await app.inject({
        method: "GET",
        url: `/creator/item-preview?${new URLSearchParams({
          stem,
          bodyType: "male",
          color: item.variants[0]!,
          size: "999",
        })}`,
        headers,
      });

      expect(accepted.statusCode).toBe(200);
      expect(accepted.headers["content-type"]).toContain("image/png");
      expect(accepted.body).toBe("preview-png");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [forwardedUrl, forwardedInit] = fetchMock.mock.calls[0]!;
      const forwarded = new URL(String(forwardedUrl));
      expect(forwarded.pathname).toBe("/item-preview");
      expect(forwarded.searchParams.get("stem")).toBe(stem);
      expect(forwarded.searchParams.get("bodyType")).toBe("male");
      expect(forwarded.searchParams.get("size")).toBe("96");
      expect(config.avatarInternalToken).toBe(AVATAR_TOKEN);
      expect(forwardedInit?.headers).toEqual({ authorization: AVATAR_TOKEN });
    });

    it("enforces actor-tier policy across the public catalog, saves, and item previews", async () => {
      const stem = "hair_afro";
      const item = getCatalog().items[stem]!;
      const color = item.variants[0]!;
      const alternateColor = item.variants.find((variant) => variant !== color);
      expect(alternateColor).toBeDefined();
      const registry = await db.query.assetRegistry.findFirst({
        where: and(
          eq(schema.assetRegistry.assetType, "avatar_layer"),
          eq(schema.assetRegistry.manifestKey, stem),
        ),
      });
      const player = await db.query.players.findFirst({
        where: eq(schema.players.id, playerId),
      });
      expect(registry).toMatchObject({
        availabilityState: "live",
        moderationState: "live",
        healthStatus: "healthy",
        tier: "public",
      });
      expect(player).toBeDefined();

      const restoreAsset = {
        availabilityState: registry!.availabilityState,
        tier: registry!.tier,
      };
      const restoreActor = { isStaff: player!.isStaff, isGm: player!.isGm };
      const setTier = (tier: "public" | "staff" | "gm") =>
        db
          .update(schema.assetRegistry)
          .set({ tier })
          .where(eq(schema.assetRegistry.id, registry!.id));
      const setActor = (isStaff: boolean, isGm: boolean) =>
        db.update(schema.players).set({ isStaff, isGm }).where(eq(schema.players.id, playerId));
      const saveHair = (hairColor = color) =>
        save(
          new URLSearchParams({
            bodyType: "male",
            skinTint: "olive",
            hair_stem: stem,
            hair_color: hairColor,
          }).toString(),
        );

      try {
        await setActor(false, false);
        await setTier("staff");

        const publicCatalog = await app.inject({
          method: "GET",
          url: "/creator/catalog.json",
          headers,
        });
        expect(publicCatalog.statusCode).toBe(200);
        expect(publicCatalog.headers["cache-control"]).toBe("private, no-store");
        const publicCatalogBody = publicCatalog.json() as {
          items: Record<
            string,
            { policy: { selectable: boolean; reason: string | null; reasonLabel: string | null } }
          >;
        };
        expect(publicCatalogBody.items[stem]?.policy).toEqual({
          selectable: false,
          reason: "tier-staff",
          reasonLabel: "Staff only",
        });

        const tamperedPublicSave = await saveHair();
        expect(tamperedPublicSave.statusCode).toBe(400);
        expect(tamperedPublicSave.body).toContain("Staff only");
        expect(
          await db.query.characterAppearance.findFirst({
            where: eq(schema.characterAppearance.characterId, charId),
          }),
        ).toBeUndefined();

        const deniedPreviewFetch = vi.fn<typeof fetch>(async () => new Response("unexpected"));
        vi.stubGlobal("fetch", deniedPreviewFetch);
        const deniedPreview = await app.inject({
          method: "GET",
          url: `/creator/item-preview?${new URLSearchParams({
            stem,
            bodyType: "male",
            color,
          })}`,
          headers,
        });
        expect(deniedPreview.statusCode).toBe(404);
        expect(deniedPreview.headers["cache-control"]).toBe("private, no-store");
        expect(deniedPreviewFetch).not.toHaveBeenCalled();

        vi.stubGlobal(
          "fetch",
          vi.fn<typeof fetch>(
            async () => new Response("avatar service unavailable", { status: 503 }),
          ),
        );
        await setActor(true, false);
        expect((await saveHair()).statusCode).toBe(302);
        let stored = await db.query.characterAppearance.findFirst({
          where: eq(schema.characterAppearance.characterId, charId),
        });
        expect((stored?.layers as { hair: { stem: string } }).hair.stem).toBe(stem);

        await setTier("gm");
        expect((await saveHair()).statusCode).toBe(302);
        const staffCannotModifyGm = await saveHair(alternateColor!);
        expect(staffCannotModifyGm.statusCode).toBe(400);
        expect(staffCannotModifyGm.body).toContain("GM only");

        await setActor(false, true);
        expect((await saveHair(alternateColor!)).statusCode).toBe(302);
        stored = await db.query.characterAppearance.findFirst({
          where: eq(schema.characterAppearance.characterId, charId),
        });
        expect((stored?.layers as { hair: { stem: string; color: string } }).hair).toEqual({
          stem,
          color: alternateColor,
        });
      } finally {
        try {
          await db
            .update(schema.assetRegistry)
            .set(restoreAsset)
            .where(eq(schema.assetRegistry.id, registry!.id));
        } finally {
          await db.update(schema.players).set(restoreActor).where(eq(schema.players.id, playerId));
        }
      }
    });

    it("reversibly projects a disabled saved layer to a valid public fallback", async () => {
      const stem = "hair_afro";
      const item = getCatalog().items[stem]!;
      const color = item.variants[0]!;
      const registry = await db.query.assetRegistry.findFirst({
        where: and(
          eq(schema.assetRegistry.assetType, "avatar_layer"),
          eq(schema.assetRegistry.manifestKey, stem),
        ),
      });
      expect(registry).toMatchObject({ availabilityState: "live", tier: "public" });
      const restoreAsset = {
        availabilityState: registry!.availabilityState,
        tier: registry!.tier,
      };
      const setAvailability = (availabilityState: "live" | "disabled") =>
        db
          .update(schema.assetRegistry)
          .set({ availabilityState })
          .where(eq(schema.assetRegistry.id, registry!.id));
      const storedHair = async () => {
        const appearance = await db.query.characterAppearance.findFirst({
          where: eq(schema.characterAppearance.characterId, charId),
        });
        return (appearance?.layers as { hair?: { stem: string; color: string } }).hair;
      };
      const internalAppearance = async () => {
        const response = await app.inject({
          method: "GET",
          url: `/internal/appearance/${charId}`,
          headers: { authorization: AVATAR_TOKEN },
        });
        expect(response.statusCode).toBe(200);
        expect(response.headers["cache-control"]).toBe("private, no-store");
        return response.json() as {
          appearance: { layers: Record<string, { stem: string; color: string }> };
        };
      };

      try {
        const initialSave = await save(
          new URLSearchParams({
            bodyType: "male",
            skinTint: "olive",
            hair_stem: stem,
            hair_color: color,
          }).toString(),
        );
        expect(initialSave.statusCode).toBe(302);
        expect(await storedHair()).toEqual({ stem, color });

        await setAvailability("disabled");
        const disabledCatalog = await app.inject({
          method: "GET",
          url: "/creator/catalog.json",
          headers,
        });
        expect(disabledCatalog.statusCode).toBe(200);
        expect(disabledCatalog.headers["cache-control"]).toBe("private, no-store");
        const disabledCatalogBody = disabledCatalog.json() as {
          items: Record<
            string,
            { policy: { selectable: boolean; reason: string | null; reasonLabel: string | null } }
          >;
        };
        expect(disabledCatalogBody.items[stem]?.policy).toEqual({
          selectable: false,
          reason: "availability-disabled",
          reasonLabel: "Temporarily disabled",
        });

        const disabledProjection = await internalAppearance();
        const fallback = disabledProjection.appearance.layers.hair;
        expect(fallback).toBeDefined();
        expect(fallback!.stem).not.toBe(stem);
        expect(getCatalog().items[fallback!.stem]).toMatchObject({
          typeName: item.typeName,
          supportedBodyTypes: expect.arrayContaining(["male"]),
        });
        expect(disabledCatalogBody.items[fallback!.stem]?.policy.selectable).toBe(true);
        expect(await storedHair()).toEqual({ stem, color });

        const rawResponse = await app.inject({
          method: "GET",
          url: `/characters/${charId}/appearance.json`,
          headers,
        });
        expect(rawResponse.statusCode).toBe(200);
        const raw = rawResponse.json() as {
          bodyType: string;
          skinTint: string;
          layers: Record<string, { stem: string; color: string }>;
        };
        const unrelatedSave = await app.inject({
          method: "POST",
          url: `/characters/${charId}/appearance`,
          headers: { ...headers, "content-type": "application/json" },
          payload: {
            bodyType: raw.bodyType,
            skinTint: "amber",
            layers: raw.layers,
          },
        });
        expect(unrelatedSave.statusCode).toBe(302);
        expect(await storedHair()).toEqual({ stem, color });
        expect(
          await db.query.characterAppearance.findFirst({
            where: eq(schema.characterAppearance.characterId, charId),
          }),
        ).toMatchObject({ skinTint: "amber" });
        const postSaveFallback = (await internalAppearance()).appearance.layers.hair;
        expect(postSaveFallback).toBeDefined();
        expect(postSaveFallback!.stem).not.toBe(stem);

        const differentColor = item.variants.find((variant) => variant !== color);
        if (differentColor) {
          const modifiedDeniedSelection = await app.inject({
            method: "POST",
            url: `/characters/${charId}/appearance`,
            headers: { ...headers, "content-type": "application/json" },
            payload: {
              bodyType: raw.bodyType,
              skinTint: "amber",
              layers: { ...raw.layers, hair: { stem, color: differentColor } },
            },
          });
          expect(modifiedDeniedSelection.statusCode).toBe(400);
          expect(modifiedDeniedSelection.body).toContain("Temporarily disabled");
          expect(await storedHair()).toEqual({ stem, color });
        }

        await setAvailability("live");
        const restoredProjection = await internalAppearance();
        expect(restoredProjection.appearance.layers.hair).toEqual({ stem, color });
        expect(await storedHair()).toEqual({ stem, color });
      } finally {
        await db
          .update(schema.assetRegistry)
          .set(restoreAsset)
          .where(eq(schema.assetRegistry.id, registry!.id));
      }
    });

    it("renders escaped replacement and drop receipts without mutating saved choices", async () => {
      const stem = "hair_afro";
      const item = getCatalog().items[stem]!;
      const color = item.variants[0]!;
      const registry = await db.query.assetRegistry.findFirst({
        where: and(
          eq(schema.assetRegistry.assetType, "avatar_layer"),
          eq(schema.assetRegistry.manifestKey, stem),
        ),
      });
      expect(registry).toMatchObject({ availabilityState: "live", tier: "public" });

      try {
        expect(
          (
            await save(
              new URLSearchParams({
                bodyType: "male",
                skinTint: "olive",
                hair_stem: stem,
                hair_color: color,
              }).toString(),
            )
          ).statusCode,
        ).toBe(302);
        const missingStem = "missing<script>alert(1)</script>";
        await db
          .update(schema.characterAppearance)
          .set({
            layers: {
              hair: { stem, color },
              "legacy<slot>": { stem: missingStem, color: "black" },
            },
          })
          .where(eq(schema.characterAppearance.characterId, charId));
        await db
          .update(schema.assetRegistry)
          .set({ availabilityState: "disabled" })
          .where(eq(schema.assetRegistry.id, registry!.id));

        const effectiveResponse = await app.inject({
          method: "GET",
          url: `/internal/appearance/${charId}`,
          headers: { authorization: AVATAR_TOKEN },
        });
        expect(effectiveResponse.statusCode).toBe(200);
        const effectiveStem = (
          effectiveResponse.json() as {
            appearance: { layers: { hair: { stem: string } } };
          }
        ).appearance.layers.hair.stem;
        expect(effectiveStem).not.toBe(stem);

        const storedBeforePageRead = await db.query.characterAppearance.findFirst({
          where: eq(schema.characterAppearance.characterId, charId),
        });
        expect(storedBeforePageRead).toBeDefined();

        const page = await app.inject({
          method: "GET",
          url: `/characters/${charId}/appearance`,
          headers,
        });
        expect(page.statusCode).toBe(200);
        expect(page.body).toContain('aria-label="Saved appearance adjustments"');
        expect(page.body).toContain(
          `Your saved hair choice <code>${stem}</code> is temporarily unavailable`,
        );
        expect(page.body).toContain(`showing <code>${effectiveStem}</code>`);
        expect(page.body).toContain("(Temporarily disabled).");
        expect(page.body).toContain("Your saved legacy&lt;slot&gt; choice");
        expect(page.body).toContain("<code>missing&lt;script&gt;alert(1)&lt;/script&gt;</code>");
        expect(page.body).toContain("no replacement can be shown");
        expect(page.body).toContain("(No longer in the current catalog).");
        expect(page.body).toContain("Your saved choices have not changed.");
        expect(page.body).not.toContain(missingStem);

        const stored = await db.query.characterAppearance.findFirst({
          where: eq(schema.characterAppearance.characterId, charId),
        });
        expect(stored).toEqual(storedBeforePageRead);
      } finally {
        await db
          .update(schema.assetRegistry)
          .set({ availabilityState: registry!.availabilityState })
          .where(eq(schema.assetRegistry.id, registry!.id));
      }
    });

    it("omits replacement notices when every saved layer remains available", async () => {
      const stem = "hair_afro";
      const color = getCatalog().items[stem]!.variants[0]!;
      expect(
        (
          await save(
            new URLSearchParams({
              bodyType: "male",
              skinTint: "olive",
              hair_stem: stem,
              hair_color: color,
            }).toString(),
          )
        ).statusCode,
      ).toBe(302);

      const page = await app.inject({
        method: "GET",
        url: `/characters/${charId}/appearance`,
        headers,
      });
      expect(page.statusCode).toBe(200);
      expect(page.body).not.toContain('aria-label="Saved appearance adjustments"');
      expect(page.body).not.toContain("Your saved appearance has temporary adjustments.");
    });

    it("lets a GM edit another player's appearance with an audited sheet notice", async () => {
      const nonce = crypto.randomUUID();
      const gmSub = `appearance-gm-${nonce}`;
      const targetSub = `appearance-target-${nonce}`;
      const gmHeaders = {
        ...TEST_PROXY_ASSERTION_HEADERS,
        "x-authentik-uid": gmSub,
        "x-authentik-email": `${gmSub}@example.test`,
        "x-authentik-username": `Hidden GM ${nonce}`,
        origin: config.appExternalUrl,
      };
      const targetHeaders = {
        ...TEST_PROXY_ASSERTION_HEADERS,
        "x-authentik-uid": targetSub,
        "x-authentik-email": `${targetSub}@example.test`,
        "x-authentik-username": `Target ${nonce}`,
        origin: config.appExternalUrl,
      };
      const [gm, target] = await db
        .insert(schema.players)
        .values([
          {
            authentikSub: gmSub,
            email: `${gmSub}@example.test`,
            displayName: `Hidden GM ${nonce}`,
            isGm: true,
          },
          {
            authentikSub: targetSub,
            email: `${targetSub}@example.test`,
            displayName: `Target ${nonce}`,
          },
        ])
        .returning();
      const [editedCharacter, otherCharacter] = await db
        .insert(schema.characters)
        .values([
          { playerId: target!.id, name: "Needs staff help" },
          { playerId: target!.id, name: "Untouched sibling" },
        ])
        .returning();
      await db.insert(schema.characterAppearance).values([
        {
          characterId: editedCharacter!.id,
          bodyBase: "human",
          bodyType: "male",
          skinTint: "olive",
          layers: {},
          paletteClass: "wasteland_grime",
          matchesPhysrep: true,
        },
        {
          characterId: otherCharacter!.id,
          bodyBase: "human",
          bodyType: "male",
          skinTint: "olive",
          layers: {},
          paletteClass: "wasteland_grime",
          matchesPhysrep: true,
        },
      ]);

      const managerPage = await app.inject({
        method: "GET",
        url: `/manager/players/${platformPlayerKey(target!.id)}`,
        headers: gmHeaders,
      });
      expect(managerPage.statusCode).toBe(200);
      expect(managerPage.body).toContain(`href="/characters/${editedCharacter!.id}/appearance"`);

      const creator = await app.inject({
        method: "GET",
        url: `/characters/${editedCharacter!.id}/appearance`,
        headers: gmHeaders,
      });
      expect(creator.statusCode).toBe(200);
      expect(creator.body).toContain('id="staff-reason"');
      expect(creator.body).toContain("The player will see the reason");
      expect(creator.body).toContain(`/manager/players/${platformPlayerKey(target!.id)}`);

      const appearanceData = await app.inject({
        method: "GET",
        url: `/characters/${editedCharacter!.id}/appearance.json`,
        headers: gmHeaders,
      });
      expect(appearanceData.statusCode).toBe(200);
      const current = appearanceData.json() as { appearanceUpdatedAt: string };
      expect(current.appearanceUpdatedAt).toEqual(expect.any(String));

      const hair = getCatalog().items.hair_afro!;
      const hairRegistry = await db.query.assetRegistry.findFirst({
        where: and(
          eq(schema.assetRegistry.assetType, "avatar_layer"),
          eq(schema.assetRegistry.manifestKey, "hair_afro"),
        ),
      });
      expect(hairRegistry).toMatchObject({ tier: "public" });
      const fetchMock = vi.mocked(fetch);
      fetchMock.mockClear();
      try {
        await db
          .update(schema.assetRegistry)
          .set({ tier: "gm" })
          .where(eq(schema.assetRegistry.id, hairRegistry!.id));
        const targetCatalog = await app.inject({
          method: "GET",
          url: `/creator/catalog.json?characterId=${editedCharacter!.id}`,
          headers: gmHeaders,
        });
        expect(targetCatalog.statusCode).toBe(200);
        expect(
          (
            targetCatalog.json() as {
              items: Record<string, { policy: { selectable: boolean; reason: string | null } }>;
            }
          ).items.hair_afro?.policy,
        ).toMatchObject({ selectable: false, reason: "tier-gm" });

        const deniedSave = await app.inject({
          method: "POST",
          url: `/characters/${editedCharacter!.id}/appearance`,
          headers: { ...gmHeaders, "content-type": "application/json" },
          payload: {
            bodyType: "female",
            skinTint: "brown",
            layers: { hair: { stem: "hair_afro", color: hair.variants[0]! } },
            reason: "Should not bypass the player's asset tier",
            expectedAppearanceUpdatedAt: current.appearanceUpdatedAt,
          },
        });
        expect(deniedSave.statusCode).toBe(400);
        expect(deniedSave.body).toContain("GM only");

        fetchMock.mockResolvedValueOnce(
          new Response(Buffer.from("preview-png"), {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
        );
        const deniedPreview = await app.inject({
          method: "POST",
          url: `/characters/${editedCharacter!.id}/preview`,
          headers: { ...gmHeaders, "content-type": "application/json" },
          payload: {
            bodyType: "female",
            skinTint: "brown",
            layers: { hair: { stem: "hair_afro", color: hair.variants[0]! } },
          },
        });
        expect(deniedPreview.statusCode).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const previewRequest = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
          appearance: { layers: Record<string, unknown> };
        };
        expect(previewRequest.appearance.layers.hair).not.toMatchObject({ stem: "hair_afro" });

        const deniedThumbnail = await app.inject({
          method: "GET",
          url: `/creator/item-preview?${new URLSearchParams({
            characterId: editedCharacter!.id,
            stem: "hair_afro",
            bodyType: "female",
            color: hair.variants[0]!,
            skinTint: "brown",
          })}`,
          headers: gmHeaders,
        });
        expect(deniedThumbnail.statusCode).toBe(404);
        expect(deniedThumbnail.body).toBe("no preview");
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } finally {
        await db
          .update(schema.assetRegistry)
          .set({ tier: hairRegistry!.tier })
          .where(eq(schema.assetRegistry.id, hairRegistry!.id));
      }

      const preview = await app.inject({
        method: "POST",
        url: `/characters/${editedCharacter!.id}/preview`,
        headers: { ...gmHeaders, "content-type": "application/json" },
        payload: { bodyType: "female", skinTint: "brown", layers: {} },
      });
      expect([502, 504]).toContain(preview.statusCode);

      const reason = "Setup help <script>alert(1)</script>";
      const saved = await app.inject({
        method: "POST",
        url: `/characters/${editedCharacter!.id}/appearance`,
        headers: { ...gmHeaders, "content-type": "application/json" },
        payload: {
          bodyType: "female",
          skinTint: "brown",
          layers: { hair: { stem: "hair_afro", color: hair.variants[0]! } },
          reason,
          expectedAppearanceUpdatedAt: current.appearanceUpdatedAt,
        },
      });
      expect(saved.statusCode).toBe(302);

      const persisted = await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, editedCharacter!.id),
      });
      expect(persisted).toMatchObject({ bodyType: "female", skinTint: "brown" });
      expect((persisted!.layers as { hair: { stem: string; color: string } }).hair).toEqual({
        stem: "hair_afro",
        color: hair.variants[0]!,
      });
      expect(
        await db.query.playerCharacterSelections.findFirst({
          where: eq(schema.playerCharacterSelections.playerId, gm!.id),
        }),
      ).toBeUndefined();

      const audits = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, target!.id),
          eq(schema.playerAdminAudit.action, STAFF_APPEARANCE_AUDIT_ACTION),
        ),
      });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        actorPlayerId: gm!.id,
        outcome: "succeeded",
        reason,
        before: { characterId: editedCharacter!.id },
        after: {
          characterId: editedCharacter!.id,
          changeKind: "edit",
          appearanceUpdatedAt: persisted!.updatedAt.toISOString(),
        },
      });

      const ownerSave = await app.inject({
        method: "POST",
        url: `/characters/${editedCharacter!.id}/appearance`,
        headers: { ...targetHeaders, "content-type": "application/json" },
        payload: { bodyType: "male", skinTint: "olive", layers: {} },
      });
      expect(ownerSave.statusCode).toBe(302);
      const ownerAppearance = await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, editedCharacter!.id),
      });
      expect(ownerAppearance!.updatedAt.getTime()).toBeGreaterThan(persisted!.updatedAt.getTime());
      await expect(
        db.query.playerAdminAudit.findMany({
          where: and(
            eq(schema.playerAdminAudit.targetPlayerId, target!.id),
            eq(schema.playerAdminAudit.action, STAFF_APPEARANCE_AUDIT_ACTION),
          ),
        }),
      ).resolves.toHaveLength(1);
    });

    it("refuses missing and blank GM appearance reasons without writing", async () => {
      const nonce = crypto.randomUUID();
      const gmSub = `appearance-reason-gm-${nonce}`;
      const gmHeaders = {
        ...TEST_PROXY_ASSERTION_HEADERS,
        "x-authentik-uid": gmSub,
        "x-authentik-email": `${gmSub}@example.test`,
        "x-authentik-username": "Appearance reason GM",
        origin: config.appExternalUrl,
      };
      const [gm, target] = await db
        .insert(schema.players)
        .values([
          {
            authentikSub: gmSub,
            email: `${gmSub}@example.test`,
            displayName: "Appearance reason GM",
            isGm: true,
          },
          {
            authentikSub: `appearance-reason-target-${nonce}`,
            email: `appearance-reason-target-${nonce}@example.test`,
            displayName: "Appearance reason target",
          },
        ])
        .returning();
      const [character] = await db
        .insert(schema.characters)
        .values({ playerId: target!.id, name: "Reason protected" })
        .returning();
      const initialUpdatedAt = new Date("2026-08-15T12:00:00.000Z");
      await db.insert(schema.characterAppearance).values({
        characterId: character!.id,
        bodyBase: "human",
        bodyType: "male",
        skinTint: "light",
        layers: {},
        paletteClass: "wasteland_grime",
        matchesPhysrep: true,
        updatedAt: initialUpdatedAt,
      });
      const before = await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, character!.id),
      });
      const fetchMock = vi.mocked(fetch);
      fetchMock.mockClear();

      for (const suppliedReason of [undefined, "   "]) {
        const payload: Record<string, unknown> = {
          bodyType: "female",
          skinTint: "brown",
          layers: {},
          expectedAppearanceUpdatedAt: initialUpdatedAt.toISOString(),
        };
        if (suppliedReason !== undefined) payload.reason = suppliedReason;
        const response = await app.inject({
          method: "POST",
          url: `/characters/${character!.id}/appearance`,
          headers: { ...gmHeaders, "content-type": "application/json" },
          payload,
        });
        expect(response.statusCode).toBe(400);
      }

      expect(
        await db.query.characterAppearance.findFirst({
          where: eq(schema.characterAppearance.characterId, character!.id),
        }),
      ).toEqual(before);
      expect(fetchMock).not.toHaveBeenCalled();
      await expect(
        db.query.playerAdminAudit.findMany({
          where: and(
            eq(schema.playerAdminAudit.actorPlayerId, gm!.id),
            eq(schema.playerAdminAudit.action, STAFF_APPEARANCE_AUDIT_ACTION),
          ),
        }),
      ).resolves.toHaveLength(0);
    });

    it("renders the creator form with the phys-rep note", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/characters/${charId}/appearance`,
        headers,
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain("Customize appearance");
      expect(res.body).toContain("Green rot pallor."); // the game's phys-rep note (server-rendered)
      // The SPA shell: fetches the catalog + has the save control (Increment 2 P4).
      expect(res.body).toContain("/creator/catalog.json");
      expect(res.body).toContain('id="save"');
      // The 3-pane character creator:
      // the creator root, the region rail, and the browse pane are all present.
      expect(res.body).toContain('id="cx"');
      expect(res.body).toContain('id="rail"');
      expect(res.body).toContain('id="main"');
      expect(res.body).toContain('aria-label="Appearance sections and actions"');
      expect(res.body).toContain('aria-label="Appearance options"');
      expect(res.body).toContain('aria-label="Live appearance preview"');
      expect(res.body).toContain('aria-label="Facing direction"');
      expect(res.body).toContain('aria-label="Animation and zoom"');
      expect(res.body).toContain('role="status" aria-live="polite" aria-atomic="true"');
      expect(res.body).toContain('tabindex="-1"');
      expect(res.body).toContain('role="img" aria-label="Live character appearance preview"');
      expect(res.body).toContain('type="button">Save appearance</button>');
      expect(res.body).toContain('<body class="page-creator">');
      expect(res.body).toContain("THUMB_URL='/creator/item-preview'");
      expect(res.body).toContain("e.type='button'");
      expect(res.body).toContain("'aria-pressed'");
      expect(res.body).toContain("'data-control-key'");
      expect(res.body).toContain("'Search appearance items'");
      expect(res.body).toContain("focusedControlKey");
      expect(res.body).toContain("restoreControlFocus");
      expect(res.body).toContain("b.disabled=true");
      expect(res.body).toContain("undoButton.disabled=!hist.length");
      expect(res.body).toContain("renderSearch(m,entering)");
      expect(res.body).toContain("my!==seq||saving");
      expect(res.body).toContain("if(my===seq&&!saving)");
      expect(res.body).not.toContain("r.status===0");
      expect(res.body).toContain("b.appendChild(colorDot(hx))");
      expect(res.body).not.toContain("sq.style.background=hx");
      expect(res.body).toContain("'Favorites'");
      expect(res.body).toContain("'Randomize'");
      expect(res.body).toContain("'Reset'");
      expect(res.body).toContain("'Undo'");
      expect(res.body).not.toContain('id="help"');
      expect(res.body).toContain("Save failed. Try again.");
      const embeddedScript = /<script>([\s\S]*?)<\/script>/.exec(res.body)?.[1];
      expect(embeddedScript).toBeDefined();
      expect(() => new Function(embeddedScript!)).not.toThrow();
      expect(res.body).not.toContain("#1a1408");
      expect(res.body).not.toContain("#171d22");
      expect(res.body).not.toContain("#23303a");
      expect(res.body).toContain("Classic frame");
      expect(res.body).toContain("Curved frame");
      expect(res.body).toContain("Power frame");
      expect(res.body).toContain("Slim frame");
      expect(res.body).toContain("var BODIES=['male','female','muscular','teen'];");
      expect(res.body).not.toContain("'pregnant'");
      expect(res.body).not.toContain("'child'");
    });

    it("rejects removed frame options instead of accepting manual posts", async () => {
      const childSave = await save("bodyType=child&skinTint=olive");
      expect(childSave.statusCode).toBe(400);
      expect(childSave.body).toContain("Unsupported frame");

      const pregnantPreview = await app.inject({
        method: "POST",
        url: `/characters/${charId}/preview`,
        headers: { ...headers, "content-type": "application/json" },
        payload: { bodyType: "pregnant", skinTint: "olive" },
      });
      expect(pregnantPreview.statusCode).toBe(400);
    });

    it("writes appearance and flags deviation from the game's palette", async () => {
      // amber is offered but NOT in the game's allowedTints -> matchesPhysrep false
      const res = await save(
        "bodyType=female&skinTint=amber&torso_stem=torso_clothes_tshirt&torso_color=maroon" +
          "&legs_stem=legs_shorts&legs_color=charcoal&feet_stem=feet_boots_rim&feet_color=brown" +
          "&hair_stem=hair_afro&hair_color=black",
      );
      expect(res.statusCode).toBe(302);
      // The hermetic avatar-service failure above keeps this on the best-effort
      // pending path. The row is written regardless.
      expect(res.headers.location).toBe(`/characters/${charId}/appearance?saved=pending`);
      const row = await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, charId),
      });
      expect(row?.skinTint).toBe("amber");
      expect(row?.bodyType).toBe("female");
      expect(row?.matchesPhysrep).toBe(false);
      // typeName-keyed now: torso_clothes_tshirt lives under `clothes` (Increment 2 P2).
      expect((row?.layers as { clothes: { stem: string } }).clothes.stem).toBe(
        "torso_clothes_tshirt",
      );
      const character = await db.query.characters.findFirst({
        where: eq(schema.characters.id, charId),
      });
      const selection = await db.query.playerCharacterSelections.findFirst({
        where: eq(schema.playerCharacterSelections.playerId, character!.playerId),
      });
      expect(selection?.characterId).toBe(charId);
    });

    it("clears the deviation flag when the tint matches the game's palette", async () => {
      const res = await save("skinTint=olive&hair_stem=none");
      expect(res.statusCode).toBe(302);
      const row = await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, charId),
      });
      expect(row?.matchesPhysrep).toBe(true);
      // Nothing was selected (hair=none, no wardrobe fields) → no layers stored.
      expect((row?.layers as Record<string, unknown>).hair).toBeUndefined();
    });

    it("drops unknown/path-traversal stems from the post body (no injection)", async () => {
      await save("skinTint=olive&torso_stem=../../evil&torso_color=neon");
      const row = await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, charId),
      });
      // The evil stem is not a catalog item → dropped entirely; nothing reaches the row.
      const stored = JSON.stringify(row?.layers ?? {});
      expect(stored).not.toContain("evil");
      expect(stored).not.toContain("neon");
    });

    it("applies the marker body when the toggle is on, clears it when off", async () => {
      await save("skinTint=olive&show_markers=on");
      let row = await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, charId),
      });
      expect(row?.markerBody).toBe("undead_ribs");

      // Unchecked checkbox omits the field entirely -> marker cleared.
      await save("skinTint=olive");
      row = await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, charId),
      });
      expect(row?.markerBody).toBeNull();
    });
  });
}
