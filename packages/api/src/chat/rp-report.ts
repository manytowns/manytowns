/**
 * Report-tab shell and public-feedback module for the chat co-website.
 *
 * This module owns the intent chooser and the existing Bug/Feature/Art surface.
 * Private player-report intake lives in rp-conduct.ts and shares only the tab's
 * mount point. Feedback calls authenticate with WA.player.userRoomToken, build
 * DOM with textContent, and send position only as an advisory capture hint.
 */

import { mountConductView } from "./rp-conduct.ts";

type WaLike = any; // eslint-disable-line @typescript-eslint/no-explicit-any
declare global {
  interface Window {
    WA?: WaLike;
    __rpStub?: WaLike;
  }
}

export type PlayerReportType = "bug" | "feature" | "asset";

export interface PublicReport {
  id: string;
  type: "feature" | "asset";
  title: string;
  body: string;
  category: string;
  status: string;
  voteCount: number;
  votedByMe: boolean;
  createdAt: string;
}

export interface ReportNotification {
  id: string;
  itemId: string;
  title: string;
  message: string;
  createdAt: string;
  readAt: string | null;
}

interface MyReport {
  id: string;
  type: PlayerReportType;
  title: string;
  status: string;
  occurrenceCount: number;
  voteCount: number;
  declineReason: string | null;
  updatedAt: string;
}

interface RoadmapItem {
  id: string;
  type: "feature" | "asset";
  title: string;
  category: string;
  voteCount: number;
  lane: "considering" | "planned" | "in_progress";
  rank: number;
  publicNote: string | null;
}

interface DispatchItem {
  id: string;
  type: "feature" | "asset";
  title: string;
  body: string;
  category: string;
  voteCount: number;
  kind: "shipped" | "github_dispatch";
  publishedAt: string;
}

const wa = (): WaLike | undefined =>
  typeof window === "undefined" ? undefined : (window.WA ?? window.__rpStub);
let roomToken: string | undefined;
let feedbackSurface: HTMLElement | null = null;
let suggestionSeq = 0;
let confirmedDistinct = false;
const diagnosticRing: Array<Record<string, unknown>> = [];
let screenshotReady = false;
let redactionStart: { x: number; y: number } | null = null;
let screenshotSource: HTMLImageElement | null = null;
let screenshotSelectionSeq = 0;
const SCREENSHOT_SOURCE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const SCREENSHOT_MAX_BYTES = 8 * 1024 * 1024;

const REPORT_STYLE = `
#rp-report-view{flex:1;overflow-y:auto;min-height:0;padding:.5rem .6rem;display:flex;flex-direction:column;gap:.55rem}
#rp-report-feedback{display:flex;flex-direction:column;gap:.55rem}
.rp-report-box{border:1px solid var(--do-line);border-radius:5px;background:var(--do-panel);padding:.55rem}
.rp-report-box h2{color:var(--do-amber);font-size:13px;text-transform:uppercase;letter-spacing:.12em;margin-bottom:.45rem}
.rp-report-grid{display:grid;grid-template-columns:1fr 1fr;gap:.45rem}
.rp-report-grid>.rp-wide{grid-column:1/-1}
.rp-report-field{display:flex;flex-direction:column;gap:.18rem;min-width:0}
.rp-report-field.rp-wide{grid-column:1/-1}
.rp-report-field>label{color:var(--do-dim);font-size:12px;text-transform:uppercase;letter-spacing:.08em}
.rp-report-field input,.rp-report-field select,.rp-report-field textarea{width:100%;background:var(--do-bg);border:1px solid var(--do-line-2);color:var(--do-ink);border-radius:4px;padding:.35rem .45rem;font:inherit}
.rp-report-field textarea{min-height:64px;resize:vertical}
.rp-report-field input:focus,.rp-report-field select:focus,.rp-report-field textarea:focus{outline:none;border-color:var(--do-amber)}
.rp-report-field input:focus-visible,.rp-report-field select:focus-visible,.rp-report-field textarea:focus-visible,.rp-report-box button:focus-visible,.rp-report-notice button:focus-visible,.rp-tab:focus-visible{outline:2px solid var(--do-amber);outline-offset:2px}
#rp-report-form{display:block;padding:0;border:0;background:transparent}
#rp-report-asset-fields{grid-column:1/-1}
.rp-report-note{color:var(--do-dim);font-size:13px}
.rp-report-actions{display:flex;align-items:center;gap:.4rem;margin-top:.45rem}
.rp-report-state{color:var(--do-dim);font-size:.75rem;line-height:1.35;flex:1;border-left:4px solid transparent;border-radius:3px;padding:.45rem .6rem}
.rp-report-state.rp-error{color:var(--do-low)}
.rp-report-state.rp-success{color:var(--do-ok);border-left-color:var(--do-ok);background:color-mix(in srgb,var(--do-ok) 10%,transparent)}
.rp-report-state.rp-warning{color:var(--do-amber);border-left-color:var(--do-amber)}
.rp-report-list{display:flex;flex-direction:column;gap:.35rem}
.rp-report-card{border:1px solid var(--do-line);border-radius:4px;padding:.45rem;background:var(--do-panel-2)}
.rp-report-title{font-weight:700;color:var(--do-ink);overflow-wrap:anywhere}
.rp-report-meta{color:var(--do-dim);font-size:12px;text-transform:uppercase;letter-spacing:.06em}
.rp-report-card p{margin:.25rem 0;color:var(--do-ink);white-space:pre-wrap;overflow-wrap:anywhere}
.rp-report-card .rp-report-actions{margin-top:.25rem}
.rp-report-card button{padding:.2rem .45rem;font-size:13px}
.rp-report-card button[disabled]{opacity:.55;cursor:default}
.rp-report-suggestions{border-left:2px solid var(--do-amber);padding-left:.45rem}
.rp-report-empty{color:var(--do-dim);font-size:13px;font-style:italic}
.rp-report-notice{border-left:2px solid var(--do-ok);padding:.35rem .45rem;background:var(--do-panel-2)}
.rp-report-notice button{float:right;background:transparent;color:var(--do-dim);border:1px solid var(--do-line-2);padding:.1rem .35rem;font-size:12px}
.rp-report-check{display:flex;align-items:flex-start;gap:.4rem;color:var(--do-dim);font-size:13px}
.rp-report-check input{width:auto;margin-top:.15rem}
#rp-report-shot-preview{max-width:100%;max-height:320px;border:1px solid var(--do-line);cursor:crosshair;background:#000}
.rp-report-lane{display:inline-block;border:1px solid var(--do-line-2);border-radius:999px;padding:.05rem .35rem;margin-right:.3rem;color:var(--do-amber)}
.rp-report-type-group{grid-column:1/-1;border:0;padding:0;margin:0;min-width:0}
.rp-report-type-group legend{color:var(--do-dim);font-size:12px;text-transform:uppercase;letter-spacing:.08em;margin-bottom:.2rem}
.rp-report-type-options{display:grid;grid-template-columns:repeat(3,1fr);gap:.25rem}
.rp-report-type-option{position:relative;min-width:0}
.rp-report-type-option input{position:absolute;opacity:0;inset:auto}
.rp-report-type-option label{display:block;border:1px solid var(--do-line-2);border-radius:4px;padding:.4rem .3rem;text-align:center;color:var(--do-dim);cursor:pointer}
.rp-report-type-option input:checked+label{border-color:var(--do-amber);color:var(--do-ink);background:var(--do-panel-2)}
.rp-report-type-option input:focus-visible+label{outline:2px solid var(--do-amber);outline-offset:2px}
.rp-report-intents{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.45rem}
.rp-report-intent{display:flex;flex-direction:column;align-items:flex-start;text-align:left;gap:.25rem;min-height:88px;padding:.65rem;border:1px solid var(--do-line-2);border-radius:5px;background:var(--do-panel-2);color:var(--do-ink)}
.rp-report-intent:hover,.rp-report-intent[aria-pressed="true"]{border-color:var(--do-amber)}
.rp-report-intent-title{font-weight:700;color:var(--do-amber)}
.rp-report-intent-copy{color:var(--do-dim);font-size:13px;line-height:1.4}
#rp-report-intent-mount:empty{display:none}
@media(max-width:520px){.rp-report-grid,.rp-report-intents{grid-template-columns:1fr}.rp-report-field.rp-wide{grid-column:auto}}
`;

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

