/**
 * Staff's game report (browser): what the game counted, a write-up for each module, notes
 * for next time, and all of it as text to send on.
 */
import type { FeedbackPart, GameFeedback } from "./rp-game-feedback-view.ts";
import { button, labelled, savingBox, type Clashes } from "./rp-form.ts";
import type {
  GameReport,
  ReportModule,
  ReportPerson,
  ReportScreen,
  ReportFold,
} from "./rp-game-report-view.ts";
import { iconButton } from "./rp-icons.ts";
import { dayKey } from "./rp-schedule.ts";
import {
  byId,
  closeOnEscape,
  el,
  fetchScreen,
  redraw,
  roomTokenHeader,
  showScreenMessage,
} from "./rp-screen.ts";

const PATH = "/chat/game/report";
const POLL_MS = 60_000;
const TEXT_MAX = 4000;
const SAID = "said";
const WHY = { rules: "Rules", death: "A death", break: "A break", other: "Something else" };

// ── What the report says, without a page ────────────────────────────────────

export const some = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

export function lasted(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
}

/** "December 18 to 20", in the reader's own calendar. */
export function dates({ startsAt, endsAt }: Pick<GameReport, "startsAt" | "endsAt">): string {
  const [from, to] = [new Date(startsAt), new Date(endsAt)];
  const long = (date: Date) => date.toLocaleDateString("en-US", { month: "long", day: "numeric" });
  if (dayKey(startsAt) === dayKey(endsAt)) return long(from);
  return `${long(from)} to ${from.getMonth() === to.getMonth() ? to.getDate() : long(to)}`;
}

export function whenOf({ startsAt, minutes }: ReportModule): string {
  const at = new Date(startsAt);
  const day = at.toLocaleDateString("en-US", { weekday: "long" });
  const clock = at
    .toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
    .replace(/\u202f/gu, " ");
  return `${day} ${clock}, ${minutes === null ? "on now" : lasted(minutes)}`;
}

const seatsOf = ({ played, seats }: ReportModule): string =>
  played ? `${played.length}${seats ? ` of ${seats}` : ""} played` : "";

export const isWrittenUp = ({ ending, happened }: ReportModule): boolean =>
  Boolean(ending || happened);

/** Modules that are over and that nobody has written about. */
export const unwritten = ({ modules }: GameReport): ReportModule[] =>
  modules.filter((module) => module.minutes !== null && !isWrittenUp(module));

const npcMinutes = ({ npcs }: GameReport) => npcs.reduce((sum, { minutes }) => sum + minutes, 0);

/** "Great 5, Good 2", the best first and without what nobody picked. */
export const picksOf = (options: readonly string[], counts: readonly number[]): string =>
  options
    .map((option, at) => [option, counts[at]!] as const)
    .filter(([, count]) => count > 0)
    .reverse()
    .map(([option, count]) => `${option} ${count}`)
    .join(", ");

/** What was picked for a row of a question: for one module, say. */
export function rowOf(feedback: GameFeedback | null, question: string, row: string): string {
  const part = feedback?.parts.find(({ id }) => id === question);
  if (!part || !("rows" in part)) return "";
  const found = part.rows.find(({ id }) => id === row);
  return found ? picksOf(part.options, found.counts) : "";
}

