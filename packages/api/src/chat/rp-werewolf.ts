/**
 * In-game table browser module: werewolf, drawn at the game table (rp-game-table.ts). The server
 * only sends what the reader may know.
 */
import type { SecretTalk, TableButton, TableLine, TableMode } from "./rp-game-table.ts";
import { el } from "./rp-screen.ts";
import { ruleOf, type Rules } from "./rp-table-games.ts";
import { drawPicture, drawSvg } from "./rp-table-look.ts";
import {
  aRole,
  capital,
  MIN_PLAYERS,
  roleName,
  werewolfLine,
  type Role,
  type Side,
} from "./rp-werewolf-words.ts";

export interface WerewolfPlayerView {
  id: string;
  name: string;
  face: string | null;
  /** Null when the reader may not know. */
  role: Role | null;
  /** How they went out, or null while they are in. */
  out: "night" | "vote" | "left" | "missing" | null;
  /** Who they picked, null for nobody. Missing when nothing is picked, or it isn't the reader's to see. */
  pick?: string | null;
  left: boolean;
  computer: boolean;
}

/** What can be said to the computer players about somebody. */
export type WerewolfSaying = "suspect" | "trust" | "ask" | "wolf" | "clear";

export interface WerewolfView {
  kind: "werewolf";
  phase: "between" | "night" | "day" | "vote";
  games: number;
  step: number;
  /** Which night and day it is, from 1. */
  day: number;
  players: WerewolfPlayerView[];
  /** At the table without being in this game. */
  waiting: Array<{
    id: string;
    name: string;
    face: string | null;
    in: boolean;
    computer: boolean;
  }>;
  me: {
    id: string;
    in: boolean;
    role: Role | null;
    /** In the game, and not out. */
    isPlaying: boolean;
    /** What the seer has learned, and in which night. */
    seen: Array<{ id: string; isWolf: boolean; day: number }>;
    /** Who the healer can't keep safe tonight. */
    kept: string | null;
  } | null;
  /** Who wants to vote now. */
  ready: string[];
  /** Who wants to stop the game. */
  stops: string[];
  canStop: boolean;
  /** What happened last, for everybody. */
  news: string[];
  winner: Side | null;
  /** The reader played in the last game and won it. */
  hasWon: boolean;
  canStart: boolean;
  hasFreeSeat: boolean;
  /** What was said today to and by the computer players. */
  said: Array<{ by: string; text: string }>;
  /** How much of this day or vote is left once the turn that is on now is over. */
  laterMs: number;
  log: TableLine[];
}

export interface WerewolfReader {
  /** The place in `players` of whoever the reader chose, to vote for or to say something about. */
  picked: readonly number[];
  mode: TableMode;
  rules: Rules;
  /** What the two wolves write to each other tonight. */
  secret: SecretTalk | null;
}

export interface WerewolfPage {
  press(button: TableButton): void;
  pick(places: number[]): void;
  mode(mode: TableMode): void;
  /** Whether it was sent. */
  whisper(line: string): Promise<boolean>;
}

/** The engine's own pictures of the roles, each the inside of a 32 by 32 one. */
const ROLES: Record<Role, string> = {
  wolf: '<path d="M4 3l7 6h10l7-6 1 14-7 5-6 8-6-8-7-5z"/><path class="cut" d="M8 14l5 2.500-4 1zM24 14l-5 2.500 4 1zM13 23h6l-3 3z"/>',
  seer: '<path d="M2 16c7-12 21-12 28 0-7 12-21 12-28 0z"/><circle class="cut" cx="16" cy="16" r="6"/><circle cx="16" cy="16" r="2.800"/>',
  healer: '<path d="M12 3h8v9h9v8h-9v9h-8v-9H3v-8h9z"/>',
  villager: '<circle cx="16" cy="10" r="6.500"/><path d="M3 30c0-17 26-17 26 0z"/>',
};

const nameOf = ({ players }: WerewolfView, id: string | null | undefined): string =>
  players.find((one) => one.id === id)?.name ?? "";
const mine = ({ players, me }: WerewolfView): WerewolfPlayerView | undefined =>
  players.find(({ id }) => id === me?.id);

const hasComputers = ({ players }: WerewolfView): boolean =>
  players.some(({ computer, out }) => computer && !out);
