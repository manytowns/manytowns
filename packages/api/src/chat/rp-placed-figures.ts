/** Staff's figures in the room. The server checks every choice again. */
import type { NpcEntry, NpcOffer } from "./rp-npc.ts";
import { askScreen, el, postScreen, wa } from "./rp-screen.ts";

const REQUEST_TIMEOUT_MS = 10_000;
const REFRESH_TIMEOUT_MS = 5_000;

export interface PlacedFigure {
  id: string;
  npcId: string | null;
  characterId: string | null;
  name: string;
  picture: string;
  ownerId: string;
  isMine: boolean;
  revision: number;
  steppedInBy: string | null;
  isWalking: boolean;
  why: string | null;
}
export interface PlacedAnswer {
  limits?: { owner: number; room: number };
  figures: PlacedFigure[];
  playingPlaced: string | null;
}
/** Keep only figures still available, including after a takeover or removal. */
export function selectedFigures(
  figures: PlacedFigure[],
  selected: ReadonlySet<string>,
): PlacedFigure[] {
  return figures.filter((figure) => selected.has(figure.id));
}
export interface FigureSelection {
  ids: string[];
  revisions: Record<string, number>;
  names: string[];
}
/** A confirmation belongs to these figures in this state, never whatever is picked later. */
export function figureSelection(figures: readonly PlacedFigure[]): FigureSelection {
  return {
    ids: figures.map(({ id }) => id),
    revisions: Object.fromEntries(figures.map(({ id, revision }) => [id, revision])),
    names: figures.map(({ name }) => name),
  };
}
export function sameFigureSelection(
  figures: readonly PlacedFigure[],
  selection: FigureSelection,
): boolean {
  return (
    figures.length === selection.ids.length &&
    figures.every(({ id, revision }) => selection.revisions[id] === revision)
  );
}
export function figurePermissions(figures: readonly PlacedFigure[]) {
  const isPlayed = figures.some(({ steppedInBy }) => steppedInBy !== null);
  const isOtherStaff = figures.some(({ isMine }) => !isMine);
  return {
    canDirect: figures.length > 0 && !isPlayed && !isOtherStaff,
    needsTakeover: isPlayed || isOtherStaff,
    isPlayed,
  };
}
/** Only facts drawn in the room controls warrant replacing their DOM. */
export function figureViewKey(answer: PlacedAnswer): string {
  return JSON.stringify({
    limits: answer.limits,
    playingPlaced: answer.playingPlaced,
    figures: answer.figures.map(
      ({ id, npcId, characterId, name, isMine, steppedInBy, isWalking, why }) => ({
        id,
        npcId,
        characterId,
        name,
        isMine,
        steppedInBy,
        isWalking,
        why,
      }),
    ),
  });
}
export function fixedFigureFor(
  npc: Pick<NpcEntry, "id" | "places">,
  figures: readonly PlacedFigure[],
): PlacedFigure | undefined {
  return npc.places === 1 ? figures.find(({ npcId }) => npcId === npc.id) : undefined;
}
export function lineAfterSending(current: string, submitted: string, sent: boolean): string {
  return sent && current === submitted ? "" : current;
}
/** A late poll may not put back the state from before a command. */
export function figureLoadSequence() {
  let version = 0;
  return {
    start: () => ++version,
    isCurrent: (ticket: number) => ticket === version,
    invalidate: () => {
      version++;
    },
  };
}
/** An unconfirmed placement is checked in the room before anybody adds another group. */
export function placementRecovery(createdIds: readonly string[] | undefined, uncertain: boolean) {
  return {
    showRoom: uncertain || !!createdIds?.length,
    selected: uncertain ? [] : [...(createdIds ?? [])],
  };
}
/** Keep the keyboard with the requested figures when a confirming button goes away. */
export function figureActionFocus(
  preferred: string | undefined,
  ids: readonly string[],
  available: (id: string) => boolean,
): string | undefined {
  return [preferred, ...ids.map((id) => `figure-${id}`), "figure-controls"].find(
    (id): id is string => !!id && available(id),
  );
}
const button = (label: string, act: () => void, isMain = false): HTMLButtonElement => {
  const node = el("button", isMain ? "go" : "btn", label);
  node.type = "button";
  node.id = `figure-act-${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}`;
  node.addEventListener("click", act);
  return node;
};
const borderless = (node: HTMLFieldSetElement): HTMLFieldSetElement => {
  node.style.cssText = "border:0;padding:0;margin:0;min-width:0;display:grid;gap:10px";
  return node;
};

