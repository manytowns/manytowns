import { eq, isNotNull, schema, type Db } from "@manytowns/db";

export type ReleaseNoteRow = typeof schema.releaseNotes.$inferSelect & {
  /** Joined on the list read; absent on single-note lookups. */
  authoredByName?: string | null;
};

/**
 * Player-facing release notes.
 *
 * Deliberately independent of the release-gate tables: the api runtime is
 * REVOKED from every `release_*` gate table, so this feed is authored content
 * the api owns rather than a projection of the signed release record. The
 * version string is display data here, not an assertion about the ledger.
 */

export interface ReleaseNoteView {
  releaseVersion: string;
  title: string;
  body: string;
  publishedAt: string | null;
}

export const MAX_RELEASE_NOTE_TITLE = 120;
export const MAX_RELEASE_NOTE_BODY = 4_000;

/** A version as people read it: 0.10 for 0.10.0, and 0.10.1 stays as it is. */
export const shownVersion = (version: string): string =>
  version.trim().replace(/^(\d+\.\d+)\.0$/u, "$1");

/** Sortable key for a dotted version; unparseable versions sort last. */
export function releaseVersionSortKey(version: string): [number, number, number] {
  const match = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/u.exec(version.trim());
  if (!match) return [-1, -1, -1];
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Order by VERSION, never by publish time.
 *
 * The player-visible version label is the semver-max terminal release, not the
 * most recently finalized one, so ordering this feed by date would let the two
 * surfaces disagree after any out-of-order publish.
 */
export function orderNotesByVersion<T extends { releaseVersion: string }>(rows: T[]): T[] {
  return [...rows].sort((left, right) => {
    const a = releaseVersionSortKey(left.releaseVersion);
    const b = releaseVersionSortKey(right.releaseVersion);
    for (let index = 0; index < 3; index += 1) {
      if (a[index]! !== b[index]!) return b[index]! - a[index]!;
    }
    return right.releaseVersion.localeCompare(left.releaseVersion);
  });
}

export async function listPublishedReleaseNotes(
  db: Db,
  options: { limit: number },
): Promise<ReleaseNoteView[]> {
  // Select the window by VERSION, which means sorting before truncating.
  //
  // Applying LIMIT to a `published_at DESC` query and re-sorting the survivors
  // picks the window by DATE — so once there are more published notes than the
  // limit, backfilling older releases pushes the CURRENT release's note out of
  // the feed entirely and the "You are playing this" badge never renders. That
  // is the exact disagreement this module's ordering rule exists to prevent.
  //
  // The fetch is unbounded on purpose, matching listAllReleaseNotes below: this
  // table holds one staff-authored row per release version and is not writable
  // by players, so its size tracks the release count, not traffic.
  const rows = await db
    .select({
      releaseVersion: schema.releaseNotes.releaseVersion,
      title: schema.releaseNotes.title,
      body: schema.releaseNotes.body,
      publishedAt: schema.releaseNotes.publishedAt,
    })
    .from(schema.releaseNotes)
    .where(isNotNull(schema.releaseNotes.publishedAt));
  const limit = Math.min(100, Math.max(1, options.limit));
  return orderNotesByVersion(rows)
    .slice(0, limit)
    .map((row) => ({
      releaseVersion: row.releaseVersion,
      title: row.title,
      body: row.body,
      publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    }));
}

export async function listAllReleaseNotes(db: Db) {
  const rows = await db
    .select({
      note: schema.releaseNotes,
      authoredByName: schema.players.displayName,
    })
    .from(schema.releaseNotes)
    .leftJoin(schema.players, eq(schema.players.id, schema.releaseNotes.authoredByPlayerId));
  return orderNotesByVersion(rows.map((r) => ({ ...r.note, authoredByName: r.authoredByName })));
}

export async function findReleaseNote(db: Db, releaseVersion: string) {
  const [row] = await db
    .select()
    .from(schema.releaseNotes)
    .where(eq(schema.releaseNotes.releaseVersion, releaseVersion))
    .limit(1);
  return row ?? null;
}

export interface ReleaseNoteInput {
  releaseVersion: string;
  title: string;
  body: string;
  published: boolean;
  authoredByPlayerId: string;
}

export class ReleaseNoteInputError extends Error {}

/** Validate staff input at the boundary; bounds mirror the DB text columns. */
export function parseReleaseNoteInput(value: {
  releaseVersion?: unknown;
  title?: unknown;
  body?: unknown;
  published?: unknown;
  authoredByPlayerId: string;
}): ReleaseNoteInput {
  const releaseVersion = String(value.releaseVersion ?? "").trim();
  const title = String(value.title ?? "").trim();
  const body = String(value.body ?? "").trim();
  // Leading zeros are rejected: "01.2.3" is a DIFFERENT string from "1.2.3",
  // so it would occupy its own row, sort to the same key, and never match the
  // live version — the badge would silently never render for it.
  if (!/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/u.test(releaseVersion)) {
    throw new ReleaseNoteInputError("Version must be exactly x.y.z, for example 0.1.2.");
  }
  if (!title || title.length > MAX_RELEASE_NOTE_TITLE) {
    throw new ReleaseNoteInputError(
      `Give the release a headline of 1–${MAX_RELEASE_NOTE_TITLE} characters.`,
    );
  }
  if (!body || body.length > MAX_RELEASE_NOTE_BODY) {
    throw new ReleaseNoteInputError(
      `Write notes of 1–${MAX_RELEASE_NOTE_BODY} characters, in words players will recognize.`,
    );
  }
  return {
    releaseVersion,
    title,
    body,
    published: value.published === true,
    authoredByPlayerId: value.authoredByPlayerId,
  };
}

/** Create or replace the single row for a version; publishing is explicit. */
export async function upsertReleaseNote(db: Db, input: ReleaseNoteInput): Promise<void> {
  const now = new Date();
  const existing = await findReleaseNote(db, input.releaseVersion);
  // Re-publishing keeps the ORIGINAL publish moment: the feed's ordering and
  // "when players first saw this" must not shift on a later wording edit.
  const publishedAt = input.published ? (existing?.publishedAt ?? now) : null;
  if (existing) {
    await db
      .update(schema.releaseNotes)
      .set({
        // authoredByPlayerId is deliberately NOT updated: it is the only record
        // of who wrote a note players have already read. lastEditedByPlayerId
        // (3C) records who changed it, alongside updatedAt's when.
        title: input.title,
        body: input.body,
        publishedAt,
        lastEditedByPlayerId: input.authoredByPlayerId,
        updatedAt: now,
      })
      .where(eq(schema.releaseNotes.releaseVersion, input.releaseVersion));
    return;
  }
  await db.insert(schema.releaseNotes).values({
    releaseVersion: input.releaseVersion,
    title: input.title,
    body: input.body,
    publishedAt,
    authoredByPlayerId: input.authoredByPlayerId,
    lastEditedByPlayerId: input.authoredByPlayerId,
    createdAt: now,
    updatedAt: now,
  });
}