/** Whoever the reader chose, as long as they can be chosen. */
function chosenIn(view: WerewolfView, [place = -1]: readonly number[]): WerewolfPlayerView | null {
  const one = view.players[place];
  return one && view.phase !== "night" && canPick(view, one) ? one : null;
}

/** Whether the reader can pick this one now. */
export function canPick(view: WerewolfView, { id, out, role }: WerewolfPlayerView): boolean {
  const { me, phase } = view;
  if (!me?.isPlaying || out) return false;
  if (phase === "day") return id !== me.id && hasComputers(view);
  if (phase === "vote") return id !== me.id;
  if (phase !== "night") return false;
  if (me.role === "healer") return id !== me.kept;
  if (me.role === "seer") return id !== me.id && !me.seen.some((one) => one.id === id);
  return id !== me.id && !(me.role === "wolf" && role === "wolf");
}

const isOrNot = ({ isWolf }: { isWolf: boolean }): string =>
  `${isWolf ? "" : "not "}${aRole(roleName("wolf"))}`;

/** What the reader is asked to do at night. */
function nightLine(view: WerewolfView): string {
  const { me, day } = view;
  const { pick } = mine(view)!;
  const who = pick ? (pick === me!.id ? "yourself" : nameOf(view, pick)) : "";
  if (me!.role === "wolf") {
    if (day === 1) return "Nobody goes the first night. Tap somebody to seem busy.";
    return who ? `You're after ${who}.` : "Pick who won't see the morning.";
  }
  if (me!.role === "seer") {
    return who ? `In the morning you'll know about ${who}.` : "Pick somebody to look at.";
  }
  if (me!.role === "healer") {
    return who ? `You keep ${who} safe.` : "Pick somebody to keep safe.";
  }
  return who ? `You suspect ${who}. Only you see this.` : "Pick who you suspect. Only you see it.";
}

/** What the reader can do now, and the line above the buttons. */
export function werewolfChoices(
  view: WerewolfView,
  { picked, mode }: Pick<WerewolfReader, "picked" | "mode">,
): { say: string; buttons: TableButton[] } {
  const { me, phase, step, games: game } = view;
  if (!me) {
    if (!view.hasFreeSeat) return { say: "You're watching. Every seat is taken.", buttons: [] };
    const label = phase === "between" ? "Sit down and play" : "Sit down for the next game";
    return {
      say: "You're watching.",
      buttons: [{ id: "sit", label, main: true, move: { do: "sit" } }],
    };
  }
  if (mode === "leave") {
    return {
      say: "Leave this game? You're out for good, and the others play on.",
      buttons: [
        { id: "stay", label: "Stay", main: true },
        { id: "go", label: "Leave", move: { do: "leave" } },
      ],
    };
  }
  if (phase === "between") {
    const coming = view.waiting.filter((one) => one.in);
    const [ready, computers] = [coming.length, coming.filter(({ computer }) => computer).length];
    const missing = MIN_PLAYERS - ready;
    const them = computers ? `, ${computers} of them computer players` : "";
    const start = { id: "start", label: "Start the game", move: { do: "start", game } };
    if (!me.in) {
      return {
        say: !me.role || !view.winner ? "" : view.hasWon ? "You won." : "You lost.",
        buttons: [{ id: "again", label: "Play again", main: true, move: { do: "again", game } }],
      };
    }
    if (missing > 0) {
      return { say: `Waiting for ${missing} more. ${ready} are ready.`, buttons: [] };
    }
    return { say: `${ready} are ready${them}.`, buttons: [{ ...start, main: true }] };
  }
  if (!me.role) return { say: "You play in the next game.", buttons: [] };
  if (!me.isPlaying) {
    return {
      say: "You're out, so you see who everybody is. Please keep it to yourself.",
      buttons: [],
    };
  }
  const stop: TableButton[] =
    view.canStop && !view.stops.includes(me.id)
      ? [{ id: "stop", label: "Stop, we're too few", move: { do: "stop", step } }]
      : [];
  const { pick } = mine(view)!;
  if (phase === "day") {
    const isReady = view.ready.includes(me.id);
    const still = view.players.filter(({ out, computer }) => !out && !computer);
    const news = me.seen.find((one) => one.day === view.day);
    const needed = Math.floor(still.length / 2) + 1 - view.ready.length;
    const whom = chosenIn(view, picked);
    return {
      say: whom
        ? `About ${whom.name}:`
        : isReady
          ? `The vote starts when ${needed} more want to.`
          : news
            ? `You looked at ${nameOf(view, news.id)}: ${isOrNot(news)}.`
            : hasComputers(view)
              ? "Tap somebody to say something about them."
              : "Talk it over.",
      buttons: isReady
        ? stop
        : [{ id: "vote-now", label: "I'm ready to vote", move: { do: "vote-now", step } }, ...stop],
    };
  }
  const nobody: TableButton = {
    id: "nobody",
    label: phase === "vote" ? "Vote for nobody" : "Nobody tonight",
    off: pick === null,
    move: { do: "pick", step, who: null },
  };
  if (phase === "vote") {
    // Tapping somebody only chooses them, so that nobody votes by accident.
    const whom = chosenIn(view, picked);
    const isNew = whom !== null && whom.id !== pick;
    const voted = pick === null ? "nobody" : nameOf(view, pick);
    const say = isNew
      ? `You chose ${whom.name}. It counts once you press the button.`
      : pick === undefined
        ? "Tap who has to go, then press the button."
        : `You voted for ${voted}. You can still change it.`;
    const vote: TableButton = {
      id: "vote",
      label: isNew ? `Vote for ${whom.name}` : pick ? `You voted for ${voted}` : "Vote",
      main: true,
      off: !isNew,
      move: { do: "pick", step, who: whom?.id },
    };
    return { say, buttons: [vote, nobody, ...stop] };
  }
  return { say: nightLine(view), buttons: [nobody, ...stop] };
}

