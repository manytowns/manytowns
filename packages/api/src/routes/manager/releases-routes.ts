import type { FastifyInstance, FastifyReply } from "fastify";
import type { Db } from "@manytowns/db";
import type { ApiConfig } from "../../config.ts";
import { managerLayout } from "./pages.ts";
import { renderReleasesPage, type ReleasesPageDraft } from "./releases-page.ts";
import type { LiveReleaseVersionResolver } from "../../live-release-version.ts";
import {
  findReleaseNote,
  listAllReleaseNotes,
  parseReleaseNoteInput,
  ReleaseNoteInputError,
  upsertReleaseNote,
} from "../../release-notes.ts";

/**
 * Staff release-notes authoring. Registered inside the manager scope, so it
 * inherits the staff gate (`request.staffPlayer`), the origin check, the
 * anti-framing headers, and the duplicate-key-preserving form parser.
 *
 * Writes are Post/Redirect/Get: a refresh after saving must not re-submit the
 * note, because "save" is an upsert that would silently overwrite a concurrent
 * edit by another staff member.
 */

interface ReleasesListQuery {
  version?: string | string[];
  saved?: string | string[];
  published?: unknown;
}

/** Fastify hands back an array for a repeated query key; `.trim()` on it threw a 500. */
function firstQueryValue(value: unknown): string | undefined {
  const entry = Array.isArray(value) ? value[0] : value;
  return typeof entry === "string" ? entry : undefined;
}

interface ReleasesSaveBody {
  releaseVersion?: string;
  title?: string;
  body?: string;
  published?: unknown;
  expectedUpdatedAt?: unknown;
}

function noStore(reply: FastifyReply): FastifyReply {
  return reply.header("Cache-Control", "no-store");
}

/**
 * Decide "publish to players" from the VALUE, never from key presence.
 *
 * An HTML checkbox omits the key when unchecked, so presence looked equivalent —
 * but this is a publish-to-every-player gate reached by a POST body, and
 * `published=0` or `{"published": false}` must not publish. Presence-only
 * decoding failed open on exactly those. The form submits value="1".
 */
const CHECKED_VALUES = new Set(["1", "true", "on", "yes"]);

function checked(value: unknown): boolean {
  // The manager parser preserves duplicate keys; require EVERY value to be an
  // affirmative STRING, so a mixed `published=1&published=0` cannot publish and
  // a non-string body value (JSON `false`, an object) cannot crash the handler.
  const values = value === undefined ? [] : Array.isArray(value) ? value : [value];
  return (
    values.length > 0 &&
    values.every(
      (entry) => typeof entry === "string" && CHECKED_VALUES.has(entry.trim().toLowerCase()),
    )
  );
}

export function registerReleasesRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  // REQUIRED, not defaulted: app.ts builds exactly one resolver so the staff page
  // and the player feed share a cache and can never disagree about what is live.
  // A constructing default made omission silently produce a SECOND resolver with
  // its own TTL — the disagreement the invariant forbids, with no compile error.
  resolveLiveVersion: LiveReleaseVersionResolver,
): void {
  const sendPage = async (
    reply: FastifyReply,
    options: {
      error?: string;
      draft?: ReleasesPageDraft;
      notice?: { saved: string; published: boolean };
      code?: number;
    } = {},
  ): Promise<FastifyReply> => {
    const [notes, live] = await Promise.all([listAllReleaseNotes(db), resolveLiveVersion()]);
    const body = renderReleasesPage(notes, {
      live,
      ...(options.error ? { error: options.error } : {}),
      ...(options.draft ? { draft: options.draft } : {}),
      ...(options.notice ? { notice: options.notice } : {}),
    });
    return noStore(reply)
      .code(options.code ?? 200)
      .type("text/html")
      .send(managerLayout(config, "Releases", body, { current: "releases" }));
  };

  app.get<{ Querystring: ReleasesListQuery }>("/releases", async (request, reply) => {
    // The version and its text must always travel together. Landing with no
    // ?version defaults to the live release — and if that release already has
    // notes, they load too, so the form can never present itself as an edit of
    // a saved note while holding an empty body that a save would commit.
    const requested = firstQueryValue(request.query.version)?.trim();
    const version = requested || (await resolveLiveVersion())?.releaseVersion;
    const existing = version ? await findReleaseNote(db, version) : null;
    const saved = firstQueryValue(request.query.saved);
    const draft: ReleasesPageDraft | undefined = existing
      ? {
          releaseVersion: existing.releaseVersion,
          title: existing.title,
          body: existing.body,
          published: existing.publishedAt !== null,
          expectedUpdatedAt: existing.updatedAt.toISOString(),
        }
      : // An unknown ?version is a stale bookmark or a version staff intend to
        // write next — keep it in the field rather than dead-ending on a 404.
        requested
        ? { releaseVersion: requested, title: "", body: "", published: false }
        : undefined;
    return sendPage(reply, {
      ...(draft ? { draft } : {}),
      ...(saved
        ? { notice: { saved, published: firstQueryValue(request.query.published) === "1" } }
        : {}),
    });
  });

  app.post<{ Body: ReleasesSaveBody }>("/releases/save", async (request, reply) => {
    const staff = request.staffPlayer;
    if (!staff) return noStore(reply).code(403).type("text/plain").send("Forbidden");
    const submitted = request.body ?? {};
    const draft: ReleasesPageDraft = {
      releaseVersion: String(submitted.releaseVersion ?? ""),
      title: String(submitted.title ?? ""),
      body: String(submitted.body ?? ""),
      published: checked(submitted.published),
      expectedUpdatedAt: String(submitted.expectedUpdatedAt ?? ""),
    };
    // Optimistic concurrency (the rooms-edit idiom): saving over an existing
    // note requires the token from the form that loaded it, so two authors
    // can no longer silently clobber each other's text.
    const existingNote = draft.releaseVersion
      ? await findReleaseNote(db, draft.releaseVersion)
      : null;
    if (existingNote && draft.expectedUpdatedAt !== existingNote.updatedAt.toISOString()) {
      return sendPage(reply, {
        error:
          "This note changed since you loaded it (or was created meanwhile) — review the current text and re-apply your edit.",
        draft: {
          ...draft,
          expectedUpdatedAt: existingNote.updatedAt.toISOString(),
        },
        code: 409,
      });
    }
    let input;
    try {
      input = parseReleaseNoteInput({
        releaseVersion: submitted.releaseVersion,
        title: submitted.title,
        body: submitted.body,
        published: draft.published,
        authoredByPlayerId: staff.id,
      });
    } catch (err) {
      if (!(err instanceof ReleaseNoteInputError)) throw err;
      // Re-render WITH the submitted values so a rejected save never costs the
      // author their draft.
      return sendPage(reply, { error: err.message, draft, code: 400 });
    }
    try {
      await upsertReleaseNote(db, input);
    } catch (err) {
      request.log.error({ err }, "release note save failed");
      return sendPage(reply, {
        error: "The release notes could not be saved. Nothing was changed; try again.",
        draft,
        code: 503,
      });
    }
    // Redirect back to the version just saved, not to whatever is live: staff
    // often write the NEXT release's notes ahead of its ceremony.
    const query = new URLSearchParams({
      version: input.releaseVersion,
      saved: input.releaseVersion,
      published: input.published ? "1" : "0",
    });
    return noStore(reply).redirect(`/manager/releases?${query.toString()}`, 303);
  });
}