/** The report to paste elsewhere. It puts in no name of a player or a character itself. */
export function reportText(report: GameReport): string {
  const { players, calls, own } = report;
  const blocks: string[][] = [
    [`${report.name}, ${dates(report)}`],
    [
      players &&
        `Players: ${players.came.length} came, ${players.missed.length} signed up and ${
          report.isOver ? "didn't" : "aren't here yet"
        }`,
      players?.idle.length && `Came, but played no module or NPC: ${players.idle.length}`,
      ...own.text.top,
      rowOf(report.feedback, "all", "all") &&
        `Players said it was: ${rowOf(report.feedback, "all", "all")}`,
    ].filter((line): line is string => typeof line === "string" && line !== ""),
    ...(report.modules.length > 0 ? [["MODULES"]] : []),
    ...report.modules.map((module) => {
      const about = [whenOf(module), seatsOf(module)].filter(Boolean).join(", ");
      return [
        `${module.name} (${about})`,
        module.ending && `How it ended: ${module.ending}`,
        module.happened,
        !isWrittenUp(module) && module.minutes !== null ? "No write-up yet." : "",
        module.town && `The town heard: ${module.town}`,
        rowOf(report.feedback, "modules", module.id) &&
          `Players said it was: ${rowOf(report.feedback, "modules", module.id)}`,
      ].filter(Boolean);
    }),
    [
      report.cancelled.length > 0 ? `Cancelled: ${report.cancelled.join(", ")}` : "",
      ...own.text.end,
      report.npcs.length > 0 ? `Time played as NPCs: ${lasted(npcMinutes(report))}` : "",
      calls.count > 0
        ? `Calls for a Guide: ${calls.count}${
            calls.usual === null
              ? ""
              : `, usual wait ${lasted(calls.usual)}, longest ${lasted(calls.longest!)}`
          }`
        : "",
    ].filter(Boolean),
    report.notes ? ["NOTES FOR NEXT TIME", report.notes] : [],
  ];
  return blocks
    .filter((block) => block.length > 0)
    .map((block) => block.join("\n"))
    .join("\n\n");
}

// ── The page ────────────────────────────────────────────────────────────────

type Field = "ending" | "happened" | "notes";
interface Answer {
  screen?: ReportScreen;
  message?: string;
  theirs?: string;
}

