import type { FastifyInstance } from "fastify";
import { eq, schema, sql, type Db } from "@manytowns/db";
import { npcRuntimeAppearanceReturnHref } from "../../npc-runtime-return.ts";
import {
  avatarAuthorityTier,
  avatarEffectiveCacheComponent,
  avatarPolicyCacheComponent,
  avatarPolicyReasonLabel,
  overlayAvatarCatalog,
  projectEffectiveAvatarLayers,
  projectServedAvatarCatalog,
  type AvatarAssetTier,
  type AvatarProjectionReason,
  type AvatarRegistryRecord,
  type EffectiveAvatarProjection,
  type StoredAvatarLayers,
} from "../../asset-registry/index.ts";
import { loadAvatarRegistryRecords } from "../../asset-registry/repository.ts";
import { appearanceForDerive, appearancePredicateTags } from "../../appearance.ts";
import { setSelectedCharacter } from "../../character-selection.ts";
import type { ApiConfig } from "../../config.ts";
import type { LookGuide, PeopleRules } from "../../game/people.ts";
import { findOrCreatePlayer } from "../../identity.ts";
import { getCatalog, type ValidatedLayers } from "../../lpc-catalog.ts";
import {
  changeStaffCharacterAppearance,
  type CharacterAppearanceValues,
} from "../../player-management/appearance.ts";
import { platformPlayerKey } from "../../player-management/types.ts";
import { characterAvatarUrl, type AvatarVersion } from "../../woka.ts";
import { esc } from "../_layout.ts";
import { normalizeFrameType } from "./appearance-values.ts";
import { loadOwnedCharacter, sendCharacterNotFound } from "./character-access.ts";
import {
  AppearanceInputError,
  appearanceInputFromForm,
  creatorSelectionPolicy,
  materializeGeneratedAppearance,
  validatedItemPreviewInput,
  type CreatorItemPreviewQuery,
} from "./creator-input.ts";
import { fitted, offeredCatalog, offeredTints } from "./creator-fit.ts";
import { renderCreatorPage } from "./creator-presentation.ts";

async function loadStaffCharacter(db: Db, characterId: string) {
  return db.query.characters.findFirst({
    where: eq(schema.characters.id, characterId),
  });
}

async function loadCreatorCharacter(
  db: Db,
  actor: { id: string; isStaff: boolean; isGm: boolean },
  characterId: string,
  disguises: PeopleRules["disguises"],
) {
  const disguise = await disguises?.toEdit(actor.id, characterId);
  if (disguise) {
    return {
      ...disguise,
      isOwner: true,
      appearanceAuthority: avatarAuthorityTier(actor),
    };
  }
  if (!actor.isGm) {
    const character = await loadOwnedCharacter(db, actor.id, characterId);
    return character
      ? { character, isOwner: true, appearanceAuthority: avatarAuthorityTier(actor) }
      : null;
  }
  const character = await loadStaffCharacter(db, characterId);
  if (!character) return null;
  if (character.playerId === actor.id) {
    return { character, isOwner: true, appearanceAuthority: avatarAuthorityTier(actor) };
  }
  const owner = await db.query.players.findFirst({
    columns: { isStaff: true, isGm: true },
    where: eq(schema.players.id, character.playerId),
  });
  return owner
    ? { character, isOwner: false, appearanceAuthority: avatarAuthorityTier(owner) }
    : null;
}

function storedAvatarLayers(value: unknown): StoredAvatarLayers {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const layers: StoredAvatarLayers = {};
  for (const [slot, selection] of Object.entries(value)) {
    if (!selection || typeof selection !== "object" || Array.isArray(selection)) continue;
    const stem = (selection as Record<string, unknown>).stem;
    const color = (selection as Record<string, unknown>).color;
    if (typeof stem === "string" && typeof color === "string") {
      layers[slot] = { stem, color };
    }
  }
  return layers;
}

function projectionReasonLabel(reason: AvatarProjectionReason): string {
  switch (reason) {
    case "unknown-source":
      return "No longer in the current catalog";
    case "body-incompatible":
      return "Not available for this frame";
    case "predicate-unsatisfied":
      return "Required companion layer unavailable";
    case "slot-mismatch":
      return "Saved in a conflicting appearance slot";
    default:
      return avatarPolicyReasonLabel(reason);
  }
}

