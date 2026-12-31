import { FACINGS } from "@manytowns/wa-maps/src/prop-groups.ts";
import { explainWorldPropPolicy } from "../../asset-registry/prop-policy.ts";
import { esc } from "../_layout.ts";
import type {
  PropAssetBrowserAsset,
  PropAssetBrowserCard,
  PropAssetBrowserResult,
  PropAssetCollectionSummary,
  PropAssetInclusion,
  PropAssetEffectiveUse,
  PropAssetOrigin,
  PropAssetSummary,
  PropAssetUseDecision,
} from "./prop-assets.ts";

const INCLUSION_LABELS: Record<PropAssetInclusion["state"], string> = {
  included: "Included",
  available: "Available to prepare",
  "awaiting-review": "Awaiting review",
  blocked: "Blocked",
};

const LINEAGE_LABELS: Record<NonNullable<PropAssetOrigin["lineage"]>["state"], string> = {
  "verified-original": "Whole asset source match verified",
  "derived-verified": "Partial ancestry verified",
  "recorded-source-definition": "Source definition recorded",
  candidate: "Original source match unconfirmed",
  unknown: "Original source unknown",
};

export interface PropBrowserPresentation {
  detailHref: (id: string) => string;
  viewHref: (id: string) => string;
}

function inclusionStatus(inclusion: PropAssetInclusion): string {
  const state = inclusion.state;
  const tone = state === "blocked" || state === "awaiting-review" ? "status-warn" : "status-source";
  const present =
    inclusion.included && state !== "included" ? `<span class="dim">Included</span> ` : "";
  return `${present}<span class="status ${tone}">${INCLUSION_LABELS[state]}</span>`;
}

function decisionText(decision: PropAssetUseDecision, authoring = false): string {
  return (
    decision.explanation || explainWorldPropPolicy(decision, authoring ? "authoring" : "runtime")
  );
}

function effectiveUse(use: PropAssetEffectiveUse, expanded = false): string {
  const decisions = [
    ["Players", use.player, false],
    ["Staff", use.staff, false],
    ["GM", use.gm, false],
    ["Map authoring", use.authoring, true],
  ] as const;
  return `<details class="prop-card-access"${expanded ? " open" : ""}><summary>Who can use this?</summary><dl>${decisions
    .map(
      ([label, decision, authoring]) =>
        `<dt>${label}</dt><dd>${esc(decisionText(decision, authoring))}</dd>`,
    )
    .join("")}</dl></details>`;
}

export function renderPropUseSummary(asset: PropAssetSummary): string {
  if (!asset.effectiveUse) return "";
  const origin = asset.origin
    ? `<p><b>Compiled source:</b> ${esc(asset.origin.label)} · ${esc(asset.origin.collection.label)} · ${esc(asset.origin.pack.label)}</p>`
    : "";
  const lineage = asset.origin?.lineage;
  const originalPacks =
    lineage?.state === "verified-original" ? asset.origin?.confirmedOriginalPacks : undefined;
  const original = originalPacks?.length
    ? `<p><b>Verified original ${originalPacks.length === 1 ? "pack" : "packs"}:</b> ${originalPacks.map(({ label }) => esc(label)).join(", ")}</p>`
    : "";
  const evidence =
    lineage && !originalPacks?.length
      ? `<p><b>Source evidence:</b> ${LINEAGE_LABELS[lineage.state]}</p>`
      : "";
  const inclusion = asset.inclusion
    ? `<div class="prop-card-state">${inclusionStatus(asset.inclusion)}</div><p>${esc(asset.inclusion.explanation)}</p>`
    : "";
  return `<div class="panel panel-full prop-browser"><h2>Where this art can be used</h2>${origin}${original}${evidence}${inclusion}${effectiveUse(asset.effectiveUse, true)}</div>`;
}

export function propVariantLabel(asset: PropAssetBrowserAsset): string {
  if (!asset.group) return asset.displayName;
  const look = asset.group.look || "Plain";
  return `${look} · ${FACINGS[asset.group.facing ?? "front"]}`;
}

