/**
 * The papers in a player's bag, one paper or a pile that lies in the room, and the Post Office.
 * One page: what stands after the # says what to open. Putting a paper down is the room script's
 * part (wa-maps client/hosted-game-script.ts), which this page hands over to.
 */
import { toWire, RP_EVENT } from "./rp-events.ts";
import { asSent, emptyDraft, field, paperForm, textBox, type Draft } from "./rp-paper-form.ts";
import {
  button,
  dim,
  openSheet,
  paperCard,
  row,
  sealedBack,
  shelf,
  tabs,
} from "./rp-paper-look.ts";
import { pagesOf } from "./rp-paper-pictures.ts";
import {
  BOX_MAX,
  NOTE_MAX,
  PAPER_SHOWS,
  PAPER_SORTS,
  type PaperChange,
  type PaperList,
  type PaperRead,
  type PostView,
} from "./rp-paper-types.ts";
import { askScreen, byId, closeOnEscape, el, postScreen, wa } from "./rp-screen.ts";

/** Tells everybody in the room to look again (wa-maps client/hosted-game-script.ts). */
const CHANGED = "manytowns-game";
/** This player's own room script hears of it by this name. */
export const PAPER_ASKED = "manytownsPaper";
const DRAFT = "manytowns-letter";
const EASY = "manytowns-easy-reading";
/** Fewer than these are found by looking. */
const SEARCH_FROM = 9;
const TYPED_MS = 250;

interface View {
  title: string;
  nodes: Node[];
}
type Screen = () => Promise<View | null> | View;

/** Whether this browser keeps things: some don't inside another page. */
function kept(name: string): string | null {
  try {
    return localStorage.getItem(name);
  } catch {
    return null;
  }
}
function keep(name: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(name);
    else localStorage.setItem(name, value);
  } catch {
    // Then it is gone with the page.
  }
}

