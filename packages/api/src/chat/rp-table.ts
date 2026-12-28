/**
 * In-game module-table browser module: the screen that opens beside a module's room.
 *
 * Runs in the page served at /chat/game/table. It shows who is at the table, opens
 * the module's tabletop, where the game has one, and lets the runner call people and end it.
 */
import {
  byId,
  closeOnEscape,
  el,
  fetchScreen,
  goToRoom,
  postScreen,
  redraw,
  showScreenMessage,
  wa,
} from "./rp-screen.ts";
import { clockRange, untilStart, type ItemState } from "./rp-schedule.ts";

export interface TableView {
  id: string;
  name: string;
  text: string | null;
  state: ItemState;
  startsAt: string;
  endsAt: string | null;
  now: string;
  runner: string | null;
  players: Array<{ id: string; name: string; here: boolean; me: boolean }>;
  /** The module's tabletop, somewhere else on the web; null when it has none. */
  tabletop: string | null;
  /** The reader is the runner, or staff. */
  runs: boolean;
  /** Where staff make a picture of a room for the tabletop; null for everybody else. */
  picturesUrl: string | null;
  /** Where everybody goes once it has ended. */
  townUrl: string;
  /** For them, where the line about this module will go. */
  wordGoes: string | null;
}

const POLL_MS = 10_000;
const LOBBY = "/~/maps/lobby/module-lobby.wam";

/** One line on how the module stands. */
export function tableState({ state, startsAt, endsAt, now }: TableView): string {
  if (state === "gathering")
    return `Gathering. It starts ${untilStart(startsAt, Date.parse(now))}.`;
  if (state !== "on") return "Not open yet.";
  return endsAt && endsAt < now ? "Running over. Nobody has to stop." : "Playing.";
}

let view: TableView | undefined;
let sure = false;
let note = "";

function button(label: string, id: string, act: () => void, cls = ""): HTMLButtonElement {
  const node = el("button", cls, label);
  node.type = "button";
  node.id = id;
  node.addEventListener("click", act);
  return node;
}

const CALLED = "They'll see it within half a minute, with a button to this room.";

async function send(path: string, body: object): Promise<void> {
  const answer = await postScreen<TableView & { message?: string }>(
    `/chat/game/table${path}`,
    body,
  );
  if (!answer.ok) {
    note = answer.message;
  } else if (path === "/end") {
    // The others' games look at once; without this they would notice within half a minute.
    wa()
      ?.event?.broadcast?.("manytowns-game", null)
      ?.catch?.(() => {});
    goToRoom(view!.townUrl);
    return;
  } else {
    view = answer.body;
    note = CALLED;
  }
  redraw(render);
}

function endControls(): HTMLElement {
  const word = el("textarea");
  word.id = "word";
  word.rows = 3;
  word.maxLength = 280;
  word.placeholder = "A line or two";
  const label = el("label", "", "What does the town hear? (optional)", word);
  const where = el(
    "p",
    "dim",
    `${view!.wordGoes ?? ""} Leave it empty if another group plays this later.`,
  );
  const end = button(sure ? "Yes, end it for everyone" : "End the module", "end", () => {
    if (!sure) {
      sure = true;
      redraw(render);
      return;
    }
    void send("/end", { word: word.value });
  });
  if (sure) end.className = "sure";
  return el("section", "end", label, where, end);
}

function render(): void {
  if (!view) return;
  const missing = view.players.filter(({ here, me }) => !here && !me);
  if (note === CALLED && missing.length === 0) note = "";
  const people = el(
    "ul",
    "",
    el("li", "", `${view.runner ?? "No runner yet"} (runner)`),
    ...view.players.map(({ name, here, me }) => {
      const at = here || me;
      return el("li", at ? "" : "off", at ? name : `${name}, not here yet`);
    }),
  );
  const acts = el("div", "acts");
  if (view.tabletop) {
    const link = el("a", "go", "Open the tabletop");
    link.href = view.tabletop;
    link.target = "_blank";
    link.rel = "noopener";
    acts.append(link);
  }
  if (view.runs && missing.length > 0) {
    const [only, another] = missing;
    acts.append(
      button(another ? `Call the ${missing.length} missing` : `Call ${only!.name}`, "call", () => {
        void send("/call", {});
      }),
    );
  }
  if (view.tabletop && view.picturesUrl) {
    const link = el("a", "other", "Make a map picture");
    link.href = view.picturesUrl;
    link.target = "_blank";
    link.rel = "noopener";
    acts.append(link);
  }
  acts.append(button("Step out", "out", () => goToRoom(LOBBY)));
  byId("table").replaceChildren(
    el("h2", "", view.name),
    el("p", "", `${tableState(view)} ${clockRange(view)}.`),
    ...(note ? [el("p", "note", note)] : []),
    acts,
    el(
      "p",
      "dim",
      view.tabletop
        ? "The tabletop opens in a new tab. Your voice stays on here."
        : "This module has no tabletop. Play it here in the room.",
    ),
    el("section", "", el("h3", "", "At the table"), people),
    ...(view.text ? [el("section", "", el("h3", "", "About it"), el("p", "text", view.text))] : []),
    ...(view.runs && view.state === "on" ? [endControls()] : []),
  );
  document.body.dataset.state = "ok";
}

async function load(): Promise<void> {
  const read = await fetchScreen<TableView>("/chat/game/table.json");
  if (read.state === "ok") {
    view = read.body;
    redraw(render);
  } else if (!view) {
    showScreenMessage(
      read.state === "signed_out"
        ? ["You're signed out", "Reload the game to sign in again."]
        : ["Nothing is on in this room", "No module you're in is meeting here right now."],
      read.state === "signed_out" ? undefined : () => void load(),
    );
  }
}

if (typeof document !== "undefined" && document.getElementById("table")) {
  closeOnEscape();
  showScreenMessage(["Finding your table...", "One moment."]);
  void load();
  setInterval(() => void load(), POLL_MS);
}