export function placedFiguresDesk(desk: {
  say(text: string): void;
  draw(): void;
  send(path: string, body: Record<string, unknown>): Promise<boolean>;
  saveNote(): Promise<void>;
  tellRoom(): void;
  showFigures(): void;
  addFigures(): void;
}) {
  let state: PlacedAnswer = { figures: [], playingPlaced: null };
  let selected = new Set<string>();
  let busy = false;
  let refreshing = false;
  let pendingLoads = 0;
  let isPressing = false;
  const loads = figureLoadSequence();
  let loaded = false;
  let failure = "";
  let line = "";
  let facing = "up";
  const counts = new Map<string, string>();
  let moreOpen = false;
  let removing: FigureSelection | null = null;
  let picking: (Promise<{ x: number; y: number } | null> & { cancel?(): void }) | null = null;

  function keepPlace(render: () => void): void {
    const active = document.activeElement;
    const focus = active?.id;
    const field =
      active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active : null;
    const caret = field?.selectionStart ?? null;
    const end = field?.selectionEnd ?? null;
    const body = document.getElementById("body");
    const scroll = body?.scrollTop;
    const anchoredTop =
      active && body?.contains(active) ? active.getBoundingClientRect().top : undefined;
    render();
    const again = focus ? document.getElementById(focus) : null;
    again?.focus({ preventScroll: true });
    if (
      caret !== null &&
      again &&
      (again instanceof HTMLInputElement || again instanceof HTMLTextAreaElement)
    ) {
      again.setSelectionRange(caret, end);
    }
    if (scroll !== undefined && body) {
      body.scrollTop = scroll;
      if (anchoredTop !== undefined && again && body.contains(again)) {
        body.scrollTop += again.getBoundingClientRect().top - anchoredTop;
      }
    }
  }
  function draw(): void {
    keepPlace(desk.draw);
  }
  function canRefresh(): boolean {
    const section = document.getElementById("figure-controls");
    return (
      !!section?.getClientRects().length &&
      !document.hidden &&
      !busy &&
      !picking &&
      !removing &&
      !isPressing &&
      !document.body.hasAttribute("aria-busy")
    );
  }
  async function refresh(): Promise<void> {
    if (refreshing || pendingLoads > 0 || !canRefresh()) return;
    refreshing = true;
    try {
      const changed = await load(true);
      if (!changed || !canRefresh()) return;
      const old = document.getElementById("figure-controls");
      if (!old) return;
      moreOpen = old.querySelector<HTMLDetailsElement>("#figure-more")?.open ?? moreOpen;
      keepPlace(() => old.replaceWith(controls()));
    } finally {
      refreshing = false;
    }
  }
  const chosen = () => selectedFigures(state.figures, selected);
  function pick(ids: Iterable<string>): void {
    selected = new Set(ids);
    removing = null;
    draw();
  }
  async function load(background = false): Promise<boolean> {
    const ticket = loads.start();
    const before = `${loaded} ${failure} ${figureViewKey(state)}`;
    pendingLoads++;
    try {
      const result = await askScreen<PlacedAnswer>("/chat/npc/figures.json", {
        timeoutMs: REFRESH_TIMEOUT_MS,
      });
      if (!loads.isCurrent(ticket) || (background && !canRefresh())) return false;
      loaded = true;
      if (!result.ok) failure = "The figures did not load.";
      else {
        failure = "";
        state = result.body;
        selected = new Set(chosen().map(({ id }) => id));
        if (removing && !sameFigureSelection(chosen(), removing)) removing = null;
      }
      return before !== `${loaded} ${failure} ${figureViewKey(state)}`;
    } finally {
      pendingLoads--;
    }
  }
  async function post(path: string, body: Record<string, unknown>): Promise<boolean> {
    if (busy) return false;
    loads.invalidate();
    busy = true;
    const focused = document.activeElement?.id;
    let created = false;
    let showingRoom = false;
    let succeeded = false;
    const focusIds = Array.isArray(body.ids)
      ? body.ids.filter((id): id is string => typeof id === "string")
      : [...selected];
    draw();
    try {
      const result = await postScreen<{ done?: string; createdIds?: string[] }>(
        `/chat/npc${path}`,
        body,
        false,
        { timeoutMs: REQUEST_TIMEOUT_MS, reportUncertain: true },
      );
      await load();
      succeeded = result.ok;
      if (result.ok) desk.tellRoom();
      const uncertain = !result.ok && result.uncertain === true;
      const uncertainPlace = path === "/place" && uncertain;
      if (path === "/place") {
        const recovery = placementRecovery(
          result.ok ? result.body.createdIds : undefined,
          uncertainPlace,
        );
        if (recovery.showRoom) {
          selected = new Set(recovery.selected);
          removing = null;
          created = result.ok;
          showingRoom = true;
          desk.showFigures();
        }
      }
      desk.say(
        uncertainPlace
          ? "We could not confirm the placement. Check the room before adding more."
          : uncertain
            ? body.do === "say"
              ? "We could not confirm the line. Check the room before sending it again."
              : "We could not confirm that action. Check the figures before trying again."
            : result.ok
              ? body.do === "say"
                ? "Line sent."
                : (result.body.done ?? "Done.")
              : result.message,
      );
      return result.ok;
    } finally {
      busy = false;
      draw();
      if (showingRoom) {
        document.getElementById("body")!.scrollTop = 0;
        document
          .getElementById(created ? "figure-act-send-to-spot" : "figure-controls")
          ?.focus({ preventScroll: true });
      } else {
        const focus = figureActionFocus(
          succeeded && body.do === "say" ? "figure-line" : focused,
          focusIds,
          (id) => {
            const element = document.getElementById(id);
            return !!element?.getClientRects().length && !element.matches(":disabled");
          },
        );
        if (focus) document.getElementById(focus)?.focus();
      }
    }
  }
  async function choose(): Promise<{ x: number; y: number } | null> {
    if (picking || busy) return null;
    const choose = wa()?.room?.mark?.choose;
    if (!choose) {
      desk.say("Open this page from the town to pick a spot.");
      return null;
    }
    desk.say("Choose where the figures go.");
    try {
      picking = choose({ look: "place", within: "room" });
      const at = await picking;
      if (!at) desk.say("Cancelled.");
      return at ? { x: at.x, y: at.y - 16 } : null;
    } catch {
      desk.say("The spot could not be picked. Try again.");
      return null;
    } finally {
      picking = null;
    }
  }
  async function order(doWhat: string, more: Record<string, unknown> = {}): Promise<boolean> {
    const figures = chosen();
    if (figures.length === 0) return false;
    const { ids, revisions } = figureSelection(figures);
    return post("/figures", { do: doWhat, ids, revisions, ...more });
  }
  function requestRemoval(): void {
    removing = figureSelection(chosen());
    moreOpen = true;
    draw();
    document.getElementById("figure-act-keep-them")?.focus({ preventScroll: true });
  }
  function confirmRemoval(): void {
    const confirmed = removing;
    removing = null;
    if (!confirmed || !sameFigureSelection(chosen(), confirmed)) {
      desk.say("The figures changed. Pick them again.");
      draw();
      return;
    }
    void post("/figures", { do: "remove", ids: confirmed.ids, revisions: confirmed.revisions });
  }

  function controls(): HTMLElement {
    const section = el(
      "section",
      "box",
      el(
        "div",
        "acts",
        el("h3", "", "Figures in this room"),
        button("Add figures", desk.addFigures),
      ),
    );
    section.id = "figure-controls";
    section.tabIndex = -1;
    section.append(
      el(
        "p",
        "dim small",
        "Before leaving, have another staff member take over your figures, or take them out.",
      ),
    );
    section.setAttribute("aria-label", "Figures in this room");
    if (!loaded) {
      section.append(el("p", "dim", "Loading figures…"));
      return section;
    }
    if (failure) {
      section.append(
        el("p", "dim", failure),
        button("Try again", () => void load().then(draw)),
      );
      return section;
    }
    if (state.figures.length === 0) {
      section.append(el("p", "dim", "Choose an NPC below, then Place in room."));
      return section;
    }
    const picks = borderless(
      el(
        "fieldset",
        "",
        el(
          "div",
          "acts",
          button("Pick mine", () =>
            pick(state.figures.filter(({ isMine }) => isMine).map(({ id }) => id)),
          ),
          button("Pick all", () => pick(state.figures.map(({ id }) => id))),
          button("Clear", () => pick([])),
        ),
      ),
    );
    picks.disabled = busy;
    for (const figure of state.figures) {
      const check = el("input");
      check.type = "checkbox";
      check.checked = selected.has(figure.id);
      check.id = `figure-${figure.id}`;
      check.addEventListener("change", () => {
        const ids = new Set(selected);
        if (check.checked) ids.add(figure.id);
        else ids.delete(figure.id);
        pick(ids);
        document.getElementById(check.id)?.focus({ preventScroll: true });
      });
      const status = figure.steppedInBy ? "Being played" : figure.isWalking ? "Walking" : "Here";
      const name = el("span", "", figure.name);
      name.style.cssText = "min-width:0;flex:1;overflow-wrap:anywhere";
      const label = el(
        "label",
        "tick",
        check,
        name,
        el("span", "dim small", `${figure.isMine ? "Yours" : "Other staff"} · ${status}`),
      );
      label.style.cssText = "display:flex;align-items:center;gap:10px;min-height:44px";
      const row = el("div", "", label);
      if (figure.why) row.append(el("p", "small", figure.why));
      picks.append(row);
    }
    section.append(picks);
    const figures = chosen();
    const permissions = figurePermissions(figures);
    section.append(el("p", "dim small", `${figures.length} picked`));
    const directing = borderless(el("fieldset", ""));
    directing.disabled = busy || !permissions.canDirect;
    directing.append(
      el(
        "div",
        "acts",
        button("Send to spot", () => void choose().then((at) => at && order("walk", { at })), true),
        button("Stop", () => void order("stop")),
      ),
    );
    const direction = el("select");
    direction.id = "figure-direction";
    direction.setAttribute("aria-label", "Which way to turn");
    direction.dataset.figureControl = "true";
    for (const [value, label] of [
      ["up", "Up"],
      ["down", "Down"],
      ["left", "Left"],
      ["right", "Right"],
    ])
      direction.append(new Option(label, value));
    direction.value = facing;
    direction.addEventListener("change", () => (facing = direction.value));
    const turn = el(
      "div",
      "acts",
      direction,
      button("Turn", () => void order("turn", { to: facing })),
    );
    const words = el("input");
    words.maxLength = 200;
    words.required = true;
    words.id = "figure-line";
    words.value = line;
    words.addEventListener("input", () => (line = words.value));
    const sayButton = el("button", "btn", "Say");
    sayButton.id = "figure-act-say";
    const speak = el("form", "", el("label", "", "Say a line", words), sayButton);
    speak.addEventListener("submit", (event) => {
      event.preventDefault();
      const submitted = line;
      if (submitted.trim())
        void order("say", { text: submitted.trim() }).then((sent) => {
          const next = lineAfterSending(line, submitted, sent);
          if (next !== line) {
            line = next;
            draw();
          }
        });
    });
    directing.append(turn, speak);
    section.append(directing);
    if (permissions.needsTakeover) {
      section.append(
        el(
          "p",
          "dim small",
          permissions.isPlayed
            ? figures.filter(({ steppedInBy }) => steppedInBy).length > 1
              ? "The people playing these figures will be stepped out."
              : "The person playing this figure will be stepped out."
            : "Other staff own a picked figure. Take it over before moving it.",
        ),
      );
    }
    const management = borderless(el("fieldset", ""));
    management.disabled = busy || figures.length === 0;
    if (permissions.needsTakeover)
      section.append(
        el(
          "div",
          "acts",
          button("Take over", () => void order("take"), true),
        ),
      );
    if (
      figures.length === 1 &&
      permissions.canDirect &&
      figures[0]!.npcId &&
      figures[0]!.characterId
    ) {
      const figure = figures[0]!;
      management.append(
        button("Step in here", () => {
          void desk.saveNote().then(async () => {
            const own = await wa()?.player?.getPosition?.();
            const current = state.figures.find(({ id }) => id === figure.id);
            if (current)
              await desk.send("/figure/in", { id: current.id, revision: current.revision, own });
          });
        }),
      );
    }
    const takeOut = button("Take out", requestRemoval);
    takeOut.disabled = removing !== null;
    management.append(takeOut);
    if (removing) {
      management.append(
        el(
          "div",
          "box",
          el("p", "", `Take out ${removing.names.join(", ")}?`),
          el(
            "div",
            "acts",
            button("Yes, take out", confirmRemoval),
            button("Keep them", () => {
              removing = null;
              draw();
              document.getElementById("figure-act-take-out")?.focus();
            }),
          ),
        ),
      );
    }
    const summary = el("summary", "", "More controls");
    summary.id = "figure-more-summary";
    const more = el("details", "", summary, management);
    more.id = "figure-more";
    more.open = moreOpen;
    more.addEventListener("toggle", () => (moreOpen = more.open));
    section.append(more);
    return section;
  }
  function placement(npc: NpcEntry, offer: NpcOffer | null): HTMLElement {
    const count = el("input");
    count.id = `figure-count-${npc.id}`;
    count.type = "number";
    count.min = "1";
    if (state.limits) count.max = String(state.limits.owner);
    count.step = "1";
    count.value = counts.get(npc.id) ?? "1";
    count.required = true;
    count.setAttribute("aria-label", "How many figures");
    count.addEventListener("input", () => counts.set(npc.id, count.value));
    const submit = el("button", "go", "Place in room");
    submit.id = "figure-place";
    submit.disabled = busy || (npc.invents && !offer);
    const form = el(
      "form",
      "",
      ...(npc.places > 1 ? [el("label", "", "How many", count)] : []),
      submit,
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const character = npc.invents ? offer?.character : undefined;
      if (busy || (npc.invents && !character)) return;
      const amount = Number(count.value);
      void desk
        .saveNote()
        .then(() => choose())
        .then((at) => at && post("/place", { npc: npc.id, character, at, count: amount }));
    });
    return form;
  }
  function stepOut(): HTMLElement {
    const finish = (leavePlaced: boolean) =>
      void desk.saveNote().then(() => desk.send("/out", { leavePlaced }));
    return el(
      "div",
      "box",
      el("h3", "", "When you step out"),
      el(
        "div",
        "acts",
        button("Leave figure here", () => finish(true), true),
        button("Take figure out", () => finish(false)),
      ),
    );
  }
  window.addEventListener("pagehide", () => picking?.cancel?.());
  document.addEventListener("pointerdown", () => (isPressing = true), true);
  const released = () => window.setTimeout(() => (isPressing = false), 0);
  document.addEventListener("pointerup", released, true);
  document.addEventListener("pointercancel", released, true);
  window.addEventListener("blur", () => (isPressing = false));
  window.setInterval(() => void refresh(), 3000);
  return {
    load,
    controls,
    placement,
    stepOut,
    fixedFigure: (npc: Pick<NpcEntry, "id" | "places">) => fixedFigureFor(npc, state.figures),
    manageFigure: (id: string) => {
      selected = new Set([id]);
      removing = null;
      desk.showFigures();
      document.getElementById(`figure-${id}`)?.focus({ preventScroll: true });
    },
    isPlaying: () => state.playingPlaced !== null,
    isBusy: () => busy || picking !== null || removing !== null,
  };
}