/** The headline in the middle of the table. */
export function werewolfHeadline(view: WerewolfView): string {
  if (view.phase === "between") {
    if (!view.games) return "";
    if (!view.winner) return "That game stopped";
    return werewolfLine(view.winner === "village" ? "village-wins" : "wolves-win");
  }
  if (view.phase === "night") return `Night ${view.day}`;
  return view.phase === "day" ? `Day ${view.day}` : `Vote ${view.day}`;
}

/** The line under somebody's name. */
export function standingOf(view: WerewolfView, one: WerewolfPlayerView): string {
  const { phase, players, me } = view;
  if (phase === "vote" && !one.out) {
    const votes = players.filter(({ pick }) => pick === one.id).length;
    if (votes) return `${votes} ${votes === 1 ? "vote" : "votes"}`;
  }
  const seen = me?.seen.find(({ id }) => id === one.id);
  if (one.role) return capital(roleName(one.role));
  if (seen) return capital(isOrNot(seen));
  if (one.out) return "Out";
  return phase === "day" && view.ready.includes(one.id) ? "Ready to vote" : "";
}

const computerTag = (computer: boolean): HTMLElement[] =>
  computer ? [el("i", "", "Computer")] : [];

function drawPerson(
  view: WerewolfView,
  one: WerewolfPlayerView,
  picked: readonly number[],
  page: WerewolfPage,
): HTMLElement {
  const { me, phase, step } = view;
  const isMe = one.id === me?.id;
  const isAtNight = phase === "night";
  const chosen = chosenIn(view, picked)?.id;
  const isPicked = one.id === (isAtNight ? mine(view)?.pick : chosen);
  const face = el("span", "face");
  if (one.face) face.style.backgroundImage = `url("${encodeURI(one.face)}")`;
  const name = el("b", "", isMe ? `${one.name} (you)` : one.name);
  const who = [face, name, ...computerTag(one.computer)];
  const partner =
    isAtNight && me?.role === "wolf"
      ? view.players.find(({ id, pick }) => id !== me.id && pick === one.id)
      : undefined;
  const doing = partner ? `${partner.name}'s pick` : standingOf(view, one);
  const isSpeaking = phase === "day" && view.said.at(-1)?.by === one.id;
  const cls = `seat${one.out ? " out" : ""}${partner ? " partner" : ""}${isSpeaking ? " speaks" : ""}`;
  if (!canPick(view, one)) return el("div", cls, ...who, el("small", "", doing));
  const node = el("button", cls, ...who, el("small", "", doing));
  node.type = "button";
  node.id = `pick-${one.id}`;
  node.setAttribute("aria-pressed", String(isPicked));
  node.addEventListener("click", () => {
    if (!isAtNight) return page.pick(isPicked ? [] : [view.players.indexOf(one)]);
    page.press({ id: node.id, label: one.name, move: { do: "pick", step, who: one.id } });
  });
  return node;
}

