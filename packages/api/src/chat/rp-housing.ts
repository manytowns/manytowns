import type { PlotTypeV1 } from "@manytowns/wa-maps/src/plot-classification-contract.ts";

/**
 * Player-property claim surface for the game chat co-website.
 *
 * The browser supplies only its game room token and a selected claim id. The API
 * resolves the player again and delegates ownership checks and release ordering
 * to the server-side lifecycle service. All server text is treated as data;
 * player-visible DOM is built with textContent.
 */

const PLOT_TYPE_LABELS = {
  home: "Home",
  shop: "Shop",
  market: "Market stall",
} as const satisfies Record<PlotTypeV1, string>;

type WaLike = any; // eslint-disable-line @typescript-eslint/no-explicit-any
declare global {
  interface Window {
    WA?: WaLike;
    __rpStub?: WaLike;
  }
}

export interface HousingClaimView {
  id: string;
  roomPath: string;
  areaId: string;
  areaName: string;
  plotType: PlotTypeV1;
  claimedAt: string | null;
}

export interface HousingUnitView {
  roomPath: string;
  areaId: string;
  areaName: string;
  plotType: PlotTypeV1;
  availability: "vacant" | "taken";
}

export interface HousingPayload {
  schemaVersion: "player-housing@3";
  complete: true;
  claims: HousingClaimView[];
  units: HousingUnitView[];
}

const HOUSING_STYLE = `
#rp-housing-view{flex:1;overflow-y:auto;min-height:0;padding:.6rem;display:flex;flex-direction:column;gap:.5rem}
.rp-housing-warning{padding-bottom:.5rem}
.rp-housing-actions{display:flex;gap:.5rem;flex-wrap:wrap}
.rp-place .rp-housing-quiet,.rp-housing-quiet{background:transparent;color:var(--do-ink);border:1px solid var(--do-line-2)}
.rp-housing-quiet:hover{background:var(--do-panel-2)}
.rp-housing-actions button{min-height:44px;padding:.3rem .8rem;font-size:14px}
.rp-housing-state:empty{display:none}
.rp-housing-state.rp-error{color:var(--do-low)}
.rp-housing-state.rp-success,.rp-free{color:var(--do-ok)}
.rp-taken-plot,.rp-housing-empty{color:var(--do-dim)}
#rp-housing-view button:focus-visible,.rp-tab:focus-visible{outline:2px solid var(--do-amber);outline-offset:2px}
`;

const wa = (): WaLike | undefined =>
  typeof window === "undefined" ? undefined : (window.WA ?? window.__rpStub);
let roomToken: string | undefined;
let loadGeneration = 0;

const ready: Promise<void> = (async () => {
  const api = wa();
  if (!api?.onInit) return;
  try {
    await api.onInit();
    roomToken = api.player?.userRoomToken;
  } catch {
    roomToken = undefined;
  }
})();

