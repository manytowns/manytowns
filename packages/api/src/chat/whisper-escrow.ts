/**
 * Consent-gated whisper escrow (owner decision 2026-08-11: option C with
 * break-glass). Relayed whispers are stored ENCRYPTED and are unreadable by
 * default — including by staff browsing the database. A thread becomes
 * staff-readable only through one of two audited paths:
 *
 *   - `report`: a PARTICIPANT files a report naming the conversation. Their own
 *     consent unseals that thread for triage.
 *   - `break_glass`: the owner-only emergency unseal, always actor-attributed
 *     and written loudly to the registry audit surface by its route.
 *
 * Unreported rows age out unread at `expiresAt` (the retention sweep), and the
 * database triggers (migration 0039) enforce one-shot unseals, immutable
 * content, and expired-only deletes independently of this module.
 *
 * Key handling: one AES-256-GCM key per row, derived by HKDF from the host
 * secret plus that row's random salt. The database alone is never sufficient to
 * read a whisper; an attacker needs the host secret too.
 *
 * Secrets are VERSIONED. Each row records which version sealed it, and the
 * service carries a keyring: one current version for new rows, plus every
 * older version still needed to read. Without this, rotating the host secret
 * would silently and permanently orphan every escrowed whisper — including one
 * a participant later attaches to a report, which is precisely when it matters
 * most. Rotation is routine here, so the coupling had to go.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { and, desc, eq, isNull, or, schema, sql, type Db } from "@manytowns/db";

const HKDF_INFO = "dystopia-online:whisper-escrow:aes-256-gcm:v1";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const SALT_BYTES = 16;
/** The consent window: unreported whispers are deleted unread after this. */
export const WHISPER_RETENTION_DAYS = 30;
export const MAX_WHISPER_BODY = 400;
const PAIR_LINES = 30;

function rowKey(secret: string, salt: Buffer): Buffer {
  return Buffer.from(hkdfSync("sha256", Buffer.from(secret, "utf8"), salt, HKDF_INFO, KEY_BYTES));
}

/**
 * Which secret seals new rows, and which secrets can still open old ones.
 *
 * `secrets` MUST contain `current`; construction rejects a keyring that cannot
 * seal, because the failure would otherwise surface as unreadable whispers
 * long after the deploy that caused it.
 */
export interface WhisperKeyring {
  current: number;
  secrets: ReadonlyMap<number, string>;
}

/** The un-rotated case: one secret, version 1 — what every row carries today. */
export function singleWhisperKeyring(secret: string): WhisperKeyring {
  return { current: 1, secrets: new Map([[1, secret]]) };
}

export class WhisperKeyringError extends Error {}

export function assertUsableKeyring(keyring: WhisperKeyring): void {
  if (!Number.isInteger(keyring.current) || keyring.current < 1) {
    throw new WhisperKeyringError(`whisper key version must be a positive integer`);
  }
  const secret = keyring.secrets.get(keyring.current);
  if (!secret) {
    throw new WhisperKeyringError(
      `whisper keyring has no secret for its current version ${keyring.current}`,
    );
  }
  for (const [version, value] of keyring.secrets) {
    if (!Number.isInteger(version) || version < 1) {
      throw new WhisperKeyringError(`whisper key version must be a positive integer`);
    }
    if (!value) throw new WhisperKeyringError(`whisper key version ${version} has an empty secret`);
  }
}

export interface SealedWhisper {
  ciphertext: string;
  nonce: string;
  keySalt: string;
}

/** Encrypt one whisper body. The GCM tag is appended to the ciphertext. */
export function sealWhisper(secret: string, body: string): SealedWhisper {
  const salt = randomBytes(SALT_BYTES);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", rowKey(secret, salt), nonce);
  const enc = Buffer.concat([
    cipher.update(body.slice(0, MAX_WHISPER_BODY), "utf8"),
    cipher.final(),
  ]);
  return {
    ciphertext: Buffer.concat([enc, cipher.getAuthTag()]).toString("base64"),
    nonce: nonce.toString("base64"),
    keySalt: salt.toString("base64"),
  };
}