function diagnosticPrimitive(value: unknown): string | number | boolean | null {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  return typeof value === "number" && Number.isFinite(value) ? value : String(value);
}

function diagnosticError(value: unknown): Record<string, string | number | boolean | null> | null {
  if (!(value instanceof Error)) return null;
  return { name: value.name, message: value.message, stack: value.stack ?? "" };
}

function diagnosticValue(
  value: unknown,
): string | number | boolean | null | Record<string, unknown> {
  return diagnosticError(value) ?? diagnosticPrimitive(value);
}

function rememberDiagnostic(entry: Record<string, unknown>): void {
  diagnosticRing.push(entry);
  if (diagnosticRing.length > 20) diagnosticRing.splice(0, diagnosticRing.length - 20);
}

function diagnosticsPayload(): Record<string, unknown> {
  return {
    version: "report-panel-diagnostics/v1",
    entries: diagnosticRing.slice(-20),
  };
}

function installDiagnosticRing(): void {
  window.addEventListener("error", (event) => {
    rememberDiagnostic({
      kind: "window_error",
      timestampMs: Date.now(),
      message: event.message,
      ...(event.error instanceof Error ? { error: diagnosticError(event.error) } : {}),
      ...(event.filename ? { filename: event.filename } : {}),
      ...(Number.isInteger(event.lineno) ? { line: event.lineno } : {}),
      ...(Number.isInteger(event.colno) ? { column: event.colno } : {}),
    });
  });
  window.addEventListener("unhandledrejection", (event) => {
    rememberDiagnostic({
      kind: "unhandled_rejection",
      timestampMs: Date.now(),
      reason: diagnosticValue(event.reason),
    });
  });
  const original = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    rememberDiagnostic({
      kind: "console_error",
      timestampMs: Date.now(),
      args: args.slice(0, 20).map(diagnosticValue),
    });
    original(...args);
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

function field(
  label: string,
  input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  wide = false,
): HTMLDivElement {
  const wrap = el("div", `rp-report-field${wide ? " rp-wide" : ""}`);
  const labelNode = el("label", "", label);
  labelNode.htmlFor = input.id;
  wrap.append(labelNode, input);
  return wrap;
}

function option(value: string, label: string): HTMLOptionElement {
  const node = el("option", "", label);
  node.value = value;
  return node;
}

type StateTone = "neutral" | "error" | "success" | "warning";

function stateMessage(text: string, tone: StateTone = "neutral"): void {
  const node = document.getElementById("rp-report-state");
  if (!node) return;
  // Only errors interrupt the screen reader; passive hints (default text,
  // "Sending…", "Image ready…") announce politely so they don't preempt.
  node.setAttribute("role", tone === "error" ? "alert" : "status");
  node.setAttribute("aria-live", tone === "error" ? "assertive" : "polite");
  node.textContent = text;
  node.classList.toggle("rp-error", tone === "error");
  node.classList.toggle("rp-success", tone === "success");
  node.classList.toggle("rp-warning", tone === "warning");
}

function setFormDisabled(disabled: boolean): void {
  const form = document.getElementById("rp-report-form") as HTMLFormElement | null;
  if (!form) return;
  for (const control of Array.from(form.elements)) {
    if (
      control instanceof HTMLButtonElement ||
      control instanceof HTMLInputElement ||
      control instanceof HTMLSelectElement ||
      control instanceof HTMLTextAreaElement
    ) {
      control.disabled = disabled;
    }
  }
  for (const intent of Array.from(
    document.querySelectorAll<HTMLButtonElement>(".rp-report-intent"),
  )) {
    intent.disabled = disabled;
  }
  for (const tab of Array.from(document.querySelectorAll<HTMLButtonElement>(".rp-tab"))) {
    tab.disabled = disabled;
  }
}

async function currentPosition(): Promise<{ x: number; y: number } | undefined> {
  try {
    const position = await wa()?.player?.getPosition?.();
    if (Number.isFinite(position?.x) && Number.isFinite(position?.y)) {
      return { x: Number(position.x), y: Number(position.y) };
    }
  } catch {
    // Position is optional context; submission still works without it.
  }
  return undefined;
}

function reportType(): PlayerReportType {
  const input = document.querySelector<HTMLInputElement>('input[name="rp-report-type"]:checked');
  return input?.value === "feature" || input?.value === "asset" ? input.value : "bug";
}

function renderReportCard(item: PublicReport, suggestion = false): HTMLElement {
  const card = el("article", "rp-report-card");
  card.dataset.itemId = item.id;
  const meta = el(
    "div",
    "rp-report-meta",
    `${item.type} · ${item.category} · ${item.status} · ${item.voteCount} vote${item.voteCount === 1 ? "" : "s"}`,
  );
  card.append(meta, el("div", "rp-report-title", item.title));
  if (!suggestion) card.append(el("p", "", item.body));
  const actions = el("div", "rp-report-actions");
  const active = item.status === "new" || item.status === "triaged" || item.status === "linked";
  const vote = el(
    "button",
    item.votedByMe || !active ? "rp-ghost" : "",
    item.votedByMe ? "Voted" : active ? "Vote" : "Closed",
  );
  vote.type = "button";
  vote.disabled = item.votedByMe || !active;
  vote.addEventListener("click", () => void voteFor(item.id, vote));
  actions.append(vote);
  if (suggestion) actions.append(el("span", "rp-report-note", "Is this what you meant?"));
  card.append(actions);
  return card;
}

async function voteFor(itemId: string, button: HTMLButtonElement): Promise<void> {
  await ready;
  button.disabled = true;
  try {
    const response = await fetch(`/chat/reports/${encodeURIComponent(itemId)}/vote`, {
      method: "POST",
      credentials: "include",
      headers: headers(true),
      body: "{}",
    });
    if (response.status === 401 || response.status === 403) {
      stateMessage("Sign in again before voting.", "error");
      return;
    }
    if (response.status === 409) {
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (data.error === "already voted") {
        button.textContent = "Voted";
        await loadPublicReports();
        return;
      }
      throw new Error("vote rejected");
    }
    if (!response.ok) throw new Error("vote failed");
    button.textContent = "Voted";
    stateMessage("Vote recorded. You will be notified when its status changes.", "success");
    await loadPublicReports();
  } catch {
    button.disabled = false;
    stateMessage("Voting is unavailable right now.", "error");
  }
}

function renderSuggestions(items: PublicReport[], hardDeflect: boolean): void {
  const target = document.getElementById("rp-report-suggestions");
  if (!target) return;
  target.textContent = "";
  target.toggleAttribute("hidden", items.length === 0);
  if (!items.length) return;
  target.append(
    el(
      "div",
      "rp-report-note",
      hardDeflect
        ? "Possible matches: vote for one, or confirm this is different before submitting."
        : "Possible matches for staff context. Bug submission is never blocked.",
    ),
  );
  for (const item of items) target.append(renderReportCard(item, true));
  if (hardDeflect) {
    const distinct = el("button", "rp-ghost", "None match, submit as new");
    distinct.type = "button";
    distinct.addEventListener("click", () => {
      confirmedDistinct = true;
      stateMessage("Confirmed as distinct. Submit once more to create it.");
      (
        document.querySelector("#rp-report-form button[type=submit]") as HTMLButtonElement | null
      )?.focus();
    });
    target.append(distinct);
  }
}

async function loadSuggestions(): Promise<void> {
  const type = reportType();
  const title =
    (document.getElementById("rp-report-title") as HTMLInputElement | null)?.value ?? "";
  const body =
    (document.getElementById("rp-report-body") as HTMLTextAreaElement | null)?.value ?? "";
  const query = `${title} ${body}`.trim();
  const seq = ++suggestionSeq;
  if (query.length < 8) {
    renderSuggestions([], type !== "bug");
    return;
  }
  await ready;
  try {
    const response = await fetch(
      `/chat/reports/similar?type=${encodeURIComponent(type)}&q=${encodeURIComponent(query)}`,
      { credentials: "include", headers: headers() },
    );
    if (!response.ok || seq !== suggestionSeq) return;
    const data = (await response.json()) as { items?: PublicReport[] };
    renderSuggestions(Array.isArray(data.items) ? data.items : [], type !== "bug");
  } catch {
    // Similarity is a helpful deflection, never a reason to lose a draft.
  }
}

function debounceSuggestions(): void {
  const seq = ++suggestionSeq;
  window.setTimeout(() => {
    if (seq === suggestionSeq) void loadSuggestions();
  }, 300);
}

function canvasPoint(canvas: HTMLCanvasElement, event: PointerEvent): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) / rect.width) * canvas.width,
    y: ((event.clientY - rect.top) / rect.height) * canvas.height,
  };
}

