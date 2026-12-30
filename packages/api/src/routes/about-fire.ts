/**
 * The fire at the end of /about, where a visitor can type what they'd say. Somebody at the fire answers
 * with one of the lines below, picked by the words that were typed. Nobody reads it and nothing is sent:
 * the page's content-security-policy lets this one script run and lets it talk to nobody.
 *
 * Without scripts the box stays hidden, and the way in is still there.
 */
import { createHash } from "node:crypto";

type Speaker = "otis" | "robin" | "sami" | "marta";

/** Where their words go in the scene, as in SCENE (about.ts). */
export const SPEAKERS: Readonly<Record<Speaker, { name: string; side: "left" | "right" }>> = {
  otis: { name: "Otis", side: "left" },
  robin: { name: "Robin", side: "right" },
  sami: { name: "Sami", side: "left" },
  marta: { name: "Old Marta", side: "right" },
};

/** What somebody answers to words like these. The first that fits is taken, and each only once. */
const ANSWERS: readonly { to: RegExp; who: Speaker; says: string }[] = [
  { to: /^$/u, who: "marta", says: "Quiet, aren't you? The quiet ones always know something." },
  {
    to: /\b(ai|a\.i\.|bots?|robots?|chatgpt|chatbot|npcs?|real (person|people|human)|(are|r) (you|u|these|they) (all )?(real|human|people))\b/u,
    who: "marta",
    says: "Us? We're a few written lines. In a town, it's other players who answer.",
  },
  {
    to: /\b(not me|wasn'?t me|innocent|(don'?t|do not|didn'?t|haven'?t|never) (have|had|got|know|take|took|touch|see|seen|saw)|no idea|what key)\b/u,
    who: "robin",
    says: "Nobody said it was you.",
  },
  {
    to: /\b(i|i'?ve|i'?m|me|mine|my|here)\b.*\b(key|pocket)\b|\b(it was me|it'?s me|i did it|i do|i have it|i'?ve got it|i live there)\b|\b(key|it)('s| is) (mine|in my)\b/u,
    who: "marta",
    says: "I wondered when you'd say so.",
  },
  { to: /\botis\b/u, who: "otis", says: "Me? I was here all evening. Ask anybody." },
  { to: /\brobin\b/u, who: "robin", says: "Don't look at me. I was asleep." },
  { to: /\bsami\b/u, who: "sami", says: "I only tried the door once. All right, twice." },
  { to: /\bmarta\b/u, who: "marta", says: "At my age? I haven't climbed that hill in years." },
  {
    to: /\b(ghosts?|haunt\w*|spirits?|dead|monsters?)\b/u,
    who: "sami",
    says: "Ghosts don't need a lamp.",
  },
  {
    to: /\b(go|look|open|visit|follow|sneak|check|investigate|explore|knock)\b/u,
    who: "sami",
    says: "Now? In the dark? Let me get my coat.",
  },
  { to: /\bkeys?\b/u, who: "sami", says: "It's an old key. You'd know it if you saw it." },
  {
    to: /\b(lights?|lamps?|candles?|mill|window)\b/u,
    who: "otis",
    says: "I saw it from the bridge. One small light, and it moved.",
  },
  { to: /\bwho\b/u, who: "robin", says: "Somebody who won't tell." },
  {
    to: /\b(hi|hello|hey|evening|greetings|howdy|yo)\b/u,
    who: "otis",
    says: "Evening. Sit down, there's room by the fire.",
  },
  {
    to: /\b(bye|goodbye|good ?night|leave|leaving|home|bed|sleep|run)\b/u,
    who: "marta",
    says: "Leaving already? And just when it gets interesting.",
  },
  { to: /\?/u, who: "marta", says: "Good question. Ask it again when Robin isn't listening." },
];

/** These fit after anything. There are more of them than turns. */
const ANYTHING: readonly { who: Speaker; says: string }[] = [
  { who: "robin", says: "Hm. And you only tell us this now?" },
  { who: "otis", says: "Say that again, slowly." },
  { who: "sami", says: "That's what I've been saying! Nobody listens to me." },
  { who: "marta", says: "Go on. We have all night." },
];