/** The news of the day, and what was said to and by the computer players. */
function drawTalk({ phase, news, said, players }: WerewolfView): HTMLElement {
  const talk = el(
    "div",
    "",
    ...(phase === "day" ? news.map((text) => el("p", "", el("em", "", text))) : []),
    ...said.map(({ by, text }) => {
      const name = players.find(({ id }) => id === by)?.name ?? "";
      return el("p", "", el("b", "", `${name}:`), ` ${text}`);
    }),
  );
  talk.id = "talk";
  talk.tabIndex = 0;
  talk.setAttribute("role", "log");
  talk.setAttribute("aria-label", "What is said to and by the computer players");
  return talk;
}

/** What the reader can say about whoever they chose. */
function drawSayings(
  { step }: WerewolfView,
  { id: who, computer }: WerewolfPlayerView,
  acts: readonly HTMLElement[],
  page: WerewolfPage,
): HTMLElement {
  const [seer, wolf] = [roleName("seer"), aRole(roleName("wolf"))];
  const sayings: Array<readonly [WerewolfSaying, string]> = [
    ["suspect", "I suspect them"],
    ["trust", "I trust them"],
    ...(computer ? [["ask", "Who do you suspect?"] as const] : []),
    ["wolf", `I'm the ${seer}: ${wolf}`],
    ["clear", `I'm the ${seer}: not ${wolf}`],
  ];
  const all = el(
    "div",
    "",
    ...sayings.map(([line, label]) => {
      const node = el("button", "", label);
      node.type = "button";
      node.id = `say-${line}`;
      node.addEventListener("click", () =>
        page.press({ id: node.id, label, move: { do: "say", step, line, who } }),
      );
      return node;
    }),
    ...acts,
  );
  all.id = "sayings";
  return all;
}

function drawRole(role: Role): HTMLElement {
  const picture =
    drawPicture("role", `role-${role}`) ?? el("span", "role plain", drawSvg(32, ROLES[role]));
  picture.setAttribute("aria-hidden", "true");
  return el(
    "div",
    "card-of-mine",
    picture,
    el(
      "p",
      "",
      el("b", "", `You are ${aRole(roleName(role))}`),
      el("span", "", werewolfLine(`about-${role}`)),
    ),
  );
}

function drawSecret({ with: other, lines }: SecretTalk, page: WerewolfPage): HTMLElement {
  const box = el("input");
  box.type = "text";
  box.id = "whisper";
  box.maxLength = 400;
  box.autocomplete = "off";
  box.placeholder = `Write to ${other}`;
  box.setAttribute("aria-label", `Write to ${other}, only the two of you see it`);
  const send = el("button", "", "Send");
  send.id = "whisper-send";
  const form = el("form", "", box, send);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const line = box.value.trim();
    if (!line) return;
    box.value = "";
    void page.whisper(line).then((isSent) => {
      const now = document.getElementById("whisper") as HTMLInputElement | null;
      if (!isSent && now && !now.value) now.value = line;
    });
  });
  const said = lines
    .slice(-4)
    .map(({ isMine, body }) => el("p", "", el("b", "", isMine ? "You:" : `${other}:`), ` ${body}`));
  const talk = el("div", "", ...said);
  talk.setAttribute("aria-live", "polite");
  const all = el(
    "div",
    "",
    talk,
    form,
    el(
      "small",
      "",
      "Kept locked like a whisper. Staff can open it only if one of you reports it, or in a logged emergency.",
    ),
  );
  all.id = "secret";
  return all;
}

