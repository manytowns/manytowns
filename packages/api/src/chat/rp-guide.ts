/**
 * In-game Help. Anybody can pause a scene or stop it here, and the game's chat panel makes the
 * call (rp-panel-client.ts). A player calls a Guide with one press and can add a note or take it
 * back; staff see who is waiting and where, and take a call.
 *
 * Runs in the page served at /chat/guide. The server decides who sees what
 * (guide-calls.ts); this only draws. `startGuide` begins it, from rp-help.ts or from a module of
 * the game's own that adds its parts.
 */
import { withIcon, type IconName } from "./rp-icons.ts";
import {
  byId,
  closeOnEscape,
  el,
  fetchScreen,
  goToRoom,
  postScreen,
  redraw,
  showScreenMessage,
} from "./rp-screen.ts";

export type GuideWhy = "rules" | "death" | "break" | "other";

export interface GuideCall {
  id: string;
  why: GuideWhy;
  note: string | null;
  /** The character the caller is playing. */
  by: string;
  where: string;
  roomUrl: string;
  minutes: number;
  /** The Guide who took it. */
  takenBy: string | null;
  mine: boolean;
}

export interface GuideView {
  staff: boolean;
  /** The reader's own call. Staff can call too. */
  mine: { why: GuideWhy; note: string | null; taken: boolean } | null;
  calls?: GuideCall[];
  /** After a press: the room to go to. */
  go?: string;
}

export const WHY: Record<GuideWhy, readonly [icon: IconName, words: string]> = {
  rules: ["question", "A rules question"],
  death: ["skull", "A character died"],
  break: ["pause", "I need a break from this scene"],
  other: ["dots", "Something else"],
};

/** How long ago a call was made, in words. */
export const ago = (minutes: number): string => (minutes < 1 ? "Just now" : `${minutes} min ago`);

export interface GuidePage {
  title: string;
  parts: HTMLElement[];
}

/** What a game adds to the screen. Everything may be left out. */
export interface GuideExtras<V extends GuideView> {
  /** Comes before anything else for the reader: only this and the stop buttons are shown. */
  first?(view: V): GuidePage | null;
  /** For staff: who waits, over the calls. */
  waiting?(view: V): HTMLElement[];
  /** For staff: more buttons under them. */
  staffActs?(view: V): HTMLElement[];
  /** For staff: another page, by the name `desk.open` was given. */
  page?(name: string, view: V): GuidePage | null;
  /** For a player: more buttons under the calls. */
  more?(view: V): HTMLElement[];
  /** A call that is about something of the game's: other words, and other answers to it. */
  subject?(call: NonNullable<V["mine"]>): readonly [icon: IconName, words: string] | null;
  staffSubject?(call: NonNullable<V["calls"]>[number]): {
    title: readonly [icon: IconName, words: string];
    about: string;
    answers: HTMLElement[];
  } | null;
  /** More to do about one's own call. */
  ownActs?(call: NonNullable<V["mine"]>): HTMLElement[];
  /** A new view came. */
  took?(next: V, was: V | undefined): void;
  /** Names in the view that change with every answer, and are no news. */
  clocks?: readonly string[];
}

export interface GuideDesk<V extends GuideView> {
  view: V | undefined;
  /** A press that waits for a second one, by a name of its own. */
  asking: string;
  /** Staff's other page, or "calls". */
  page: string;
  /** When the view was read, by this page's own clock: the server's clock runs the timers. */
  readAt: number;
  send(body: object): Promise<void>;
  /** A button's act: now this press waits for a second one. */
  ask(what: string): () => void;
  open(page: string): void;
  load(): Promise<void>;
  redraw(): void;
}

const POLL_MS = 15_000;

export function button(
  label: Node | string,
  id: string,
  act: () => void,
  cls = "",
): HTMLButtonElement {
  const node = el("button", cls, label);
  node.type = "button";
  node.id = id;
  node.addEventListener("click", act);
  return node;
}