/** After this many answers the scene is over. */
const TURNS = 3;

/** Whoever writes this isn't playing. No character answers. */
const IN_NEED =
  /\b(suicid\w*|kill(ing)? (myself|my self)|end my life|want to die|hurt(ing)? myself|self[- ]?harm\w*)\b/u;

const asked = (words: RegExp) => ({ source: words.source, flags: words.flags });

/** `pick(typed, used)`: which line answers. `used` holds the ones that were said, and gets this one. */
export const PICK = `
const LINES = ${JSON.stringify([
  ...ANSWERS.map(({ to, ...line }) => ({ ...line, to: asked(to) })),
  ...ANYTHING,
])};
const pick = (typed, used) => {
  const said = typed.trim().toLowerCase().replace(/[\\u2018\\u2019]/g, "'");
  const line = LINES.find((one) => !used.has(one) && (!one.to || new RegExp(one.to.source, one.to.flags).test(said)));
  used.add(line);
  return line;
};`;

const SCRIPT = `{${PICK}
const byId = (id) => document.getElementById(id);
const form = byId("answer"), box = byId("words"), talk = byId("talk"), note = byId("answer-note");
const speakers = ${JSON.stringify(SPEAKERS)};
const needs = new RegExp(${JSON.stringify(IN_NEED.source)}, "u");
let used = new Set(), turns = 0, waiting = 0;
const bubble = (at, side, who, words) => {
  const p = document.createElement("p"), name = document.createElement("span");
  p.className = "say " + at + " " + side;
  name.textContent = who + ": ";
  p.append(name, words);
  talk.append(p);
};
const start = () => {
  used = new Set(); turns = 0;
  form.hidden = false; byId("over").hidden = true;
  talk.replaceChildren(); bubble("marta", "right", "Old Marta", "Then somebody here has the key.");
};
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (waiting) return;
  const typed = box.value.trim();
  byId("in-need").hidden = true;
  if (needs.test(typed.toLowerCase())) { byId("in-need").hidden = false; return; }
  box.value = "";
  talk.replaceChildren();
  bubble("yours", "left", "You", typed || "\\u2026");
  if (matchMedia("(pointer:coarse)").matches) box.blur();
  byId("fire").scrollIntoView({ block: "nearest" });
  waiting = setTimeout(() => {
    waiting = 0;
    const { who, says } = pick(typed, used);
    bubble(who, speakers[who].side, speakers[who].name, says);
    if (++turns < ${TURNS}) return;
    const hadFocus = document.activeElement === box;
    form.hidden = true; byId("over").hidden = false;
    if (hadFocus) byId("again").focus({ preventScroll: true });
  }, 900);
});
byId("again").addEventListener("click", () => { start(); box.focus({ preventScroll: true }); });
for (const one of document.querySelectorAll("[data-with-script]")) one.hidden = false;
start();
}`;

/** The one script the page may run, by what is in it: pages are kept for a while, so a nonce wouldn't do. */
export const FIRE_SCRIPT_SOURCE = `'sha256-${createHash("sha256").update(SCRIPT).digest("base64")}'`;