function variantLabels(variants: readonly PropAssetBrowserAsset[]): Map<string, string> {
  const counts = (values: readonly string[]) => {
    const result = new Map<string, number>();
    for (const value of values) result.set(value, (result.get(value) ?? 0) + 1);
    return result;
  };
  const names = variants.map(propVariantLabel);
  const nameCounts = counts(names);
  const labels = variants.map((asset, index) =>
    nameCounts.get(names[index]!)! > 1
      ? `${names[index]} — ${asset.displayName} · ${asset.origin.pack.label}`
      : names[index]!,
  );
  const labelCounts = counts(labels);
  return new Map(
    variants.map((asset, index) => [
      asset.id,
      labelCounts.get(labels[index]!)! > 1
        ? `${labels[index]} · ${asset.manifestKey}`
        : labels[index]!,
    ]),
  );
}

function preview(asset: PropAssetBrowserAsset, href: string): string {
  if (!asset.imageUrl) {
    return `<a class="prop-card-picture" href="${esc(href)}" tabindex="-1" aria-hidden="true"><span class="prop-preview-missing">Preview unavailable</span></a>`;
  }
  const width = Math.max(1, asset.widthTiles) * 32;
  const height = Math.max(1, asset.heightTiles) * 32;
  const scale = Math.max(1, Math.min(4, Math.floor(144 / Math.max(width, height))));
  return `<a class="prop-card-picture" href="${esc(href)}" tabindex="-1" aria-hidden="true" data-prop-preview aria-busy="true"><img src="${esc(asset.imageUrl)}" alt="" loading="lazy" width="${width * scale}" height="${height * scale}"><span class="prop-preview-loading" hidden>Loading preview…</span><span class="prop-preview-missing" hidden>Preview unavailable</span></a>`;
}

function variant(
  asset: PropAssetBrowserAsset,
  selectedId: string,
  presentation: PropBrowserPresentation,
): string {
  const href = presentation.detailHref(asset.id);
  // Surface one useful exception. Full decisions stay on the selected prop's page.
  const restriction = !asset.inclusion.included
    ? "Not installed"
    : asset.availabilityState === "retired"
      ? "Retired"
      : asset.availabilityState === "disabled"
        ? "Disabled"
        : asset.inclusion.state === "blocked"
          ? "Blocked for play"
          : asset.inclusion.state === "awaiting-review"
            ? "Review before play"
            : asset.moderationState === "draft" || asset.availabilityState === "draft"
              ? "Not published for play"
              : asset.tier === "gm"
                ? "GM only during play"
                : asset.tier === "staff"
                  ? "Staff only during play"
                  : "";
  const size =
    asset.widthTiles > 0 && asset.heightTiles > 0
      ? `<span class="prop-card-size">${asset.widthTiles}×${asset.heightTiles} tiles</span>`
      : "";
  return `<div data-prop-variant="${esc(asset.id)}" data-prop-name="${esc(asset.displayName)}" data-prop-key="${esc(asset.manifestKey)}"${asset.id === selectedId ? "" : " hidden"}>
    ${preview(asset, href)}
    <div class="prop-card-body">
      <div class="prop-card-facts">${size}<a class="mini-link prop-card-detail" href="${esc(href)}" aria-label="Manage ${esc(asset.displayName)}">Manage</a></div>
      ${restriction ? `<p class="prop-card-restriction">${restriction}</p>` : ""}
    </div>
  </div>`;
}