export function startGuide<V extends GuideView = GuideView>(
  add: (desk: GuideDesk<V>) => GuideExtras<V> = () => ({}),
): void {
  let note: string | undefined;
  /** Staff looking at the buttons to call for themselves. */
  let calling = false;
  /** Whether the scene here is paused. Unknown until the game answers, which then can pass a call on. */
  let isHeld: boolean | undefined;

  const desk: GuideDesk<V> = {
    view: undefined,
    asking: "",
    page: "calls",
    readAt: 0,
    send,
    ask: (what) => () => {
      desk.asking = what;
      redraw(render);
    },
    open(page) {
      desk.page = page;
      note = undefined;
      redraw(render);
    },
    load,
    redraw: () => redraw(render),
  };
  const extras = add(desk);

  async function send(body: object): Promise<void> {
    const answer = await postScreen<V>("/chat/guide", body);
    if (answer.ok) {
      took(answer.body);
      note = undefined;
      calling = false;
      desk.asking = "";
      if (answer.body.go) return goToRoom(answer.body.go);
    } else note = answer.message;
    redraw(render);
  }

  function took(next: V): void {
    const was = desk.view;
    desk.view = next;
    desk.readAt = performance.now();
    extras.took?.(next, was);
  }

  function ownCall(mine: NonNullable<V["mine"]>): HTMLElement {
    const box = el(
      "div",
      "box",
      el("h3", "", withIcon(...(extras.subject?.(mine) ?? WHY[mine.why]))),
      el(
        "p",
        mine.taken ? "ok" : "",
        mine.taken ? "A Guide has your call." : "Staff can see your call and where you are.",
      ),
    );
    if (mine.note) box.append(el("p", "", `"${mine.note}"`));
    else {
      const text = el("input");
      text.id = "note";
      text.maxLength = 300;
      text.placeholder = "Add a note";
      text.setAttribute("aria-label", "Add a note");
      const add = () => void send({ do: "note", text: text.value });
      text.addEventListener("keydown", (event) => {
        if (event.key === "Enter") add();
      });
      box.append(el("div", "acts", text, button("Send", "note-send", add)));
    }
    box.append(
      ...(extras.ownActs?.(mine) ?? []),
      el(
        "div",
        "acts",
        button("Never mind", "never", () => void send({ do: "never" })),
      ),
    );
    return box;
  }

  /** The likeliest first, and what fits nowhere last. */
  const ASKS: readonly GuideWhy[] = ["break", "rules", "death", "other"];
  const whyButtons = () =>
    ASKS.map((why) =>
      button(
        why === "rules" ? withIcon("question", "Ask a rules question") : withIcon(...WHY[why]),
        `why-${why}`,
        () => void send({ do: "call", why }),
      ),
    );

  const tellGame = (news: object) => {
    if (parent !== window) parent.postMessage({ type: "manytowns-help", ...news }, "*");
  };

  function stopButton(
    icon: IconName,
    words: string,
    about: string,
    call: "hold" | "layon" | "cut",
  ): HTMLButtonElement {
    const node = button(
      withIcon(icon, el("span", "", el("b", "", words), el("small", "", about))),
      `call-${call}`,
      () => tellGame({ call }),
    );
    if (call === "cut") node.classList.add("cut");
    return node;
  }
  function stopButtons(): HTMLElement[] {
    if (isHeld === undefined) return [];
    return [
      el(
        "div",
        "big",
        el("p", "dim", "Everybody here sees who pressed it."),
        isHeld
          ? stopButton("play", "Carry on", '"Lay on". The scene goes on.', "layon")
          : stopButton("pause", "Pause the scene", '"Hold". Everybody stops.', "hold"),
        stopButton("stop", "Stop this now", '"Cut". You never have to say why.', "cut"),
      ),
    ];
  }
  function reportButton(): HTMLElement[] {
    if (isHeld === undefined) return [];
    return [
      button(withIcon("flag", "Report a person"), "report", () => tellGame({ show: "conduct" })),
    ];
  }
  function smallPrint(): HTMLElement[] {
    if (isHeld === undefined) return [];
    const isTouch = matchMedia("(pointer:coarse)").matches;
    const { about } = byId("guide").dataset;
    const steps = el("a", "", "First steps, with pictures");
    if (about) Object.assign(steps, { href: `${about}#steps`, target: "_blank", rel: "noopener" });
    return [
      el(
        "p",
        "dim",
        isTouch
          ? "To walk, drag the round stick."
          : "Walk with W A S D or the arrow keys, and hold Shift to run.",
      ),
      el(
        "p",
        "dim",
        `Next to something you can use, a button says what it does. ${isTouch ? "Tap it." : "Press Space, or click it."}`,
      ),
      ...(about ? [el("p", "", steps)] : []),
      el(
        "div",
        "acts",
        button("People you muted", "muted", () => tellGame({ show: "muted" })),
        button("Report a bug", "bug", () => tellGame({ show: "feedback" })),
      ),
    ];
  }

  function staffCall(call: NonNullable<V["calls"]>[number]): HTMLElement {
    const subject = extras.staffSubject?.(call);
    const acts = el("div", "acts");
    if (call.mine) {
      acts.append(
        button(withIcon("walk", "Go to them"), `go-${call.id}`, () => goToRoom(call.roomUrl), "go"),
        ...(subject?.answers ?? [
          button(withIcon("check", "Done"), `done-${call.id}`, () => {
            void send({ do: "done", call: call.id });
          }),
        ]),
      );
    } else {
      if (call.takenBy) acts.append(el("span", "ok", `${call.takenBy} has it`));
      acts.append(
        button(
          call.takenBy ? "Take it over" : "Take it",
          `take-${call.id}`,
          () => void send({ do: "take", call: call.id }),
          call.takenBy ? "" : "go",
        ),
      );
    }
    return el(
      "div",
      "row",
      el("b", "", withIcon(...(subject?.title ?? WHY[call.why]))),
      el("span", "", call.by, el("br"), el("span", "dim", `${call.where}. ${ago(call.minutes)}`)),
      ...(subject ? [el("p", "", subject.about)] : []),
      ...(call.note ? [el("p", "", `"${call.note}"`)] : []),
      acts,
    );
  }

  function render(): void {
    const { view } = desk;
    if (!view) return;
    const parts: HTMLElement[] = [];
    if (note) parts.push(el("p", "note bad", note));
    const first = extras.first?.(view);
    const asStaff = view.staff && !calling && !view.mine && !first;
    const other = asStaff && desk.page !== "calls" ? extras.page?.(desk.page, view) : null;
    byId("title").textContent = (other ?? first)?.title ?? (asStaff ? "Calls for a Guide" : "Help");
    byId("back").hidden = !(view.staff && (calling || other));
    if (first) {
      parts.push(...first.parts);
    } else if (other) {
      parts.push(...other.parts);
    } else if (asStaff) {
      const waiting = [...(extras.waiting?.(view) ?? []), ...(view.calls ?? []).map(staffCall)];
      parts.push(
        waiting.length > 0
          ? el("div", "", ...waiting)
          : el("p", "dim", "Nobody has called a Guide."),
        el(
          "div",
          "acts",
          ...(extras.staffActs?.(view) ?? []),
          button("Call one yourself", "self", () => {
            calling = true;
            redraw(render);
          }),
        ),
      );
    } else if (view.mine) {
      parts.push(
        ownCall(view.mine),
        el("div", "big", ...reportButton(), ...(extras.more?.(view) ?? [])),
      );
      if (view.staff) parts.push(...(view.calls ?? []).map(staffCall));
    } else {
      const more = extras.more?.(view) ?? [];
      parts.push(
        el(
          "div",
          "big",
          el("p", "dim", "Only staff see these."),
          ...whyButtons().slice(0, -1),
          ...reportButton(),
          whyButtons().at(-1)!,
        ),
        ...(more.length > 0 ? [el("div", "big", ...more)] : []),
      );
    }
    // A scene can be stopped from anywhere here.
    if (!other) {
      const isFirst = !first && !asStaff && !view.mine;
      if (isFirst) parts.splice(note ? 1 : 0, 0, ...stopButtons());
      else parts.push(...stopButtons());
      if (!first) parts.push(...smallPrint());
    }
    byId("guide").replaceChildren(...parts);
    document.body.dataset.state = "ok";
  }

  async function load(): Promise<void> {
    const read = await fetchScreen<V>("/chat/guide.json");
    if (read.state === "ok") {
      const plain = (one?: V) =>
        JSON.stringify(one, (key, value: unknown) =>
          extras.clocks?.includes(key) ? undefined : value,
        );
      const isNews = plain(desk.view) !== plain(read.body);
      if (isNews || !desk.view) took(read.body);
      if (isNews) redraw(render);
    } else if (!desk.view) {
      showScreenMessage(
        read.state === "signed_out"
          ? ["You're signed out", "Reload the game to sign in again."]
          : ["We couldn't reach the staff desk", "Try again in a minute."],
        read.state === "signed_out" ? undefined : () => void load(),
      );
    }
  }

  closeOnEscape();
  addEventListener("message", ({ source, data }) => {
    if (parent === window || source !== parent || data?.type !== "manytowns-held") return;
    isHeld = data.isHeld === true;
    redraw(render);
  });
  tellGame({ ask: "state" });
  byId("back").addEventListener("click", () => {
    calling = false;
    desk.page = "calls";
    redraw(render);
  });
  showScreenMessage(["One moment...", "Reaching the staff desk."]);
  void load();
  setInterval(() => void load(), POLL_MS);
}
