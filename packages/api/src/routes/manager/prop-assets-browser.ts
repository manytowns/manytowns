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
  PropAssetSummary,
  PropAssetUseDecision,
} from "./prop-assets.ts";

const INCLUSION_LABELS: Record<PropAssetInclusion["state"], string> = {
  included: "Included",
  available: "Available to prepare",
  "awaiting-review": "Awaiting review",
  blocked: "Blocked",
};

export interface PropBrowserPresentation {
  detailHref: (id: string) => string;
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
    ? `<p><b>${esc(asset.origin.label)}</b> · ${esc(asset.origin.collection.label)} · ${esc(asset.origin.pack.label)}</p>`
    : "";
  const inclusion = asset.inclusion
    ? `<div class="prop-card-state">${inclusionStatus(asset.inclusion)}</div><p>${esc(asset.inclusion.explanation)}</p>`
    : "";
  return `<div class="panel panel-full prop-browser"><h2>Where this art can be used</h2>${origin}${inclusion}${effectiveUse(asset.effectiveUse, true)}</div>`;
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
      <div class="prop-card-facts">${size}<a class="mini-link prop-card-detail" href="${esc(href)}" aria-label="Details for ${esc(asset.displayName)}">Details</a></div>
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
  const count =
    card.variants.length > 1 ? `<p class="prop-card-count">${card.variantCount} variants</p>` : "";
  const choices =
    card.variants.length > 1
      ? `<label class="prop-card-choice" data-prop-choice hidden><span class="flabel">Look and facing</span><select data-prop-variant-choice aria-label="Look and facing for ${esc(card.name)}">${card.variants.map((asset) => `<option value="${esc(asset.id)}"${asset.id === selectedId ? " selected" : ""}>${esc(labels.get(asset.id)!)}</option>`).join("")}</select></label>`
      : "";
  const links =
    card.variants.length > 1
      ? `<details class="prop-card-variants" data-prop-variant-fallback><summary>Open a variant</summary><ul>${card.variants.map((asset) => `<li><a data-prop-variant-link="${esc(asset.id)}" href="${esc(presentation.detailHref(asset.id))}"${asset.id === selectedId ? ' aria-current="true"' : ""}>${esc(labels.get(asset.id)!)} — ${esc(asset.displayName)}</a></li>`).join("")}</ul></details>`
      : "";
  return `<article class="prop-card" data-prop-browser-card="${esc(card.key)}" data-selected-id="${esc(selectedId)}">
    <div class="prop-card-head"><h3>${esc(card.name)}</h3>${count}</div>
    ${choices}${card.variants.map((asset) => variant(asset, selectedId, presentation)).join("")}${links}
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
  return `<details class="prop-preparation"${expanded ? " open" : ""}><summary>Collections not installed</summary><p class="prop-browser-legend">These are source collections, not props you can place here. Art intake opens the general upload and pack tools.</p><ul class="prop-preparation-list">${available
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

/** A native select enhances real links; every variant is usable without this script. */
export const PROP_BROWSER_SCRIPT = `<script>
  for (const card of document.querySelectorAll("[data-prop-browser-card]")) {
    const choice = card.querySelector("[data-prop-variant-choice]");
    const field = card.querySelector("[data-prop-choice]");
    if (!choice || !field) continue;
    const panels = [...card.querySelectorAll("[data-prop-variant]")];
    choice.addEventListener("change", () => {
      const panel = panels.find((node) => node.dataset.propVariant === choice.value);
      if (!panel) return;
      for (const node of panels) node.hidden = node !== panel;
      card.dataset.selectedId = choice.value;
      for (const link of card.querySelectorAll("[data-prop-variant-link]")) {
        if (link.dataset.propVariantLink === choice.value) link.setAttribute("aria-current", "true");
        else link.removeAttribute("aria-current");
      }
      const status = card.querySelector("[data-prop-choice-status]");
      const name = panel.dataset.propName;
      if (status && name) status.textContent = "Showing " + name + ".";
      const selected = document.querySelector("[data-prop-browser-filters] input[name=selected]");
      if (selected) selected.value = choice.value;
      for (const link of document.querySelectorAll("a[data-prop-browser-context]")) {
        const url = new URL(link.getAttribute("href"), location.href);
        if (url.origin !== location.origin) continue;
        url.searchParams.set("selected", choice.value);
        link.href = url.href;
      }
      const current = new URL(location.href);
      current.searchParams.set("selected", choice.value);
      current.searchParams.set("view", "groups");
      history.replaceState(null, "", current.href);
    });
    field.hidden = false;
    const fallback = card.querySelector("[data-prop-variant-fallback]");
    if (fallback) fallback.hidden = true;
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