function projectionNotice(projection: EffectiveAvatarProjection): string {
  const receipts = [
    ...projection.replacements.map((replacement) => {
      const reason = esc(projectionReasonLabel(replacement.reason));
      return [
        `<p>Your saved ${esc(replacement.slot)} choice `,
        `<code>${esc(replacement.requestedStem)}</code> is temporarily unavailable — `,
        `showing <code>${esc(replacement.effectiveStem)}</code> (${reason}).</p>`,
      ].join("");
    }),
    ...projection.dropped.map((drop) => {
      const reason = esc(projectionReasonLabel(drop.reason));
      return [
        `<p>Your saved ${esc(drop.slot)} choice `,
        `<code>${esc(drop.requestedStem)}</code> is temporarily unavailable — `,
        `no replacement can be shown (${reason}).</p>`,
      ].join("");
    }),
  ];
  if (receipts.length === 0) return "";
  return [
    '<section class="err-note" role="status" aria-label="Saved appearance adjustments">',
    "<p><b>Your saved appearance has temporary adjustments.</b></p>",
    receipts.join(""),
    "<p>Your saved choices have not changed.</p>",
    "</section>",
  ].join("");
}

const FIT_NOTICE = [
  '<section class="err-note" role="status" aria-label="Changed to fit">',
  "<p><b>Not everything you wore fits this character now.</b></p>",
  "<p>Below is a look that does. Save it to wear it, or change it first.</p>",
  "</section>",
].join("");

function insertNotice(page: string, notice: string): string {
  if (!notice) return page;
  const creatorRoot = '<div id="cx" class="cx">';
  return page.replace(creatorRoot, `${notice}\n      ${creatorRoot}`);
}

/**
 * Register on the parent viewer scope after its identity hook and shared form parser.
 */