function headers(json = false): Record<string, string> {
  return {
    ...(json ? { "content-type": "application/json" } : {}),
    ...(roomToken ? { "X-Room-Token": roomToken } : {}),
  };
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isPlotType(value: unknown): value is PlotTypeV1 {
  return typeof value === "string" && Object.hasOwn(PLOT_TYPE_LABELS, value);
}

function plotTypeLabel(plotType: PlotTypeV1): string {
  return PLOT_TYPE_LABELS[plotType];
}

function parseHousingClaim(candidate: unknown): HousingClaimView | null {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
  const claim = candidate as Record<string, unknown>;
  if (
    !nonEmptyString(claim.id) ||
    !nonEmptyString(claim.roomPath) ||
    !nonEmptyString(claim.areaId) ||
    !nonEmptyString(claim.areaName) ||
    !isPlotType(claim.plotType) ||
    !(claim.claimedAt === null || nonEmptyString(claim.claimedAt))
  ) {
    return null;
  }
  return {
    id: claim.id,
    roomPath: claim.roomPath,
    areaId: claim.areaId,
    areaName: claim.areaName,
    plotType: claim.plotType,
    claimedAt: claim.claimedAt,
  };
}

function parseHousingUnit(candidate: unknown): HousingUnitView | null {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
  const unit = candidate as Record<string, unknown>;
  if (
    !nonEmptyString(unit.roomPath) ||
    !nonEmptyString(unit.areaId) ||
    !nonEmptyString(unit.areaName) ||
    !isPlotType(unit.plotType) ||
    (unit.availability !== "vacant" && unit.availability !== "taken")
  ) {
    return null;
  }
  return {
    roomPath: unit.roomPath,
    areaId: unit.areaId,
    areaName: unit.areaName,
    plotType: unit.plotType,
    availability: unit.availability,
  };
}

export function parseHousingPayload(value: unknown): HousingPayload | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const payload = value as Record<string, unknown>;
  if (
    payload.schemaVersion !== "player-housing@3" ||
    payload.complete !== true ||
    !Array.isArray(payload.claims) ||
    !Array.isArray(payload.units)
  ) {
    return null;
  }
  const claims: HousingClaimView[] = [];
  for (const candidate of payload.claims) {
    const claim = parseHousingClaim(candidate);
    if (!claim) return null;
    claims.push(claim);
  }
  const units: HousingUnitView[] = [];
  for (const candidate of payload.units) {
    const unit = parseHousingUnit(candidate);
    if (!unit) return null;
    units.push(unit);
  }
  return {
    schemaVersion: "player-housing@3",
    complete: true,
    claims,
    units,
  };
}

export function parseHousingClaims(value: unknown): HousingClaimView[] {
  return parseHousingPayload(value)?.claims ?? [];
}

export function housingErrorMessage(status: number, code: string | null): string {
  if (status === 401 || code === "unauthenticated") {
    return "You're signed out. Reload the game to sign in again.";
  }
  if (status === 403 || code === "plot_claim_forbidden" || code === "claim_forbidden") {
    return "Only its owner can give it up.";
  }
  if (status === 404 || code === "plot_claim_not_found" || code === "claim_not_found") {
    return "That one isn't yours any more.";
  }
  if (
    status === 409 ||
    code === "plot_claim_conflict" ||
    code === "plot_owner_mismatch" ||
    code === "claim_conflict"
  ) {
    return "Something changed there just now, so you still have it. Try again.";
  }
  return "That didn't work just now. Try again in a minute.";
}

const NOT_FOR_VISITORS = "You need an account to have a property here.";
const LIST_FAILED = "The list isn't loading. Try again in a minute.";

