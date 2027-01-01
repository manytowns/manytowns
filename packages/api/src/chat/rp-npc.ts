/**
 * "Play an NPC" (browser): the people staff can step into beside the town, and who
 * is assigned to play each. A player opens the same page and is given only the NPCs
 * they were assigned.
 *
 * Stepping in or out changes which character the game loads, so both end by reloading
 * the game, by way of /chat/npc/turn, which says what is happening meanwhile.
 *
 * `startNpcs` begins the page, from rp-npcs.ts or from a module of the game's own that adds
 * its parts, such as a sheet.
 */
import { plain } from "./rp-names.ts";
import { placedFiguresDesk } from "./rp-placed-figures.ts";
import {
  byId as $,
  closeOnEscape,
  el,
  fetchScreen,
  postScreen,
  showScreenMessage,
  wa,
} from "./rp-screen.ts";

export interface NpcEntry {
  id: string;
  shelf: "cast" | "town" | "waste";
  /** Kept from game to game: has a player for every game, and a note. */
  isTown: boolean;
  name: string;
  picture: string | null;
  line: string;
  /** What to show while there is no line and nobody is playing them. */
  state: string;
  howToPlay: string;
  /** How many people can play it at once. */
  places: number;
  /** Each one is somebody with a name of their own. */
  invents: boolean;
  /** Has rounds of its own while nobody plays it. */
  walks: boolean;
  /** A passer-by a GM kept. */
  isKept: boolean;
  /** The stat card in one line. */
  card: string | null;
  playing: { name: string; isYou: boolean; isStaff: boolean }[];
  assigned: { player: string; name: string; everyGame: boolean; here: boolean }[];
  handedBackBy: string | null;
  /** What to remember, for town folk. */
  remember: string | null;
  earlier: { id: string; body: string; by: string | null; at: string }[];
}

export interface NpcOffer {
  character: string;
  name: string;
  picture: string | null;
}

export interface NpcAnswer {
  /** The player's own character. */
  character: string;
  isStaff: boolean;
  isGm: boolean;
  game: { name: string; isOn: boolean } | null;
  castFrom: string | null;
  npcs: NpcEntry[];
  /** The traveller on offer. */
  offer: NpcOffer | null;
  playing: { npc: string | null; name: string } | null;
  players: { id: string; name: string; here: boolean }[];
}

/** Somebody to turn into, and the room it happens in. */
export interface NpcTurn {
  name: string;
  roomPath: string;
}

/** What a player's game is told when it says it is still here. */
export interface NpcHere {
  /** A placed figure being played; stepping out first offers where to leave it. */
  playingPlaced?: string | null;
  isStaff: boolean;
  playing: { id: string; npc: string | null; name: string } | null;
  /** Set when the page is showing the wrong person. */
  turn: NpcTurn | null;
  arrive: { x: number; y: number } | null;
  told: string | null;
  assigned: { npc: string; name: string }[];
  isGameOn: boolean;
}

export const CHANGED = "manytowns-npc";
const LOOK_AGAIN_MS = 15_000;

/** `ok` when somebody is playing, `low` when it matters. */
export interface NpcStatus {
  text: string;
  tone: "" | "ok" | "low";
}

/** What a game adds to the page. Everything may be left out. */
export interface NpcExtras<N extends NpcEntry, A extends NpcAnswer> {
  /** What its ready-made kinds are called together. */
  kinds?: string;
  /** Goes before anything else that could be said under a name in the list. */
  status?(npc: N, isStaff: boolean): NpcStatus | null;
  /** Nobody can play them ever again, and why. */
  isOver?(npc: N): string | null;
  /** Under the buttons to step in and out. */
  parts?(npc: N, answer: A): HTMLElement[];
}

/** What the page does for the game's parts. */
export interface NpcDesk {
  /** Posts to /chat/npc and takes what comes back. False when it was refused. */
  send(path: string, body: Record<string, unknown>): Promise<boolean>;
  /** Before anything that draws the page again: a note may be half written. */
  saveNote(): Promise<void>;
  /** Everybody in the room looks again. */
  tellRoom(): void;
  say(text: string): void;
  /** Draws the page again, and puts the keyboard on the element of this id. */
  draw(focus?: string): void;
  toTop(): void;
  isOpen(npc: string): boolean;
  /** The one question that waits for a second press, by any name; "" for none. */
  asking: string;
  /** Takes the whole page while it is set. */
  form: { title: string; draw(): HTMLElement } | null;
}