function start(): void {
  const main = byId("paper-page");
  const problem = byId("problem");
  const stack: Screen[] = [];
  /** They stand at the counter. */
  let isAtPost = false;
  let isBusy = false;
  let drawn = 0;

  // ── Showing ─────────────────────────────────────────────────────────────

  function complain(message: string): void {
    problem.textContent = message;
    problem.hidden = !message;
  }

  async function draw(isNew: boolean): Promise<void> {
    const turn = (drawn += 1);
    const view = await stack.at(-1)!();
    if (!view || turn !== drawn) return;
    byId("title").textContent = view.title;
    byId("back").hidden = stack.length < 2;
    main.replaceChildren(...view.nodes);
    document.body.dataset.state = "ok";
    if (!isNew) return;
    byId("scroll").scrollTop = 0;
    byId("title").focus({ preventScroll: true });
  }
  const open = (screen: Screen) => {
    complain("");
    stack.push(screen);
    return draw(true);
  };
  /** Start over from here, with `under` to go back to. */
  const go = (screen: Screen, ...under: Screen[]) => {
    stack.splice(0, stack.length, ...under);
    return open(screen);
  };
  const back = () => {
    complain("");
    if (stack.length > 1) stack.pop();
    return draw(true);
  };
  const home = (): Screen => (isAtPost ? post("mail") : bag);
  const close = () => wa()?.ui?.modal?.closeModal?.();

  /** What to show instead when something can't be read, with a way on. */
  const sorry = (message: string): View => ({
    title: "Papers",
    nodes: [el("p", "", message), row(button("See your papers", () => void go(home())))],
  });

  const tellMyRoom = (value: object) =>
    wa()
      ?.player?.state?.saveVariable?.(
        PAPER_ASKED,
        { ...value, at: Date.now() },
        {
          public: false,
          persist: false,
        },
      )
      ?.catch?.(() => undefined);

  /** Press a button on the server. What others see of it is said here, in the room. */
  async function act(what: object): Promise<PaperChange | null> {
    if (isBusy) return null;
    isBusy = true;
    document.body.dataset.busy = "";
    complain("");
    const answer = await postScreen<PaperChange>("/chat/papers/act", what);
    isBusy = false;
    delete document.body.dataset.busy;
    if (!answer.ok) {
      complain(answer.message);
      return null;
    }
    const { say } = answer.body;
    const event = wa()?.event;
    if (say) {
      const at = await Promise.resolve(wa()?.player?.getPosition?.()).catch(() => null);
      const wire = at && toWire(say.verb, say.body, say.persona, at, Date.now());
      if (wire) await event?.broadcast?.(RP_EVENT, wire)?.catch?.(() => undefined);
    }
    await event?.broadcast?.(CHANGED, null)?.catch?.(() => undefined);
    return answer.body;
  }

  // ── Looking through them ────────────────────────────────────────────────

  const looking = { q: "", sort: "new", show: "all" };

  /** Shown for as long as there are more than fit a look, with what to say when there are none. */
  async function listed(where: "bag" | "box", none: string) {
    const holder = el("div", "listed");
    let asked = 0;
    async function fill(skip = 0): Promise<PaperList | null> {
      const turn = (asked += 1);
      const query = new URLSearchParams({ where, ...looking, skip: String(skip) });
      const answer = await askScreen<PaperList>(`/chat/papers.json?${query}`);
      if (turn !== asked) return null;
      if (!answer.ok) {
        complain(answer.message);
        return null;
      }
      const list = answer.body;
      const cards = list.papers.map((card) =>
        paperCard(card, () => void open(read(card.id)), looking.q.trim()),
      );
      if (skip > 0) {
        holder.querySelector("button.more")?.remove();
        holder.querySelector(".shelf")!.append(...cards);
      } else {
        const isAll = list.all === 0 || (!looking.q && looking.show === "all");
        holder.replaceChildren(
          cards.length ? shelf(cards) : dim(isAll ? none : "Nothing matches."),
        );
      }
      const shown = skip + cards.length;
      if (shown < list.total) {
        holder.append(button(`Show more (${list.total - shown})`, () => void fill(shown), "more"));
      }
      return list;
    }
    const list = await fill();
    if (!list) return null;
    const canFind = list.all >= SEARCH_FROM || looking.q !== "" || looking.show !== "all";
    return { list, nodes: canFind ? [finder(() => void fill()), holder] : [holder] };
  }

  function finder(again: () => void): HTMLElement {
    const q = el("input");
    q.type = "search";
    q.placeholder = "Find a paper";
    q.setAttribute("aria-label", "Find a paper");
    q.value = looking.q;
    let typed = 0;
    q.addEventListener("input", () => {
      looking.q = q.value;
      clearTimeout(typed);
      typed = window.setTimeout(again, TYPED_MS);
    });
    const sort = el("select");
    sort.setAttribute("aria-label", "Sort by");
    for (const [name, label] of Object.entries(PAPER_SORTS)) {
      const option = el("option", "", label);
      option.value = name;
      sort.append(option);
    }
    sort.value = looking.sort;
    sort.addEventListener("change", () => {
      looking.sort = sort.value;
      again();
    });
    const chips = Object.entries(PAPER_SHOWS).map(([name, label]) => {
      const chip = button(label, () => {
        looking.show = name;
        for (const one of chips) one.ariaPressed = String(one === chip);
        again();
      });
      chip.ariaPressed = String(looking.show === name);
      return chip;
    });
    return el("div", "finder", q, sort, el("div", "chips", ...chips));
  }

  const bag: Screen = async () => {
    const found = await listed(
      "bag",
      "No papers. Letters and handouts you are given show up here.",
    );
    if (!found) return null;
    const { waiting } = found.list;
    const nodes: Node[] = [
      row(button("Write something", () => void open(write), "go")),
      ...found.nodes,
    ];
    if (waiting > 0) {
      const many = waiting === 1 ? "A letter is" : `${waiting} letters are`;
      nodes.splice(1, 0, el("p", "", `${many} waiting for you at the Post Office.`));
    }
    return { title: "Papers", nodes };
  };

  const pile =
    (ids: string[]): Screen =>
    async () => {
      const found = await Promise.all(
        ids.map((id) => askScreen<PaperRead>(`/chat/papers/one.json?paper=${id}&peek=1`)),
      );
      const here = found.flatMap((one) => (one.ok && one.body.held === "ground" ? one.body : []));
      const refused = found.find((one) => !one.ok);
      if (here.length === 0) {
        return sorry(refused && !refused.ok ? refused.message : "Nothing is left here.");
      }
      return {
        title: "A pile of papers",
        nodes: [shelf(here.map((paper) => paperCard(paper, () => void open(read(paper.id)))))],
      };
    };

  // ── One paper ───────────────────────────────────────────────────────────

  /** `known`: the paper as it just came from the server. */
  const read = (id: string, known?: PaperRead): Screen => {
    let paper = known;
    let isGiving = false;
    let isNoting = false;
    const again = () => draw(false);
    const change = async (what: object) => {
      const changed = await act({ ...what, paper: id });
      if (changed?.paper) paper = changed.paper;
      if (changed) await draw(true);
    };

    async function giveTo(): Promise<Node[]> {
      const here = await askScreen<{ here?: string[] }>("/chat/doors/keys.json");
      const people = (here.ok && here.body.here) || [];
      const cancel = button(
        "Cancel",
        () => {
          isGiving = false;
          void again();
        },
        "quiet",
      );
      if (people.length === 0) return [el("p", "", "Nobody else is here."), row(cancel)];
      const names = people.map((name) =>
        button(name, () => {
          void act({ do: "offer", paper: id, to: name }).then((done) => done && close());
        }),
      );
      return [el("p", "", "Hold it out to:"), row(...names, cancel)];
    }

    async function hands(now: PaperRead): Promise<Node[]> {
      const main = now.isShut && !now.isMine ? "" : "go";
      switch (now.held) {
        case "bag": {
          if (isGiving) return giveTo();
          const acts = [
            button(
              "Give it to somebody",
              () => {
                isGiving = true;
                void again();
              },
              main,
            ),
            button("Put it down", () => {
              void tellMyRoom({ put: id, isShut: now.isShut });
              close();
            }),
          ];
          if (isAtPost) {
            acts.push(
              button("Mail it", () => void go(post("mail", id))),
              button("Put it in your box", () => {
                void act({ do: "store", paper: id }).then((done) => done && go(post("box")));
              }),
            );
          }
          return isAtPost
            ? [row(...acts)]
            : [row(...acts), dim("To mail it or put it away for later, go to the Post Office.")];
        }
        case "box":
          return [row(button("Take it out", () => void change({ do: "unstore" }), main))];
        case "ground":
          return [row(button("Take it", () => void change({ do: "take" }), main))];
        default:
          return [dim("You are reading over their shoulder. They still have it.")];
      }
    }

    function noteOn(now: PaperRead): Node {
      const note = textBox(now.note, NOTE_MAX, "Helps you find it later");
      note.addEventListener("change", () => {
        now.note = note.value.trim();
        void postScreen("/chat/papers/act", { do: "note", paper: id, note: note.value }, true).then(
          (answer) => !answer.ok && complain(answer.message),
        );
      });
      return field("Your note on it, which only you see", note);
    }

    function quiet(now: PaperRead): HTMLButtonElement[] {
      const isTheirs = now.held === "bag" || now.held === "box";
      const isEasy = kept(EASY) !== null;
      const acts: HTMLButtonElement[] = [];
      const add = (label: string, press: () => void) => acts.push(button(label, press, "quiet"));
      if (now.text || now.extra?.text) {
        add(isEasy ? "Show the handwriting" : "Easier to read", () => {
          keep(EASY, isEasy ? null : "yes");
          document.body.classList.toggle("easy", !isEasy);
          void again();
        });
      }
      if (now.held === "bag" && !now.isShut) {
        add("Let people here read it", () => {
          void act({ do: "offer", paper: id, toRead: true }).then((done) => done && close());
        });
      }
      if (isTheirs && !now.note && !isNoting) {
        add("Add a note", () => {
          isNoting = true;
          void again().then(() => main.querySelector<HTMLInputElement>("input")?.focus());
        });
      }
      if (now.held === "bag") add("Tear it up", () => void open(tear(now)));
      if (now.canReport) add("Report it", () => void open(report(now)));
      return acts;
    }

    return async () => {
      if (!paper || !known) {
        const answer = await askScreen<PaperRead>(`/chat/papers/one.json?paper=${id}`);
        if (!answer.ok) return sorry(answer.message);
        paper = answer.body;
      }
      known = paper;
      const now = paper;
      void tellMyRoom({ look: true });
      const nodes: Node[] = [];
      if (now.isShut) {
        nodes.push(sealedBack(now));
        if (now.held !== "shown") {
          if (now.isMine) {
            nodes.push(
              dim(
                "You sealed this. Whoever opens it breaks the seal, and it shows. That goes for you too.",
              ),
            );
          }
          const breakIt = () => void change({ do: "break" });
          nodes.push(row(button("Break the seal and read it", breakIt, now.isMine ? "" : "go")));
        }
      } else {
        const pages = now.pictures.length ? pagesOf(now) : undefined;
        nodes.push(openSheet(now, () => void change({ do: "look" }), pages));
      }
      nodes.push(...(await hands(now)));
      if (isNoting || now.note) nodes.push(noteOn(now));
      nodes.push(row(...quiet(now)));
      const title = now.isShut ? "Sealed letter" : now.kind === "handout" ? "Paper" : "Letter";
      return { title, nodes };
    };
  };

  const tear =
    (paper: PaperRead): Screen =>
    () => ({
      title: "Tear it up?",
      nodes: [
        el("p", "", `"${paper.outside}" will be gone for good. People nearby see you do it.`),
        row(
          button(
            "Tear it up",
            () => void act({ do: "tear", paper: paper.id }).then((done) => done && go(home())),
            "go",
          ),
          button("Keep it", () => void back()),
        ),
      ],
    });

  const report =
    (paper: PaperRead): Screen =>
    () => {
      const refuse = el("input");
      refuse.type = "checkbox";
      const send = () =>
        void act({ do: "report", paper: paper.id, refuse: refuse.checked }).then(
          (done) =>
            done &&
            go(() => ({
              title: "Reported",
              nodes: [
                el("p", "", done.done ?? "Sent to staff."),
                row(button("Back to your papers", () => void go(home()))),
              ],
            })),
        );
      return {
        title: "Report this letter",
        nodes: [
          el("p", "", "Staff will see the letter and who really wrote it. The writer isn't told."),
          ...(paper.canRefuse
            ? [el("label", "check", refuse, "Take no more mail or papers from them")]
            : []),
          row(
            button("Send to staff", send, "go"),
            button("Cancel", () => void back()),
          ),
        ],
      };
    };

  // ── Writing ─────────────────────────────────────────────────────────────

  const readDraft = (): Draft => {
    try {
      return emptyDraft(JSON.parse(kept(DRAFT) ?? "{}") as Partial<Draft>);
    } catch {
      return emptyDraft();
    }
  };
  const write: Screen = () => {
    const draft = readDraft();
    const form = paperForm(draft, "letter", () => keep(DRAFT, JSON.stringify(draft)));
    const finish = async () => {
      const missing = !draft.text.trim() ? form.text : !draft.outside.trim() ? form.outside : null;
      if (missing) {
        complain(missing === form.text ? "Write something first." : "Say what is on the outside.");
        missing.focus();
        return;
      }
      const done = await act({ do: "write", ...asSent(draft) });
      if (!done?.paper) return;
      // The next letter looks like it came from the same hand.
      keep(DRAFT, JSON.stringify({ ...draft, text: "", outside: "" }));
      if (isAtPost) await go(post("mail", done.paper.id));
      else await go(read(done.paper.id, done.paper), bag);
    };
    return {
      title: "Write something",
      nodes: [
        ...form.nodes,
        row(button("Finish it", () => void finish(), "go")),
        dim("You can't change it once it's finished."),
      ],
    };
  };

  // ── The Post Office ─────────────────────────────────────────────────────

  const post = (tab: "mail" | "box", sending?: string, news = ""): Screen => {
    const heads = (waiting: number) =>
      tabs(
        "Post Office",
        { mail: waiting ? `Mail (${waiting})` : "Mail", box: "Your box" },
        tab,
        (next) => void go(post(next as typeof tab)),
      );
    return async () => {
      const answer = await askScreen<PostView>("/chat/papers/post.json");
      if (!answer.ok) return sorry(answer.message);
      const view = answer.body;
      const nodes = tab === "box" ? await boxNodes(view) : mailNodes(view, sending);
      if (!nodes) return null;
      if (news) nodes.unshift(el("p", "news", news));
      return { title: "Post Office", nodes: [heads(view.waiting.length), ...nodes] };
    };
  };

  async function boxNodes({ bag: carried, boxed }: PostView): Promise<Node[] | null> {
    const found = await listed("box", "Your box is empty. Papers you want to keep go in here.");
    if (!found) return null;
    const all = `Put ${carried.length === 1 ? "the paper" : `all ${carried.length} papers`} from your bag in here`;
    return [
      el("div", "boxes", el("b", "", `${boxed} of ${BOX_MAX} papers`)),
      ...(carried.length
        ? [
            row(
              button(all, () => {
                void act({ do: "store" }).then((done) => done && draw(false));
              }),
            ),
          ]
        : []),
      ...found.nodes,
    ];
  }

  function mailNodes(view: PostView, sending?: string): Node[] {
    const nodes: Node[] = [];
    if (view.waiting.length) {
      const fetchIt = async (id: string) => {
        const done = await act({ do: "collect", paper: id });
        if (done?.paper) await open(read(id, done.paper));
      };
      nodes.push(
        el("h2", "", "Waiting for you"),
        shelf(view.waiting.map((card) => paperCard(card, () => void fetchIt(card.id)))),
      );
    } else nodes.push(el("p", "", "Nothing is waiting for you."));

    const section = el("section", "", el("h2", "", "Send something"));
    if (view.bag.length) {
      const which = el("select");
      for (const { id, outside } of view.bag) {
        const option = el("option", "", outside);
        option.value = id;
        which.append(option);
      }
      if (sending) which.value = sending;
      const names = el("datalist");
      names.id = "names";
      names.append(
        ...view.names.map((name) => {
          const option = el("option");
          option.value = name;
          return option;
        }),
      );
      const to = textBox("", 80, "A character's name");
      to.setAttribute("list", names.id);
      const send = async () => {
        if (!to.value.trim()) {
          complain("Say who it goes to.");
          to.focus();
          return;
        }
        const done = await act({ do: "mail", paper: which.value, to: to.value });
        if (done) await go(post("mail", undefined, done.done));
        else to.focus();
      };
      const form = el(
        "form",
        "",
        field("Which paper", which),
        field("Who it goes to", to),
        names,
        row(
          el("button", "go", "Send it"),
          button("Write something", () => void open(write)),
        ),
      );
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        void send();
      });
      section.append(form, dim("Free, and it takes 10 minutes. Guides read letters sent to NPCs."));
    } else {
      section.append(
        dim("You have no papers to send."),
        row(button("Write something", () => void open(write), "go")),
      );
    }
    nodes.push(section);
    if (view.onItsWay.length) {
      nodes.push(
        el(
          "section",
          "",
          el("h2", "", "On its way"),
          ...view.onItsWay.map(({ outside, to, minutes }) =>
            el(
              "p",
              "",
              outside,
              el("br"),
              el("span", "dim", `To ${to}, ${minutes} ${minutes === 1 ? "minute" : "minutes"}`),
            ),
          ),
        ),
      );
    }
    return nodes;
  }

  // ── What to open ────────────────────────────────────────────────────────

  document.body.classList.toggle("easy", kept(EASY) !== null);
  byId("back").addEventListener("click", () => void back());
  const [what, ids = ""] = decodeURIComponent(location.hash.slice(1)).split("=");
  isAtPost = what === "post";
  // Not carried, or at a counter: the bag's other tabs have nothing to do with it.
  byId("bag-tabs").hidden = isAtPost || what === "pile" || what === "found";
  const [first = "", ...others] = ids.split(",");
  if (isAtPost) void go(post("mail"));
  else if (what === "write") void go(write, bag);
  else if ((what === "read" || what === "found") && first) {
    void (what === "read" ? go(read(first), bag) : go(read(first)));
  } else if (what === "pile" && first) void go(pile([first, ...others]));
  else void go(bag);
}

if (typeof document !== "undefined" && document.getElementById("paper-page")) {
  start();
  closeOnEscape();
}
