import {
  isProtectedAuthentikUser,
  type AuthentikSourceConnection,
  type AuthentikUser,
} from "../authentik/admin-client.ts";
import { homeOf, isVisitor } from "../identity.ts";
import { outsideIdentity } from "../outside-identity.ts";
import {
  authentikPlayerKey,
  platformPlayerKey,
  type IdentityLintFinding,
  type LoginProvenance,
  type PlatformPlayerSummary,
} from "./types.ts";

export function normalizeIdentityEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** Made by the game's own sign-in. */
export const isGameSignIn = ({ sourceSlug }: AuthentikSourceConnection): boolean =>
  sourceSlug === outsideIdentity()?.source.slug;

/** As staff read it. */
export const provenanceLabel = (provenance: LoginProvenance): string =>
  provenance === "game" ? (outsideIdentity()?.name ?? provenance) : provenance;

export function loginProvenanceFor(
  connections: readonly AuthentikSourceConnection[],
): Exclude<LoginProvenance, "platform-only"> {
  if (connections.some(isGameSignIn)) {
    return "game";
  }
  return connections.length > 0 ? "source" : "local";
}

function finding(
  code: IdentityLintFinding["code"],
  suffix: string,
  severity: IdentityLintFinding["severity"],
  title: string,
  detail: string,
  playerKeys: string[],
  repairKey: string | null,
): IdentityLintFinding {
  return {
    id: `${code}:${suffix}`,
    code,
    severity,
    title,
    detail,
    playerKeys,
    repairKey,
  };
}

/**
 * Cross-store identity lint. Authentik `type` is deliberately not used as login
 * provenance: source connections are the only authority for how a user logs in.
 */
