/** Staff's "Message players" (browser): one line to many inboxes, and who has seen it. */
import {
  byId,
  closeOnEscape,
  el,
  fetchScreen,
  postScreen,
  redraw,
  showScreenMessage,
} from "./rp-screen.ts";
import { sentAt } from "./rp-ooc.ts";

export const MESSAGE_MAX = 500;

export interface SentMessage {
  id: string;
  body: string;
  to: string;
  from: string;
  at: string;
  count: number;
  seen: number;
}
export interface StaffMessagesView {
  signedUp: number;
  here: number;
  people: { id: string; name: string }[];
  sent: SentMessage[];
}

type To = "signedUp" | "here" | "one";

const players = (count: number) => `${count} ${count === 1 ? "player" : "players"}`;

/** What the button says, so nobody writes to more people than they meant. */
export const sendLabel = (
  to: string,
  view: Pick<StaffMessagesView, "signedUp" | "here">,
): string =>
  to === "one"
    ? "Send to this player"
    : `Send to ${players(to === "here" ? view.here : view.signedUp)}`;

export const seenLabel = ({ count, seen }: Pick<SentMessage, "count" | "seen">): string =>
  count === 1
    ? seen > 0
      ? "They have seen it"
      : "Not seen yet"
    : `${seen} of ${count} have seen it`;

const POLL_MS = 30_000;
let view: StaffMessagesView | undefined;
let to: To = "signedUp";
let isPicked = false;
let isSending = false;
/** The one whose "Take it back" was pressed once. */
let sure = "";
let note: { text: string; isBad: boolean } | undefined;

async function change(body: Record<string, unknown>): Promise<boolean> {
  isSending = true;
  redraw(render);
  const answer = await postScreen<{ message: string; view: StaffMessagesView }>(
    "/chat/game/messages",
    body,
  );
  isSending = false;
  if (answer.ok) view = answer.body.view;
  note = answer.ok
    ? { text: answer.body.message, isBad: false }
    : { text: answer.message, isBad: true };
  sure = "";
  return answer.ok;
}

async function send(): Promise<void> {
  const text = byId<HTMLTextAreaElement>("text");
  const name = byId<HTMLInputElement>("player").value.trim().toLowerCase();
  const player = view!.people.filter((one) => one.name.toLowerCase() === name);
  if (to === "one" && player.length !== 1) {
    note = { text: "Pick who gets it from the list.", isBad: true };
    redraw(render);
    return byId("player").focus();
  }
  const isSent = await change({ do: "send", to, text: text.value, player: player[0]?.id });
  if (isSent) for (const id of ["text", "player"]) byId(id).removeAttribute("id");
  redraw(render);
}

function button(label: string, id: string, press: () => void, cls = ""): HTMLButtonElement {
  const node = el("button", cls, label);
  node.type = "button";
  node.id = id;
  node.disabled = isSending;
  node.addEventListener("click", press);
  return node;
}

function form(now: StaffMessagesView): HTMLElement {
  const who = el("select");
  who.id = "to";
  for (const [value, label, count] of [
    ["signedUp", `Everybody signed up for this game (${now.signedUp})`, now.signedUp],
    ["here", `Everybody in the game right now (${now.here})`, now.here],
    ["one", "One player", 1],
  ] as const) {
    const option = new Option(label, value);
    option.disabled = count === 0;
    who.append(option);
  }
  who.value = to;
  who.dataset.was = to;
  who.addEventListener("change", () => {
    to = who.value as To;
    isPicked = true;
    who.dataset.was = to;
    redraw(render);
  });
  const player = el("input");
  player.id = "player";
  player.setAttribute("list", "people");
  player.autocomplete = "off";
  player.placeholder = "Type part of a name";
  const people = el("datalist", "", ...now.people.map(({ name }) => new Option(name, name)));
  people.id = "people";
  const one = el("label", "", "Character or player", player, people);
  one.hidden = to !== "one";
  const text = el("textarea");
  text.id = "text";
  text.rows = 4;
  text.maxLength = MESSAGE_MAX;
  return el(
    "section",
    "",
    el("label", "", "Who gets it", who),
    one,
    el("label", "", "What it says", text),
    ...(note ? [el("p", note.isBad ? "note bad" : "note", note.text)] : []),
    el(
      "div",
      "acts",
      button(isSending ? "Sending..." : sendLabel(to, now), "send", () => void send(), "go"),
    ),
  );
}

function sentRow(one: SentMessage): HTMLElement {
  const isAsked = sure === one.id;
  return el(
    "li",
    "",
    el("p", "said", one.body),
    el("p", "dim", `To ${one.to.replace(/^Everybody/u, "everybody")}`),
    el("p", "dim", `${one.from}, ${sentAt(one.at)}. ${seenLabel(one)}.`),
    el(
      "div",
      "acts",
      button(
        isAsked ? "Yes, take it out of every inbox" : "Take it back",
        `back-${one.id}`,
        () => {
          if (isAsked)
            return void change({ do: "takeBack", id: one.id }).then(() => redraw(render));
          sure = one.id;
          redraw(render);
        },
        isAsked ? "sure" : "",
      ),
    ),
  );
}

function render(): void {
  if (!view) return;
  if (!isPicked) to = view.signedUp > 0 ? "signedUp" : view.here > 0 ? "here" : "one";
  byId("messages").replaceChildren(
    el(
      "p",
      "dim",
      "Out of character. It waits in their inbox, and pops up for whoever is in the game.",
    ),
    form(view),
    el("h2", "", "Sent"),
    view.sent.length > 0
      ? el("ul", "", ...view.sent.map(sentRow))
      : el("p", "dim", "Nothing in the last 30 days."),
  );
  document.body.dataset.state = "ok";
}

async function load(): Promise<void> {
  const read = await fetchScreen<StaffMessagesView>("/chat/game/messages.json");
  if (read.state === "ok") {
    const isNews = JSON.stringify(view) !== JSON.stringify(read.body);
    view = read.body;
    if (isNews && !isSending) redraw(render);
  } else if (!view) {
    showScreenMessage(
      read.state === "signed_out"
        ? ["This is for staff", "Reload the game if you should be signed in as staff or a GM."]
        : ["This isn't loading", "Try again in a minute."],
      read.state === "signed_out" ? undefined : () => void load(),
    );
  }
}

if (typeof document !== "undefined" && document.getElementById("messages")) {
  closeOnEscape();
  showScreenMessage(["One moment...", ""]);
  void load();
  setInterval(() => void load(), POLL_MS);
}