function redrawScreenshot(): void {
  const canvas = document.getElementById("rp-report-shot-preview") as HTMLCanvasElement | null;
  if (!canvas || !screenshotSource) return;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(screenshotSource, 0, 0, canvas.width, canvas.height);
}

export function nextScreenshotDimensions(
  width: number,
  height: number,
  encodedBytes: number,
  maxBytes = SCREENSHOT_MAX_BYTES,
): { width: number; height: number } | null {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    !Number.isFinite(encodedBytes) ||
    width < 1 ||
    height < 1 ||
    encodedBytes <= maxBytes
  ) {
    return null;
  }
  // A 480px longest edge is already far below the input ceiling and should
  // always encode within 8 MiB. Stop rather than silently creating a thumbnail
  // if a browser encoder still returns an implausibly large blob.
  if (Math.max(width, height) <= 480) return null;
  const scale = Math.max(0.35, Math.min(0.9, Math.sqrt(maxBytes / encodedBytes) * 0.9));
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
}

export function resetScreenshotPreview(
  preview: { hidden: HTMLElement["hidden"]; width: number; height: number } | null,
): void {
  if (preview) {
    preview.hidden = true;
    preview.width = 0;
    preview.height = 0;
  }
}

export function beginScreenshotSelection(): number {
  screenshotSelectionSeq += 1;
  return screenshotSelectionSeq;
}

