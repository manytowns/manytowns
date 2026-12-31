/**
 * The fire on /about, where a visitor can type what they'd say. Somebody at the fire answers
 * with one of the lines below, picked by the words that were typed. Nobody reads it and nothing is sent:
 * the page's content-security-policy lets only its own scripts run and permits just the demo's recordings.
 *
 * Without scripts the box stays hidden, and the way in is still there.
 */
import { createHash } from "node:crypto";
import { THEME_URL } from "../theme.ts";

type Speaker = "otis" | "robin" | "sami" | "marta";

const SPEAKERS: Readonly<Record<Speaker, string>> = {
  otis: "Otis",
  robin: "Robin",
  sami: "Sami",
  marta: "Old Marta",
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
const form = byId("answer"), box = byId("words"), talk = byId("talk");
const opening = Array.from(talk.children);
const speakers = ${JSON.stringify(SPEAKERS)};
const needs = new RegExp(${JSON.stringify(IN_NEED.source)}, "u");
const used = new Set();
let turns = 0, waiting = false;
const line = (who, words) => {
  const p = document.createElement("p"), name = document.createElement("b");
  name.textContent = who + ": ";
  p.append(name, words);
  talk.append(p);
};
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (waiting) return;
  const typed = box.value.trim();
  byId("in-need").hidden = true;
  if (needs.test(typed.toLowerCase())) { byId("in-need").hidden = false; return; }
  box.value = "";
  talk.replaceChildren();
  line("You", typed || "\u2026");
  if (matchMedia("(pointer:coarse)").matches) box.blur();
  waiting = true;
  setTimeout(() => {
    waiting = false;
    const { who, says } = pick(typed, used);
    line(speakers[who], says);
    if (++turns < ${TURNS}) return;
    const hadFocus = form.contains(document.activeElement);
    form.hidden = true; byId("over").hidden = false;
    if (hadFocus) byId("again").focus({ preventScroll: true });
  }, 900);
});
byId("again").addEventListener("click", () => {
  used.clear(); turns = 0;
  talk.replaceChildren(...opening);
  byId("over").hidden = true;
  form.hidden = false;
  box.value = "";
  box.focus({ preventScroll: true });
});
form.hidden = false;
byId("answer-note").hidden = false;
}`;

/** The one script the page may run, by what is in it: pages are kept for a while, so a nonce wouldn't do. */
export const FIRE_SCRIPT_SOURCE = `'sha256-${createHash("sha256").update(SCRIPT).digest("base64")}'`;

export const FIRE_STYLE = `
  .top-aside{container:square/inline-size}
  .fire{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));min-inline-size:0;margin:0;padding:0;
    background:var(--do-panel);border:2px solid var(--do-line-2);box-shadow:0 0 0 4px var(--do-black),0 8px 0 4px #140f2080}
  .fire label{display:flex;align-items:center;justify-content:center;gap:.55rem;min-height:46px;padding:.3rem .1rem;
    cursor:pointer;background:var(--do-black);color:var(--do-ink);font-weight:700;text-align:center}
  .fire label img{width:24px;image-rendering:pixelated}
  .fire input:checked+label{background:var(--do-action);color:var(--do-on-action);box-shadow:var(--do-action-lip)}
  .fire input:focus-visible+label{outline:3px dashed currentColor;outline-offset:-6px}
  .fire label:hover{text-decoration:underline}
  .fire .view{grid-column:1/-1;min-width:0}
  #see-builder:checked~.at-fire,#see-fire:checked~.in-builder{display:none}
  .fire .frame{position:relative;overflow:hidden}
  .fire .frame img{display:block;width:100%;height:auto;aspect-ratio:8/5;object-fit:cover}
  /* The builder view starts at the well and benches in evening.webp, then pulls back to show the map. */
  @media(prefers-reduced-motion:no-preference){
    #see-builder:checked~.in-builder img{transform-origin:50.74% 59.04%;animation:map-reveal .5s ease-out}
  }
  @keyframes map-reveal{from{transform:translate(-.74%,-9.04%) scale(3.413)}}
  .top .fire p{max-width:none;line-height:1.35}
  .fire .call{position:absolute;right:55%;top:40%;transform:translateY(-50%);width:40%;padding:.45rem .65rem;
    border:2px solid #30232c;border-radius:6px;background:#ead4b0;color:#30232c;text-wrap:balance}
  .fire .call::after{content:"";width:10px;height:10px;position:absolute;top:50%;right:-7px;
    background:inherit;border:solid #30232c;border-width:2px 2px 0 0;transform:translateY(-50%) rotate(45deg)}
  .fire .dialogue,.fire .map-note{padding:.8rem 1rem .9rem;overflow-wrap:anywhere}
  .fire b{color:var(--do-amber)}
  .fire p+p{margin-top:.25rem}
  .fire .map-note a{display:inline-block;margin-top:.6rem;padding-block:.35rem}
  .fire .map-note a,.fire .door-link{text-decoration:underline;text-underline-offset:3px}
  .fire .hint{font-size:.8rem;color:var(--do-dim-panel);margin-top:.5rem}
  .fire .over{margin-top:.6rem}
  .answer:not([hidden]){display:flex;flex-wrap:wrap;gap:.4rem;margin-top:.55rem}
  .answer input{flex:1 1 7rem;min-width:0;min-height:44px;padding:.35rem .7rem;border:1px solid var(--do-line-2);
    border-radius:4px;background:var(--do-black);color:var(--do-ink);font:inherit;font-size:1rem}
  .answer input::placeholder{color:var(--do-dim-panel);opacity:1}
  .fire .btn{min-height:44px}
  @container square (max-width:420px){
    .fire label{font-size:.81rem;gap:.25rem}
    .fire label img{width:20px}
    .fire .call{padding:.3rem .4rem;font-size:.8rem}
    .fire .dialogue,.fire .map-note{padding:.65rem}
    .answer input,.answer .btn{padding-inline:.5rem;font-size:max(16px,.85rem)}
  }
  /* At large text sizes put the opening line below the picture, too. */
  @container square (max-width:14rem){
    .fire .call{position:static;transform:none;margin:.65rem .65rem 0;width:auto}
    .fire .call span{position:static;clip-path:none}
    .fire .call::after,.fire label img{display:none}
  }`;

/** Both views work without scripts. Only the little exchange at the fire needs one. */
export const fire = `
  <p class="square-caption">One square, in play and in the builder.</p>
  <fieldset class="fire" id="fire">
    <legend class="sr-only">Two views of the same town square</legend>
    <input class="sr-only" type="radio" name="square" id="see-fire" aria-controls="evening" checked>
    <label for="see-fire"><img src="${THEME_URL}/art/icon-lantern.png" alt="" width="24">At the fire</label>
    <input class="sr-only" type="radio" name="square" id="see-builder" aria-controls="builder">
    <label for="see-builder"><img src="${THEME_URL}/art/icon-map.png" alt="" width="24">In the builder</label>
    <div class="view at-fire" id="evening">
      <div class="frame">
        <img src="${THEME_URL}/about/evening.webp" alt="Friends gathered round the fire between the market stalls and the well" width="1120" height="460">
        <p class="call"><span class="sr-only">Otis: </span>The mill light was on again.</p>
      </div>
      <div class="dialogue">
        <div id="talk" role="log" aria-label="At the fire">
          <p><b>Old Marta: </b>That door’s locked. Who has the key?</p>
          <p>The key is in your pocket.</p>
        </div>
        <p class="hint" id="answer-note" hidden>Three scripted replies. What you type stays on this page. In a town, other players answer.</p>
        <form class="answer" id="answer" hidden autocomplete="off">
          <input id="words" maxlength="120" aria-label="What do you say?" aria-describedby="answer-note" placeholder="What do you say?" enterkeyhint="send">
          <button class="btn">Say it</button>
        </form>
        <p class="over" id="over" hidden>What happens next is up to you.
          <a class="door-link" href="#a-setting-adds">How the mill door works →</a>
          <button class="btn" id="again" type="button">Start over</button></p>
        <p class="hint" id="in-need" role="alert" hidden>Nobody reads what is typed here. If you are thinking about hurting yourself, please talk to
          somebody now. <a href="https://findahelpline.com/" rel="noreferrer">Find a helpline in your country</a>.</p>
      </div>
    </div>
    <div class="view in-builder" id="builder">
      <div class="frame">
        <img src="${THEME_URL}/about/builder.webp" alt="The same square in the map builder, with doors and places for townspeople marked" width="632" height="395">
      </div>
      <div class="map-note">
        <p><b>Those five pink markers are townspeople.</b></p>
        <p>Place them by the benches in the browser map builder. At the fire, staff can step in and speak for them.</p>
        <a href="#create-a-setting">Start building your setting</a>
      </div>
    </div>
  </fieldset><script>${SCRIPT}</script>`;