/** The line under a name in the list. */
export function statusLine(npc: NpcEntry, isStaff: boolean): NpcStatus {
  if (npc.playing.length > 0) {
    const names = npc.playing.map(({ name, isYou }) => (isYou ? "you" : name)).join(", ");
    return { text: `Playing now: ${names}`, tone: "ok" };
  }
  const said = (text: string) => ({ text, tone: "" }) as const;
  if (!isStaff) return said(npc.line || npc.state);
  const tonight = npc.assigned.filter(({ everyGame }) => !everyGame);
  if (tonight.length > 0) {
    const label = tonight.length > 1 ? "Assigned players" : "Assigned player";
    return said(`${label}: ${tonight.map(({ name }) => name).join(", ")} (this game)`);
  }
  const always = npc.assigned[0];
  if (always) {
    return said(`Assigned player: ${always.name}${always.here ? "" : " (not at this game)"}`);
  }
  if (npc.handedBackBy) return said(`Assigned player: none. Handed back by ${npc.handedBackBy}`);
  return said(npc.line || npc.state);
}

/** What stepping in will do, or why it can't be done. */
export function stepInNote(npc: NpcEntry, answer: NpcAnswer): { can: boolean; text: string } {
  const isOn = Boolean(answer.game?.isOn);
  if (npc.places === 1 && npc.playing[0]) {
    return { can: false, text: `Playing now: ${npc.playing[0].name}` };
  }
  if (npc.places > 1 && npc.playing.length >= npc.places) {
    return { can: false, text: `All ${npc.places} are being played.` };
  }
  if (!answer.isStaff && !isOn) {
    return {
      can: false,
      text: `You are assigned to ${npc.name}. You can step in when the next game starts.`,
    };
  }
  const rounds = npc.walks ? "They stop their rounds and you start where they are. " : "";
  return {
    can: true,
    text:
      rounds +
      (answer.playing
        ? `You step out of ${answer.playing.name} first.`
        : `${answer.character} will be back at this spot when you step out.`),
  };
}

const SHELVES = [
  ["cast", "Tonight's cast"],
  ["town", "Town folk"],
  ["waste", "Passers-by"],
] as const;

export function button(
  cls: string,
  label: string,
  act: () => void,
  id?: string,
): HTMLButtonElement {
  const node = el("button", cls, label);
  node.type = "button";
  if (id) node.id = id;
  node.addEventListener("click", act);
  return node;
}

export function picture(src: string | null): HTMLElement {
  const frame = el("span", "pic");
  if (src) {
    const image = el("img");
    image.src = src;
    image.alt = "";
    frame.append(image);
  }
  return frame;
}

export const box = (title: string, ...children: (Node | string)[]) =>
  el("div", "box", el("h3", "", title), ...children);

/** Load the game again as somebody else, by way of the page that says so. */
export const goToTurn = (path: string): void =>
  void wa()?.nav?.goToPage?.(new URL(path, location.href).href);

/** Where an NPC with rounds stands, when this player's game can see it. */
async function whereIs(name: string): Promise<{ x: number; y: number } | null> {
  try {
    await wa()?.players?.configureTracking?.({ players: true, movement: true });
    for (const player of wa()?.players?.list?.() ?? []) {
      const at = player?.position;
      if (player?.name === name && Number.isFinite(at?.x)) return { x: at.x, y: at.y };
    }
  } catch {
    // Then the play starts where the player stands.
  }
  return null;
}

export async function whereAmI(): Promise<{ x: number; y: number } | null> {
  try {
    const { x, y } = await wa()?.player?.getPosition?.();
    return { x, y };
  } catch {
    return null;
  }
}