export function screenshotSelectionIsCurrent(selection: number): boolean {
  return selection === screenshotSelectionSeq;
}

function clearScreenshotSelection(): number {
  const selection = beginScreenshotSelection();
  screenshotReady = false;
  screenshotSource = null;
  redactionStart = null;
  resetScreenshotPreview(
    document.getElementById("rp-report-shot-preview") as HTMLCanvasElement | null,
  );
  return selection;
}

async function chooseScreenshot(file: File | undefined): Promise<void> {
  const canvas = document.getElementById("rp-report-shot-preview") as HTMLCanvasElement | null;
  const selection = clearScreenshotSelection();
  if (!file) return;
  if (!SCREENSHOT_SOURCE_TYPES.has(file.type) || file.size > SCREENSHOT_MAX_BYTES) {
    stateMessage("Screenshot must be PNG, JPEG, or WebP and no larger than 8 MiB.", "error");
    return;
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("image decode failed"));
      image.src = url;
    });
    if (!screenshotSelectionIsCurrent(selection) || reportType() !== "bug") return;
    if (
      image.naturalWidth < 1 ||
      image.naturalHeight < 1 ||
      image.naturalWidth > 4096 ||
      image.naturalHeight > 4096 ||
      image.naturalWidth * image.naturalHeight > 8_000_000
    ) {
      stateMessage("Screenshot dimensions are too large.", "error");
      return;
    }
    screenshotSource = image;
    if (canvas) {
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.hidden = false;
      redrawScreenshot();
    }
    screenshotReady = true;
    stateMessage(
      "Image ready. Drag on the preview to cover names, chat, or identifying details; Reset redactions starts over.",
    );
  } catch {
    if (screenshotSelectionIsCurrent(selection) && reportType() === "bug") {
      stateMessage("That image could not be previewed.", "error");
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

function encodeCanvasPng(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

async function screenshotBlob(): Promise<Blob | null> {
  const canvas = document.getElementById("rp-report-shot-preview") as HTMLCanvasElement | null;
  if (!canvas) return null;
  let normalized = canvas;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const blob = await encodeCanvasPng(normalized);
    if (!blob) return null;
    if (blob.size <= SCREENSHOT_MAX_BYTES) return blob;
    const next = nextScreenshotDimensions(
      normalized.width,
      normalized.height,
      blob.size,
      SCREENSHOT_MAX_BYTES,
    );
    if (!next) return null;
    const downscaled = document.createElement("canvas");
    downscaled.width = next.width;
    downscaled.height = next.height;
    const context = downscaled.getContext("2d");
    if (!context) return null;
    // Redactions are already painted into `normalized`; scaling those exact
    // pixels preserves them while bringing noisy phone photos under the cap.
    context.drawImage(normalized, 0, 0, next.width, next.height);
    normalized = downscaled;
  }
  return null;
}

async function uploadScreenshot(captureId: string): Promise<boolean> {
  if (!screenshotReady) return true;
  const blob = await screenshotBlob();
  // Selection may be PNG, JPEG, or WebP, but canvas encoding strips source
  // metadata and normalizes the only bytes sent to the API to PNG.
  if (!blob || blob.type !== "image/png" || blob.size > SCREENSHOT_MAX_BYTES) return false;
  const response = await fetch(
    `/chat/reports/captures/${encodeURIComponent(captureId)}/screenshot`,
    {
      method: "PUT",
      credentials: "include",
      headers: { ...headers(), "content-type": "image/png" },
      body: blob,
    },
  );
  return response.ok;
}

async function submitReport(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const type = reportType();
  const title = (document.getElementById("rp-report-title") as HTMLInputElement).value;
  const body = (document.getElementById("rp-report-body") as HTMLTextAreaElement).value;
  const category = (document.getElementById("rp-report-category") as HTMLInputElement).value;
  const referenceImageRef = (document.getElementById("rp-report-reference") as HTMLInputElement)
    .value;
  const assetKind = (document.getElementById("rp-report-asset-kind") as HTMLSelectElement).value;
  const placement = (document.getElementById("rp-report-placement") as HTMLInputElement).value;
  const includeDiagnostics = (
    document.getElementById("rp-report-diagnostics") as HTMLInputElement | null
  )?.checked;
  setFormDisabled(true);
  stateMessage("Sending…");
  try {
    await ready;
    const coords = await currentPosition();
    const response = await fetch("/chat/reports", {
      method: "POST",
      credentials: "include",
      headers: headers(true),
      body: JSON.stringify({
        type,
        title,
        body,
        category: type === "asset" ? "" : category,
        confirmedDistinct,
        ...(type === "asset" ? { referenceImageRef, assetKind, placement } : {}),
        ...(type === "bug" ? { includeDiagnostics } : {}),
        // SDK capture is deliberately namespaced and advisory. The API ignores
        // identity/build/room fields from JSON and validates these coordinates
        // as untrusted-but-attributable context.
        capture: {
          coords,
          ...(type === "bug" && includeDiagnostics ? { diagnostics: diagnosticsPayload() } : {}),
        },
      }),
    });
    const data = (await response.json().catch(() => ({}))) as {
      error?: string;
      deduplicated?: boolean;
      suggestions?: PublicReport[];
      captureId?: string;
    };
    if (response.status === 401 || response.status === 403) {
      stateMessage("Your session expired. Sign in again before submitting.", "error");
      return;
    }
    if (response.status === 409 && Array.isArray(data.suggestions)) {
      renderSuggestions(data.suggestions, true);
      stateMessage("Choose a matching request, or confirm that this is different.", "error");
      return;
    }
    if (!response.ok) {
      stateMessage(data.error ?? "Please check the report fields and try again.", "error");
      return;
    }
    let screenshotUploaded = true;
    if (type === "bug" && screenshotReady && data.captureId) {
      try {
        screenshotUploaded = await uploadScreenshot(data.captureId);
      } catch {
        // The report already committed. Optional evidence failure must never
        // preserve a draft that would encourage the player to submit it twice.
        screenshotUploaded = false;
      }
    }
    (document.getElementById("rp-report-form") as HTMLFormElement).reset();
    clearScreenshotSelection();
    confirmedDistinct = false;
    updateAssetFields();
    renderSuggestions([], false);
    if (!screenshotUploaded) {
      stateMessage(
        "Report saved and visible under My reports, but the optional image could not be attached.",
        "warning",
      );
    } else if (data.deduplicated) {
      stateMessage(
        "Report saved. Your occurrence was added to the existing bug under My reports.",
        "success",
      );
    } else {
      stateMessage("Report saved. Track its status below in My reports.", "success");
    }
    await Promise.all([loadMyReports(), loadPublicReports(), loadNotifications()]);
  } catch {
    stateMessage("Reports are unavailable right now. Your draft is still in the form.", "error");
  } finally {
    setFormDisabled(false);
  }
}

function updateAssetFields(): void {
  const asset = reportType() === "asset";
  const bug = reportType() === "bug";
  document.getElementById("rp-report-asset-fields")?.toggleAttribute("hidden", !asset);
  document.getElementById("rp-report-bug-capture")?.toggleAttribute("hidden", !bug);
  document.getElementById("rp-report-category-field")?.toggleAttribute("hidden", asset);
  const placement = document.getElementById("rp-report-placement") as HTMLInputElement | null;
  const assetKind = document.getElementById("rp-report-asset-kind") as HTMLSelectElement | null;
  const reference = document.getElementById("rp-report-reference") as HTMLInputElement | null;
  const category = document.getElementById("rp-report-category") as HTMLInputElement | null;
  if (placement) placement.required = asset;
  if (assetKind) assetKind.required = asset;
  if (category) {
    category.required = !bug && !asset;
    category.maxLength = 80;
    category.placeholder = bug
      ? "Optional for bugs, e.g. movement or chat"
      : "e.g. community or accessibility";
  }
  if (!asset) {
    if (reference) reference.value = "";
    if (assetKind) assetKind.value = "";
    if (placement) placement.value = "";
  }
  if (!bug) {
    const screenshot = document.getElementById("rp-report-screenshot") as HTMLInputElement | null;
    const diagnostics = document.getElementById("rp-report-diagnostics") as HTMLInputElement | null;
    if (screenshot) screenshot.value = "";
    if (diagnostics) diagnostics.checked = false;
    clearScreenshotSelection();
  }
  confirmedDistinct = false;
  debounceSuggestions();
}

function playerStatusLabel(status: string): string {
  switch (status) {
    case "new":
      return "Received";
    case "triaged":
      return "In review";
    case "linked":
      return "Accepted for work";
    case "shipped":
      return "Shipped";
    case "declined":
      return "Declined";
    default:
      return status.replaceAll("_", " ");
  }
}

function renderMyReport(item: MyReport): HTMLElement {
  const card = el("article", "rp-report-card");
  const signal =
    item.type === "bug"
      ? `${item.occurrenceCount} occurrence${item.occurrenceCount === 1 ? "" : "s"}`
      : `${item.voteCount} vote${item.voteCount === 1 ? "" : "s"}`;
  card.append(
    el("div", "rp-report-meta", `${item.type} · ${playerStatusLabel(item.status)} · ${signal}`),
    el("div", "rp-report-title", item.title),
  );
  if (item.status === "declined" && item.declineReason) {
    card.append(el("p", "", `Staff note: ${item.declineReason}`));
  }
  return card;
}

async function loadMyReports(): Promise<void> {
  const target = document.getElementById("rp-report-mine");
  if (!target) return;
  await ready;
  try {
    const response = await fetch("/chat/reports/mine?limit=50", {
      credentials: "include",
      headers: headers(),
    });
    if (!response.ok) throw new Error("my reports unavailable");
    const data = (await response.json()) as { items?: MyReport[] };
    const items = Array.isArray(data.items) ? data.items : [];
    target.textContent = "";
    if (!items.length) {
      target.append(
        el("div", "rp-report-empty", "You have not submitted or followed anything yet."),
      );
    }
    for (const item of items) target.append(renderMyReport(item));
  } catch {
    target.textContent = "";
    target.append(el("div", "rp-report-empty", "Your report history is unavailable right now."));
  }
}

async function loadPublicReports(): Promise<void> {
  const target = document.getElementById("rp-report-public");
  if (!target) return;
  await ready;
  try {
    const response = await fetch("/chat/reports?limit=50", {
      credentials: "include",
      headers: headers(),
    });
    if (!response.ok) return;
    const data = (await response.json()) as { items?: PublicReport[] };
    const items = Array.isArray(data.items) ? data.items : [];
    target.textContent = "";
    if (!items.length) target.append(el("div", "rp-report-empty", "No public requests yet."));
    for (const item of items) target.append(renderReportCard(item));
  } catch {
    target.textContent = "";
    target.append(el("div", "rp-report-empty", "The request board is unavailable right now."));
  }
}

async function loadDispatches(): Promise<void> {
  const target = document.getElementById("rp-report-dispatches");
  if (!target) return;
  await ready;
  try {
    const response = await fetch("/chat/reports/dispatches", {
      credentials: "include",
      headers: headers(),
    });
    if (!response.ok) return;
    const data = (await response.json()) as { items?: DispatchItem[] };
    const items = Array.isArray(data.items) ? data.items : [];
    target.textContent = "";
    if (!items.length) target.append(el("div", "rp-report-empty", "No dispatches yet."));
    for (const item of items) {
      const card = el("article", "rp-report-card");
      card.append(
        el(
          "div",
          "rp-report-meta",
          `${item.type} · ${item.category} · ${item.kind === "shipped" ? "shipped" : "staff dispatch"}`,
        ),
        el("div", "rp-report-title", item.title),
        el("p", "", item.body),
      );
      target.append(card);
    }
  } catch {
    target.textContent = "";
    target.append(el("div", "rp-report-empty", "Dispatches are unavailable right now."));
  }
}

async function loadRoadmap(): Promise<void> {
  const target = document.getElementById("rp-report-roadmap");
  if (!target) return;
  await ready;
  try {
    const response = await fetch("/chat/reports/roadmap", {
      credentials: "include",
      headers: headers(),
    });
    if (!response.ok) return;
    const data = (await response.json()) as { items?: RoadmapItem[] };
    const items = Array.isArray(data.items) ? data.items : [];
    target.textContent = "";
    if (!items.length) {
      target.append(el("div", "rp-report-empty", "Staff have not published a roadmap yet."));
    }
    for (const item of items) {
      const card = el("article", "rp-report-card");
      const title = el("div", "rp-report-title");
      title.append(el("span", "rp-report-lane", item.lane.replace("_", " ")), item.title);
      card.append(
        el(
          "div",
          "rp-report-meta",
          `${item.type} · ${item.category} · ${item.voteCount} vote${item.voteCount === 1 ? "" : "s"}`,
        ),
        title,
      );
      if (item.publicNote) card.append(el("p", "", item.publicNote));
      target.append(card);
    }
  } catch {
    target.textContent = "";
    target.append(el("div", "rp-report-empty", "The roadmap is unavailable right now."));
  }
}

async function recordPresence(): Promise<void> {
  try {
    await fetch("/chat/reports/presence", {
      method: "POST",
      credentials: "include",
      headers: headers(true),
      body: "{}",
    });
  } catch {
    // Presence is only a delivery hint; in-app notifications remain durable.
  }
}

async function markNotificationRead(id: string, node: HTMLElement): Promise<void> {
  await ready;
  try {
    const response = await fetch(`/chat/reports/notifications/${encodeURIComponent(id)}/read`, {
      method: "POST",
      credentials: "include",
      headers: headers(true),
      body: "{}",
    });
    if (response.ok) node.remove();
  } catch {
    // Leave it visible for retry.
  }
}

async function loadNotifications(): Promise<void> {
  const target = document.getElementById("rp-report-notifications");
  if (!target) return;
  await ready;
  try {
    const response = await fetch("/chat/reports/notifications", {
      credentials: "include",
      headers: headers(),
    });
    if (!response.ok) return;
    const data = (await response.json()) as { items?: ReportNotification[] };
    const items = Array.isArray(data.items) ? data.items : [];
    target.textContent = "";
    target.toggleAttribute("hidden", items.length === 0);
    for (const notice of items) {
      const node = el("div", "rp-report-notice");
      const dismiss = el("button", "", "Mark read");
      dismiss.type = "button";
      dismiss.addEventListener("click", () => void markNotificationRead(notice.id, node));
      node.append(dismiss, el("div", "rp-report-title", notice.title), el("p", "", notice.message));
      target.append(node);
    }
  } catch {
    // Notification polling is best-effort; submissions and voting still work.
  }
}

function buildFeedbackView(): HTMLElement {
  if (feedbackSurface) return feedbackSurface;
  const root = el("div");
  root.id = "rp-report-feedback";

  const notices = el("section", "rp-report-list");
  notices.id = "rp-report-notifications";
  notices.hidden = true;

  const intake = el("section", "rp-report-box");
  intake.append(el("h2", "", "Tell staff what happened or what would help"));
  const form = el("form");
  form.id = "rp-report-form";
  const grid = el("div", "rp-report-grid");
  const typeGroup = el("fieldset", "rp-report-type-group");
  typeGroup.append(el("legend", "", "What do you want to share?"));
  const typeOptions = el("div", "rp-report-type-options");
  for (const [value, label] of [
    ["bug", "Bug"],
    ["feature", "Feature idea"],
    ["asset", "Art or object"],
  ] as const) {
    const wrap = el("div", "rp-report-type-option");
    const input = el("input");
    input.type = "radio";
    input.name = "rp-report-type";
    input.id = `rp-report-type-${value}`;
    input.value = value;
    input.defaultChecked = value === "bug";
    input.checked = input.defaultChecked;
    input.addEventListener("change", updateAssetFields);
    const labelNode = el("label", "", label);
    labelNode.htmlFor = input.id;
    wrap.append(input, labelNode);
    typeOptions.append(wrap);
  }
  typeGroup.append(typeOptions);
  const category = el("input");
  category.id = "rp-report-category";
  category.name = "category";
  category.maxLength = 80;
  category.required = false;
  category.placeholder = "Optional for bugs, e.g. movement or chat";
  const title = el("input");
  title.id = "rp-report-title";
  title.name = "title";
  title.maxLength = 120;
  title.minLength = 3;
  title.required = true;
  title.addEventListener("input", () => {
    confirmedDistinct = false;
    debounceSuggestions();
  });
  const body = el("textarea");
  body.id = "rp-report-body";
  body.name = "body";
  body.maxLength = 4000;
  body.minLength = 10;
  body.required = true;
  body.placeholder = "What happened, or what problem would this solve?";
  body.addEventListener("input", () => {
    confirmedDistinct = false;
    debounceSuggestions();
  });
  const categoryField = field("Category", category, true);
  categoryField.id = "rp-report-category-field";
  grid.append(
    typeGroup,
    categoryField,
    field("Short title", title, true),
    field("Details", body, true),
    el(
      "div",
      "rp-report-note rp-wide",
      "Automatically attached from your session: character, room, served build, browser, time, and current position when available. Diagnostics and images attach only when you choose them.",
    ),
  );

  const assetFields = el("div", "rp-report-grid rp-wide");
  assetFields.id = "rp-report-asset-fields";
  assetFields.hidden = true;
  const reference = el("input");
  reference.id = "rp-report-reference";
  reference.maxLength = 500;
  reference.placeholder = "Optional https:// example (staff-only)";
  const assetKind = el("select");
  assetKind.id = "rp-report-asset-kind";
  assetKind.append(
    option("", "Choose one"),
    option("prop", "Something placed in the world"),
    option("sprite", "Character clothing or appearance"),
    option("unsure", "Not sure, staff can sort it"),
  );
  const placement = el("input");
  placement.id = "rp-report-placement";
  placement.maxLength = 500;
  placement.placeholder = "Where would players see or use it?";
  assetFields.append(
    el(
      "div",
      "rp-report-note rp-wide",
      "Not sure which kind fits? Choose “Not sure” and staff will classify it before any handoff.",
    ),
    field("What kind is it?", assetKind, true),
    field("Example link (optional)", reference, true),
    field("Where would it help?", placement, true),
  );
  grid.append(assetFields);

  const bugCapture = el("div", "rp-report-grid rp-wide");
  bugCapture.id = "rp-report-bug-capture";
  const diagnosticsLabel = el("label", "rp-report-check");
  const diagnostics = el("input");
  diagnostics.id = "rp-report-diagnostics";
  diagnostics.type = "checkbox";
  diagnosticsLabel.htmlFor = diagnostics.id;
  diagnosticsLabel.append(
    diagnostics,
    el(
      "span",
      "",
      `Report panel diagnostics; game-client errors are not visible here. Attach ${diagnosticRing.length} recent entr${diagnosticRing.length === 1 ? "y" : "ies"}.`,
    ),
  );
  const screenshot = el("input");
  screenshot.id = "rp-report-screenshot";
  screenshot.type = "file";
  screenshot.accept = "image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp";
  screenshot.addEventListener("change", () => void chooseScreenshot(screenshot.files?.[0]));
  const shotNote = el(
    "div",
    "rp-report-note",
    "Optional and staff-only. PNG, JPEG, and WebP are accepted, then converted to PNG. Drag solid rectangles over identifying details, or use Blur entire image if you can't drag; attaching an image is never required.",
  );
  const canvas = el("canvas");
  canvas.id = "rp-report-shot-preview";
  canvas.hidden = true;
  canvas.addEventListener("pointerdown", (event) => {
    redactionStart = canvasPoint(canvas, event);
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointerup", (event) => {
    if (!redactionStart) return;
    const end = canvasPoint(canvas, event);
    const context = canvas.getContext("2d");
    if (context) {
      context.fillStyle = "#000";
      context.fillRect(
        Math.min(redactionStart.x, end.x),
        Math.min(redactionStart.y, end.y),
        Math.abs(end.x - redactionStart.x),
        Math.abs(end.y - redactionStart.y),
      );
    }
    redactionStart = null;
  });
  // Dragging rectangles is pointer-only; a keyboard/switch reporter has no way to
  // cover identifying details before uploading a staff-visible screenshot. Offer a
  // keyboard-operable "blur the whole image" fallback so redaction is possible
  // without a pointer (WCAG 2.1.1).
  const blurAll = el("button", "rp-ghost", "Blur entire image");
  blurAll.type = "button";
  blurAll.addEventListener("click", () => {
    const context = canvas.getContext("2d");
    if (context) {
      context.fillStyle = "#000";
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
  });
  const clearRedactions = el("button", "rp-ghost", "Reset redactions");
  clearRedactions.type = "button";
  clearRedactions.addEventListener("click", redrawScreenshot);
  bugCapture.append(
    diagnosticsLabel,
    field("Screenshot", screenshot, true),
    shotNote,
    canvas,
    blurAll,
    clearRedactions,
  );
  grid.append(bugCapture);
  form.append(grid);

  const suggestions = el("div", "rp-report-list rp-report-suggestions");
  suggestions.id = "rp-report-suggestions";
  suggestions.hidden = true;
  form.append(suggestions);
  const actions = el("div", "rp-report-actions");
  const status = el(
    "span",
    "rp-report-state",
    "Bugs stay staff-only. Feature and asset requests are public.",
  );
  status.id = "rp-report-state";
  // Default is a passive hint; stateMessage() escalates to role=alert/assertive
  // only for errors so routine "Sending…"/"Image ready…" updates don't interrupt.
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.setAttribute("aria-atomic", "true");
  const submit = el("button", "", "Submit");
  submit.type = "submit";
  actions.append(status, submit);
  form.append(actions);
  form.addEventListener("submit", (event) => void submitReport(event));
  intake.append(form);

  const mine = el("section", "rp-report-box");
  mine.append(el("h2", "", "My reports"));
  const mineList = el("div", "rp-report-list");
  mineList.id = "rp-report-mine";
  mineList.append(el("div", "rp-report-empty", "Open the tab to load your reports."));
  mine.append(mineList);

  const board = el("section", "rp-report-box");
  board.append(el("h2", "", "Player requests"));
  const list = el("div", "rp-report-list");
  list.id = "rp-report-public";
  list.append(el("div", "rp-report-empty", "Open the tab to load requests."));
  board.append(list);
  const roadmap = el("section", "rp-report-box");
  roadmap.append(el("h2", "", "Roadmap"));
  const roadmapList = el("div", "rp-report-list");
  roadmapList.id = "rp-report-roadmap";
  roadmapList.append(el("div", "rp-report-empty", "Open the tab to load the roadmap."));
  roadmap.append(roadmapList);

  const dispatches = el("section", "rp-report-box");
  dispatches.append(el("h2", "", "What's New / Dispatches"));
  const dispatchList = el("div", "rp-report-list");
  dispatchList.id = "rp-report-dispatches";
  dispatchList.append(el("div", "rp-report-empty", "Open the tab to load dispatches."));
  dispatches.append(dispatchList);

  root.append(notices, intake, mine, board, roadmap, dispatches);
  feedbackSurface = root;
  return root;
}

function setIntentSelection(selected: "feedback" | "conduct"): void {
  for (const button of Array.from(
    document.querySelectorAll<HTMLButtonElement>(".rp-report-intent"),
  )) {
    button.setAttribute("aria-pressed", String(button.dataset.intent === selected));
  }
}

function activateFeedback(target: HTMLElement): void {
  target.replaceChildren(buildFeedbackView());
  setIntentSelection("feedback");
  document.getElementById("rp-report-type-bug")?.focus();
  void Promise.all([
    loadMyReports(),
    loadPublicReports(),
    loadNotifications(),
    loadRoadmap(),
    loadDispatches(),
    recordPresence(),
  ]);
}

function intentCard(
  intent: "feedback" | "conduct",
  title: string,
  copy: string,
  target: HTMLElement,
): HTMLButtonElement {
  const button = el("button", "rp-report-intent");
  button.type = "button";
  button.dataset.intent = intent;
  button.setAttribute("aria-pressed", "false");
  button.setAttribute("aria-controls", target.id);
  button.append(
    el("span", "rp-report-intent-title", title),
    el("span", "rp-report-intent-copy", copy),
  );
  button.addEventListener("click", () => {
    if (intent === "feedback") activateFeedback(target);
    else {
      setIntentSelection("conduct");
      mountConductView(target);
    }
  });
  return button;
}

function showIntentChooser(): void {
  const root = document.getElementById("rp-report-view");
  if (!root) return;
  const chooser = el("section", "rp-report-box");
  const heading = el("h2", "", "What do you want to report?");
  heading.id = "rp-report-intent-heading";
  const mount = el("div");
  mount.id = "rp-report-intent-mount";
  const choices = el("div", "rp-report-intents");
  choices.setAttribute("role", "group");
  choices.setAttribute("aria-labelledby", heading.id);
  choices.append(
    intentCard(
      "feedback",
      "Something's broken, or I have an idea",
      "Bugs, feature ideas, art requests. May become a public issue others can vote on.",
      mount,
    ),
    intentCard(
      "conduct",
      "Report a player",
      "Harassment, impersonation, cheating. Private: only staff see it.",
      mount,
    ),
  );
  chooser.append(heading, choices);
  root.replaceChildren(chooser, mount);
}

type PanelView = "chat" | "travel" | "housing" | "report" | "news";

function syncTabState(selected: PanelView): void {
  for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>(".rp-tab"))) {
    const active = button.dataset.view === selected;
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  }
}

function configureTabSemantics(): void {
  const tablist = document.querySelector<HTMLElement>(".tabs");
  if (!tablist) return;
  tablist.setAttribute("role", "tablist");
  tablist.setAttribute("aria-label", "Player panel");
  const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>(".rp-tab"));
  for (const tab of tabs) {
    const view = (tab.dataset.view ?? "chat") as PanelView;
    const panel = document.getElementById(`rp-${view}-view`);
    tab.id = `rp-tab-${view}`;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", `rp-${view}-view`);
    panel?.setAttribute("role", "tabpanel");
    panel?.setAttribute("aria-labelledby", tab.id);
  }
  const selected = tabs.find((tab) => tab.getAttribute("aria-selected") === "true");
  syncTabState((selected?.dataset.view as PanelView | undefined) ?? "chat");
  if (tablist.dataset.reportKeyboardWired === "true") return;
  tablist.dataset.reportKeyboardWired = "true";
  tablist.addEventListener("keydown", (event) => {
    const current = (event.target as Element | null)?.closest<HTMLButtonElement>('[role="tab"]');
    const shown = tabs.filter((tab) => !tab.hidden);
    if (!current || !shown.includes(current)) return;
    const index = shown.indexOf(current);
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % shown.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + shown.length) % shown.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = shown.length - 1;
    else return;
    event.preventDefault();
    shown[next]?.focus();
    shown[next]?.click();
  });
}

