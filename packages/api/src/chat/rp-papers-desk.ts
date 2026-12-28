/** The Guides' desk: handouts, letters to the NPCs, and papers players lost. */
import { withA } from "./rp-grammar.ts";
import { asSent, emptyDraft, field, paperForm, type Draft } from "./rp-paper-form.ts";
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

function start(): void {
  let desk: DeskView = {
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
  const stack: (() => View)[] = [];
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

  function draw(isNew = true): void {
    const { title, nodes } = stack.at(-1)!();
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
  function open(screen: () => View): void {
    complain("");
    stack.push(screen);
    draw();
  }
  function back(): void {
    complain("");
    if (stack.length > 1) stack.pop();
    draw();
  }

  /** Does it, then shows how things stand now. */
  async function act(what: object, to = "act"): Promise<PaperChange | null> {
    if (isBusy) return null;
    isBusy = true;
    complain("");
    const answer = await postScreen<PaperChange>(`/chat/papers/${to}`, what);
    isBusy = false;
    if (!answer.ok) {
      complain(answer.message);
      return null;
    }
    news = answer.body.done ?? "";
    await load();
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
      draw(false);
      document.querySelector<HTMLElement>('[role=tab][aria-selected="true"]')?.focus();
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
  function edit(one?: DeskHandout): () => View {
    const draft: Draft = emptyDraft(
      one
        ? { text: one.text, outside: one.outside, sheet: one.paper, hand: one.hand }
        : { sheet: "torn", hand: "elite" },
    );
    const lore = el("select");
    for (const name of ["", ...desk.lores]) {
      const option = el("option", "", name || "No");
      option.value = name;
      lore.append(option);
    }
    lore.value = one?.lore ?? "";
    const extra = el("textarea", "short");
    extra.maxLength = EXTRA_MAX;
    extra.value = one?.extra ?? "";
    const extraField = field(
      `What that ${desk.keyName} sees${desk.cost ? `, for ${desk.cost}` : ""}`,
      extra,
    );
    const showExtra = () => (extraField.hidden = !lore.value);
    lore.addEventListener("change", showExtra);
    showExtra();
    const form = paperForm(draft, "handout", () => {});
    const pictures = desk.hasPictures ? pictureField(one, complain) : null;
    const save = async () => {
      const pages = pictures ? pictures.sent() : undefined;
      if (pages === null) return complain("Still reading the file. Wait a moment.");
      const missing: [HTMLElement, string] | null = !draft.outside.trim()
        ? [form.outside, "Say what it is."]
        : !draft.text.trim() && !(pages ?? one?.pictures)?.length
          ? [form.text, pictures ? "Write what it says, or add a picture." : "Write what it says."]
          : lore.value && !extra.value.trim()
            ? [extra, `Write what that ${desk.keyName} sees, or pick No.`]
            : null;
      if (missing) {
        complain(missing[1]);
        missing[0].focus();
        return;
      }
      const { seal: _none, signed: _unsigned, ...sent } = asSent(draft);
      const paper = one ? { paper: one.id } : {};
      const made = await act(
        { ...paper, ...sent, lore: lore.value, extra: extra.value, pictures: pages },
        "handout",
      );
      if (!made?.id) return;
      stack.pop();
      if (one) draw();
      else open(handout(made.id));
    };
    const nodes = [
      ...form.nodes,
      ...(pictures ? [pictures.node] : []),
      ...(desk.lores.length > 0
        ? [field(`Something extra for ${withA(desk.keyName)}`, lore), extraField]
        : []),
      row(button(one ? "Save" : "Make it", () => void save(), "go")),
      dim(
        one
          ? "Whoever has it sees the change next time they read it."
          : "It goes in your bag, under Papers. Give it out, put it down or mail it from there.",
      ),
    ];
    return () => ({ title: one ? "Change the handout" : "New handout", nodes: [...nodes] });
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

  function answer(one: DeskLetter): () => View {
    const draft = emptyDraft({
      ...{ signed: one.to, wax: 1, mark: 1 },
      // By the name they gave, which may not be their own.
      outside: one.signed ? `To ${one.signed}` : "",
    });
    const form = paperForm(draft, "letter", () => {});
    const send = async () => {
      const missing = !draft.text.trim() ? form.text : !draft.outside.trim() ? form.outside : null;
      if (missing) {
        complain(missing === form.text ? "Write something first." : "Say what is on the outside.");
        missing.focus();
        return;
      }
      const sent = await act({ do: "answer", reply: one.id, ...asSent(draft) });
      if (!sent) return;
      stack.length = 1;
      draw();
    };
    const nodes = [
      ...form.nodes,
      row(button("Mail it", () => void send(), "go")),
      dim(`It goes to ${one.sender}. You can't change it once it's mailed.`),
    ];
    return () => ({ title: `Answer as ${one.to}`, nodes: [...nodes] });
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