/** "maps/demo/rust-market.wam" and "shop-55" as a player would say them. */
export function plainName(raw: string): string {
  const words = raw
    .split("/")
    .pop()!
    .replace(/\.wam$/u, "")
    .replace(/[-_]+/gu, " ")
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function setState(text: string, tone: "neutral" | "error" | "success" = "neutral"): void {
  const state = document.getElementById("rp-housing-state");
  if (!state) return;
  state.textContent = text;
  state.setAttribute("role", tone === "error" ? "alert" : "status");
  state.setAttribute("aria-live", tone === "error" ? "assertive" : "polite");
  state.classList.toggle("rp-error", tone === "error");
  state.classList.toggle("rp-success", tone === "success");
}

function responseCode(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const body = value as { code?: unknown; error?: unknown };
  if (typeof body.code === "string") return body.code;
  return typeof body.error === "string" ? body.error : null;
}

async function responseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function releaseClaim(claim: HousingClaimView, card: HTMLElement): Promise<void> {
  const controls = card.querySelectorAll<HTMLButtonElement>("button");
  for (const control of Array.from(controls)) control.disabled = true;
  setState("One moment...");
  try {
    await ready;
    const response = await fetch("/chat/housing/release", {
      method: "POST",
      credentials: "include",
      headers: headers(true),
      body: JSON.stringify({ claimId: claim.id }),
    });
    const body = await responseJson(response);
    if (!response.ok) {
      setState(housingErrorMessage(response.status, responseCode(body)), "error");
      for (const control of Array.from(controls)) control.disabled = false;
      return;
    }
    const refresh = await loadHousing(
      false,
      "You gave it up. The list isn't loading just now. Try again in a minute.",
    );
    if (refresh === "loaded") {
      setState(`You gave up ${plainName(claim.areaName)}.`, "success");
    }
  } catch {
    setState(housingErrorMessage(503, "housing_unavailable"), "error");
    for (const control of Array.from(controls)) control.disabled = false;
  }
}

function openConfirmation(claim: HousingClaimView, card: HTMLElement): void {
  if (card.querySelector(".rp-housing-confirm")) return;
  const row = card.querySelector<HTMLElement>(".rp-place")!;
  const confirm = el("div", "rp-housing-confirm");
  const actions = el("div", "rp-housing-actions");
  const release = el("button", "", "Yes, give it up");
  release.type = "button";
  release.addEventListener("click", () => void releaseClaim(claim, card));
  const keep = el("button", "rp-housing-quiet", "Keep it");
  keep.type = "button";
  keep.addEventListener("click", () => {
    confirm.remove();
    row.querySelector("button")!.hidden = false;
    row.querySelector("button")!.focus();
  });
  actions.append(release, keep);
  confirm.append(
    el(
      "p",
      "rp-housing-warning",
      `Give up ${plainName(claim.areaName)}? Anybody can take it then. Your furniture stays in it.`,
    ),
    actions,
  );
  row.querySelector("button")!.hidden = true;
  card.append(confirm);
  keep.focus();
}

function placeRow(
  { areaName, plotType, roomPath }: HousingClaimView | HousingUnitView,
  end: HTMLElement,
): HTMLElement {
  const row = el("div", "rp-place");
  const words = el("div");
  words.append(
    el("b", "", plainName(areaName)),
    el("p", "", `${plotTypeLabel(plotType)}, ${plainName(roomPath)}`),
  );
  row.append(words, end);
  return row;
}

function claimCard(claim: HousingClaimView): HTMLElement {
  const card = el("div");
  const release = el("button", "rp-housing-quiet", "Give up");
  release.type = "button";
  release.addEventListener("click", () => openConfirmation(claim, card));
  card.append(placeRow(claim, release));
  return card;
}

function renderHousing({ claims, units }: HousingPayload): void {
  const list = document.getElementById("rp-housing-list");
  if (!list) return;
  const isMine = (unit: HousingUnitView) =>
    claims.some(({ roomPath, areaId }) => roomPath === unit.roomPath && areaId === unit.areaId);
  const others = units.filter((unit) => !isMine(unit));
  // The free ones first: that is what somebody comes here for.
  const free = others.filter(({ availability }) => availability === "vacant");
  const taken = others.filter(({ availability }) => availability === "taken");
  list.replaceChildren(
    ...(claims.length > 0 ? [el("p", "rp-mh", "Yours"), ...claims.map(claimCard)] : []),
    ...(claims.length > 0 && others.length > 0 ? [el("p", "rp-mh", "In the towns")] : []),
    ...free.map((unit) => placeRow(unit, el("span", "rp-free", "Free"))),
    ...taken.map((unit) => placeRow(unit, el("span", "rp-taken-plot", "Taken"))),
    ...(units.length + claims.length === 0
      ? [el("p", "rp-housing-empty", "No homes, shops or stalls are open yet.")]
      : []),
  );
}

/** Nothing is shown rather than a list that may be wrong. */
function renderIncomplete(): void {
  document.getElementById("rp-housing-list")?.replaceChildren();
}

type HousingLoadResult = "loaded" | "failed" | "stale";

async function loadHousing(
  showLoading = true,
  failureMessage?: string,
): Promise<HousingLoadResult> {
  const generation = ++loadGeneration;
  if (showLoading) setState("One moment...");
  await ready;
  try {
    const response = await fetch("/chat/housing.json", {
      credentials: "include",
      headers: headers(),
    });
    const body = await responseJson(response);
    if (generation !== loadGeneration) return "stale";
    if (response.status === 403) {
      renderIncomplete();
      setState(NOT_FOR_VISITORS);
      return "loaded";
    }
    if (!response.ok) {
      renderIncomplete();
      setState(
        failureMessage ?? (response.status === 401 ? housingErrorMessage(401, null) : LIST_FAILED),
        "error",
      );
      return "failed";
    }
    const payload = parseHousingPayload(body);
    if (!payload) {
      renderIncomplete();
      setState(failureMessage ?? LIST_FAILED, "error");
      return "failed";
    }
    renderHousing(payload);
    if (showLoading) setState("");
    return "loaded";
  } catch {
    if (generation !== loadGeneration) return "stale";
    renderIncomplete();
    setState(failureMessage ?? LIST_FAILED, "error");
    return "failed";
  }
}

type PanelView = "chat" | "travel" | "housing" | "report" | "news";

function syncTabState(selected: PanelView): void {
  for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>(".rp-tab"))) {
    const active = button.dataset.view === selected;
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  }
}

