import { esc } from "../_layout.ts";
import { MATERIAL_SWATCH_STYLE, renderMaterialSwatch } from "./material-swatch.ts";
import type { ManagerWorld } from "./registry.ts";
import type { BuildingMaterialKind, ResolvedMaterialFamily } from "./materials.ts";

/**
 * Building-materials manager rendering. One page: a world
 * selector plus the FULL code-owned catalog grouped by namespace kind, each
 * row carrying its per-world enabled state. Row toggles follow the
 * row-swap contract (data-swap-row + a single replacement <tr>); the bulk
 * form uses repeated `ids` checkbox keys bound via form= so they survive the
 * manager scope's array-preserving urlencoded parser.
 */

const KIND_SECTIONS: readonly { kind: BuildingMaterialKind; label: string; blurb: string }[] = [
  {
    kind: "roof",
    label: "Roofs",
    blurb: "Roof material families: hip tiles, mansard shingles and cabin roofs.",
  },
  {
    kind: "wall",
    label: "Walls",
    blurb: "Brick for town buildings; log, boards and sheet metal for cabins.",
  },
  { kind: "storefront", label: "Storefronts", blurb: "Ground-floor storefront bands." },
];

export const MATERIALS_BULK_FORM_ID = "materials-bulk-form";

function errNote(error: string | undefined): string {
  return error ? `<p class="err-note" role="alert">${esc(error)}</p>` : "";
}

export interface MaterialsPageNotice {
  saved?: boolean;
  bulkUpdated?: number;
  bulkState?: "enabled" | "disabled";
}

function noticeNote(notice: MaterialsPageNotice): string {
  if (notice.saved) return `<p class="ok-note">Saved.</p>`;
  if (notice.bulkUpdated !== undefined && notice.bulkState) {
    return `<p class="ok-note">Bulk change: ${notice.bulkUpdated} ${notice.bulkUpdated === 1 ? "family" : "families"} ${esc(notice.bulkState)}.</p>`;
  }
  return "";
}

/** ONE toggle row. The target state rides in a hidden input because the
 * row-swap fetch serializes `new FormData(form)` WITHOUT the submitter, so a
 * button-carried value would vanish on the fragment path. */
export function renderMaterialFamilyRow(family: ResolvedMaterialFamily, worldId: string): string {
  const action = `/manager/materials/toggle?world=${encodeURIComponent(worldId)}`;
  const target = family.enabled ? "false" : "true";
  const label = family.enabled ? "disable" : "enable";
  const buttonClass = family.enabled ? "mini-btn mini-btn-danger" : "mini-btn";
  const status = family.enabled
    ? `<span class="status status-active">enabled</span>`
    : `<span class="status status-dead">disabled</span>`;
  return `<tr>
    <td><input type="checkbox" name="ids" value="${esc(family.id)}" form="${MATERIALS_BULK_FORM_ID}" aria-label="Select ${esc(family.name)}"></td>
    <td class="mat-swatch-cell">${renderMaterialSwatch(family.id, `${family.name} preview`)}</td>
    <td><b>${esc(family.name)}</b><br><code>${esc(family.id)}</code></td>
    <td>${status}</td>
    <td><div class="actions"><form method="post" action="${esc(action)}" data-swap-row><input type="hidden" name="worldId" value="${esc(worldId)}"><input type="hidden" name="familyId" value="${esc(family.id)}"><input type="hidden" name="enabled" value="${target}"><button class="${buttonClass}" type="submit" aria-label="${esc(`${label} ${family.name}`)}">${label}</button></form></div></td>
  </tr>`;
}

function renderKindSection(
  section: (typeof KIND_SECTIONS)[number],
  families: readonly ResolvedMaterialFamily[],
  worldId: string,
): string {
  const rows = families.filter((family) => family.kind === section.kind);
  if (!rows.length) return "";
  return `<h2>${esc(section.label)}</h2>
  <p class="dim">${esc(section.blurb)}</p>
  <div class="table-wrap"><table>
    <thead><tr><th><span class="sr-only">Select</span></th><th>Preview</th><th>Family</th><th>Status</th><th>Actions</th></tr></thead>
    <tbody>${rows.map((family) => renderMaterialFamilyRow(family, worldId)).join("\n")}</tbody>
  </table></div>`;
}

function worldSelector(worlds: readonly ManagerWorld[], selectedWorldId: string): string {
  const options = worlds
    .map(
      (world) =>
        `<option value="${esc(world.id)}"${world.id === selectedWorldId ? " selected" : ""}>${esc(world.name)}</option>`,
    )
    .join("");
  return `<form method="get" action="/manager/materials" class="toolbar">
    <label class="field"><span class="flabel">World</span><select name="world">${options}</select></label>
    <div class="actions"><button class="mini-btn" type="submit">View world</button></div>
  </form>`;
}

function bulkForm(worldId: string): string {
  return `<form method="post" action="/manager/materials/bulk?world=${encodeURIComponent(worldId)}" id="${MATERIALS_BULK_FORM_ID}" class="actions">
    <input type="hidden" name="worldId" value="${esc(worldId)}">
    <span class="dim">With selected families:</span>
    <button class="mini-btn" type="submit" name="enabled" value="true">Enable selected</button>
    <button class="mini-btn mini-btn-danger" type="submit" name="enabled" value="false">Disable selected</button>
  </form>`;
}

export interface MaterialsPageOptions {
  error?: string;
  notice?: MaterialsPageNotice;
}

export function renderMaterialsPage(
  worlds: readonly ManagerWorld[],
  selectedWorldId: string,
  families: readonly ResolvedMaterialFamily[],
  options: MaterialsPageOptions = {},
): string {
  if (!worlds.length) {
    return `${errNote(options.error)}<div class="section-head"><h2>Building materials</h2></div>
  <p class="notes">No worlds are registered yet — seed the room registry first.</p>`;
  }
  const enabledCount = families.filter((family) => family.enabled).length;
  return `${MATERIAL_SWATCH_STYLE}${errNote(options.error)}${noticeNote(options.notice ?? {})}
  <div class="section-head"><h2>Building materials</h2><p>Toggle building-material SETS on or off per world. The catalog is compiler data; a family with no override row is enabled, so new families are available everywhere by default.</p></div>
  ${worldSelector(worlds, selectedWorldId)}
  <p class="dim"><b>${enabledCount}</b> of <b>${families.length}</b> families enabled in this world.</p>
  ${bulkForm(selectedWorldId)}
  ${KIND_SECTIONS.map((section) => renderKindSection(section, families, selectedWorldId)).join("\n")}`;
}