export function registerCharacterCreatorRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  { characters, disguises }: Pick<PeopleRules, "characters" | "disguises">,
  /** Where the look editor leads back to. Default: the character's own page. */
  returnHref?: string,
): void {
  const guideFor = async (characterId: string) =>
    (await characters?.lookGuide?.(characterId, db)) ?? undefined;
  const avatarUrls = {
    avatarPublicUrl: config.avatarPublicUrl,
    avatarCacheSigningKey: config.avatarInternalToken,
  };
  /** Somebody's saved look, with only what fits them now. */
  const fittedLook = (
    appearance: typeof schema.characterAppearance.$inferSelect,
    lookGuide: LookGuide | undefined,
    registryRows: readonly AvatarRegistryRecord[],
    authority: AvatarAssetTier,
  ) => {
    const look = {
      ...appearance,
      bodyType: normalizeFrameType(appearance.bodyType) ?? "male",
      layers: storedAvatarLayers(appearance.layers) as ValidatedLayers,
    };
    const fit = fitted(
      look,
      lookGuide,
      creatorSelectionPolicy(overlayAvatarCatalog(getCatalog(), registryRows, authority)),
    );
    return { ...fit, isChanged: fit !== look };
  };
  const wokaUrl = (id: string, version?: AvatarVersion) =>
    characterAvatarUrl(id, avatarUrls, version);

  // ── Character creator ──────────────────────────────────────
  // The game may suggest a look (soft default); the player may deviate. Save
  // writes character_appearance; the WOKA re-derives on the next `pnpm gen`
  // (derive-and-assign seam) — the api can't shell the licensed tool.

  app.get<{ Params: { id: string }; Querystring: { created?: string; saved?: string } }>(
    "/characters/:id/appearance",
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const player = await findOrCreatePlayer(db, request.identity!, config);
      const access = await loadCreatorCharacter(db, player, request.params.id, disguises);
      if (!access) {
        return sendCharacterNotFound(reply, config, player.isStaff || player.isGm);
      }
      const { character, isOwner, appearanceAuthority } = access;

      const [lookGuide, appearance, registryRows] = await Promise.all([
        guideFor(character.id),
        db.query.characterAppearance.findFirst({
          where: eq(schema.characterAppearance.characterId, character.id),
        }),
        loadAvatarRegistryRecords(db),
      ]);
      const catalog = getCatalog();
      const authority = appearanceAuthority;
      const policyComponent = avatarPolicyCacheComponent(catalog, registryRows);
      const projection = appearance
        ? projectEffectiveAvatarLayers({
            catalog,
            registryRows,
            authority,
            storedLayers: storedAvatarLayers(appearance.layers),
            bodyType: appearance.bodyType,
            skinTint: appearance.skinTint,
            baseTags: appearancePredicateTags(appearance.bodyBase),
          })
        : null;
      const characterWokaUrl = wokaUrl(
        character.id,
        avatarEffectiveCacheComponent(appearance?.updatedAt, policyComponent, authority),
      );
      const page = renderCreatorPage(config, {
        characterId: character.id,
        characterName: character.name,
        ...(lookGuide?.label ? { label: lookGuide.label } : {}),
        characterWokaUrl,
        physrepNotes: lookGuide?.physrepNotes,
        created: request.query.created,
        saved: request.query.saved,
        returnHref: "returnHref" in access ? access.returnHref : returnHref,
        showStaffTools: player.isStaff || player.isGm,
        ...(!isOwner
          ? {
              staffEdit: {
                // A cast member's own page, when this character is one: a GM
                // arriving from the Cast board should not be dropped on the
                // Player management page for an NPC account.
                returnHref:
                  (await npcRuntimeAppearanceReturnHref(db, character.id)) ??
                  `/manager/players/${encodeURIComponent(platformPlayerKey(character.playerId))}`,
              },
            }
          : {}),
      });
      return reply
        .header("Cache-Control", "private, no-store")
        .type("text/html")
        .send(
          insertNotice(
            page,
            appearance && fittedLook(appearance, lookGuide, registryRows, authority).isChanged
              ? FIT_NOTICE
              : projection
                ? projectionNotice(projection)
                : "",
          ),
        );
    },
  );

  app.post<{ Params: { id: string } }>("/characters/:id/appearance", async (request, reply) => {
    const player = await findOrCreatePlayer(db, request.identity!, config);
    const access = await loadCreatorCharacter(db, player, request.params.id, disguises);
    if (!access) return sendCharacterNotFound(reply, config, player.isStaff || player.isGm);
    const { character, isOwner, appearanceAuthority } = access;

    const [lookGuide, registryRows, storedAppearance] = await Promise.all([
      guideFor(character.id),
      loadAvatarRegistryRecords(db),
      db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, character.id),
      }),
    ]);
    const authority = appearanceAuthority;
    const selectionPolicy = creatorSelectionPolicy(
      overlayAvatarCatalog(getCatalog(), registryRows, authority),
      storedAppearance?.layers,
    );
    const b = (request.body ?? {}) as Record<string, unknown>;
    let input: ReturnType<typeof appearanceInputFromForm>;
    try {
      input = appearanceInputFromForm(b, lookGuide, selectionPolicy);
    } catch (error) {
      if (error instanceof AppearanceInputError) return reply.code(400).send(error.message);
      throw error;
    }
    const { bodyType, bodyBase, skinTint, layers, markerBody, matchesPhysrep } = input;
    const effectiveLayers = projectEffectiveAvatarLayers({
      catalog: getCatalog(),
      registryRows,
      authority,
      storedLayers: layers,
      bodyType,
      skinTint,
      baseTags: appearancePredicateTags(bodyBase),
    }).layers;

    const values: CharacterAppearanceValues = {
      bodyBase,
      bodyType,
      skinTint,
      layers,
      paletteClass: lookGuide?.paletteClass ?? "wasteland_grime",
      matchesPhysrep,
      markerBody,
    };
    if (isOwner) {
      const requestedUpdatedAt = new Date();
      await db
        .insert(schema.characterAppearance)
        .values({ characterId: character.id, ...values, updatedAt: requestedUpdatedAt })
        .onConflictDoUpdate({
          target: schema.characterAppearance.characterId,
          set: {
            ...values,
            // A sheet notice is keyed to the exact staff-written revision. Make
            // every later owner save advance it, even inside the same millisecond.
            updatedAt: sql<Date>`GREATEST(
              ${schema.characterAppearance.updatedAt} + INTERVAL '1 millisecond',
              ${requestedUpdatedAt}
            )`,
          },
        });
      await setSelectedCharacter(db, player.id, character.id);
    } else {
      const result = await changeStaffCharacterAppearance(db, {
        actorPlayerId: player.id,
        characterId: character.id,
        expectedTargetPlayerId: character.playerId,
        reason: typeof b.reason === "string" ? b.reason : "",
        change: {
          kind: "edit",
          values,
          expectedAppearanceUpdatedAt:
            typeof b.expectedAppearanceUpdatedAt === "string"
              ? b.expectedAppearanceUpdatedAt
              : null,
        },
      });
      if (!result.ok) return reply.code(result.statusCode).send(result.message);
    }

    // Live derive: render the WOKA now so the avatar is ready on the
    // next room join. Best-effort — the avatar service self-heals STALE (not
    // just missing) sprites on GET, so a failed derive here is corrected on
    // the next room join. We just report it honestly ("still rendering")
    // rather than claiming success unconditionally.
    let derived = false;
    try {
      const res = await fetch(`${config.avatarDeriveUrl}/derive`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: config.avatarInternalToken,
        },
        body: JSON.stringify({
          characterId: character.id,
          appearance: appearanceForDerive({
            bodyType,
            bodyBase,
            skinTint,
            layers: effectiveLayers,
            // markerBody MUST be included: the derive-service self-heal hashes
            // the full row (with markerBody) to detect staleness, so dropping
            // it here made every marker character's hash mismatch (re-derive on
            // every GET) AND rendered the eager sprite without the marker while
            // the lazy one had it. appearance.ts promises no drift — honour it.
            markerBody,
          }),
        }),
        signal: AbortSignal.timeout(15000),
      });
      derived = res.ok;
    } catch {
      // stale/missing self-heal covers it on the next avatar GET
    }

    return reply.redirect(
      `/characters/${character.id}/appearance?saved=${derived ? "1" : "pending"}`,
    );
  });

  // Live preview (Increment 1): composite the UNSAVED selections and return the
  // sprite. Authed + owner-or-GM creator access, same as save. No DB write — only
  // Save persists. Preview applies the effective fallback cascade;
  // Save remains strict and rejects newly submitted unavailable selections.
  app.post<{ Params: { id: string } }>("/characters/:id/preview", async (request, reply) => {
    const player = await findOrCreatePlayer(db, request.identity!, config);
    const access = await loadCreatorCharacter(db, player, request.params.id, disguises);
    if (!access) return sendCharacterNotFound(reply, config, player.isStaff || player.isGm);
    const { character, appearanceAuthority } = access;

    const [lookGuide, registryRows] = await Promise.all([
      guideFor(character.id),
      loadAvatarRegistryRecords(db),
    ]);
    const b = (request.body ?? {}) as Record<string, string>;
    let input: ReturnType<typeof appearanceInputFromForm>;
    try {
      const { isSelectable } = creatorSelectionPolicy(
        overlayAvatarCatalog(getCatalog(), registryRows, appearanceAuthority),
      );
      input = appearanceInputFromForm(b, lookGuide, undefined, isSelectable);
    } catch (error) {
      if (error instanceof AppearanceInputError) return reply.code(400).send(error.message);
      throw error;
    }
    const { bodyType, bodyBase, skinTint, layers, markerBody } = input;
    const effectiveLayers = projectEffectiveAvatarLayers({
      catalog: getCatalog(),
      registryRows,
      authority: appearanceAuthority,
      storedLayers: layers,
      bodyType,
      skinTint,
      baseTags: appearancePredicateTags(bodyBase),
    }).layers;

    try {
      const res = await fetch(`${config.avatarDeriveUrl}/preview`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: config.avatarInternalToken,
        },
        body: JSON.stringify({
          appearance: appearanceForDerive({
            bodyType,
            bodyBase,
            skinTint,
            layers: effectiveLayers,
            markerBody,
          }),
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return reply.code(502).send("preview failed");
      const png = Buffer.from(await res.arrayBuffer());
      return reply.type("image/png").header("cache-control", "no-store").send(png);
    } catch {
      return reply.code(504).send("preview timeout");
    }
  });

  // ── Creator SPA data endpoints (Increment 2 P2) ──
  // The character's current appearance + what the game suggests, for SPA pre-select.
  app.get<{ Params: { id: string } }>("/characters/:id/appearance.json", async (request, reply) => {
    reply.header("cache-control", "private, no-store");
    const player = await findOrCreatePlayer(db, request.identity!, config);
    const access = await loadCreatorCharacter(db, player, request.params.id, disguises);
    if (!access) return reply.code(404).send({ error: "not found" });
    const { character, appearanceAuthority } = access;
    const [appearance, lookGuide, registryRows] = await Promise.all([
      db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, character.id),
      }),
      guideFor(character.id),
      loadAvatarRegistryRecords(db),
    ]);
    const initialAppearance =
      (appearance && fittedLook(appearance, lookGuide, registryRows, appearanceAuthority)) ??
      materializeGeneratedAppearance({
        seed: character.id,
        policy: "starter",
        bodyType: "male",
        ...(lookGuide ? { lookGuide } : {}),
        registryRows,
        authority: appearanceAuthority,
        onOmittedSlot: (slot) => {
          request.log.warn(
            {
              event: "generated-appearance-slot-omitted",
              characterId: character.id,
              policy: "starter",
              bodyType: "male",
              slot,
            },
            "Generated starter appearance omitted an empty slot.",
          );
        },
      });
    return reply.header("cache-control", "private, no-store").send({
      bodyType: normalizeFrameType(initialAppearance.bodyType) ?? "male",
      bodyBase: initialAppearance.bodyBase,
      skinTint: initialAppearance.skinTint,
      layers: initialAppearance.layers,
      markerBody: initialAppearance.markerBody ?? null,
      tints: offeredTints(lookGuide),
      appearanceUpdatedAt: appearance?.updatedAt.toISOString() ?? null,
      lookGuide: lookGuide
        ? {
            defaultTint: lookGuide.defaultTint,
            allowedTints: lookGuide.allowedTints,
            markerBody: lookGuide.markerBody,
          }
        : null,
    });
  });

  // Request-local catalog projection. The immutable source facts stay intact while
  // editable presentation metadata and character-owner selectability are overlaid.
  app.get<{ Querystring: { characterId?: string } }>(
    "/creator/catalog.json",
    async (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const player = await findOrCreatePlayer(db, request.identity!, config);
      const access =
        typeof request.query.characterId === "string"
          ? await loadCreatorCharacter(db, player, request.query.characterId, disguises)
          : null;
      if (request.query.characterId && !access) {
        return reply.code(404).send({ error: "not found" });
      }
      const [registryRows, lookGuide] = await Promise.all([
        loadAvatarRegistryRecords(db),
        access ? guideFor(access.character.id) : undefined,
      ]);
      const served = projectServedAvatarCatalog(
        getCatalog(),
        registryRows,
        access?.appearanceAuthority ?? avatarAuthorityTier(player),
      );
      return reply
        .header("cache-control", "private, no-store")
        .send(offeredCatalog(served, lookGuide));
    },
  );

  // Auth-gated thumbnail proxy. The avatar compositor's preview endpoints are
  // internal-token-only; validate the selection against the same catalog used
  // by appearance saves before forwarding it.
  app.get<{ Querystring: CreatorItemPreviewQuery & { characterId?: string } }>(
    "/creator/item-preview",
    async (request, reply) => {
      // The decision below may be character-specific. Apply this before every
      // early return so one character's denial cannot be cached for another.
      reply.header("cache-control", "private, no-store");
      const player = await findOrCreatePlayer(db, request.identity!, config);
      const access =
        typeof request.query.characterId === "string"
          ? await loadCreatorCharacter(db, player, request.query.characterId, disguises)
          : null;
      if (request.query.characterId && !access) return reply.code(404).send("no preview");
      const [registryRows, lookGuide] = await Promise.all([
        loadAvatarRegistryRecords(db),
        access ? guideFor(access.character.id) : undefined,
      ]);
      const selectionPolicy = creatorSelectionPolicy(
        overlayAvatarCatalog(
          getCatalog(),
          registryRows,
          access?.appearanceAuthority ?? avatarAuthorityTier(player),
        ),
      );
      const input = validatedItemPreviewInput(request.query, selectionPolicy, lookGuide);
      if (!input) return reply.code(404).send("no preview");
      const query = new URLSearchParams({
        stem: input.stem,
        bodyType: input.bodyType,
        color: input.color,
        skinTint: input.skinTint,
        size: String(input.size),
      });
      try {
        const response = await fetch(`${config.avatarDeriveUrl}/item-preview?${query}`, {
          headers: { authorization: config.avatarInternalToken },
          signal: AbortSignal.timeout(10000),
        });
        if (response.status === 404) return reply.code(404).send("no preview");
        if (!response.ok) return reply.code(502).send("preview failed");
        return reply.type("image/png").send(Buffer.from(await response.arrayBuffer()));
      } catch {
        return reply.code(504).send("preview timeout");
      }
    },
  );
}