export function buildIdentityLint(
  users: readonly AuthentikUser[],
  connections: readonly AuthentikSourceConnection[],
  players: readonly PlatformPlayerSummary[],
  options: { authentikComplete: boolean },
): IdentityLintFinding[] {
  const outside = outsideIdentity();
  const humanUsers = users.filter((user) => !isProtectedAuthentikUser(user));
  const allUserByPk = new Map(users.map((user) => [user.pk, user]));
  const userByPk = new Map(humanUsers.map((user) => [user.pk, user]));
  const userBySub = new Map<string, AuthentikUser>();
  for (const user of humanUsers) {
    userBySub.set(user.uid, user);
    userBySub.set(user.uuid, user);
  }
  const playerBySub = new Map(players.map((player) => [player.authentikSub, player]));
  const connectionsByUser = new Map<number, AuthentikSourceConnection[]>();
  const findings: IdentityLintFinding[] = [];

  for (const connection of connections) {
    const list = connectionsByUser.get(connection.userPk) ?? [];
    list.push(connection);
    connectionsByUser.set(connection.userPk, list);
    if (options.authentikComplete && !allUserByPk.has(connection.userPk)) {
      findings.push(
        finding(
          "orphan-source-connection",
          String(connection.pk),
          "danger",
          "Source connection has no human user",
          `${connection.sourceName} connection ${connection.pk} points to missing user ${connection.userPk}.`,
          [],
          null,
        ),
      );
    }
  }

  if (options.authentikComplete) {
    const usersByEmail = new Map<string, AuthentikUser[]>();
    for (const user of humanUsers) {
      const normalized = normalizeIdentityEmail(user.email);
      if (normalized) {
        const group = usersByEmail.get(normalized) ?? [];
        group.push(user);
        usersByEmail.set(normalized, group);
      }
      if (user.email && user.email !== normalized) {
        findings.push(
          finding(
            "email-not-normalized",
            String(user.pk),
            "warning",
            "Email is not canonical lowercase",
            `${user.name || user.username} has a case or whitespace variant that can split source matching.`,
            [authentikPlayerKey(user.pk)],
            authentikPlayerKey(user.pk),
          ),
        );
      }
      if (!playerBySub.has(user.uid) && !playerBySub.has(user.uuid)) {
        findings.push(
          finding(
            "authentik-without-platform",
            String(user.pk),
            "danger",
            "Authentik identity has no platform player",
            `${user.name || user.username} can authenticate but has no matching platform row.`,
            [authentikPlayerKey(user.pk)],
            authentikPlayerKey(user.pk),
          ),
        );
      }
    }

    for (const [email, group] of usersByEmail) {
      if (group.length < 2) continue;
      const keys = group.map((user) => authentikPlayerKey(user.pk));
      const survivorKey =
        group
          .map((user) => ({
            key: authentikPlayerKey(user.pk),
            player: playerBySub.get(user.uid) ?? playerBySub.get(user.uuid),
          }))
          .find((candidate) => candidate.player)?.key ??
        keys[0] ??
        null;
      const provenance = group
        .map((user) => provenanceLabel(loginProvenanceFor(connectionsByUser.get(user.pk) ?? [])))
        .join(" / ");
      findings.push(
        finding(
          "email-collision",
          encodeURIComponent(email),
          "danger",
          "Case-insensitive Authentik email collision",
          `${group.length} identities normalize to the same email (${provenance} login provenance).`,
          keys,
          survivorKey,
        ),
      );
    }

    for (const player of players) {
      // Guests from another world and visitors never have one.
      if (homeOf(player.authentikSub) || isVisitor(player)) continue;
      if (!userBySub.has(player.authentikSub)) {
        findings.push(
          finding(
            "platform-without-authentik",
            player.id,
            "danger",
            "Platform player has no Authentik identity",
            `${player.displayName} is keyed by ${player.authentikSub}, which Authentik did not return.`,
            [platformPlayerKey(player.id)],
            platformPlayerKey(player.id),
          ),
        );
      }
    }
  }

  for (const user of humanUsers) {
    const userConnections = connectionsByUser.get(user.pk) ?? [];
    const gameConnections = userConnections.filter(isGameSignIn);
    const authentikEmail = normalizeIdentityEmail(user.email);
    const sourceEmail = user.sourceEmail == null ? null : normalizeIdentityEmail(user.sourceEmail);
    if (gameConnections.length > 0 && sourceEmail !== null && sourceEmail !== authentikEmail) {
      findings.push(
        finding(
          "connected-email-mismatch",
          `source-${user.pk}`,
          "danger",
          `${outside?.name} source email differs from Authentik`,
          `The latest ${outside?.name} source email differs from the linked Authentik user email.`,
          [authentikPlayerKey(user.pk)],
          authentikPlayerKey(user.pk),
        ),
      );
    }
    const player = playerBySub.get(user.uid) ?? playerBySub.get(user.uuid);
    if (!player) continue;
    const platformEmail = normalizeIdentityEmail(player.email);
    if (gameConnections.length > 0 && platformEmail !== authentikEmail) {
      findings.push(
        finding(
          "connected-email-mismatch",
          `platform-${user.pk}`,
          "danger",
          "Platform email differs from Authentik",
          "The platform player email differs from the linked Authentik user email.",
          [authentikPlayerKey(user.pk)],
          authentikPlayerKey(user.pk),
        ),
      );
    }
    if (outside && player.outsideId !== null && gameConnections.length > 0) {
      const expected = outside.subject(player.outsideId);
      if (!gameConnections.some((connection) => connection.identifier === expected)) {
        findings.push(
          finding(
            "outside-connection-mismatch",
            String(user.pk),
            "danger",
            `${outside.name} login method points to a different ${outside.name} user`,
            `The platform expects ${outside.name} user ${player.outsideId}, but no source connection has identifier ${expected}.`,
            [authentikPlayerKey(user.pk)],
            authentikPlayerKey(user.pk),
          ),
        );
      }
    }
  }

  return findings.sort(
    (left, right) =>
      Number(right.severity === "danger") - Number(left.severity === "danger") ||
      left.title.localeCompare(right.title) ||
      left.id.localeCompare(right.id),
  );
}