function card(card: PropAssetBrowserCard, presentation: PropBrowserPresentation): string {
  if (!card.variants.length) return "";
  // A stale selected id can never turn into a group key or a synthetic prop.
  const selectedId = card.variants.some((asset) => asset.id === card.selectedId)
    ? card.selectedId
    : card.variants[0]!.id;
  const labels = variantLabels(card.variants);
  const multiple = card.variants.length > 1;
  const tick = (asset: PropAssetBrowserAsset) =>
    `<input type="checkbox" name="ids" value="${esc(asset.id)}" form="prop-bulk-form" autocomplete="off" aria-label="Select ${esc(asset.displayName)}">`;
  const count = `<p class="prop-card-count">${multiple ? `${card.variantCount} variants` : ""}<span data-prop-family-count hidden></span> <a href="#prop-bulk-form" data-prop-bulk-link hidden>Bulk actions</a></p>`;
  const picker = multiple
    ? `<ul class="prop-variant-list" aria-label="Variants of ${esc(card.name)}">${card.variants.map((asset) => `<li><label>${tick(asset)}${asset.imageUrl ? `<img src="${esc(asset.imageUrl)}" alt="" width="48" height="56" loading="lazy">` : ""}<span>${esc(labels.get(asset.id)!)}</span></label><a data-prop-view="${esc(asset.id)}" href="${esc(presentation.viewHref(asset.id))}" target="_blank" rel="noopener" aria-label="View ${esc(asset.displayName)} in a new tab without JavaScript"${asset.id === selectedId ? ' aria-current="true"' : ""}>View</a></li>`).join("")}</ul>`
    : "";
  return `<article class="prop-card" data-prop-browser-card="${esc(card.key)}" data-selected-id="${esc(selectedId)}">
    <div class="prop-card-head"><div><h3>${esc(card.name)}</h3>${count}</div>${multiple ? "" : `<label class="prop-card-tick">${tick(card.variants[0]!)}<span class="sr-only">Select this prop</span></label>`}</div>
    ${card.variants.map((asset) => variant(asset, selectedId, presentation)).join("")}${picker}
    <span class="sr-only" role="status" data-prop-choice-status></span>
  </article>`;
}

export function renderPropBrowserCards(
  browser: PropAssetBrowserResult,
  presentation: PropBrowserPresentation,
): string {
  return `<div class="prop-browser-grid">${browser.cards.map((item) => card(item, presentation)).join("\n")}</div>`;
}

/** A preparation link must stay on this staff site; it never activates art. */
function preparationHref(value: string | undefined): string | undefined {
  if (
    !value ||
    !value.startsWith("/manager/") ||
    value.startsWith("//") ||
    /[\\\u0000-\u001f]/u.test(value)
  )
    return undefined;
  return value;
}

export function renderPropBrowserCollections(
  collections: readonly PropAssetCollectionSummary[],
  expanded = false,
): string {
  const available = collections.filter((collection) => !collection.inclusion.included);
  if (!available.length) return "";
  return `<details class="prop-preparation"${expanded ? " open" : ""}><summary>Collections not installed</summary><p class="prop-browser-legend">These are source collections, not props you can place here. Review does not install them.</p><ul class="prop-preparation-list">${available
    .map((collection) => {
      const href = preparationHref(collection.preparationHref);
      const boundary =
        collection.inclusion.preparation === "configure-build"
          ? "A host must configure and build this collection before use."
          : "This collection needs review and import before use.";
      const prepared =
        collection.preparedCount === undefined
          ? ""
          : ` ${collection.preparedCount} source definitions.`;
      const problem =
        collection.inclusion.state === "available"
          ? ""
          : `<p class="prop-card-note">${esc(collection.inclusion.explanation)}</p>`;
      return `<li><div><h3>${esc(collection.label)}</h3><p>${boundary}${prepared}</p>${problem}</div>${href ? `<a class="mini-btn" href="${esc(href)}">Art intake</a>` : "<p>Ask the host who maintains this deployment.</p>"}</li>`;
    })
    .join("")}</ul></details>`;
}

