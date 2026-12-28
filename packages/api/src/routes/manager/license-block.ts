import { esc } from "../_layout.ts";

/**
 * Shared license-surfacing partial: the block is shared
 * verbatim between the avatar and prop manager detail pages. Extracted from the
 * prop page's reference implementation; both surfaces render source-elected
 * license facts plus the append-only staff metadata form through this single
 * function so the markup cannot drift.
 */

function safeHttpUrl(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      !parsed.username &&
      !parsed.password
    ) {
      return value;
    }
  } catch {
    // Invalid historical data is rendered as text, never as an href.
  }
  return null;
}

function licenseValue(addition: { kind: string; value: string }): string {
  const url = addition.kind === "url" ? safeHttpUrl(addition.value) : null;
  return url
    ? `<a href="${esc(url)}" rel="noopener noreferrer">${esc(addition.value)}</a>`
    : esc(addition.value);
}

function selectOption(value: string, current: string | undefined, label = value): string {
  return `<option value="${esc(value)}"${current === value ? " selected" : ""}>${esc(label)}</option>`;
}

export function renderLicenseSurfacing(args: {
  actionPath: string;
  hiddenVersion: string;
  /** Compiler-elected license (props). Avatars derive provenance from the LPC
   * catalog and have no election — the chip is simply omitted. */
  electedLicense?: string;
  shareAlike: boolean;
  additions: { kind: string; value: string }[];
  submitted?: { licenseKind?: string; value?: string };
  /** Surface-specific provenance sentence (the one fact that legitimately
   * differs between the compiler-elected and catalog-derived surfaces). */
  provenanceNote: string;
}): string {
  const sourceFact = [
    args.electedLicense
      ? `<span class="status status-source">${esc(args.electedLicense)}</span>`
      : "",
    args.shareAlike ? `<span class="status status-warn">share-alike required</span>` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const additions = args.additions.length
    ? `<div class="table-wrap"><table><thead><tr><th>Kind</th><th>Value</th></tr></thead><tbody>${args.additions
        .map(
          (addition) => `<tr><td>${esc(addition.kind)}</td><td>${licenseValue(addition)}</td></tr>`,
        )
        .join("\n")}</tbody></table></div>`
    : `<p class="dim">No staff-supplied license metadata.</p>`;
  return `<div class="panel panel-full"><h2>License surfacing</h2><p>${sourceFact} <span class="dim">${esc(args.provenanceNote)}</span></p>${additions}<h3>Append metadata</h3><p class="dim">Additions are permanent and cannot weaken source provenance.</p><form method="post" action="${esc(args.actionPath)}" class="fields local-character-form">${args.hiddenVersion}<label class="field"><span class="flabel">Kind</span><select name="kind">${selectOption("license", args.submitted?.licenseKind)}${selectOption("author", args.submitted?.licenseKind)}${selectOption("url", args.submitted?.licenseKind, "URL")}${selectOption("note", args.submitted?.licenseKind)}</select></label><label class="field field-stacked"><span class="flabel">Value</span><textarea name="value" maxlength="2048" required>${esc(args.submitted?.value ?? "")}</textarea></label><div class="actions"><button class="mini-btn" type="submit">Append license metadata</button></div></form></div>`;
}
