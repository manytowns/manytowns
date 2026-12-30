/** The Guides' desk: handouts, letters to the NPCs, and papers players lost. */
import { withA } from "./rp-grammar.ts";
import { asSent, emptyDraft, field, paperForm, type Draft } from "./rp-paper-form.ts";
import { paperDrafts } from "./rp-paper-drafts.ts";
import { pagesOf, pictureField } from "./rp-paper-pictures.ts";
import { ago, button, dim, openSheet, row, tabs, thumb } from "./rp-paper-look.ts";
import {
  EXTRA_MAX,
  type DeskHandout,
  type DeskLetter,
  type DeskLost,
  type DeskView,
  type PaperCard,
  type PaperChange,
} from "./rp-paper-types.ts";
import { askScreen, byId, closeOnEscape, el, postScreen, wa } from "./rp-screen.ts";

type Tab = "handouts" | "letters" | "lost";
interface View {
  title: string;
  nodes: Node[];
}
type Screen = () => View | Promise<View>;
interface HandoutDraft {
  words: Draft;
  lore: string;
  extra: string;
  pictures?: (string | number)[];
}

function start(): void {
  let desk: DeskView = {
    draftOwner: "",
    handouts: [],
    letters: [],
    lost: [],
    lores: [],
    keyName: "",
    hasPictures: false,
  };
  let tab: Tab = "handouts";
  let looked = "";
  let news = "";
  let isBusy = false;
  let drawn = 0;
  const stack: Screen[] = [];
  const problem = byId("problem");
  const complain = (message: string) => {
    problem.textContent = message;
    problem.hidden = !message;
  };

  async function load(): Promise<boolean> {
    const answer = await askScreen<DeskView>("/chat/papers/desk.json");
    if (answer.ok) desk = answer.body;
    else complain(answer.message);
    return answer.ok;
  }

  async function draw(isNew = true): Promise<void> {
    const turn = ++drawn;
    const view = stack.at(-1)!();
    if (view instanceof Promise) {
      byId("back").hidden = stack.length < 2;
      byId("paper-page").replaceChildren(dim("Opening..."));
    }
    const { title, nodes: parts } = await view;
    if (turn !== drawn) return;
    const nodes = [...parts];
    byId("title").textContent = title;
    byId("back").hidden = stack.length < 2;
    if (news) nodes.unshift(el("p", "news", news));
    news = "";
    byId("paper-page").replaceChildren(...nodes);
    document.body.dataset.state = "ok";
    if (!isNew) return;
    byId("scroll").scrollTop = 0;
    byId("title").focus({ preventScroll: true });
  }
  function open(screen: Screen): void {
    if (isBusy) return;
    complain("");
    stack.push(screen);
    void draw();
  }
  function back(): void {
    if (isBusy) return;
    complain("");
    if (stack.length > 1) stack.pop();
    void draw();
  }

  /** These words and pages stay here; only Save or Mail sends them to the town. */
  function recovery<T>(item: string) {
    const store = paperDrafts<T>(desk.draftOwner, item);
    const note = dim("");
    note.setAttribute("role", "status");
    let changed = 0;
    const failed = () => {
      note.textContent = "This browser couldn't keep your draft. Copy your words before closing.";
    };
    return {
      note,
      async read(): Promise<T | null> {
        try {
          const value = await store.read();
          note.textContent = value ? "Your draft is back." : "Drafts are kept in this browser.";
          return value;
        } catch {
          failed();
          return null;
        }
      },
      keep(value: T): void {
        const turn = ++changed;
        void store.write(value).then(
          () => {
            if (turn === changed) note.textContent = "Draft kept in this browser.";
          },
          () => {
            if (turn === changed) failed();
          },
        );
      },
      async clear(value: T): Promise<boolean> {
        try {
          await store.clear(value);
          return true;
        } catch {
          failed();
          return false;
        }
      },
    };
  }

  /** Does it, then shows how things stand now. */
  async function act(what: object, to = "act"): Promise<PaperChange | null> {
    if (isBusy) return null;
    isBusy = true;
    complain("");
    const answer = await postScreen<PaperChange>(`/chat/papers/${to}`, what);
    if (!answer.ok) {
      isBusy = false;
      complain(answer.message);
      return null;
    }
    news = answer.body.done ?? "";
    await load();
    isBusy = false;
    void wa()
      ?.event?.broadcast?.("manytowns-game", null)
      ?.catch?.(() => undefined);
    return answer.body;
  }
  const actThenBack = (what: object) => void act(what).then((done) => done && back());

  const line = (card: PaperCard, name: string, about: string, press: () => void) => {
    const node = button("", press);
    node.append(thumb(card, "", false), el("b", "", name), el("small", "", about));
    return node;
  };
  const rows = (lines: Node[], none: string) =>
    lines.length ? el("div", "rows", ...lines) : dim(none);

  const lists: Record<Tab, () => Node[]> = {
    handouts: () => {
      const holder = el("div");
      const fill = () => {
        const has = (text: string) => text.toLowerCase().includes(looked.trim().toLowerCase());
        const shown = desk.handouts.filter((one) =>
          [one.outside, one.text, one.extra, one.where, one.lore ?? ""].some(has),
        );
        holder.replaceChildren(
          rows(
            shown.map((one) => line(one, one.outside, one.where, () => open(handout(one.id)))),
            looked ? "Nothing matches." : "No handouts yet.",
          ),
        );
      };
      fill();
      const nodes: Node[] = [row(button("New handout", () => open(edit()), "go"))];
      if (desk.handouts.length > 8) {
        const q = el("input");
        q.type = "search";
        q.placeholder = "Find a handout";
        q.setAttribute("aria-label", "Find a handout");
        q.value = looked;
        q.addEventListener("input", () => {
          looked = q.value;
          fill();
        });
        nodes.push(q);
      }
      return [...nodes, holder];
    },
    letters: () => [
      rows(
        desk.letters.map((one) =>
          line(one, `To ${one.to}`, `From ${one.from}, ${ago(one.at)}`, () => open(letter(one))),
        ),
        "Every letter has been dealt with.",
      ),
    ],
    lost: () => [
      dim("Letters lying about, and those torn up in the last 30 days. You see the outside only."),
      rows(
        desk.lost.map((one) =>
          line(one, one.outside, `${one.where}, ${ago(one.at)}`, () => open(lost(one))),
        ),
        "Nothing is lying about.",
      ),
    ],
  };

  const front = (): View => {
    const { length } = desk.letters;
    const names = {
      handouts: "Handouts",
      letters: length ? `Letters to NPCs (${length})` : "Letters to NPCs",
      lost: "Lost letters",
    };
    const pick = (name: string) => {
      tab = name as Tab;
      void draw(false).then(() => {
        document.querySelector<HTMLElement>('[role=tab][aria-selected="true"]')?.focus();
      });
    };
    return {
      title: "Handouts and mail",
      nodes: [tabs("Handouts and mail", names, tab, pick), ...lists[tab]()],
    };
  };

  const gone = (): View => ({
    title: "Handout",
    nodes: [el("p", "", "That one is gone."), row(button("Back", back))],
  });

  const handout = (id: string) => (): View => {
    const one = desk.handouts.find((each) => each.id === id);
    if (!one) return gone();
    const read = one.readBy.length
      ? `Read by ${one.readBy.join(", ")}.`
      : "Nobody has read it yet.";
    const lore = one.loreBy.length ? ` ${one.lore} part read by ${one.loreBy.join(", ")}.` : "";
    const copy = async () => {
      const made = await act({ do: "copy", paper: id });
      if (!made?.id) return;
      stack.pop();
      open(handout(made.id));
    };
    return {
      title: "Handout",
      nodes: [
        openSheet(
          {
            ...one,
            extra: one.lore
              ? { lore: one.lore, keyName: desk.keyName, text: one.extra, isMine: true }
              : null,
          },
          undefined,
          one.pictures.length ? pagesOf(one) : undefined,
        ),
        el(
          "p",
          "",
          `${one.isHere ? "You have this copy" : one.where}.`,
          el("br"),
          el("span", "dim", read + lore),
        ),
        row(
          ...(one.isHere
            ? [button("Give it out", () => location.assign(`/chat/papers#read=${id}`), "go")]
            : []),
          button("Make another copy", () => void copy(), one.isHere ? "" : "go"),
          ...(one.isGone ? [] : [button("Change it", () => open(edit(one)))]),
          ...(one.isGone
            ? []
            : [button("Take it back", () => actThenBack({ do: "withdraw", paper: id }))]),
        ),
      ],
    };
  };

  /** A new one, or `one` to change. */
  function edit(one?: DeskHandout): Screen {
    const ready = make();
    return screen;

    async function make(): Promise<View> {
      const kept = recovery<HandoutDraft>(`handout:${one?.id ?? "new"}`);
      const restored = await kept.read();
      const draft: Draft = emptyDraft(
        restored?.words ??
          (one
            ? { text: one.text, outside: one.outside, sheet: one.paper, hand: one.hand }
            : { sheet: "torn", hand: "elite" }),
      );
      const lore = el("select");
      for (const name of new Set(["", ...desk.lores, restored?.lore ?? ""])) {
        const option = el("option", "", name || "No");
        option.value = name;
        lore.append(option);
      }
      lore.value = restored?.lore ?? one?.lore ?? "";
      const extra = el("textarea", "short");
      extra.maxLength = EXTRA_MAX;
      extra.value = restored?.extra ?? one?.extra ?? "";
      const extraField = field(
        `What that ${desk.keyName} sees${desk.cost ? `, for ${desk.cost}` : ""}`,
        extra,
      );
      const showExtra = () => (extraField.hidden = !lore.value);
      lore.addEventListener("change", () => {
        showExtra();
        keep();
      });
      extra.addEventListener("input", () => keep());
      showExtra();
      const current = (): HandoutDraft => ({
        words: { ...draft },
        lore: lore.value,
        extra: extra.value,
        ...(pictures ? { pictures: pictures.pages() } : {}),
      });
      let discarded = false;
      const keep = () => {
        if (!discarded) kept.keep(current());
      };
      const form = paperForm(draft, "handout", keep);
      const pictures = desk.hasPictures
        ? pictureField(one, complain, restored?.pictures, keep)
        : null;
      try {
        await pictures?.ready;
      } catch {
        return {
          title: "Change the handout",
          nodes: [
            dim("A picture didn't load. Your draft is kept. Go back and try again."),
            row(button("Back", back)),
          ],
        };
      }
      let isSaving = false;
      const save = async () => {
        if (isBusy || isSaving) return;
        const pages = pictures ? pictures.sent() : undefined;
        if (pages === null) return complain("Still reading the file. Wait a moment.");
        const missing: [HTMLElement, string] | null = !draft.outside.trim()
          ? [form.outside, "Say what it is."]
          : !draft.text.trim() && !(pages ?? one?.pictures)?.length
            ? [
                form.text,
                pictures ? "Write what it says, or add a picture." : "Write what it says.",
              ]
            : lore.value && !extra.value.trim()
              ? [extra, `Write what that ${desk.keyName} sees, or pick No.`]
              : null;
        if (missing) {
          complain(missing[1]);
          missing[0].focus();
          return;
        }
        const { seal: _none, signed: _unsigned, ...sent } = asSent(draft);
        const submitted = current();
        const paper = one ? { paper: one.id } : {};
        isSaving = true;
        const made = await act(
          { ...paper, ...sent, lore: lore.value, extra: extra.value, pictures: pages },
          "handout",
        );
        if (!made?.id) {
          isSaving = false;
          return;
        }
        // A later edit may have been kept while this request was in flight.
        const cleared = await kept.clear(submitted);
        if (stack.at(-1) !== screen) return;
        stack.pop();
        if (one) void draw();
        else open(handout(made.id));
        if (!cleared)
          complain(
            "Saved, but this browser couldn't clear the draft. Discard it before using it again.",
          );
      };
      const discard = async () => {
        if (isBusy || isSaving) return;
        const submitted = current();
        if (await kept.clear(submitted)) {
          if (JSON.stringify(current()) === JSON.stringify(submitted) && stack.at(-1) === screen) {
            discarded = true;
            back();
          }
        }
      };
      const nodes = [
        ...form.nodes,
        ...(pictures ? [pictures.node] : []),
        ...(desk.lores.length > 0
          ? [field(`Something extra for ${withA(desk.keyName)}`, lore), extraField]
          : []),
        row(
          button(one ? "Save" : "Make it", () => void save(), "go"),
          button("Discard draft", () => void discard()),
        ),
        kept.note,
        dim(
          one
            ? "Whoever has it sees the change next time they read it."
            : "It goes in your bag, under Papers. Give it out, put it down or mail it from there.",
        ),
      ];
      return { title: one ? "Change the handout" : "New handout", nodes };
    }
    function screen(): View | Promise<View> {
      return ready;
    }
  }

  const letter = (one: DeskView["letters"][number]) => (): View => ({
    title: `To ${one.to}`,
    nodes: [
      openSheet(one),
      el("p", "", `Sent by ${one.from}.`),
      row(
        button(`Answer as ${one.to}`, () => open(answer(one)), "go"),
        button("No answer needed", () => actThenBack({ do: "dealt", paper: one.id })),
      ),
    ],
  });

  function answer(one: DeskLetter): Screen {
    const ready = make();
    return screen;

    async function make(): Promise<View> {
      const kept = recovery<Draft>(`reply:${one.id}`);
      const draft = emptyDraft(
        (await kept.read()) ?? {
          ...{ signed: one.to, wax: 1, mark: 1 },
          // By the name they gave, which may not be their own.
          outside: one.signed ? `To ${one.signed}` : "",
        },
      );
      const form = paperForm(draft, "letter", () => kept.keep(draft));
      const controls = form.nodes.flatMap((node) => [
        ...(node.matches("input, textarea, select, button") ? [node] : []),
        ...node.querySelectorAll<HTMLElement>("input, textarea, select, button"),
      ]) as (HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement)[];
      let isSending = false;
      const send = async () => {
        if (isBusy || isSending) return;
        const missing = !draft.text.trim()
          ? form.text
          : !draft.outside.trim()
            ? form.outside
            : null;
        if (missing) {
          complain(
            missing === form.text ? "Write something first." : "Say what is on the outside.",
          );
          missing.focus();
          return;
        }
        const submitted = { ...draft };
        isSending = true;
        for (const control of controls) control.disabled = true;
        const sent = await act({ do: "answer", reply: one.id, ...asSent(submitted) });
        if (!sent) {
          isSending = false;
          for (const control of controls) control.disabled = false;
          return;
        }
        const cleared = await kept.clear(submitted);
        if (stack.at(-1) !== screen) return;
        stack.length = 1;
        void draw();
        if (!cleared) complain("Mailed, but this browser couldn't clear the draft.");
      };
      const discard = async () => {
        if (isBusy || isSending) return;
        const submitted = { ...draft };
        if (await kept.clear(submitted)) {
          if (JSON.stringify(draft) === JSON.stringify(submitted) && stack.at(-1) === screen)
            back();
        }
      };
      const nodes = [
        ...form.nodes,
        row(
          button("Mail it", () => void send(), "go"),
          button("Discard draft", () => void discard()),
        ),
        kept.note,
        dim(`It goes to ${one.sender}. You can't change it once it's mailed.`),
      ];
      return { title: `Answer as ${one.to}`, nodes };
    }
    function screen(): View | Promise<View> {
      return ready;
    }
  }

  const lost = (one: DeskLost) => (): View => ({
    title: one.isTorn ? "Torn up" : "Lying about",
    nodes: [
      el("p", "", one.outside),
      el("p", "", `${one.where}, ${ago(one.at)}. ${one.isTorn ? "" : `${one.by} put it there.`}`),
      row(
        button(
          `Put it in ${one.by}'s box`,
          () => actThenBack({ do: "restore", paper: one.id }),
          "go",
        ),
        ...(one.isTorn
          ? []
          : [button("Take it away", () => actThenBack({ do: "withdraw", paper: one.id }))]),
      ),
    ],
  });

  byId("back").addEventListener("click", back);
  void load().then((isRead) => {
    if (!isRead) return void (document.body.dataset.state = "ok");
    if (desk.letters.length) tab = "letters";
    open(front);
  });
}

if (typeof document !== "undefined" && document.getElementById("paper-page")) {
  start();
  closeOnEscape();
}
