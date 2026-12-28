/**
 * The form after a game (browser). It opens over the game, and as a page of its own on the site;
 * what somebody has written is kept until it is sent, because either is easily closed.
 */
import type { Question } from "../survey.ts";
import { button } from "./rp-form.ts";
import type { FeedbackView } from "./rp-game-feedback-view.ts";
import {
  byId,
  closeOnEscape,
  el,
  fetchScreen,
  postScreen,
  showScreenMessage,
} from "./rp-screen.ts";

const DRAFT = "manytowns-game-feedback";
const TEXT_MAX = 1500;

/** Storage can be refused in a frame; then nothing is kept. */
function draft(game: string, text?: string): string {
  try {
    if (text !== undefined) sessionStorage.setItem(DRAFT, JSON.stringify([game, text]));
    const [of, kept] = JSON.parse(sessionStorage.getItem(DRAFT) ?? "[]") as string[];
    return of === game ? (kept ?? "") : "";
  } catch {
    return "";
  }
}

function pick(type: "radio" | "checkbox", name: string, text: string, at: number): HTMLElement {
  const input = el("input");
  Object.assign(input, { type, name, value: String(at) });
  return el("label", "pick", input, text);
}

function ask(question: Question): HTMLElement {
  const { id, text, hint, kind } = question;
  const node = el("fieldset", "", el("legend", "", text));
  if (hint) node.append(el("p", "dim", hint));
  if (kind === "text") {
    const box = el("textarea");
    Object.assign(box, { name: id, maxLength: TEXT_MAX, ariaLabel: text });
    node.append(box);
  } else if (kind === "rows") {
    for (const [row, about] of Object.entries(question.rows)) {
      const scale = el(
        "div",
        "scale",
        el("p", "", about),
        ...question.options.map((option, at) => pick("radio", `${id}.${row}`, option, at)),
      );
      scale.role = "group";
      scale.ariaLabel = about;
      node.append(scale);
    }
  } else {
    const type = kind === "two" ? "checkbox" : "radio";
    const picks = question.options.map((option, at) => pick(type, id, option, at));
    const group = el("div", kind === "two" ? "chips" : "scale", ...picks);
    if (kind === "two") group.dataset.two = "";
    node.append(group);
  }
  return node;
}

function start(): void {
  const form = byId<HTMLFormElement>("feedback");
  const wrong = el("p", "");
  wrong.id = "wrong";
  wrong.role = "alert";
  let isBusy = false;

  const said = () => new URLSearchParams(new FormData(form) as unknown as string[][]).toString();
  function settle(): void {
    for (const group of form.querySelectorAll("[data-two]")) {
      const all = [...group.querySelectorAll("input")];
      const isFull = all.filter(({ checked }) => checked).length > 1;
      for (const one of all) one.disabled = isFull && !one.checked;
    }
  }

  function show({ game, questions }: Extract<FeedbackView, { state: "ask" }>): void {
    byId("title").textContent = `How was ${game}?`;
    const name = el("input");
    Object.assign(name, { type: "checkbox", name: "name", value: "1" });
    const send = button("Send", () => void answer(false), "go");
    const skip = button("I'd rather not", () => void answer(true));
    form.replaceChildren(
      el("p", "", "Two minutes, for the people who ran it. Skip anything you like."),
      ...questions.map(ask),
      el(
        "div",
        "",
        el("label", "tick", name, "Tell staff who wrote this"),
        el(
          "p",
          "dim",
          "Without the tick they see your answers, but not your name. In a small group they may still guess.",
        ),
        el(
          "p",
          "dim",
          "If somebody made you feel unsafe, don't leave it here. Use Report in the game's chat.",
        ),
      ),
      wrong,
      el("div", "acts", send, skip),
    );
    const kept = new URLSearchParams(draft(game));
    /** The choice picked in each question, so that a second press lets go of it. */
    const picked = new Map<string, HTMLInputElement>();
    for (const field of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "input,textarea",
    )) {
      if (field instanceof HTMLTextAreaElement) field.value = kept.get(field.name) ?? "";
      else if (kept.getAll(field.name).includes(field.value)) {
        field.checked = true;
        if (field.type === "radio") picked.set(field.name, field);
      }
    }
    settle();
    const keep = () => {
      settle();
      wrong.textContent = "";
      draft(game, said());
    };
    form.oninput = keep;
    form.onclick = ({ target }) => {
      if (!(target instanceof HTMLInputElement) || target.type !== "radio") return;
      if (picked.get(target.name) === target) {
        target.checked = false;
        picked.delete(target.name);
      } else picked.set(target.name, target);
      keep();
    };
    document.body.dataset.state = "ok";
  }

  async function answer(skip: boolean): Promise<void> {
    if (isBusy) return;
    isBusy = true;
    const sent = await postScreen(location.pathname, skip ? { skip } : { form: said() });
    isBusy = false;
    if (!sent.ok) {
      wrong.textContent = sent.message;
      return;
    }
    // Somebody who pressed the wrong button still has what they wrote.
    if (!skip) draft("", "");
    // The room's script looks again, and takes its button away.
    void window.WA?.event?.broadcast?.("manytowns-game", null);
    if (skip) {
      showScreenMessage(["All right", "We won't ask about this game again. You can close this."]);
    } else thank();
  }

  const thank = () =>
    showScreenMessage([
      "Thank you",
      "The people who ran the game will read it. You can close this.",
    ]);

  async function load(): Promise<void> {
    showScreenMessage(["One moment...", "Looking up your last game."]);
    const read = await fetchScreen<FeedbackView>(`${location.pathname}.json`);
    if (read.state === "signed_out") {
      showScreenMessage(["You're signed out", "Sign in again, then open this once more."]);
    } else if (read.state !== "ok") {
      showScreenMessage(["We couldn't open the form", "Try again in a minute."], () => void load());
    } else if (read.body.state === "ask") show(read.body);
    else if (read.body.state === "done") thank();
    else if (read.body.state === "staff") {
      showScreenMessage([
        "This is for players",
        "What they say is on the game report, under Run the game.",
      ]);
    } else {
      showScreenMessage([
        "Nothing to fill in",
        "This opens in the last hour of an online game you played in, and stays open for two weeks.",
      ]);
    }
  }

  closeOnEscape();
  form.addEventListener("submit", (event) => event.preventDefault());
  void load();
}

if (typeof document !== "undefined" && document.getElementById("feedback")) start();
