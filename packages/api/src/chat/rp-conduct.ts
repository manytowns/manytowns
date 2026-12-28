/** Private conduct-report surface mounted inside the existing Report tab. */

type WaLike = any; // eslint-disable-line @typescript-eslint/no-explicit-any
declare global {
  interface Window {
    WA?: WaLike;
    __rpStub?: WaLike;
  }
}

type ConductCategory = "harassment" | "impersonation" | "cheating" | "other";
type ConductStateTone = "neutral" | "error" | "success" | "warning";

interface ConductMineItem {
  id: string;
  category: ConductCategory;
  status: string;
  createdAt: string;
}

export type ConductReportOutcome =
  | { kind: "recorded"; id: string }
  | {
      kind:
        | "unknown_target"
        | "ambiguous_target"
        | "system_actor"
        | "rate_limited"
        | "not_permitted"
        | "session_expired"
        | "failed";
    };

export type ConductAttachmentOutcome =
  | { kind: "attached"; unsealed: number }
  | {
      kind:
        | "subject_mismatch"
        | "already_attached"
        | "no_matching_conversation"
        | "expired"
        | "unknown_report"
        | "session_expired"
        | "failed";
    };

const CONDUCT_STYLE = `
#rp-conduct-view{display:flex;flex-direction:column;gap:.55rem}
.rp-conduct-box{border:1px solid var(--do-line);border-radius:5px;background:var(--do-panel);padding:.55rem}
.rp-conduct-box h2{color:var(--do-amber);font-size:13px;text-transform:uppercase;letter-spacing:.12em;margin-bottom:.45rem}
.rp-conduct-disclosure{border-left:2px solid var(--do-ok);padding:.45rem .55rem;background:var(--do-panel-2);color:var(--do-ink);font-size:13px;line-height:1.45;margin-bottom:.55rem}
#rp-conduct-form{display:block;padding:0;border:0;background:transparent}
.rp-conduct-grid{display:grid;grid-template-columns:1fr 1fr;gap:.45rem}
.rp-conduct-field{display:flex;flex-direction:column;gap:.18rem;min-width:0}
.rp-conduct-field.rp-conduct-wide{grid-column:1/-1}
.rp-conduct-field>label{color:var(--do-dim);font-size:12px;text-transform:uppercase;letter-spacing:.08em}
.rp-conduct-field select,.rp-conduct-field textarea,.rp-conduct-field input{width:100%;background:var(--do-bg);border:1px solid var(--do-line-2);color:var(--do-ink);border-radius:4px;padding:.35rem .45rem;font:inherit}
.rp-conduct-field textarea{min-height:96px;resize:vertical}
.rp-conduct-field select:focus,.rp-conduct-field textarea:focus,.rp-conduct-field input:focus{outline:none;border-color:var(--do-amber)}
.rp-conduct-field select:focus-visible,.rp-conduct-field textarea:focus-visible,.rp-conduct-field input:focus-visible,.rp-conduct-box button:focus-visible{outline:2px solid var(--do-amber);outline-offset:2px}
.rp-conduct-check{display:flex;align-items:flex-start;gap:.4rem;color:var(--do-ink);font-size:13px;margin-top:.55rem}
.rp-conduct-check input{width:auto;margin-top:.15rem}
.rp-conduct-note{color:var(--do-dim);font-size:13px;line-height:1.45;margin-top:.3rem}
.rp-conduct-actions{display:flex;align-items:center;gap:.4rem;margin-top:.55rem}
.rp-conduct-state{color:var(--do-dim);font-size:.75rem;line-height:1.35;flex:1;border-left:4px solid transparent;border-radius:3px;padding:.45rem .6rem}
.rp-conduct-state.rp-conduct-error{color:var(--do-low)}
.rp-conduct-state.rp-conduct-success{color:var(--do-ok);border-left-color:var(--do-ok);background:color-mix(in srgb,var(--do-ok) 10%,transparent)}
.rp-conduct-state.rp-conduct-warning{color:var(--do-amber);border-left-color:var(--do-amber)}
.rp-conduct-list{display:flex;flex-direction:column;gap:.35rem}
.rp-conduct-card{border:1px solid var(--do-line);border-radius:4px;padding:.45rem;background:var(--do-panel-2)}
.rp-conduct-meta{color:var(--do-dim);font-size:12px;text-transform:uppercase;letter-spacing:.06em}
.rp-conduct-empty{color:var(--do-dim);font-size:13px;font-style:italic}
@media(max-width:520px){.rp-conduct-grid{grid-template-columns:1fr}.rp-conduct-field.rp-conduct-wide{grid-column:auto}}
`;