export const FIRE_STYLE = `
  .fire{margin:0 calc(50% - 50vw)!important;overflow:hidden;display:grid;grid-template-columns:minmax(0,1fr);justify-items:center;gap:1.1rem;text-align:center;scroll-margin-top:1rem}
  .fire>h2{font-size:2.6rem;margin:0;padding:0 1rem}
  @media(min-width:801px){.fire .stage{width:min(100%,1180px)}}
  @media(min-width:1181px){.fire .stage{mask:linear-gradient(90deg,transparent,#000 12%,#000 88%,transparent)}}
  .fire .say{text-align:left;overflow-wrap:anywhere;text-wrap:balance;animation:said .25s both}
  .fire .yours{left:48.6%;top:2%;background:var(--do-amber);color:var(--do-on-amber)}
  .fire .say.yours{transform:translateX(-100%)}
  .fire .say.yours::after{top:1.1rem}
  .answer{display:flex;gap:.5rem;width:min(34rem,100% - 2rem);padding:.4rem;background:var(--do-panel);border:2px solid var(--do-amber);border-radius:8px}
  .answer[hidden]{display:none}
  .answer input{flex:1;min-width:0;min-height:44px;margin:0;padding:.5rem .8rem;border:0;border-radius:5px;background:none;color:var(--do-ink);font:inherit;font-size:1.1rem}
  .answer input::placeholder{color:var(--do-dim-panel);opacity:1}
  .answer .btn{min-height:44px;margin:0}
  .fire .hint{padding:0 1rem;max-width:36rem;margin:0;color:var(--do-dim-strong);font-size:.95rem}
  .fire .over{font-size:1.15rem;margin:0;padding:0 1rem}
  .fire .actions{display:flex;flex-wrap:wrap;justify-content:center;gap:.75rem;padding:.5rem 1rem 3rem}
  @keyframes said{from{opacity:0}}
  @media(prefers-reduced-motion:reduce){.fire .say{animation:none}}
  @media(max-width:1000px){.fire .yours{left:47.2%}.fire .otis{top:52%}}
  /* On a phone the picture is wider than the screen. Words keep to the edge of the screen (--edge, from the
     picture's own) and point at whoever says them. */
  @media(max-width:800px){
    .fire .stage{--w:1072px;--off:589px;--edge:calc(var(--off) - 50vw + 8px);justify-self:start;margin-top:5rem}
    .fire .say.yours{left:51.35%;top:1.5%;max-width:min(20rem,100vw - 6.2rem);transform:translate(-50%,-100%)}
    .fire .say.yours::after{top:auto}
    .fire .say.otis,.fire .say.sami{left:var(--edge);width:max-content;max-width:12rem;transform:translate(0,-100%)}
    .fire .say.robin,.fire .say.marta{left:auto;right:calc(var(--w) - var(--off) - 50vw + 8px);margin:0;max-width:12rem;transform:translate(0,-100%)}
    .fire .say.robin{max-width:min(12rem,50vw - 10px)}
    .fire .say.otis{top:47%;transform:none}
    .fire .say.otis::after{inset:-7px auto auto calc(var(--w)*.437 - var(--edge));transform:translateX(-50%) rotate(-45deg)}
    .fire .say.sami::after{left:calc(var(--w)*.446 - var(--edge))}
    .fire .say.robin::after{left:auto;right:calc(var(--w)*.377 - (var(--w) - var(--off) - 50vw + 8px) - 7px)}
    .fire .say.marta::after{left:auto;right:calc(var(--w)*.374 - (var(--w) - var(--off) - 50vw + 8px) - 7px)}
  }
  @media(max-width:389px){.fire .stage{--w:880px;--off:483px;margin-top:6rem}.fire .say.robin{top:19%}
    .answer input{padding-inline:.5rem;font-size:1rem}.answer .btn{padding-inline:.7rem}}
  @media(max-width:600px){.fire>h2{font-size:2.1rem}.fire .enter{width:100%;text-align:center}}`;

/** `enter`: the buttons that lead into the game. */
export const fire = (enter: string): string => `
    <section class="fire" id="fire"><h2>Back at the fire, they look at you.</h2>
      <div class="stage"><div id="talk" role="log" aria-label="At the fire"></div><span class="you" aria-hidden="true">You</span></div>
      <form class="answer" id="answer" hidden data-with-script autocomplete="off">
        <input id="words" maxlength="120" aria-label="What do you say?" aria-describedby="answer-note" placeholder="What do you say?" enterkeyhint="send">
        <button class="btn">Say it</button></form>
      <p class="over" id="over" hidden>What happens next is up to you. <button class="btn second" id="again" type="button">Start over</button></p>
      <p class="hint" id="in-need" role="alert" hidden>Nobody reads what is typed here. If you are thinking about hurting yourself, please talk to
        somebody now. <a href="https://findahelpline.com/" rel="noreferrer">Find a helpline in your country</a>.</p>
      <p class="hint" id="answer-note" hidden data-with-script>This is a short written scene, and what you type stays on this page. In a town, other players answer.</p>
      ${enter}</section><script>${SCRIPT}</script>`;
