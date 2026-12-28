import type { FastifyInstance } from "fastify";
import type { Db } from "@manytowns/db";
import {
  loadWorldPropRegistryPolicyRecord,
  loadWorldPropRegistryPolicyRecords,
} from "../asset-registry/prop-repository.ts";
import {
  assetAuthorityTier,
  evaluateWorldPropPolicy,
  projectWorldPropPolicy,
  projectWorldPropPolicyV2,
} from "../asset-registry/prop-policy.ts";
import {
  WORLD_PROP_COLLECTION_NAME,
  type WorldPropManifest,
} from "../asset-registry/prop-manifest.ts";
import type { ApiConfig } from "../config.ts";
import type { PropPresentationTaxonomy } from "../asset-registry/prop-taxonomy.ts";
import { findPlayerByIdentifier, findPlayerByGameUserUuid } from "../identity.ts";
import { roomTokenMatchesPlayer, verifyRoomToken } from "../room-token.ts";
import {
  mayPlaceArt,
  PLAYER_ART_COLLECTION_NAME,
  PLAYER_ART_PREFAB_PREFIX,
} from "../player-art.ts";
import { matchesSecret } from "../secret-equality.ts";

const ROOM_TOKEN_HEADER = "x-room-token";
const DECISION_SCHEMA = "prop-placement-decision@1" as const;
const MANIFEST_KEY = /^mt:[a-z0-9]+(?:-[a-z0-9]+)*:[A-Z0-9]+(?:_[A-Z0-9]+)*$/u;
const ART_KEY = new RegExp(`^${PLAYER_ART_PREFAB_PREFIX}[0-9a-f-]{36}$`, "u");
const REQUEST_KEYS = ["collectionName", "manifestKey", "playerIdentifier"] as const;

interface PlacementDecisionBody {
  collectionName?: unknown;
  manifestKey?: unknown;
  playerIdentifier?: unknown;
}

function validDecisionBody(
  value: unknown,
  formerName: string | undefined,
): value is {
  collectionName: string;
  manifestKey: string;
  playerIdentifier: string;
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const body = value as PlacementDecisionBody & Record<string, unknown>;
  const keys = Object.keys(body).sort();
  if (
    keys.length !== REQUEST_KEYS.length ||
    keys.some((key, index) => key !== [...REQUEST_KEYS].sort()[index])
  ) {
    return false;
  }
  return (
    typeof body.manifestKey === "string" &&
    (((body.collectionName === WORLD_PROP_COLLECTION_NAME || body.collectionName === formerName) &&
      MANIFEST_KEY.test(body.manifestKey)) ||
      (body.collectionName === PLAYER_ART_COLLECTION_NAME && ART_KEY.test(body.manifestKey))) &&
    typeof body.playerIdentifier === "string" &&
    body.playerIdentifier.length > 0 &&
    body.playerIdentifier.length <= 512 &&
    body.playerIdentifier === body.playerIdentifier.trim() &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(body.playerIdentifier)
  );
}

export function registerWorldPropPolicyRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  manifest: WorldPropManifest,
  taxonomy: PropPresentationTaxonomy,
  /** What maps of an older release call the props (MapRules.formerPropCollection). */
  formerName?: string,
): void {
  const manifestByKey = new Map(manifest.items.map((item) => [item.manifestKey, item]));

  async function policyContext(request: { headers: Record<string, unknown> }) {
    const payload = verifyRoomToken(
      request.headers[ROOM_TOKEN_HEADER],
      config.roomTokenSecret,
      Date.now(),
    );
    if (!payload) return null;
    const player = await findPlayerByIdentifier(db, payload.uid);
    if (!player || !roomTokenMatchesPlayer(payload, player)) return null;
    const rows = await loadWorldPropRegistryPolicyRecords(db);
    return { rows, authority: assetAuthorityTier(player) };
  }

  app.get("/editor-assets/prop-policy.json", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    reply.header("Vary", ROOM_TOKEN_HEADER);
    const context = await policyContext(request);
    if (!context) return reply.code(401).send({ error: "unauthorized" });
    return reply.code(200).send(projectWorldPropPolicy(manifest, context.rows, context.authority));
  });

  app.get("/editor-assets/prop-policy.v2.json", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    reply.header("Vary", ROOM_TOKEN_HEADER);
    const context = await policyContext(request);
    if (!context) return reply.code(401).send({ error: "unauthorized" });
    return reply
      .code(200)
      .send(projectWorldPropPolicyV2(manifest, context.rows, context.authority, taxonomy));
  });

  app.post<{ Body: unknown }>(
    "/internal/assets/props/placement-decision",
    { bodyLimit: 4 * 1024 },
    async (request, reply) => {
      if (
        !matchesSecret(request.headers.authorization, `Bearer ${config.assetPolicyInternalToken}`)
      ) {
        return reply.code(403).send({ error: "forbidden" });
      }
      if (!validDecisionBody(request.body, formerName)) {
        return reply.code(400).send({ error: "invalid_request" });
      }
      const body = request.body;
      const player = await findPlayerByGameUserUuid(db, body.playerIdentifier);
      if (!player || !player.identityActive || player.roomTokenReauthRequired) {
        return reply.code(403).send({ error: "denied" });
      }
      if (body.collectionName === PLAYER_ART_COLLECTION_NAME) {
        return (await mayPlaceArt(db, player, body.manifestKey))
          ? reply.code(200).send({ schemaVersion: DECISION_SCHEMA, allowed: true })
          : reply.code(403).send({ error: "denied" });
      }
      const row = await loadWorldPropRegistryPolicyRecord(db, body.manifestKey);
      const decision = evaluateWorldPropPolicy(
        row ?? null,
        manifestByKey.get(body.manifestKey) ?? null,
        assetAuthorityTier(player),
      );
      if (!decision.allowed) return reply.code(403).send({ error: "denied" });
      return reply.code(200).send({ schemaVersion: DECISION_SCHEMA, allowed: true });
    },
  );
}