const wa = (): WaLike | undefined =>
  typeof window === "undefined" ? undefined : (window.WA ?? window.__rpStub);

let roomToken: string | undefined;
let surface: HTMLElement | null = null;
let sending = false;

const ready: Promise<void> = (async () => {
  const api = wa();
  if (!api?.onInit) return;
  try {
    await api.onInit();
    roomToken = api.player?.userRoomToken;
  } catch {
    roomToken = undefined;
    return;
  }
  try {
    await api.players?.configureTracking?.({ players: true, movement: true });
  } catch {
    // Presence is optional. A tracking failure must not discard a valid room
    // token or block status reads and reports entered from a stale picker.
  }
})();

function headers(json = false): Record<string, string> {
  return {
    ...(json ? { "content-type": "application/json" } : {}),
    ...(roomToken ? { "X-Room-Token": roomToken } : {}),
  };
}

function jsonRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

async function responseRecord(response: Response): Promise<Record<string, unknown> | null> {
  if (response.redirected) return null;
  try {
    return jsonRecord(await response.json());
  } catch {
    return null;
  }
}

/** A 2xx is insufficient: require the exact non-redirected JSON acknowledgement. */
export async function conductReportOutcome(response: Response): Promise<ConductReportOutcome> {
  const payload = await responseRecord(response);
  const keys = payload ? Object.keys(payload).sort() : [];
  if (
    !response.redirected &&
    response.ok &&
    keys.length === 2 &&
    keys[0] === "id" &&
    keys[1] === "ok" &&
    payload?.ok === true &&
    typeof payload.id === "string" &&
    payload.id.length > 0
  ) {
    return { kind: "recorded", id: payload.id };
  }
  if (
    response.status === 403 &&
    keys.length === 1 &&
    keys[0] === "error" &&
    payload?.error === "banned"
  ) {
    return { kind: "not_permitted" };
  }
  if (response.status === 401 || response.status === 403) return { kind: "session_expired" };
  if (response.status === 404 && payload?.error === "unknown_target") {
    return { kind: "unknown_target" };
  }
  if (response.status === 404 && payload?.error === "ambiguous_target") {
    return { kind: "ambiguous_target" };
  }
  if (
    response.status === 422 &&
    keys.length === 1 &&
    keys[0] === "error" &&
    payload?.error === "system_actor_not_reportable"
  ) {
    return { kind: "system_actor" };
  }
  if (response.status === 429) return { kind: "rate_limited" };
  return { kind: "failed" };
}

/** Attachment success is also an exact, non-redirected acknowledgement. */
export async function conductAttachmentOutcome(
  response: Response,
): Promise<ConductAttachmentOutcome> {
  const payload = await responseRecord(response);
  const keys = payload ? Object.keys(payload) : [];
  if (
    !response.redirected &&
    response.ok &&
    keys.length === 1 &&
    keys[0] === "unsealed" &&
    typeof payload?.unsealed === "number" &&
    Number.isSafeInteger(payload.unsealed) &&
    payload.unsealed > 0
  ) {
    return { kind: "attached", unsealed: payload.unsealed };
  }
  if (response.status === 401 || response.status === 403) return { kind: "session_expired" };
  if (response.status === 404 && payload?.error === "unknown_report") {
    return { kind: "unknown_report" };
  }
  if (response.status === 409 && payload?.error === "attachment_subject_mismatch") {
    return { kind: "subject_mismatch" };
  }
  if (response.status === 409 && payload?.error === "attachment_already_attached") {
    return { kind: "already_attached" };
  }
  if (response.status === 409 && payload?.error === "attachment_no_matching_conversation") {
    return { kind: "no_matching_conversation" };
  }
  if (response.status === 409 && payload?.error === "attachment_expired") {
    return { kind: "expired" };
  }
  return { kind: "failed" };
}