export function drawWerewolf(
  view: WerewolfView,
  { picked, mode, secret }: WerewolfReader,
  note: string,
  page: WerewolfPage,
): HTMLElement {
  const isOn = view.phase !== "between";
  const isTalking = (view.phase === "day" || view.phase === "vote") && hasComputers(view);
  const people = view.players.map((one) => drawPerson(view, one, picked, page));
  const inGame = new Set(view.players.map(({ id }) => id));
  const waiting = view.waiting
    .filter(({ id }) => isOn || !inGame.has(id))
    .map(({ name, face: url, in: isIn, id, computer }) => {
      const face = el("span", "face");
      if (url) face.style.backgroundImage = `url("${encodeURI(url)}")`;
      const state = isOn ? "Next game" : isIn ? "Ready" : "";
      return el(
        "div",
        "seat",
        face,
        el("b", "", id === view.me?.id ? `${name} (you)` : name),
        ...computerTag(computer),
        el("small", "", state),
      );
    });
  const others = el("div", "", ...people, ...waiting);
  others.id = "others";
  const clock = el("span");
  clock.id = "clock";
  const pot = el("div", "", el("strong", "", werewolfHeadline(view)), ...(isOn ? [clock] : []));
  pot.id = "pot";
  const news = el("div", "", ...view.news.map((text) => el("p", "", text)));
  news.id = "news";
  news.setAttribute("aria-live", "polite");
  // The vote needs the room, and everybody has read it by then.
  if (view.phase !== "vote" && !isTalking && view.news.length > 0) pot.append(news);
  const { say, buttons } = werewolfChoices(view, { picked, mode });
  const about = view.phase === "day" && !mode ? chosenIn(view, picked) : null;
  const line = el("p", note ? "note" : "", note || say);
  line.setAttribute("aria-live", "polite");
  const acts = buttons.map((one) => {
    const node = el("button", one.main ? "main" : "", one.label);
    node.type = "button";
    node.id = one.id;
    node.disabled = one.off === true;
    node.addEventListener("click", () => (one.move ? page.press(one) : page.mode(null)));
    return node;
  });
  const foot = el(
    "div",
    "",
    ...(isOn && view.me?.role ? [drawRole(view.me.role)] : []),
    line,
    about ? drawSayings(view, about, acts, page) : el("div", "acts", ...acts),
    ...(secret ? [drawSecret(secret, page)] : []),
  );
  foot.id = "me";
  const talk = isTalking ? [drawTalk(view)] : [];
  const felt = el("div", `werewolf ${view.phase}`, pot, ...talk, others, foot);
  felt.id = "felt";
  return felt;
}

export function werewolfClock(left: number): void {
  const seconds = Math.round(left);
  const clock = document.getElementById("clock");
  if (!clock) return;
  const rest = String(seconds % 60).padStart(2, "0");
  clock.textContent = `${Math.floor(seconds / 60)}:${rest} left`;
}

/** The rules in short, with the house rules of this table. */
export function werewolfHow(rules: Rules): string[] {
  const minutes = ruleOf("werewolf", { rules }, "minutes");
  const [wolf, wolves, village] = [roleName("wolf"), roleName("wolves"), roleName("village")];
  return [
    `Everybody gets a secret role. With 5 or 6 people there is one ${wolf}, with more there are two, and they know each other.`,
    `Every night lasts 45 seconds. The ${wolves} pick who goes out, though nobody goes the first night. Everybody else has somebody to pick too, so it doesn't show who does what.`,
    ...(["seer", "healer"] as const).map((role) => {
      const name = roleName(role);
      const from = role === "healer" ? " Only with 7 people or more." : "";
      return `${capital(name)}: ${werewolfLine(`about-${role}`)}${from}`;
    }),
    `By day you have ${String(minutes)} minutes to talk, out loud or in chat. The vote starts sooner when more than half are ready.`,
    "In a vote, tap somebody and then press the button. Whoever gets the most votes is out. If it's a tie, or most want nobody, nobody is.",
    `The ${village} wins when no ${wolf} is left. The ${wolves} win when they are half of those left.`,
    "If the table is filled up with computer players, they are marked as such. They know only what a person in their seat would. They hear only the lines you press at the table, not your voice or the chat.",
    "Your voice stays on at night, and everybody near hears it.",
    "Miss a night and a vote in a row and you're out. If you leave, you're out too.",
    "Dmitry Davidoff made up the first game like this, and Andrew Plotkin brought in the wolves.",
  ];
}