export function startNpcs<N extends NpcEntry = NpcEntry, A extends NpcAnswer = NpcAnswer>(
  add: (desk: NpcDesk) => NpcExtras<N, A> = () => ({}),
): void {
  let answer: NpcAnswer;
  let open: string | null = null;
  let find = "";
  let offer: NpcOffer | null = null;
  let isSure = "";
  let isEditing = false;
  let form: NpcDesk["form"] = null;
  let note: { npc: string; body: string } | null = null;
  let busy = false;
  let sayTimer: number | undefined;

  const desk: NpcDesk = {
    send,
    saveNote,
    tellRoom,
    say,
    draw: drawAt,
    toTop: () => void ($("body").scrollTop = 0),
    isOpen: (npc) => open === npc,
    get asking() {
      return isSure;
    },
    set asking(what) {
      isSure = what;
    },
    get form() {
      return form;
    },
    set form(next) {
      form = next;
    },
  };
  /** The answer is the game's as much as the engine's, so its parts read it as their own. */
  const extras = add(desk) as NpcExtras<NpcEntry, NpcAnswer>;

  const placed = placedFiguresDesk({
    say,
    draw,
    send,
    saveNote,
    tellRoom,
    showFigures: () => show(null),
    addFigures: () => {
      const search = document.getElementById("find");
      search?.scrollIntoView({ block: "start" });
      search?.focus({ preventScroll: true });
    },
  });
  const entry = () => answer.npcs.find(({ id }) => id === open);

  function say(text: string): void {
    $("say").textContent = text;
    $("say").hidden = !text;
    clearTimeout(sayTimer);
    if (text) sayTimer = window.setTimeout(() => say(""), 8000);
  }

  /** Post a change. The answer is the page as it now stands, or somewhere to go. */
  async function send(path: string, body: Record<string, unknown>): Promise<boolean> {
    if (busy) return false;
    busy = true;
    document.body.setAttribute("aria-busy", "true");
    if (path === "/in" || path === "/figure/in") {
      try {
        await wa()?.room?.figures?.stopDirecting?.();
      } catch {
        busy = false;
        document.body.removeAttribute("aria-busy");
        say("Leave the map controls before stepping in.");
        return false;
      }
    }
    const result = await postScreen<{
      go?: string;
      message?: string;
      done?: string;
      answer?: NpcAnswer;
    }>(`/chat/npc${path}`, body);
    busy = false;
    document.body.removeAttribute("aria-busy");
    if (!result.ok) {
      say(result.message);
      return false;
    }
    const { go, done, answer: next } = result.body;
    if (go) {
      goToTurn(go);
      return true;
    }
    if (next) take(next);
    if (answer.isStaff) await placed.load();
    if (done) say(done);
    draw();
    return true;
  }

  /** Let everybody in the room look again, for the player this was about. */
  function tellRoom(): void {
    void wa()
      ?.event?.broadcast?.(CHANGED, null)
      ?.catch?.(() => undefined);
  }

  function take(next: NpcAnswer): void {
    answer = next;
    offer = next.offer;
    if (open && !entry()) open = null;
    if (!open) form = null;
  }

  function show(id: string | null): void {
    const was = open;
    void saveNote();
    open = id;
    isSure = "";
    isEditing = false;
    form = null;
    say("");
    draw();
    $("body").scrollTop = 0;
    (id ? $("title") : (document.getElementById(`npc-${was}`) ?? $("title"))).focus();
  }

  // ── The list ──

  function row(npc: NpcEntry): HTMLElement {
    const { text, tone } = extras.status?.(npc, answer.isStaff) ?? statusLine(npc, answer.isStaff);
    const name = npc.shelf === "cast" && npc.places > 1 ? `${npc.name} x${npc.places}` : npc.name;
    const node = button("npc", "", () => show(npc.id), `npc-${npc.id}`);
    node.append(
      picture(npc.picture),
      el("span", "", el("b", "", name), el("span", `dim ${tone}`, text)),
    );
    return node;
  }

  function shelves(): HTMLElement[] {
    const wanted = plain(find);
    const found = answer.npcs.filter((npc) =>
      plain([npc.name, npc.line, ...npc.assigned.map(({ name }) => name)].join(" ")).includes(
        wanted,
      ),
    );
    const shown = SHELVES.flatMap(([shelf, title]) => {
      const rows = found.filter((npc) => npc.shelf === shelf);
      if (rows.length === 0) return [];
      const heading =
        shelf === "cast" && !answer.game?.isOn && answer.castFrom
          ? `Cast of ${answer.castFrom}`
          : shelf === "waste"
            ? (extras.kinds ?? title)
            : title;
      return [el("div", "", el("h3", "", heading), ...rows.map(row))];
    });
    return shown.length > 0
      ? shown
      : [el("p", "dim", answer.isStaff ? "No NPC by that name." : "Nobody by that name.")];
  }

  function list(): HTMLElement[] {
    if (!answer.isStaff) return shelves();
    const input = el("input");
    input.id = "find";
    input.type = "search";
    input.placeholder = "Find an NPC to place";
    input.setAttribute("aria-label", "Find an NPC to place");
    input.value = find;
    const results = el("div", "shelves", ...shelves());
    input.addEventListener("input", () => {
      find = input.value;
      results.replaceChildren(...shelves());
    });
    const catalog = el("section", "", el("h3", "", "Add figures"), input, results);
    catalog.setAttribute("aria-label", "Add figures");
    return [placed.controls(), catalog];
  }

  // ── One of them ──

  async function stepIn(npc: NpcEntry): Promise<void> {
    await saveNote();
    const [own, at] = await Promise.all([whereAmI(), npc.walks ? whereIs(npc.name) : null]);
    await send("/in", {
      npc: npc.id,
      own,
      at,
      ...(npc.invents && offer ? { character: offer.character } : {}),
    });
  }

  function actions(npc: NpcEntry): HTMLElement {
    const isMine = npc.playing.some(({ isYou }) => isYou);
    if (isMine && answer.isStaff && placed.isPlaying()) return placed.stepOut();
    if (isMine) {
      const out = button("go", "Step out", () => {
        void saveNote().then(() => send("/out", {}));
      });
      const played = answer.playing;
      const acts = el("div", "acts", out);
      if (npc.invents && answer.isGm && played) {
        const keep = () => void send("/keep", {});
        acts.append(button("btn", `Keep ${played.name} in town folk`, keep));
      }
      return acts;
    }
    const over = extras.isOver?.(npc);
    if (over) return el("p", "low", over);
    const { can, text } = stepInNote(npc, answer);
    if (!can) return el("p", npc.places === 1 && npc.playing[0] ? "ok" : "dim", text);
    if (npc.invents && !offer) return el("p", "dim", "Everybody passing through is taken.");
    const acts = el(
      "div",
      "acts",
      button(answer.isStaff ? "btn" : "go", "Step in", () => void stepIn(npc)),
    );
    if (npc.invents) {
      const again = () =>
        void postScreen<{ offer: NpcOffer | null }>("/chat/npc/someone", { not: offer?.name }).then(
          (next) => {
            if (!next.ok) return say(next.message);
            offer = next.body.offer;
            draw();
            document.getElementById("again")?.focus();
          },
        );
      acts.append(button("btn", "Someone else", again, "again"));
    }
    acts.append(el("p", "dim small", text));
    return acts;
  }

  /** The note is saved when its writer leaves it, whichever way they go. */
  async function saveNote(): Promise<void> {
    const mine = note;
    note = null;
    if (!mine) return;
    const saved = await postScreen<{ answer: NpcAnswer }>("/chat/npc/note", mine);
    if (saved.ok) answer = saved.body.answer;
    else say(saved.message);
    const state = document.getElementById("note-state");
    if (state && open === mine.npc) state.textContent = saved.ok ? "Saved." : "Not saved.";
  }

  function remember(npc: NpcEntry): HTMLElement {
    const text = el("textarea");
    text.id = "remember";
    text.rows = 4;
    text.maxLength = 600;
    text.placeholder = "Debts, promises, who they're angry with";
    text.setAttribute("aria-label", "What to remember");
    text.value = npc.remember ?? "";
    text.defaultValue = text.value;
    text.addEventListener("input", () => (note = { npc: npc.id, body: text.value }));
    text.addEventListener("change", () => void saveNote());
    const state = el("span");
    state.id = "note-state";
    state.setAttribute("role", "status");
    const hint = `For whoever plays ${npc.name} next. Staff can read it too. `;
    const node = box("What to remember", text, el("p", "dim small", hint, state));
    if (npc.earlier.length > 0) {
      const fold = el("details", "", el("summary", "", "Earlier versions"));
      for (const { id, body, by, at } of npc.earlier) {
        const when = new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" });
        const restore = () => {
          note = null;
          void send("/note/restore", { npc: npc.id, note: id });
        };
        fold.append(
          el(
            "div",
            "has",
            el("span", "", body, el("span", "dim small", by ? `${when}, ${by}` : when)),
            button("btn", "Put back", restore),
          ),
        );
      }
      node.append(fold);
    }
    return node;
  }

  function assigned(npc: NpcEntry): HTMLElement {
    const always = npc.assigned.find(({ everyGame }) => everyGame);
    const tonight = npc.assigned.filter(({ everyGame }) => !everyGame);
    const node = box(npc.places > 1 ? "Assigned players" : "Assigned player");
    for (const { player, name, everyGame, here } of npc.assigned) {
      const about = !everyGame
        ? "This game"
        : `Every game${!here ? ", not at this game" : tonight.length > 0 ? ", except this one" : ""}`;
      const drop = () =>
        void send("/unassign", { npc: npc.id, player, everyGame }).then((ok) => ok && tellRoom());
      const unassign = button("btn", "Unassign", drop);
      unassign.setAttribute("aria-label", `Unassign ${name}`);
      node.append(el("div", "has", el("span", "", name, el("span", "dim small", about)), unassign));
    }
    const canTonight = Boolean(answer.game) || npc.shelf === "cast";
    if (!canTonight && !npc.isTown) {
      node.append(
        el("p", "dim", "Set up a game under Game night, then you can assign a player for it."),
      );
      return node;
    }
    const free = answer.players.filter(
      ({ id }) =>
        !(tonight.length > 0 ? tonight : npc.assigned).some(({ player }) => player === id),
    );
    if (tonight.length >= npc.places && !npc.isTown) return node;
    const form = el("form");
    const select = el("select");
    select.id = "to";
    select.required = true;
    select.append(new Option("Choose a player", ""));
    const group = (label: string, people: typeof free) => {
      if (people.length === 0) return;
      const options = el("optgroup");
      options.label = label;
      options.append(...people.map(({ id, name }) => new Option(name, id)));
      select.append(options);
    };
    if (free.every(({ here }) => here)) {
      select.append(...free.map(({ id, name }) => new Option(name, id)));
    } else {
      group(
        "At this game",
        free.filter(({ here }) => here),
      );
      group(
        "Not here yet",
        free.filter(({ here }) => !here),
      );
    }
    const label = el(
      "label",
      "",
      npc.assigned.length === 0
        ? "Assign a player"
        : npc.places > 1
          ? "Assign another player"
          : "Assign a different player",
    );
    label.htmlFor = "to";
    form.append(label, select);
    const every = el("input");
    every.type = "checkbox";
    every.id = "every";
    if (npc.isTown && canTonight) {
      every.checked = every.defaultChecked = !always;
      const text = always ? `Every game, replacing ${always.name}` : "Every game";
      form.append(el("label", "tick", every, text));
    } else if (npc.isTown) {
      every.checked = true;
      form.append(el("p", "dim small", "Assigned for every game."));
    }
    const playing = npc.playing[0];
    if (npc.places === 1 && playing && !playing.isStaff) {
      form.append(el("p", "small", `${playing.name} is playing now and will be stepped out.`));
    }
    const submit = el("button", "btn", "Assign");
    form.append(submit);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!select.value) return;
      const want = { npc: npc.id, player: select.value, everyGame: npc.isTown && every.checked };
      void send("/assign", want).then((ok) => ok && tellRoom());
    });
    node.append(form);
    return node;
  }

  function drawAt(focus?: string): void {
    draw();
    if (focus) document.getElementById(focus)?.focus();
  }

  function handBack(npc: NpcEntry): HTMLElement {
    const give = () => {
      if (isSure !== npc.id) {
        isSure = npc.id;
        draw();
        document.getElementById("back-to-staff")?.focus();
        return;
      }
      void saveNote().then(() => send("/back", { npc: npc.id }));
    };
    const label = isSure === npc.id ? `Yes, hand ${npc.name} back` : "Hand back to staff";
    return el("div", "", button("btn", label, give, "back-to-staff"));
  }

  /** GMs keep the line and the notes on playing somebody in town. */
  function editing(npc: NpcEntry): HTMLElement {
    const edit = () => {
      isEditing = !isEditing;
      draw();
      document.getElementById(isEditing ? "edit-line" : "edit")?.focus();
    };
    if (!isEditing) {
      const acts = el("div", "acts", button("btn", "Edit this text", edit, "edit"));
      if (npc.isKept) {
        const label = isSure === npc.id ? `Yes, remove ${npc.name}` : "Remove from town folk";
        const remove = () => {
          if (isSure === npc.id) return void send("/remove", { npc: npc.id });
          isSure = npc.id;
          draw();
          document.getElementById("remove")?.focus();
        };
        acts.append(button("btn", label, remove, "remove"));
      }
      return acts;
    }
    const line = el("input");
    line.id = "edit-line";
    line.maxLength = 120;
    line.value = npc.line;
    const how = el("textarea");
    how.id = "edit-how";
    how.rows = 4;
    how.maxLength = 600;
    how.value = npc.howToPlay;
    const form = el(
      "form",
      "",
      el("label", "", "Who they are, in one line", line),
      el("label", "", "How to play them", how),
      el("div", "acts", el("button", "btn", "Save"), button("btn", "Cancel", edit)),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const words = { npc: npc.id, line: line.value.trim(), howToPlay: how.value.trim() };
      isEditing = false;
      void send("/edit", words).then((ok) => {
        if (!ok) isEditing = true;
      });
    });
    return form;
  }

  function one(npc: NpcEntry): HTMLElement[] {
    const isMine = npc.playing.some(({ isYou }) => isYou);
    const face = npc.invents && !isMine ? offer : null;
    const about = el("div", "", el("p", "", npc.line || (npc.playing.length > 0 ? "" : npc.state)));
    if (npc.card) {
      const card = () => location.assign(`/chat/kit/card#${npc.id}`);
      about.append(el("p", "dim small", npc.card), button("link", "Open stat card", card));
    }
    if (face) about.append(el("p", "", "This one is ", el("b", "", face.name), "."));
    if (isMine && npc.places > 1 && answer.playing) {
      about.append(el("p", "", "You are ", el("b", "", answer.playing.name), "."));
    }
    const inRoom = answer.isStaff && !isMine ? placed.fixedFigure(npc) : undefined;
    const canPlace =
      answer.isStaff &&
      !isMine &&
      !extras.isOver?.(npc) &&
      !(npc.places === 1 && npc.playing.length > 0);
    const parts = [
      el("div", "top", picture(npc.invents ? (face?.picture ?? null) : npc.picture), about),
      ...(inRoom
        ? [
            box(
              "In this room",
              button("go", "Manage figure", () => placed.manageFigure(inRoom.id), "manage-figure"),
            ),
          ]
        : [...(canPlace ? [placed.placement(npc, offer)] : []), actions(npc)]),
      ...(extras.parts?.(npc, answer) ?? []),
    ];
    if (npc.howToPlay) parts.push(box("How to play", el("p", "play", npc.howToPlay)));
    if (npc.remember !== null) parts.push(remember(npc));
    if (answer.isStaff && !extras.isOver?.(npc)) parts.push(assigned(npc));
    else if (!answer.isStaff) parts.push(handBack(npc));
    if (answer.isGm && npc.isTown && npc.shelf === "town") parts.push(editing(npc));
    return parts;
  }

  function draw(): void {
    if (!answer.isStaff && answer.npcs.length === 1) open = answer.npcs[0]!.id;
    const npc = entry();
    document.body.dataset.state = "ok";
    $("title").textContent =
      npc && form ? form.title : (npc?.name ?? (answer.isStaff ? "Play an NPC" : "Your NPCs"));
    $("back").hidden = !npc || form !== null || (!answer.isStaff && answer.npcs.length < 2);
    if (answer.npcs.length === 0 && !answer.isStaff) {
      showScreenMessage([
        "No NPC assigned to you",
        "Staff can assign you one to play while a game is on.",
      ]);
      return;
    }
    $("body").replaceChildren(...(npc && form ? [form.draw()] : npc ? one(npc) : list()));
  }

  async function load(): Promise<void> {
    const wanted = decodeURIComponent(location.hash.slice(1));
    const result = await fetchScreen<NpcAnswer>("/chat/npc.json");
    if (result.state === "signed_out") {
      showScreenMessage(["You are signed out", "Reload the game to sign in again."]);
      return;
    }
    if (result.state !== "ok") {
      showScreenMessage(
        ["The list did not load", "The game's server did not answer."],
        () => void load(),
      );
      return;
    }
    take(result.body);
    if (answer.isStaff) await placed.load();
    const name = wanted.startsWith("name=") ? plain(wanted.slice(5)) : null;
    open =
      answer.npcs.find((npc) =>
        name === null ? npc.id === wanted : npc.shelf === "cast" && plain(npc.name) === name,
      )?.id ?? null;
    draw();
  }

  /** Somebody else may step in or be assigned while this is open, so look again, but never under a hand. */
  async function lookAgain(): Promise<void> {
    const isInUse = () =>
      busy ||
      isPressing ||
      placed.isBusy() ||
      !answer ||
      note !== null ||
      isEditing ||
      form !== null ||
      isSure !== "" ||
      document.hidden ||
      document.querySelector("#body details[open]") !== null ||
      document.activeElement?.matches("input, select, textarea") ||
      [
        ...document.querySelectorAll<HTMLSelectElement>("#body select:not([data-figure-control])"),
      ].some(({ value }) => value);
    if (isInUse()) return;
    const result = await fetchScreen<NpcAnswer>("/chat/npc.json");
    if (result.state !== "ok" || isInUse()) return;
    const figuresChanged =
      answer.isStaff && !document.getElementById("figure-controls") ? await placed.load() : false;
    if (isInUse()) return;
    // The person on offer is new every time; the one being looked at stays.
    const next = { ...result.body, offer: offer ?? result.body.offer };
    if (!figuresChanged && JSON.stringify(next) === JSON.stringify({ ...answer, offer })) return;
    const focused = document.activeElement?.id;
    const scroll = $("body").scrollTop;
    take(next);
    draw();
    $("body").scrollTop = scroll;
    if (focused) document.getElementById(focused)?.focus();
  }

  // A refresh must not move a button between a finger going down and its click.
  let isPressing = false;
  document.addEventListener("pointerdown", () => (isPressing = true), true);
  const released = () => window.setTimeout(() => (isPressing = false), 0);
  document.addEventListener("pointerup", released, true);
  document.addEventListener("pointercancel", released, true);
  window.addEventListener("blur", () => (isPressing = false));
  window.setInterval(() => void lookAgain(), LOOK_AGAIN_MS);
  $("back").addEventListener("click", () => show(null));
  window.addEventListener("pagehide", () => void saveNote());
  closeOnEscape();
  void load();
}

/** The page between two characters: says who is coming, and loads the game again. */
function turn(): void {
  const asked = new URLSearchParams(location.hash.slice(1));
  const name = asked.get("name") ?? "";
  $("turn").textContent = asked.has("back") ? `Back to ${name}...` : `Becoming ${name}...`;
  const path = asked.get("path") ?? "";
  // Only a room of this game, whatever the link says.
  const home = document.body.dataset.play!;
  const room = /^\/[~_@]\/[^?#\\]*$/u.test(path) ? path : "/";
  // Long enough to be read, and for the game to let go of the last connection.
  window.setTimeout(() => location.replace(new URL(room, home).href), 900);
}

if (typeof document !== "undefined" && document.getElementById("turn")) turn();