/** Read the same client-side nearby-player source as slash-command targeting. */
export function nearbyPlayerNames(api: WaLike | undefined): string[] {
  const names: string[] = [];
  try {
    for (const player of api?.players?.list?.() ?? []) {
      const name = typeof player?.name === "string" ? player.name.trim() : "";
      if (name) names.push(name);
    }
  } catch {
    return [];
  }
  return names.sort((left, right) => left.localeCompare(right));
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

function option(value: string, label: string): HTMLOptionElement {
  const node = el("option", "", label);
  node.value = value;
  return node;
}

function field(
  label: string,
  input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  wide = false,
): HTMLDivElement {
  const wrap = el("div", `rp-conduct-field${wide ? " rp-conduct-wide" : ""}`);
  const labelNode = el("label", "", label);
  labelNode.htmlFor = input.id;
  wrap.append(labelNode, input);
  return wrap;
}

function stateMessage(text: string, tone: ConductStateTone = "neutral"): void {
  const node = document.getElementById("rp-conduct-state");
  if (!node) return;
  node.setAttribute("role", tone === "error" ? "alert" : "status");
  node.setAttribute("aria-live", tone === "error" ? "assertive" : "polite");
  node.textContent = text;
  node.classList.toggle("rp-conduct-error", tone === "error");
  node.classList.toggle("rp-conduct-success", tone === "success");
  node.classList.toggle("rp-conduct-warning", tone === "warning");
}

function setFormDisabled(disabled: boolean): void {
  const form = document.getElementById("rp-conduct-form") as HTMLFormElement | null;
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

async function loadNearbyPlayers(): Promise<void> {
  await ready;
  const picker = document.getElementById("rp-conduct-subject") as HTMLSelectElement | null;
  if (!picker) return;
  const previous = picker.value;
  const names = nearbyPlayerNames(wa());
  picker.replaceChildren(option("", names.length ? "Choose a nearby player" : "No players nearby"));
  for (const name of names) picker.append(option(name, name));
  if (names.includes(previous)) picker.value = previous;
}

function conductStatusLabel(status: string): string {
  switch (status) {
    case "new":
      return "Received";
    case "reviewing":
      return "In review";
    case "needs_info":
      return "Needs information";
    case "actioned":
      return "Actioned";
    case "declined":
      return "Declined";
    default:
      return status.replaceAll("_", " ");
  }
}

function renderMine(items: ConductMineItem[]): void {
  const target = document.getElementById("rp-conduct-mine");
  if (!target) return;
  target.textContent = "";
  if (!items.length) {
    target.append(el("div", "rp-conduct-empty", "You have not filed a player report."));
    return;
  }
  for (const item of items) {
    const card = el("article", "rp-conduct-card");
    const created = new Date(item.createdAt);
    const date = Number.isFinite(created.getTime()) ? created.toLocaleDateString() : "Date unknown";
    card.append(
      el(
        "div",
        "rp-conduct-meta",
        `${item.category} · ${conductStatusLabel(item.status)} · ${date}`,
      ),
      el("div", "", `Report ${item.id.slice(0, 8)}`),
    );
    target.append(card);
  }
}

async function loadMine(): Promise<void> {
  await ready;
  const target = document.getElementById("rp-conduct-mine");
  if (!target) return;
  try {
    const response = await fetch("/chat/conduct/mine", {
      credentials: "include",
      headers: headers(),
    });
    if (response.redirected || !response.ok) throw new Error("conduct status read failed");
    const payload = jsonRecord(await response.json());
    const items = Array.isArray(payload?.items) ? (payload.items as ConductMineItem[]) : null;
    if (!items) throw new Error("conduct status payload invalid");
    renderMine(items);
  } catch {
    target.replaceChildren(
      el("div", "rp-conduct-empty", "Your player-report status is unavailable right now."),
    );
  }
}

function reportFailureMessage(kind: ConductReportOutcome["kind"]): string {
  switch (kind) {
    case "unknown_target":
      return "That player is no longer nearby. Refresh the list and choose again.";
    case "ambiguous_target":
      return "More than one nearby player has that name. Contact staff directly.";
    case "system_actor":
      return "That is a system character, not a player. If something about it is wrong, tell staff directly.";
    case "rate_limited":
      return "You have filed several reports recently. Try again shortly.";
    case "not_permitted":
      return "This account is not permitted to file player reports. Contact staff if you need help.";
    case "session_expired":
      return "Your session expired. Sign in again before filing this report.";
    default:
      return "Could not confirm whether the report was filed. Check Your reports before retrying, or contact staff directly.";
  }
}

function attachmentFailureMessage(kind: ConductAttachmentOutcome["kind"]): string {
  switch (kind) {
    case "subject_mismatch":
      return "the conversation does not match the player named in this report";
    case "already_attached":
      return "a conversation is already permanently attached to this report";
    case "no_matching_conversation":
      return "no sealed messages matched that player and UTC day";
    case "expired":
      return "that UTC-day conversation is past the retention window";
    case "unknown_report":
      return "the report could not be matched to your session";
    case "session_expired":
      return "your session expired before the conversation could be attached";
    default:
      return "the attachment service is unavailable";
  }
}

function updateAttachmentFields(): void {
  const attach = document.getElementById("rp-conduct-attach") as HTMLInputElement | null;
  const day = document.getElementById("rp-conduct-day") as HTMLInputElement | null;
  const dayField = document.getElementById("rp-conduct-day-field");
  const enabled = Boolean(attach?.checked);
  dayField?.toggleAttribute("hidden", !enabled);
  if (day) {
    day.disabled = !enabled;
    day.required = enabled;
  }
}

function resetFiledForm(form: HTMLFormElement): void {
  form.reset();
  const day = document.getElementById("rp-conduct-day") as HTMLInputElement | null;
  if (day) day.value = new Date().toISOString().slice(0, 10);
  updateAttachmentFields();
  void loadNearbyPlayers();
}

async function submitConduct(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  if (sending) return;
  const form = event.currentTarget as HTMLFormElement;
  const target = (document.getElementById("rp-conduct-subject") as HTMLSelectElement).value;
  const category = (document.getElementById("rp-conduct-category") as HTMLSelectElement)
    .value as ConductCategory;
  const body = (document.getElementById("rp-conduct-body") as HTMLTextAreaElement).value;
  const attach = (document.getElementById("rp-conduct-attach") as HTMLInputElement).checked;
  const day = (document.getElementById("rp-conduct-day") as HTMLInputElement).value;
  sending = true;
  setFormDisabled(true);
  stateMessage("Sending your private report…");
  try {
    await ready;
    const response = await fetch("/chat/conduct/report", {
      method: "POST",
      credentials: "include",
      headers: headers(true),
      body: JSON.stringify({ target, category, body }),
    });
    const outcome = await conductReportOutcome(response);
    if (outcome.kind !== "recorded") {
      stateMessage(reportFailureMessage(outcome.kind), "error");
      if (outcome.kind === "failed") await loadMine();
      return;
    }
    if (!attach) {
      resetFiledForm(form);
      stateMessage("Report filed privately. Track its status below.", "success");
      await loadMine();
      return;
    }

    stateMessage("Report filed. Attaching the selected UTC-day conversation…");
    let attachment: ConductAttachmentOutcome = { kind: "failed" };
    try {
      const attachmentResponse = await fetch("/chat/whisper/attach-to-report", {
        method: "POST",
        credentials: "include",
        headers: headers(true),
        body: JSON.stringify({ with: target, day, reportId: outcome.id }),
      });
      attachment = await conductAttachmentOutcome(attachmentResponse);
    } catch {
      // The report already committed. The warning below must not invite a duplicate filing.
    }
    resetFiledForm(form);
    if (attachment.kind === "attached") {
      stateMessage(
        `Report filed privately. ${attachment.unsealed} whisper message${attachment.unsealed === 1 ? "" : "s"} permanently attached for staff.`,
        "success",
      );
    } else {
      stateMessage(
        `Report filed, but the conversation was not attached: ${attachmentFailureMessage(attachment.kind)}. Do not file the report again; contact staff if you still need to share evidence.`,
        "warning",
      );
    }
    await loadMine();
  } catch {
    stateMessage(
      "Could not confirm whether the report was filed. Check Your reports before retrying, or contact staff directly.",
      "error",
    );
    await loadMine();
  } finally {
    sending = false;
    setFormDisabled(false);
    updateAttachmentFields();
  }
}

function ensureStyles(): void {
  if (document.getElementById("rp-conduct-style")) return;
  const style = el("style");
  style.id = "rp-conduct-style";
  style.textContent = CONDUCT_STYLE;
  document.head.append(style);
}

function buildSurface(): HTMLElement {
  if (surface) return surface;
  const view = el("div");
  view.id = "rp-conduct-view";

  const intake = el("section", "rp-conduct-box");
  intake.append(el("h2", "", "Report a player"));
  const disclosure = el(
    "div",
    "rp-conduct-disclosure",
    "Staff will see your name so they can follow up. The person you report is not told who reported them. If staff take action, they are told the action only.",
  );
  disclosure.id = "rp-conduct-disclosure";
  intake.append(disclosure);

  const form = el("form");
  form.id = "rp-conduct-form";
  form.setAttribute("aria-describedby", disclosure.id);
  const grid = el("div", "rp-conduct-grid");
  const subject = el("select");
  subject.id = "rp-conduct-subject";
  subject.name = "target";
  subject.required = true;
  subject.setAttribute("aria-describedby", disclosure.id);
  subject.append(option("", "Loading nearby players…"));
  const category = el("select");
  category.id = "rp-conduct-category";
  category.name = "category";
  category.required = true;
  category.append(
    option("harassment", "Harassment"),
    option("impersonation", "Impersonation"),
    option("cheating", "Cheating"),
    option("other", "Other"),
  );
  const body = el("textarea");
  body.id = "rp-conduct-body";
  body.name = "body";
  body.maxLength = 4000;
  body.required = true;
  body.placeholder = "Describe what happened. Staff will keep this report private.";
  grid.append(
    field("Who", subject),
    field("What kind", category),
    field("What happened", body, true),
  );

  const refresh = el("button", "rp-ghost", "Refresh nearby players");
  refresh.type = "button";
  refresh.addEventListener("click", () => void loadNearbyPlayers());
  grid.append(refresh);
  form.append(grid);

  const attachLabel = el("label", "rp-conduct-check");
  const attach = el("input");
  attach.id = "rp-conduct-attach";
  attach.type = "checkbox";
  attachLabel.htmlFor = attach.id;
  attach.addEventListener("change", updateAttachmentFields);
  attachLabel.append(attach, el("span", "", "Attach a whisper conversation (optional)"));
  const attachmentNotice = el(
    "p",
    "rp-conduct-note",
    "A thread is one player pair per UTC day. Choose the UTC day you are attaching. Attaching is irreversible: it permanently unseals those messages for staff. Only your own conversation with the player named above can be attached; a mismatch is refused. If you attach nothing, the report files normally.",
  );
  attachmentNotice.id = "rp-conduct-attachment-notice";
  attach.setAttribute("aria-describedby", attachmentNotice.id);
  form.append(attachLabel, attachmentNotice);
  const day = el("input");
  day.id = "rp-conduct-day";
  day.type = "date";
  day.value = new Date().toISOString().slice(0, 10);
  const dayField = field("Conversation UTC day", day, true);
  dayField.id = "rp-conduct-day-field";
  dayField.hidden = true;
  form.append(dayField);

  const actions = el("div", "rp-conduct-actions");
  const status = el(
    "span",
    "rp-conduct-state",
    "Private: only staff see it. Nothing is posted to the public request board.",
  );
  status.id = "rp-conduct-state";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.setAttribute("aria-atomic", "true");
  const submit = el("button", "", "File private report");
  submit.type = "submit";
  actions.append(status, submit);
  form.append(actions);
  form.addEventListener("submit", (event) => void submitConduct(event));
  intake.append(form);

  const mine = el("section", "rp-conduct-box");
  mine.append(el("h2", "", "Your reports"));
  const mineList = el("div", "rp-conduct-list");
  mineList.id = "rp-conduct-mine";
  mineList.append(el("div", "rp-conduct-empty", "Loading your player reports…"));
  mine.append(mineList);
  view.append(intake, mine);
  surface = view;
  return view;
}

/** Mount exactly one private surface into the shared Report-tab intent slot. */
export function mountConductView(target: HTMLElement): void {
  ensureStyles();
  target.replaceChildren(buildSurface());
  updateAttachmentFields();
  void Promise.all([loadNearbyPlayers(), loadMine()]);
  document.getElementById("rp-conduct-subject")?.focus();
}