/** Decrypt one escrowed whisper, or null when the row/secret does not verify. */
export function openWhisper(secret: string, sealed: SealedWhisper): string | null {
  try {
    const raw = Buffer.from(sealed.ciphertext, "base64");
    if (raw.length < 17) return null;
    const tag = raw.subarray(raw.length - 16);
    const body = raw.subarray(0, raw.length - 16);
    const decipher = createDecipheriv(
      "aes-256-gcm",
      rowKey(secret, Buffer.from(sealed.keySalt, "base64")),
      Buffer.from(sealed.nonce, "base64"),
    );
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/**
 * Conversation identity: the sorted participant pair plus the UTC day. Sorting
 * makes the key direction-independent (one thread per pair per day regardless
 * of who spoke first), and the day bound keeps an unseal scoped to the reported
 * conversation instead of a pair's entire history.
 */
export function whisperThreadKey(playerA: string, playerB: string, at: Date): string {
  const [first, second] = [playerA, playerB].sort();
  return `${first}|${second}|${at.toISOString().slice(0, 10)}`;
}

/** What the two were called in a private out-of-character conversation. */
export interface PrivateNames {
  sender: string;
  recipient: string;
}

/**
 * A private out-of-character conversation, kept apart from what the same two
 * whispered in character that day: reporting one doesn't open the other.
 */
export function privateThreadKey(playerA: string, playerB: string, at: Date): string {
  return `ooc|${whisperThreadKey(playerA, playerB, at)}`;
}

export interface PrivateMessage {
  id: string;
  senderPlayerId: string;
  recipientPlayerId: string;
  names: PrivateNames;
  body: string;
  at: Date;
}

export interface WhisperEscrowService {
  /** With `names` it is a private out-of-character message, which its two people can read back. */
  record(input: {
    senderPlayerId: string;
    recipientPlayerId: string;
    body: string;
    at: Date;
    names?: PrivateNames;
  }): Promise<void>;
  /** The newest private messages to and from this player, oldest first. Never a whisper. */
  readOwnPrivate(playerId: string, limit: number): Promise<PrivateMessage[]>;
  /** What these two whispered to each other since then, oldest first. For the two alone. */
  readPair(
    pair: readonly [playerA: string, playerB: string],
    since: Date,
  ): Promise<Array<{ senderPlayerId: string; body: string }>>;
  /**
   * Participant consent: unseal ONE reported conversation — a single
   * threadKey (pair + day) that the reporter must themselves be part of.
   *
   * Deliberately narrow in BOTH directions. A report must not expose the
   * reporter's conversations with other people, and it must not expose the
   * counterparty's messages from unrelated days: they never consented, and an
   * unseal is permanent (the trigger blocks re-sealing). Reporting several
   * days means unsealing several threads, each an explicit act.
   *
   * Returns 0 when the reporter is not a participant in that thread — the
   * service refuses rather than trusting its caller (see the route).
   */
  unsealForReport(input: {
    reporterPlayerId: string;
    threadKey: string;
    reportId: string;
    at: Date;
  }): Promise<number>;
  /** Owner-only emergency unseal of one thread. The CALLER must audit it. */
  breakGlass(input: { threadKey: string; actorPlayerId: string; at: Date }): Promise<number>;
  /** Read an UNSEALED thread's plaintext. Sealed rows are never returned. */
  readUnsealed(threadKey: string): Promise<
    Array<{
      senderPlayerId: string;
      recipientPlayerId: string;
      body: string;
      createdAt: Date;
      unsealKind: string;
    }>
  >;
  /**
   * Retention sweep: delete rows past their window. Expiry is evaluated by the
   * DATABASE clock, matching migration 0039's delete guard exactly — an
   * app/DB clock skew must never make the sweep attempt an illegal delete
   * (the trigger would abort the whole sweep) or silently skip due rows.
   */
  sweepExpired(): Promise<number>;
}

export function createWhisperEscrowService(db: Db, keyring: WhisperKeyring): WhisperEscrowService {
  assertUsableKeyring(keyring);
  const sealingSecret = keyring.secrets.get(keyring.current)!;
  /** Open with the secret that SEALED this row, not the current one. */
  const open = (row: SealedWhisper & { keyVersion: number }): string | null => {
    const secret = keyring.secrets.get(row.keyVersion);
    return secret ? openWhisper(secret, row) : null;
  };
  return {
    async record({ senderPlayerId, recipientPlayerId, body, at, names }) {
      const sealed = sealWhisper(sealingSecret, body);
      const expiresAt = new Date(at.getTime() + WHISPER_RETENTION_DAYS * 86_400_000);
      await db.insert(schema.whisperEscrow).values({
        threadKey: (names ? privateThreadKey : whisperThreadKey)(
          senderPlayerId,
          recipientPlayerId,
          at,
        ),
        senderPlayerId,
        recipientPlayerId,
        senderName: names?.sender,
        recipientName: names?.recipient,
        ciphertext: sealed.ciphertext,
        nonce: sealed.nonce,
        keySalt: sealed.keySalt,
        keyVersion: keyring.current,
        createdAt: at,
        expiresAt,
      });
    },

    async readOwnPrivate(playerId, limit) {
      const rows = await db
        .select()
        .from(schema.whisperEscrow)
        .where(
          and(
            sql`${schema.whisperEscrow.senderName} IS NOT NULL`,
            sql`${schema.whisperEscrow.expiresAt} > now()`,
            or(
              eq(schema.whisperEscrow.senderPlayerId, playerId),
              eq(schema.whisperEscrow.recipientPlayerId, playerId),
            ),
          ),
        )
        .orderBy(desc(schema.whisperEscrow.id))
        .limit(limit);
      return rows.reverse().map((row) => ({
        id: String(row.id),
        senderPlayerId: row.senderPlayerId,
        recipientPlayerId: row.recipientPlayerId,
        names: { sender: row.senderName!, recipient: row.recipientName! },
        body: open(row) ?? "This message can't be read any more.",
        at: row.createdAt,
      }));
    },

    async readPair([one, other], since) {
      const { whisperEscrow } = schema;
      const sent = (from: string, to: string) =>
        and(eq(whisperEscrow.senderPlayerId, from), eq(whisperEscrow.recipientPlayerId, to));
      const rows = await db
        .select()
        .from(whisperEscrow)
        .where(
          and(
            isNull(whisperEscrow.senderName),
            sql`${whisperEscrow.createdAt} >= ${since.toISOString()}::timestamptz`,
            or(sent(one, other), sent(other, one)),
          ),
        )
        .orderBy(desc(whisperEscrow.id))
        .limit(PAIR_LINES);
      return rows.reverse().flatMap((row) => {
        const body = open(row);
        return body === null ? [] : [{ senderPlayerId: row.senderPlayerId, body }];
      });
    },

    async unsealForReport({ reporterPlayerId, threadKey, reportId, at }) {
      // ONE thread (pair + day), still-sealed rows only, and ONLY if the
      // reporter is themselves a participant — the consent that justifies the
      // unseal is theirs to give, so the service verifies it here rather than
      // trusting the caller's arithmetic.
      const rows = await db
        .update(schema.whisperEscrow)
        .set({
          unsealedAt: at,
          unsealKind: "report",
          unsealReportId: reportId,
          unsealedByPlayerId: reporterPlayerId,
        })
        .where(
          and(
            eq(schema.whisperEscrow.threadKey, threadKey),
            isNull(schema.whisperEscrow.unsealedAt),
            sql`(
              ${schema.whisperEscrow.senderPlayerId} = ${reporterPlayerId}
              OR ${schema.whisperEscrow.recipientPlayerId} = ${reporterPlayerId}
            )`,
          ),
        )
        .returning({ id: schema.whisperEscrow.id });
      return rows.length;
    },

    async breakGlass({ threadKey, actorPlayerId, at }) {
      const rows = await db
        .update(schema.whisperEscrow)
        .set({
          unsealedAt: at,
          unsealKind: "break_glass",
          unsealedByPlayerId: actorPlayerId,
        })
        .where(
          and(
            eq(schema.whisperEscrow.threadKey, threadKey),
            isNull(schema.whisperEscrow.unsealedAt),
          ),
        )
        .returning({ id: schema.whisperEscrow.id });
      return rows.length;
    },

    async readUnsealed(threadKey) {
      const rows = await db
        .select()
        .from(schema.whisperEscrow)
        .where(
          and(
            eq(schema.whisperEscrow.threadKey, threadKey),
            sql`${schema.whisperEscrow.unsealedAt} IS NOT NULL`,
          ),
        )
        .orderBy(desc(schema.whisperEscrow.createdAt));
      const out = [];
      for (const row of rows) {
        const body = open(row);
        // An undecryptable row is reported as such rather than skipped: silence
        // would read as "nothing was said". The two failures are named apart
        // because they need different fixes — a dropped keyring entry is an
        // operator error and recoverable; a mismatch is not.
        out.push({
          senderPlayerId: row.senderPlayerId,
          recipientPlayerId: row.recipientPlayerId,
          body:
            body ??
            (keyring.secrets.has(row.keyVersion)
              ? "[unreadable: escrow key mismatch]"
              : `[unreadable: no escrow key for version ${row.keyVersion}]`),
          createdAt: row.createdAt,
          unsealKind: row.unsealKind ?? "report",
        });
      }
      return out;
    },

    async sweepExpired() {
      // now() is the database's, deliberately: the delete trigger compares
      // against the same clock, so this can never ask for a row the trigger
      // will refuse. (`lte` is also not on the db package's exported operator
      // surface, so the comparison rides the sql template either way.)
      const rows = await db
        .delete(schema.whisperEscrow)
        .where(sql`${schema.whisperEscrow.expiresAt} <= now()`)
        .returning({ id: schema.whisperEscrow.id });
      return rows.length;
    },
  };
}