function start(): void {
  let screen: ReportScreen | null = null;
  /** The module whose page is open, or SAID for what players said. */
  let open: string | null = null;
  /** The game picked; null for the newest. */
  let picked: string | null = null;
  /** Where the report was scrolled to when a module was opened. */
  let top = 0;
  const clashes: Clashes = new Map();
  /** What didn't reach the server, by its box's id. */
  const unsaved = new Map<string, string>();
  let queue: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  let isStale = false;

  function say(text: string, isBad = false): void {
    const foot = byId("foot");
    foot.textContent = text;
    foot.toggleAttribute("data-bad", isBad);
  }

  // ── Saving ────────────────────────────────────────────────────────────────

  interface Change {
    game: string;
    module?: string;
    field: Field;
  }

  /** Show a box as it will be, without waiting for the server. */
  function put({ game, module: id, field }: Change, value: string): void {
    const report = screen?.report;
    if (report?.id !== game) return;
    if (field === "notes") report.notes = value;
    else {
      const module = report.modules.find((one) => one.id === id);
      if (module) module[field] = value;
    }
  }

  /** Changes go one after another, so the last answer is how things stand. */
  function save(
    change: Change & { value: string; was: string },
    after: {
      /** Whether the page has to be drawn again although it went well. */
      isRedrawn: () => boolean;
      /** Told of a refusal: true when it needs no other word. */
      refused?: (answer: Answer) => boolean;
      /** What to say when somebody else was first. */
      clash?: () => string;
    },
  ): void {
    waiting += 1;
    put(change, change.value);
    const run = async () => {
      let isRedrawn = true;
      let answer: Answer = {};
      let status = 0;
      try {
        const response = await fetch(PATH, {
          method: "POST",
          headers: { ...(await roomTokenHeader()), "content-type": "application/json" },
          body: JSON.stringify(change),
          // A box still saves when the screen is closed right after it was left.
          keepalive: true,
        });
        ({ status } = response);
        answer = (await response.json()) as Answer;
      } catch {
        // Offline, or not JSON: said below.
      }
      waiting -= 1;
      if (status === 200) {
        say("Saved");
        isRedrawn = after.isRedrawn();
      } else {
        put(change, change.was);
        const isSaid = after.refused?.(answer) ?? false;
        if (status === 409) say(after.clash?.() ?? "", true);
        else if (!isSaid) {
          say(
            status === 401
              ? "You are signed out. Reload the game and try again."
              : (answer.message ??
                  `The game's server did not ${status ? "save that" : "answer"}. Try again.`),
            true,
          );
        }
      }
      // Another change on its way knows better, and somebody can have picked another game.
      isStale ||= isRedrawn;
      if (waiting > 0) return;
      if (answer.screen && screen?.report?.id === change.game) screen = answer.screen;
      if (!isStale) return;
      isStale = false;
      redraw(draw);
    };
    queue = queue.then(run);
  }

  function writeBox(
    label: string,
    { id, value, hint = "", under }: { id: string; value: string; hint?: string; under?: Node },
    change: Change,
  ): HTMLElement {
    const box = el("textarea");
    Object.assign(box, { id, maxLength: TEXT_MAX });
    box.defaultValue = value;
    const kept = unsaved.get(id);
    if (kept !== undefined) box.value = kept;
    const [field, ...clash] = savingBox(box, {
      clashes,
      render: draw,
      send: (text, was, { isSettled, refused }) => {
        unsaved.delete(id);
        save(
          { ...change, value: text, was },
          {
            // Left alone while the box is still on the screen: somebody may be typing on.
            isRedrawn: () => isSettled || !box.isConnected,
            refused: (answer) => {
              const isClash = refused(answer);
              if (!isClash) unsaved.set(id, text);
              return isClash;
            },
            // On its own page the box says it.
            clash: () =>
              box.isConnected ? "" : "Somebody else wrote there too. Open it again to pick one.",
          },
        );
      },
    });
    const node = labelled("", field!);
    node.className = "f";
    node.replaceChildren(
      el("span", "", label),
      ...(hint ? [el("small", "dim small said", hint)] : []),
      field!,
    );
    return el("div", "", node, ...clash, ...(under ? [under] : []));
  }

  // ── Parts ─────────────────────────────────────────────────────────────────

  const section = (title: string, ...parts: Array<Node | string>) =>
    el("section", "", el("h2", "", title), ...parts);

  const line = (left: string, right = "") =>
    el("li", "", el("span", "", left), ...(right ? [el("span", "", right)] : []));

  function fold(
    id: string,
    title: string,
    count: string | number | undefined,
    lines: HTMLElement[],
  ) {
    const node = el(
      "details",
      "",
      el("summary", "", el("b", "", String(count ?? "")), title),
      el("ul", "", ...lines),
    );
    node.id = `fold-${id}`;
    return node;
  }

  /** One question: a table of picks, or what was written. */
  function answersTo(part: FeedbackPart): HTMLElement {
    if ("quotes" in part) {
      return section(
        part.title,
        ...part.quotes.map(({ text, by }) =>
          el("blockquote", "said", text, ...(by ? [el("small", "dim", by)] : [])),
        ),
      );
    }
    const { id, title, options, rows } = part;
    // A single list reads down the page; a scale with rows of its own reads across.
    if (rows.length === 1 && !rows[0]!.name) {
      const lines = options.map((option, at) => line(option, String(rows[0]!.counts[at])));
      return section(title, el("ul", "counts", ...lines));
    }
    const head = el("tr", "", el("td"), ...options.map((option) => el("th", "", option)));
    const table = el(
      "table",
      "",
      head,
      ...rows.map(({ name, counts }) =>
        el(
          "tr",
          "",
          el("th", "", name),
          ...counts.map((count) => el("td", count ? "" : "dim", String(count))),
        ),
      ),
    );
    table.id = `said-${id}`;
    return section(title, table);
  }

  function saidPage({ answered, parts, link }: GameFeedback, came: number): HTMLElement[] {
    return [
      el(
        "div",
        "",
        el("p", "", `${answered} of ${some(came, "player")} answered.`),
        el("p", "dim", "You see a name only where the player chose to give it."),
      ),
      ...parts.map(answersTo),
      ...(link
        ? [
            section(
              "Hear from more players",
              el(
                "p",
                "dim",
                "Everybody who came has a button for it in the game, from its last hour until two weeks after. Whoever has gone home can use this page:",
              ),
              el("p", "link", link),
            ),
          ]
        : []),
    ];
  }

  const people = (id: string, title: string, all: ReportPerson[], count: string | number) =>
    fold(
      id,
      title,
      count,
      all.map(({ name, character }) => line(name, character)),
    );
  const ownFold = ({ id, title, count, lines }: ReportFold) =>
    fold(
      id,
      title,
      count,
      lines.map(([text, right]) => line(text, right)),
    );

  function row(id: string, press: () => void, ...parts: Array<Node | string>): HTMLElement {
    const node = button("", press, "row");
    node.id = id;
    node.append(...parts);
    return node;
  }
  const arrow = () => {
    const node = el("span", "", "\u2192");
    node.setAttribute("aria-hidden", "true");
    return node;
  };

  // ── Pages ─────────────────────────────────────────────────────────────────

  function gamePicker({ games }: ReportScreen, report: GameReport): HTMLElement {
    const node = el("select");
    node.id = "which";
    node.setAttribute("aria-label", "Which game");
    node.append(...games.map(({ id, name }) => new Option(name, id)));
    node.value = report.id;
    node.dataset.was = report.id;
    node.addEventListener("change", () => {
      picked = node.value;
      // Kept from putting the old choice back when the answer is drawn.
      node.dataset.was = node.value;
      say("");
      void load();
    });
    const when = el("p", "dim small", `${dates(report)}${report.isOver ? "" : ", on now"}`);
    return el("div", "", node, when);
  }

  function reportPage(report: GameReport): HTMLElement[] {
    const { players, calls, npcs, modules, own } = report;
    const todo = [
      ...own.toDo.map(({ id, text, opens }) =>
        row(id, () => void (location.href = opens), el("span", "", text), arrow()),
      ),
      ...unwritten(report).map((module) =>
        row(
          `todo-${module.id}`,
          () => go(module.id),
          el(
            "span",
            "",
            `${module.name} has no write-up`,
            ...(module.runner ? [el("span", "small", `${module.runner} ran it`)] : []),
          ),
          arrow(),
        ),
      ),
    ];
    const number = (count: number, words: string) =>
      el("div", "", el("b", "", String(count)), words);
    const todoBox = el("section", "todo", el("h2", "", "Before you wrap up"), ...todo);

    const parts: HTMLElement[] = [
      gamePicker(screen!, report),
      ...(todo.length > 0 ? [todoBox] : []),
      el(
        "div",
        "nums",
        ...(players
          ? [number(players.came.length, players.came.length === 1 ? "player" : "players")]
          : []),
        number(modules.length, modules.length === 1 ? "module ran" : "modules ran"),
        ...own.numbers.map(({ count, words }) => number(count, words)),
      ),
    ];

    if (modules.length + report.cancelled.length > 0) {
      const state = (module: ReportModule) => {
        if (isWrittenUp(module)) return el("span", "ok small", "Written up");
        if (module.minutes === null) return el("span", "dim small", "On now");
        return el("span", "low small", "No write-up");
      };
      parts.push(
        section(
          "Modules",
          ...modules.map((module) =>
            row(
              `module-${module.id}`,
              () => go(module.id),
              el(
                "span",
                "",
                el("b", "", module.name),
                el("span", "small", whenOf(module)),
                el("span", "small", [module.runner, seatsOf(module)].filter(Boolean).join(", ")),
              ),
              state(module),
            ),
          ),
          ...report.cancelled.map((name) =>
            el(
              "div",
              "row",
              el("span", "", el("b", "", name)),
              el("span", "dim small", "Cancelled"),
            ),
          ),
        ),
      );
    }

    const folds: HTMLElement[] = [];
    if (players) {
      const { came, missed, idle } = players;
      folds.push(people("came", "Came", came, came.length));
      const missing = report.isOver ? "Signed up, never came" : "Signed up, not here yet";
      if (missed.length > 0) folds.push(people("missed", missing, missed, missed.length));
      if (idle.length > 0) {
        folds.push(people("idle", "Came, but no module or NPC", idle, idle.length));
      }
    } else folds.push(el("p", "dim", "Who came was not kept for this game."));
    folds.push(...own.players.map(ownFold));
    parts.push(section("Players", ...folds));

    if (report.feedback && players) {
      const { answered } = report.feedback;
      const overall = rowOf(report.feedback, "all", "all");
      parts.push(
        section(
          "What players said",
          row(
            "said",
            () => go(SAID),
            el(
              "span",
              "",
              `${answered} of ${players.came.length} answered`,
              ...(overall ? [el("span", "small", overall)] : []),
            ),
            arrow(),
          ),
        ),
      );
    }

    const rest: HTMLElement[] = [];
    rest.push(...own.rest.map(ownFold));
    if (npcs.length > 0) {
      rest.push(
        fold(
          "npcs",
          "Time played as NPCs",
          lasted(npcMinutes(report)),
          npcs.map(({ player, npc, minutes }) => line(`${player}, as ${npc}`, lasted(minutes))),
        ),
      );
    }
    if (calls.count > 0) {
      rest.push(
        fold("calls", "Calls for a Guide", calls.count, [
          ...(calls.usual === null
            ? []
            : [
                line("Usual wait", lasted(calls.usual)),
                line("Longest wait", lasted(calls.longest!)),
              ]),
          ...calls.by.map(([why, count]) => line(WHY[why], String(count))),
        ]),
      );
    }
    if (rest.length > 0) parts.push(section("Everything else", ...rest));

    parts.push(
      writeBox(
        "Notes for next time",
        { id: `notes-${report.id}`, value: report.notes },
        { game: report.id, field: "notes" },
      ),
    );
    return parts;
  }

  function modulePage(report: GameReport, module: ReportModule): HTMLElement[] {
    const { id, endings, ending, played } = module;
    const own = { game: report.id, module: id };
    const parts: HTMLElement[] = [
      el(
        "div",
        "dim",
        el("p", "", whenOf(module)),
        ...(module.runner ? [el("p", "", `${module.runner} ran it`)] : []),
      ),
    ];
    if (endings.length > 0) {
      const chips = endings.map((text, index) => {
        const isPicked = text === ending;
        const pick = () => {
          save(
            { ...own, field: "ending", value: isPicked ? "" : text, was: module.ending },
            {
              isRedrawn: () => true,
              clash: () => "Somebody else picked an ending meanwhile. This is theirs.",
            },
          );
          redraw(draw);
        };
        const chip = button(text, pick, "chip");
        chip.id = `ending-${index}`;
        chip.setAttribute("aria-pressed", String(isPicked));
        return chip;
      });
      const group = section("How it ended", el("div", "chips", ...chips));
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", "How it ended");
      parts.push(group);
    }
    parts.push(
      writeBox(
        "What happened",
        {
          id: `happened-${id}`,
          value: module.happened,
          hint: module.ask,
          under: el("p", "dim small", "For staff. Players never see this."),
        },
        { ...own, field: "happened" },
      ),
    );
    const liked = rowOf(report.feedback, "modules", id);
    if (liked) parts.push(section("Players said it was", el("p", "", liked)));
    if (module.town) parts.push(section("What the town heard", el("p", "", module.town)));
    const folds = [
      ...(played?.length
        ? [
            people(
              "played",
              "Played",
              played,
              `${played.length}${module.seats ? ` of ${module.seats}` : ""}`,
            ),
          ]
        : []),
      ...(report.own.modules[id] ?? []).map(ownFold),
    ];
    if (folds.length > 0) parts.push(el("section", "", ...folds));
    return parts;
  }

  function draw(): void {
    const report = screen?.report;
    if (!report) {
      showScreenMessage([
        "No game to report on yet",
        "The report fills in by itself once a game has begun.",
      ]);
      return;
    }
    const module = report.modules.find(({ id }) => id === open);
    const said = open === SAID && report.players ? report.feedback : null;
    if (!module && !said) open = null;
    const main = byId("report");
    const at = main.scrollTop;
    byId("title").textContent = said ? "What players said" : (module?.name ?? "Game report");
    byId("back").setAttribute("aria-label", open ? "Back" : "Back to Run the game");
    byId("tools").replaceChildren(...(open ? [] : [iconButton("copy", "Copy as text", copy)]));
    document.body.dataset.state = "ok";
    main.replaceChildren(
      ...(said
        ? saidPage(said, report.players!.came.length)
        : module
          ? modulePage(report, module)
          : reportPage(report)),
    );
    main.scrollTop = at;
  }

  /** Open a page of its own, or go back to the report. */
  function go(module: string | null): void {
    const main = byId("report");
    if (open === null) top = main.scrollTop;
    // Drawn anew, so a box that was left here has saved first.
    (document.activeElement as HTMLElement | null)?.blur();
    open = module;
    say("");
    draw();
    main.scrollTop = module === null ? top : 0;
    byId("title").focus({ preventScroll: true });
  }

  /** The async clipboard needs a permission this frame lacks; a selection does not. */
  function copy(): void {
    const report = screen?.report;
    if (!report) return;
    const notes = document.getElementById(`notes-${report.id}`) as HTMLTextAreaElement | null;
    const clip = el(
      "pre",
      "",
      reportText({ ...report, notes: notes?.value.trim() ?? report.notes }),
    );
    clip.id = "clip";
    document.body.append(clip);
    getSelection()?.selectAllChildren(clip);
    const isCopied = document.execCommand("copy");
    clip.remove();
    if (isCopied) {
      say("Copied, with what staff wrote. Read it over before it goes to anybody else.");
    } else say("Your browser did not allow copying.", true);
  }

  async function load(): Promise<void> {
    await queue;
    const asked = picked;
    const read = await fetchScreen<ReportScreen>(
      `${PATH}.json${asked ? `?game=${encodeURIComponent(asked)}` : ""}`,
    );
    if (asked !== picked) return;
    // Something was saved meanwhile, which this answer may not have.
    if (waiting > 0) return load();
    if (read.state === "ok") {
      if (screen && JSON.stringify(read.body) === JSON.stringify(screen)) return;
      screen = read.body;
      redraw(draw);
    } else if (!screen) {
      if (read.state === "signed_out") {
        showScreenMessage([
          "This is for staff",
          "Reload the game if you should be signed in as staff.",
        ]);
      } else {
        showScreenMessage(
          ["We couldn't read the report", "Try again in a minute."],
          () => void load(),
        );
      }
    } else if (asked && screen.report?.id !== asked) {
      picked = screen.report?.id ?? null;
      redraw(draw);
      say("We couldn't read that game. Try again in a minute.", true);
    }
  }

  byId("back").addEventListener("click", () => {
    if (open === null) location.href = "/chat/game/run";
    else go(null);
  });
  closeOnEscape();
  showScreenMessage(["Adding up the game...", "One moment."]);
  void load();
  setInterval(() => {
    // Not under somebody who is writing.
    if (document.activeElement instanceof HTMLTextAreaElement) return;
    if (screen?.report?.isOver) return;
    void load();
  }, POLL_MS);
}

if (typeof document !== "undefined" && document.getElementById("report")) start();