function installHousingSurface(): void {
  if (!document.getElementById("rp-housing-style")) {
    const style = el("style");
    style.id = "rp-housing-style";
    style.textContent = HOUSING_STYLE;
    document.head.append(style);
  }
  if (!document.querySelector('.rp-tab[data-view="housing"]')) {
    const tab = el("button", "rp-tab", "Properties");
    tab.type = "button";
    tab.dataset.view = "housing";
    tab.id = "rp-tab-housing";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", "false");
    tab.setAttribute("aria-controls", "rp-housing-view");
    document.querySelector(".tabs")?.append(tab);
  }
  if (!document.getElementById("rp-housing-view")) {
    const view = el("div");
    view.id = "rp-housing-view";
    view.setAttribute("role", "tabpanel");
    view.setAttribute("aria-labelledby", "rp-tab-housing");
    view.hidden = true;
    view.append(
      el(
        "div",
        "rp-housing-intro",
        "Homes, shops and market stalls. To take a free one, walk up to it and press its sign.",
      ),
    );
    const state = el("div", "rp-housing-state");
    state.id = "rp-housing-state";
    state.setAttribute("role", "status");
    state.setAttribute("aria-live", "polite");
    const list = el("div", "rp-housing-list");
    list.id = "rp-housing-list";
    view.append(state, list);
    const travel = document.getElementById("rp-travel-view");
    if (travel) travel.insertAdjacentElement("afterend", view);
    else document.body.append(view);
  }
}

async function activateHousing(): Promise<void> {
  document.getElementById("rp-chat-view")?.toggleAttribute("hidden", true);
  document.getElementById("rp-travel-view")?.toggleAttribute("hidden", true);
  document.getElementById("rp-news-view")?.toggleAttribute("hidden", true);
  document.getElementById("rp-report-view")?.toggleAttribute("hidden", true);
  document.getElementById("rp-housing-view")?.toggleAttribute("hidden", false);
  syncTabState("housing");
  await loadHousing();
}

function wireTabs(): void {
  installHousingSurface();
  // The game puts it in its Menu.
  if (window.parent !== window) window.parent.postMessage({ type: "manytowns-housing" }, "*");
  // Capture at the document so rp-travel's original two-tab handler never sees
  // Properties. Other dynamic modules still receive the event and hide themselves.
  document.addEventListener(
    "click",
    (event) => {
      const button = (event.target as Element | null)?.closest<HTMLElement>(".rp-tab");
      if (!button) return;
      if (button.dataset.view === "housing") {
        event.stopPropagation();
        void activateHousing();
      } else {
        loadGeneration += 1;
        document.getElementById("rp-housing-view")?.toggleAttribute("hidden", true);
      }
    },
    true,
  );
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireTabs);
  else wireTabs();
}