function installReportSurface(): void {
  if (!document.getElementById("rp-report-style")) {
    const style = el("style");
    style.id = "rp-report-style";
    style.textContent = REPORT_STYLE;
    document.head.append(style);
  }
  if (!document.querySelector('.rp-tab[data-view="report"]')) {
    const tab = el("button", "rp-tab", "Report");
    tab.type = "button";
    tab.dataset.view = "report";
    tab.setAttribute("aria-selected", "false");
    // Help opens it: a report isn't something to keep a tab for.
    tab.hidden = true;
    document.querySelector(".tabs")?.append(tab);
  }
  if (!document.getElementById("rp-report-view")) {
    const view = el("div");
    view.id = "rp-report-view";
    view.setAttribute("role", "tabpanel");
    view.hidden = true;
    const travel = document.getElementById("rp-travel-view");
    if (travel) travel.insertAdjacentElement("afterend", view);
  }
  configureTabSemantics();
}

async function activateReport(): Promise<void> {
  showIntentChooser();
  document.getElementById("rp-chat-view")?.toggleAttribute("hidden", true);
  document.getElementById("rp-travel-view")?.toggleAttribute("hidden", true);
  document.getElementById("rp-housing-view")?.toggleAttribute("hidden", true);
  document.getElementById("rp-news-view")?.toggleAttribute("hidden", true);
  document.getElementById("rp-report-view")?.toggleAttribute("hidden", false);
  syncTabState("report");
}

function wireTabs(): void {
  installReportSurface();
  // Capture at the document so rp-travel's existing two-tab button handler never
  // sees the new Report button. Chat/Travel clicks continue to its handler after
  // this module hides the report view.
  document.addEventListener(
    "click",
    (event) => {
      const button = (event.target as Element | null)?.closest<HTMLElement>(".rp-tab");
      if (!button) return;
      if (button.dataset.view === "report") {
        event.stopPropagation();
        void activateReport();
      } else {
        // Route to whichever tab was actually clicked. Collapsing unknown views
        // to "chat" would mark Chat selected when a later-added tab is opened.
        syncTabState((button.dataset.view ?? "chat") as PanelView);
        document.getElementById("rp-report-view")?.toggleAttribute("hidden", true);
      }
    },
    true,
  );
}

if (typeof document !== "undefined") {
  installDiagnosticRing();
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wireTabs);
  else wireTabs();
}