/** Selection is native and independent of the large preview. */
export const PROP_BROWSER_SCRIPT = `<script>
  for (const card of document.querySelectorAll("[data-prop-browser-card]")) {
    const panels = [...card.querySelectorAll("[data-prop-variant]")];
    const activate = (id) => {
      const panel = panels.find((node) => node.dataset.propVariant === id);
      if (!panel) return;
      for (const node of panels) node.hidden = node !== panel;
      card.dataset.selectedId = id;
      for (const view of card.querySelectorAll("[data-prop-view]")) {
        if (view.dataset.propView === id) view.setAttribute("aria-current", "true");
        else view.removeAttribute("aria-current");
      }
      const status = card.querySelector("[data-prop-choice-status]");
      const name = panel.dataset.propName;
      if (status && name) status.textContent = "Showing " + name + ".";
      const selected = document.querySelector("[data-prop-browser-filters] input[name=selected]");
      if (selected) selected.value = id;
      for (const target of document.querySelectorAll("[data-prop-browser-context]")) {
        const attr = target.tagName === "FORM" ? "action" : "href";
        const url = new URL(target.getAttribute(attr), location.href);
        if (url.origin !== location.origin) continue;
        url.searchParams.set("selected", id);
        if (target.tagName === "FORM") url.searchParams.set("view", "groups");
        target.setAttribute(attr, url.href);
      }
      const current = new URL(location.href);
      current.searchParams.set("selected", id);
      current.searchParams.set("view", "groups");
      history.replaceState(null, "", current.href);
    };
    for (const link of card.querySelectorAll("[data-prop-view]")) {
      link.setAttribute("aria-label", "View " + panels.find(node => node.dataset.propVariant === link.dataset.propView)?.dataset.propName);
      link.addEventListener("click", (event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        activate(link.dataset.propView);
      });
    }
    card.addEventListener("change", event => {
      const input = event.target;
      if (input.matches('input[type="checkbox"][name="ids"]') && input.checked) activate(input.value);
    });
  }
  const bulk = document.getElementById("prop-bulk-form");
  if (bulk?.hasAttribute("data-prop-browser-context")) {
    const maximum = Number(bulk.dataset.maxSelected);
    const notice = bulk.querySelector("[data-prop-limit]");
    const action = bulk.querySelector("select[name=action]");
    const reason = bulk.querySelector("input[name=reason]");
    const boxes = () => [...bulk.elements].filter(node => node.type === "checkbox" && node.name === "ids");
    const selectedCount = () => new Set(boxes().filter(node => node.checked).map(node => node.value)).size;
    const refresh = () => {
      const count = selectedCount();
      const over = count > maximum;
      const message = over ? count + " selected; select " + maximum + " or fewer before applying." : "";
      if (notice) { notice.textContent = message; notice.hidden = !over; }
      action?.setCustomValidity(message);
      if (reason) reason.required = action?.value === "review-spine";
      if (over) bulk.querySelector("button[type=submit]").disabled = true;
      for (const card of document.querySelectorAll("[data-prop-browser-card]")) {
        const inputs = [...card.querySelectorAll('input[name="ids"]')];
        const checked = inputs.filter(input => input.checked).length;
        card.dataset.selectionState = !checked ? "none" : checked === inputs.length ? "all" : "partial";
        const label = card.querySelector("[data-prop-family-count]");
        if (label) { label.hidden = false; label.textContent = (inputs.length > 1 ? " · " : "") + checked + " of " + inputs.length + " selected"; }
        const link = card.querySelector("[data-prop-bulk-link]");
        if (link) link.hidden = !checked;
      }
    };
    let scheduled;
    const schedule = () => {
      clearTimeout(scheduled);
      scheduled = setTimeout(refresh, 0);
    };
    document.addEventListener("change", schedule);
    document.addEventListener("mt:rows-changed", schedule);
    document.addEventListener("DOMContentLoaded", schedule);
    window.addEventListener("pageshow", schedule);
    bulk.addEventListener("submit", event => {
      if (selectedCount() <= maximum) return;
      event.preventDefault(); event.stopImmediatePropagation(); refresh(); notice?.focus();
    }, true);
    const pageSelect = document.querySelector("[data-prop-select-page]");
    if (pageSelect) pageSelect.hidden = false;
    schedule();
  }
  for (const preview of document.querySelectorAll("[data-prop-preview]")) {
    const image = preview.querySelector("img");
    if (!image) continue;
    const loading = preview.querySelector(".prop-preview-loading");
    const done = () => {
      preview.setAttribute("aria-busy", "false");
      if (loading) loading.hidden = true;
    };
    const failed = () => {
      done(); image.hidden = true;
      const message = preview.querySelector(".prop-preview-missing");
      if (message) message.hidden = false;
    };
    image.addEventListener("load", done);
    image.addEventListener("error", failed);
    if (image.complete) image.naturalWidth ? done() : failed();
    else if (loading) loading.hidden = false;
  }
</script>`;
