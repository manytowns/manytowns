import { esc } from "../_layout.ts";
import { shownVersion, type ReleaseNoteRow } from "../../release-notes.ts";
import type { LiveReleaseVersion } from "../../live-release-version.ts";

/**
 * Release-notes authoring. Staff write, in player words, what each
 * release changed; the panel's News tab renders the published rows.
 *
 * There is no delete. Unpublishing is the reversible retraction — a note that
 * players have already read should stop being shown, not stop having existed.
 */

export interface ReleasesPageNotice {
  saved?: string;
  published?: boolean;
}

export interface ReleasesPageDraft {
  /** Optimistic-concurrency token: the loaded note's updatedAt ISO ("" = new). */
  expectedUpdatedAt?: string;
  releaseVersion: string;
  title: string;
  body: string;
  published: boolean;
}

function errNote(error: string | undefined): string {
  return error ? `<p class="err-note" role="alert">${esc(error)}</p>` : "";
}

function noticeNote(notice: ReleasesPageNotice): string {
  if (!notice.saved) return "";
  const state = notice.published ? "published to players" : "saved as a draft";
  return `<p class="ok-note">Release ${esc(shownVersion(notice.saved))} ${state}.</p>`;
}

function formatDate(value: Date | null): string {
  return value ? value.toISOString().slice(0, 10) : "—";
}

/**
 * "Live now" from the approval service's public projection.
 *
 * The api is revoked from the release ledger, so an unreachable projection says
 * so instead of guessing. Staff must not read silence here as "nothing is live".
 */
function renderLive(live: LiveReleaseVersion | null): string {
  if (!live) {
    return `<p class="dim">The live version could not be read from the release service just now. Writing and publishing notes still works; only this readout is affected.</p>`;
  }
  // The resolver's reduced projection legitimately omits gitSha; render it
  // only when the full projection is available.
  const revision =
    "gitSha" in live && typeof live.gitSha === "string"
      ? `, revision <code>${esc(live.gitSha.slice(0, 7))}</code>`
      : "";
  return `<p>Players are currently on <b>${esc(shownVersion(live.releaseVersion))}</b>, build <code>${esc(live.buildId)}</code>${revision} — the same build id the deploy receipts print.</p>`;
}

function renderRow(note: ReleaseNoteRow): string {
  const author = note.authoredByName ?? "—";
  const updated = formatDate(note.updatedAt);
  const status = note.publishedAt
    ? `<span class="status status-active">published</span>`
    : `<span class="status status-dead">draft</span>`;
  return `<tr>
    <td><b>${esc(shownVersion(note.releaseVersion))}</b></td>
    <td>${esc(note.title)}</td>
    <td>${status}</td>
    <td>${esc(formatDate(note.publishedAt))}</td>
    <td>${esc(author)}</td>
    <td>${esc(updated)}</td>
    <td><div class="actions"><a class="mini-btn" href="/manager/releases?version=${encodeURIComponent(note.releaseVersion)}">edit</a></div></td>
  </tr>`;
}

/** A static "as players will see it" card mirroring the News panel's
 * rendering (title + pre-wrap body). Server-rendered from the loaded draft —
 * publish stops being the first time anyone sees the note in card form. */
function renderPlayerPreview(draft: ReleasesPageDraft): string {
  if (!draft.title && !draft.body) return "";
  return `<div class="panel" aria-label="Player preview"><p class="dim">As players will see it in the News tab:</p>
  <h3>${esc(shownVersion(draft.releaseVersion))} — ${esc(draft.title)}</h3>
  <p style="white-space:pre-wrap">${esc(draft.body)}</p></div>`;
}

export interface ReleasesPageOptions {
  error?: string;
  notice?: ReleasesPageNotice;
  draft?: ReleasesPageDraft;
  live: LiveReleaseVersion | null;
}

export function renderReleasesPage(
  notes: readonly ReleaseNoteRow[],
  options: ReleasesPageOptions,
): string {
  // A new note defaults to the live version: the common case is writing up the
  // release that just landed, and retyping a version is how they drift apart.
  const draft = options.draft ?? {
    releaseVersion: options.live?.releaseVersion ?? "",
    title: "",
    body: "",
    published: false,
  };
  // "Edit" requires BOTH a saved note for this version and text in the form.
  // A required body can never be empty on a saved note, so this cannot label an
  // empty form as an edit of something a save would then blank.
  const editing =
    draft.body !== "" && notes.some((note) => note.releaseVersion === draft.releaseVersion);
  const isOut = notes.some(
    (note) => note.releaseVersion === draft.releaseVersion && note.publishedAt,
  );
  const rows = notes.map(renderRow).join("");
  const table = rows
    ? `<div class="table-wrap"><table><thead><tr><th scope="col">Version</th><th scope="col">Headline</th><th scope="col">State</th><th scope="col">Published</th><th scope="col">Author</th><th scope="col">Updated</th><th scope="col">Actions</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : `<p class="dim">No release notes yet. Write the first one below.</p>`;

  return `${errNote(options.error)}${noticeNote(options.notice ?? {})}
  <div class="section-head"><h2>Releases</h2><p>Published notes appear in the player panel's News tab, newest version first. Drafts stay staff-only.</p></div>
  ${renderLive(options.live)}
  ${table}
  <h2>${editing ? "Edit release notes" : "Write release notes"}</h2>
  <p class="dim">Write for players, not for the changelog: name what they can now do, see, or stop working around. Saving a version that already has notes replaces them.</p>
  <form method="post" action="/manager/releases/save" class="fields">
    <label class="field"><span class="flabel">Version</span><input name="releaseVersion" value="${esc(draft.releaseVersion)}" placeholder="0.1.2" maxlength="29" required pattern="[0-9]{1,9}\\.[0-9]{1,9}\\.[0-9]{1,9}"></label>
    <label class="field"><span class="flabel">Headline</span><input name="title" value="${esc(draft.title)}" maxlength="120" required placeholder="What players will notice first"></label>
    <label class="field field-stacked"><span class="flabel">Notes</span><textarea name="body" maxlength="4000" required rows="10" placeholder="One line per change, in words a player would use.">${esc(draft.body)}</textarea></label>
    <input type="hidden" name="expectedUpdatedAt" value="${esc(draft.expectedUpdatedAt ?? "")}">
    <div class="actions">${
      isOut
        ? `<button class="btn-primary" type="submit" name="published" value="1">Save changes</button>
      <button class="btn" type="submit" name="published" value="0">Take back to a draft</button>`
        : `<button class="btn" type="submit" name="published" value="0">Save as a draft</button>
      <button class="btn-primary" type="submit" name="published" value="1">Publish to players</button>`
    }</div>
  </form>
  ${renderPlayerPreview(draft)}`;
}
