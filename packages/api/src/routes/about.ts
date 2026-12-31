/**
 * What it takes to write a setting and how groups play in its worlds. /about also welcomes people
 * who aren't signed in (rpgjs/src/entries/node.ts). A game asks for it with site.hasAboutPage.
 * Setting examples come from the directory, so no game is named here.
 *
 * Its pictures are in packages/theme/manytowns/about. When the engine gains something players can do,
 * it gets its line in MANYTOWNS_HAS.
 */
import type { FastifyInstance } from "fastify";
import type { ApiConfig } from "../config.ts";
import { fileUrl } from "../setting-files.ts";
import { THEME_URL } from "../theme.ts";
import { esc } from "./_layout.ts";
import { fire, FIRE_SCRIPT_SOURCE, FIRE_STYLE } from "./about-fire.ts";
import { voiceDemo, DEMO_AUDIO_FILES, VOICE_SCRIPT_SOURCE, VOICE_STYLE } from "./about-voice.ts";
import { creditsUrl, hasSettingsPage, SEAM, sendPublicPage } from "./public-page.ts";
import { settingNotice, type Setting } from "./world-lists.ts";

interface Picture {
  file: string;
  /** What is in the picture. */
  alt: string;
  width: number;
  height: number;
}

interface Step {
  title: string;
  /** HTML, for the keys. */
  says: string;
  picture: Picture;
}

const picture = (file: string, alt: string, width: number, height: number): Picture => ({
  file,
  alt,
  width,
  height,
});

/** The blank game, made to be copied. Its README has the steps. */
const RUN_YOUR_OWN = "https://github.com/manytowns/anytown";
const DOCS = "https://github.com/manytowns/manytowns/blob/main/docs";

/** Artists write here. It is Manytowns' own address, whoever runs the town. */
const ART_MAIL = "art@manytowns.com";

const STEPS: readonly Step[] = [
  {
    title: "Make a character",
    says: "Give them a name, then pick a body, hair and clothes. Press Play, and you are standing in the town.",
    picture: picture("character.webp", "Choosing a character's hair", 597, 373),
  },
  {
    title: "Walk around",
    says: `Use <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> or the arrow keys, and hold <kbd>Shift</kbd> to run.
      On a phone, drag the round stick. Walk into a door to go through it.`,
    picture: picture("walk.webp", "A character on a path between two street lamps", 960, 600),
  },
  {
    title: "Try things",
    says: `Next to something you can use, a button says what it does. Press <kbd>Space</kbd>, or tap it.
      Start with a chair, a notice board or a game table.`,
    picture: picture("use.webp", "A character by a bench, with a button to sit down", 960, 598),
  },
  {
    title: "Say hello",
    says: `Open Chat at the top and write something. Only people near you hear it. Yell carries further, and
      Whisper is for one person. To talk aloud, turn on your microphone. Walk closer to join a conversation,
      or step away with someone for a scene of your own.`,
    picture: picture("talk.webp", "A character talking to people round a campfire", 560, 350),
  },
  {
    title: "Stop whenever you want",
    says: "Help at the top calls the staff. It can also pause a scene or stop it, and you never have to say why.",
    picture: picture("help.webp", "The buttons that pause a scene or stop it", 960, 600),
  },
];

interface Feature {
  name: string;
  about: string;
  picture?: Picture;
}

const HOME = picture("homes.webp", "A small home with a bed, a rug and a bookcase", 494, 309);
const LETTER = picture("letters.webp", "An envelope with a red wax seal", 392, 245);
const PEOPLE = picture("townspeople.webp", "Two townspeople by a campfire", 320, 200);

/** What the engine brings, by what a player would look for. The ones with a picture come first. */
const MANYTOWNS_HAS: readonly Feature[] = [
  {
    name: "Look how you like",
    about: "Hundreds of faces, hairstyles and clothes to mix, and a wheelchair.",
    picture: picture("people.webp", "Four characters, one of them in a wheelchair", 360, 225),
  },
  {
    name: "Have a place of your own",
    about: "Claim an empty house or shop, furnish it, and choose who gets a key.",
    picture: HOME,
  },
  {
    name: "Game night",
    about:
      "Cards, dice, darts, dominoes, chess, backgammon and more, with others or against the computer. Get a group together for the party game Werewolf, watch a table, or enter a tournament. Whatever you play for is only pretend.",
    picture: picture(
      "games.webp",
      "Three games: a hand of poker, a dart in a dartboard, and a long line of dominoes",
      1120,
      430,
    ),
  },
  {
    name: "Letters",
    about: "Write one, seal it, and hand it over or mail it. A broken seal shows.",
    picture: LETTER,
  },
  {
    name: "Have your cards read",
    about: "Bring a question. Another player turns the tarot cards and tells you what they see.",
    picture: picture(
      "tarot.webp",
      "Tarot cards laid out, with the Tower across the middle",
      584,
      365,
    ),
  },
  {
    name: "Townspeople",
    about: "Some walk their own rounds. Staff can step into any of them.",
    picture: PEOPLE,
  },
  {
    name: "Day, night and weather",
    about: "Staff set the hour and the sky: clear, snow, rain, fog, or fireflies on a warm night.",
    picture: picture(
      "weather.webp",
      "One town square in four strips: by day, in snow, in rain, and with fireflies",
      1120,
      430,
    ),
  },
  {
    name: "Voice and cameras",
    about:
      "Have several conversations at once. Voices fade with distance and are muffled through walls and closed doors.",
  },
  {
    name: "Doors and secrets",
    about: "Locks, guest lists, hidden doors, and clues left lying around.",
  },
  {
    name: "In and out of character",
    about: "A chat for the story, and one beside it for everything else.",
  },
  {
    name: "Safety",
    about: "Pause or stop a scene, mute or report somebody, and call the staff.",
  },
];

export const aboutUrl = ({ playUrl }: Pick<ApiConfig, "playUrl">): string =>
  new URL("/about", playUrl).href;

const STYLE = `<style>
  /* Keep the sky behind the square. All the writing on the left sits on solid ground. */
  body.page-sheet{max-width:calc(1168px + 2rem)}
  .top-with-aside{padding:.65rem max(1rem,50vw - 584px) 2.4rem;min-height:0;margin-bottom:0;gap:1.45rem}
  .top-with-aside::before{background-position:right center;mask:linear-gradient(90deg,transparent 46%,#000 74%)}
  .top-with-aside::after{background:linear-gradient(0deg,var(--do-bg),transparent 24%,transparent 77%,var(--do-bg))}
  .top-with-aside nav{font-size:.9rem;background:var(--do-bg)}
  .top-with-aside nav a{min-height:44px;display:flex;align-items:center}
  .top-grid{display:grid;width:100%;grid-template-columns:minmax(0,45fr) minmax(0,55fr);gap:clamp(1.4rem,4.2vw,3rem);align-items:start}
  .top-copy{background:var(--do-bg);padding-top:clamp(0px,12vw - 120px,2rem);overflow-wrap:anywhere}
  .top .square-caption{max-width:none;width:fit-content;margin:0 0 .45rem;font-size:.85rem;color:var(--do-ink);background:var(--do-bg)}
  .top-copy .login-logo{width:min(100%,190px);max-height:6rem;object-fit:contain;object-position:left;margin:0}
  .top-copy h1{margin:.8rem 0;font-size:clamp(2.2rem,4.1vw,3rem);line-height:.99;text-wrap:balance}
  .top-copy .lead{max-width:26rem;font-size:1.04rem;line-height:1.42}
  .actions,.play{display:flex;align-items:center;flex-wrap:wrap;gap:.5rem}
  .actions{margin:1.15rem 0 .65rem}
  .actions .btn{display:inline-flex;align-items:center;justify-content:center;gap:.5rem;min-height:48px;font-size:.98rem;text-align:center}
  .actions .btn:not(.btn-primary){background:none;color:var(--do-ink)}
  .top-copy .cost,.top-copy .facts{max-width:none;font-size:.86rem;line-height:1.35;color:var(--do-dim-strong)}
  .play{margin-top:1rem;padding-top:.5rem;border-top:1px solid var(--do-line);gap:0 1rem}
  .play::before{content:"";width:26px;height:26px;background:url("${THEME_URL}/art/icon-people.png") center/contain no-repeat;image-rendering:pixelated}
  .play a{display:flex;align-items:center;min-height:44px;font-weight:700;text-decoration:underline;text-underline-offset:3px}
  .top :is(a,button,input:not(.sr-only)):focus-visible,.town :is(a,summary):focus-visible{outline:3px solid var(--do-amber);outline-offset:3px}
  .town{overflow-wrap:anywhere}
  .town [id]{scroll-margin-top:1.5rem}
  .town #steps{scroll-margin-top:4rem}
  .town section{margin-bottom:2.5rem}
  .town h2{font-size:clamp(1.9rem,3.6vw,2.45rem);text-wrap:balance;line-height:1}
  .town h3{font:400 1.45rem/1.1 var(--font-display);margin:0 0 .5rem}
  .town p+p{margin-top:.65rem}
  .town .eyebrow{font-size:.78rem;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--do-dim-strong);margin:0 0 .55rem}
  .town img{display:block;width:100%;height:auto}
  .town .seam{margin-bottom:2.5rem}
  .town a:not(.btn){text-decoration:underline;text-underline-offset:3px}
  .town details{border-top:1px solid var(--do-line)}
  .town summary{cursor:pointer;padding:.7rem 0;color:var(--do-amber);font:bold 1rem/1.4 var(--font-body)}
  .town summary:hover{text-decoration:underline}
  .town details[open]{padding-bottom:1rem}
  .town details p{max-width:40rem}
  .town details p>a{display:inline-block}

  .settings-intro{display:flex;align-items:center;justify-content:space-between;gap:1rem 2rem}
  .settings-intro p{max-width:37rem}
  .settings-intro a{flex:none;display:inline-block;padding:.6rem 0;font-weight:700}
  .setting-previews{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr));gap:1.25rem;margin-top:1.25rem}
  .setting-preview{min-width:0}
  .setting-art{position:relative;display:block;aspect-ratio:5/2;background:var(--do-black);margin-bottom:.75rem}
  .setting-art img{position:absolute;inset:0;height:100%;object-fit:cover}
  .setting-art .setting-logo{object-fit:contain;padding:4% 8%;filter:drop-shadow(0 3px 3px #0009)}
  .town .setting-preview h3 a{text-decoration:none}
  .town .setting-preview h3 a:hover{text-decoration:underline}
  .setting-preview h3 a::after{content:" →";font:1rem var(--font-body)}
  .setting-preview .setting-action{color:var(--do-ink);font-size:.86rem;font-weight:700}
  .setting-preview .notice{font-size:.8rem;color:var(--do-dim-strong)}
  .setting-preview .notice p{margin:0;overflow-wrap:anywhere}
  .setting-preview .notice summary{width:fit-content;padding:.35rem 0;color:var(--do-ink);text-decoration:underline;cursor:pointer}
  .setting-preview .notice p+p{margin-top:.5rem}
  .setting-preview:only-child .setting-art{float:left;width:43%;aspect-ratio:2/1;margin:0 1.5rem .5rem 0}

  .spread{display:grid;grid-template-columns:minmax(0,4fr) minmax(0,5fr);gap:clamp(1.5rem,5vw,4rem);align-items:center}
  .world-map{margin:0}
  .setting-root,.world-branches>li{position:relative}
  .setting-root{text-align:center;margin:0 auto 2rem;width:fit-content;padding:.65rem 1.5rem;background:var(--do-panel);border:1px solid var(--do-amber)}
  .setting-root h3{margin:0}
  .setting-root::after,.world-branches>li::before{content:"";position:absolute;left:50%;height:1rem;border-left:2px solid var(--do-amber-border)}
  .setting-root::after{top:100%}
  .world-branches{position:relative;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));--gap:1rem;gap:var(--gap)}
  .world-branches::before{content:"";position:absolute;inset:-1rem calc((100% - var(--gap))/4) auto;border-top:2px solid var(--do-amber-border)}
  .world-branches>li::before{bottom:100%}
  .world-branches img{aspect-ratio:5/2;object-fit:cover}
  .world-branches h3{margin:.55rem 0 .25rem}
  .world-branches span{font-size:.86rem;color:var(--do-amber)}
  .world-map figcaption{font-size:.8rem;color:var(--do-dim-strong);margin-top:.55rem;text-align:center}

  /* The book's top and bottom follow the type size so the words stay clear of the binding. */
  #a-setting-adds{text-align:center;container:rules/inline-size}
  .rule-example{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:13%;padding:3.1rem 7.5% 4rem;
    background:#e2c492 content-box;border:0 solid transparent;image-rendering:pixelated;
    border-image:url("${THEME_URL}/art/book-spread.png") 24 20 30 fill/2.2rem 7% 3.4rem stretch;
    max-width:990px;margin:1rem auto .75rem;text-align:left;color:#30232c}
  .rule-example img{width:38px;float:right;margin-left:.3rem}
  .rule-example h3{font-size:1.65rem;color:inherit}
  .rule-example .eyebrow{color:#55333a}
  .rule-example p{font-size:.97rem;line-height:1.4}
  .town #a-setting-adds>p{margin-inline:auto}

  .own{position:relative;isolation:isolate;padding:2.5rem clamp(1rem,4vw,2.5rem);background:var(--do-black)}
  .own::before{content:"";position:absolute;inset:0 0 0 52%;z-index:-1;
    background:linear-gradient(90deg,var(--do-black),transparent 35%),url("${THEME_URL}/sign-in.webp") 82% center/cover;image-rendering:pixelated}
  .own>div{width:49%}
  .own .actions{margin-bottom:0}
  .own .actions a:not(.btn){padding:.55rem .3rem}
  .own details{margin-top:.75rem}
  .own details[open]{padding-bottom:0}
  .own summary{padding-bottom:.15rem}
  .own details p{margin-top:.6rem}

  .life{grid-template-columns:minmax(0,5fr) minmax(0,6fr)}
  .keepsakes{position:relative;padding:0 9% 8% 0}
  .keepsakes img:last-child{position:absolute;width:36%;right:3%;bottom:6%;transform:rotate(-8deg);box-shadow:0 3px 10px #0008}
  .has,.steps{display:grid;gap:1.1rem}
  .has{grid-template-columns:repeat(2,minmax(0,1fr));gap:1.2rem 2rem}
  .has li,.steps li{display:flex;gap:1rem;align-items:flex-start}
  .has li img,.steps img{width:35%}
  .has p{color:var(--do-dim-strong)}
  .steps li{align-items:center}
  .steps b{font:400 2rem/1 var(--font-display);color:var(--do-amber)}
  kbd{display:inline-block;padding:0 .3em;border:1px solid var(--do-line-2);border-bottom-width:3px;border-radius:4px;
    font:700 .85em/1.6 var(--font-body);background:var(--do-panel-2)}
  .town .more{margin-bottom:0}
  .foot{margin-top:1rem}

  @media(max-width:960px){
    .top-with-aside{padding-bottom:1.7rem;gap:.8rem}
    .top-grid{grid-template-columns:minmax(0,1fr);max-width:34rem;margin-inline:auto;gap:1rem}
    .top-with-aside::before,.top-with-aside::after{display:none}
    .top-copy{position:relative;isolation:isolate}
    .top-copy::before{content:"";position:absolute;z-index:-1;inset:0 0 auto 165px;height:64px;pointer-events:none;
      background:linear-gradient(0deg,var(--do-bg),transparent 80%),url("${THEME_URL}/sign-in.webp") center 35%/cover;
      mask:linear-gradient(90deg,transparent,#000 25%,#000 75%,transparent);image-rendering:pixelated}
    .top-copy .login-logo{width:150px}
    .top-copy .lead{max-width:none;font-size:1rem}
    .top-copy h1{margin:.6rem 0}
    .actions{margin:.8rem 0 .5rem}
    .play{margin-top:.6rem;padding-top:.1rem}
    .town section{margin:0 auto 1.8rem}
    .spread,.settings-intro{grid-template-columns:minmax(0,1fr);gap:1rem}
    .town .seam{margin-bottom:1.8rem}
    .world-map{width:min(100%,32rem);margin:auto}
    .life .keepsakes{grid-row:2;max-width:22rem;margin-inline:auto}
    .own::before{left:62%}
    .own>div{width:62%}
    .has{grid-template-columns:minmax(0,1fr)}
  }
  @media(max-width:700px){
    .top-with-aside{padding-top:.2rem;gap:.45rem}
    .top-with-aside nav{gap:0 .85rem;font-size:.85rem}
    .top-copy .login-logo{width:122px}
    .top-copy h1{font-size:clamp(1.72rem,9vw,2.2rem);margin:.55rem 0}
    .top-copy .lead{font-size:.9rem;line-height:1.36}
    .actions .btn{padding-inline:.6rem;font-size:.9rem;min-height:44px}
    .top-copy .actions .btn{flex:1;padding-inline:.2rem}
    .top-copy .actions .btn:only-child{flex:none;padding-inline:1rem}
    .top-copy .facts,.top-copy .cost{font-size:.8rem}
    .play{gap:0 .65rem}
    .settings-intro{display:block}
    .setting-preview:only-child .setting-art{float:none;width:100%;margin:0 0 .75rem}
    .setting-previews{margin-top:.5rem}
    .world-branches{--gap:.6rem}
    .world-branches img{aspect-ratio:8/5}
    .world-branches span{font-size:.8rem}
    .own{padding:1.3rem 1rem 8.75rem}
    .own>div{width:auto}
    .own::before{inset:auto 0 0;height:8.5rem;background:linear-gradient(var(--do-black),transparent 35%),url("${THEME_URL}/sign-in.webp") 75% bottom/cover;image-rendering:pixelated}
    .has li,.steps li{display:grid;grid-template-columns:minmax(0,1fr);gap:.65rem}
    .has li img,.steps img{max-width:22rem;width:100%}
  }
  @container rules (max-width:35rem){
    .rule-example{grid-template-columns:minmax(0,1fr);gap:1.3rem;max-width:23rem;
      padding:3rem min(12%,2.76rem) 4.5rem min(16%,3.68rem);
      border-image:url("${THEME_URL}/art/book-page.png") 24 18 34 22 fill/2.4rem 12% 3.8rem 16% stretch}
    .rule-example p{font-size:.9rem}
    .rule-example img{width:30px}
  }
  @media(max-width:360px){
    .top-with-aside nav{gap:0 .7rem;font-size:.8rem}
    .top-copy .actions .btn{font-size:.8rem}
    .play{font-size:.85rem}
  }${FIRE_STYLE}${VOICE_STYLE}
</style>`;

const show = ({ file, alt, width, height }: Picture): string =>
  `<img src="${THEME_URL}/about/${file}" alt="${esc(alt)}" width="${width}" height="${height}" loading="lazy">`;

const step = ({ title, says, picture: shown }: Step, at: number): string =>
  `<li><b aria-hidden="true">${at + 1}</b><div><h3>${esc(title)}</h3><p>${says}</p></div>${show(shown)}</li>`;

const feature = ({ name, about, picture: shown }: Feature): string =>
  `<li>${shown ? show(shown) : ""}<div><h3>${esc(name)}</h3><p>${esc(about)}</p></div></li>`;

/** Only the art held here. Visiting the homepage doesn't contact a setting's own server. */
const settingPreview = (one: Setting): string => {
  const art = (kind: "banner" | "logo") =>
    one.has.has(kind)
      ? `<img class="setting-${kind}" src="${esc(fileUrl("/settings", one, kind))}" alt="" loading="lazy">`
      : "";
  const pictures = art("banner") + art("logo");
  return `<li class="setting-preview">
    <h3><a href="/settings/${encodeURIComponent(one.setting)}">${pictures ? `<span class="setting-art">${pictures}</span>` : ""}${esc(one.name)}</a></h3>
    <p class="setting-action"><a href="/settings/${encodeURIComponent(one.setting)}">Explore setting</a></p>
    ${(one.about ?? "")
      .split("\n")
      .filter(Boolean)
      .map((line) => `<p>${esc(line)}</p>`)
      .join("")}
    ${settingNotice(one.notice, one.name)}
  </li>`;
};

const settingExamples = (settings: readonly Setting[]): string => `
  <section id="setting-examples">
    <div class="settings-intro">
      <div><p class="eyebrow">For chapters and troupes</p>
        <h2>Find a setting for your group.</h2>
        <p>Already have a group to play with? Explore existing settings. Each setting’s makers decide how new groups can get started.</p></div>
      <a href="/settings">Explore all settings</a>
    </div>
    ${settings.length ? `<ul class="setting-previews">${settings.map(settingPreview).join("")}</ul>` : ""}
  </section>`;

const connectedWorlds = `<section id="connected-worlds" class="spread">
  <div>
    <p class="eyebrow">Writing a setting</p>
    <h2>One setting, many hosts.</h2>
    <p>You decide what the towns look like, what stories connect them and how the game works.
      The chapter and troupe can use your lockpicking rule, while keeping their own keys and guest lists.
      Your team marks which worlds are official.</p>
    <p>Each local host runs a world on its own server, builds its towns and runs its events.
      Hosts choose whether to list the world and whether visitors need a password or an invitation.</p>
    <p>Players find listed worlds in Travel. When a host allows a visit, a character’s name and look travel with them.
      Sheets, possessions and progress stay home.</p>
  </div>
  <figure class="world-map">
    <div class="setting-root"><h3>Your setting</h3><p>Look · Lore · Rules</p></div>
    <ul class="world-branches">
      <li>${show(picture("walk.webp", "A character on the path between two lamps", 960, 600))}
        <h3>A chapter town</h3><span>Official · Listed · Password</span></li>
      <li>${show(PEOPLE)}
        <h3>A troupe’s camp</h3><span>Community · Listed · By invitation</span></li>
    </ul>
    <figcaption>Two example worlds. Being listed doesn’t mean the door is open.</figcaption>
  </figure>
</section>`;

const settingRules = `<section id="a-setting-adds">
  <p class="eyebrow">From the story at the fire</p>
  <h2>Who can open the mill door?</h2>
  <div class="rule-example">
    <div><img src="${THEME_URL}/art/icon-key.png" alt="" width="38">
      <p class="eyebrow">Built in</p><h3>Use the key.</h3>
      <p>Staff lock the door. The player with the key can walk in. So can anyone on the guest list.</p>
    </div>
    <div><img src="${THEME_URL}/art/icon-quill.png" alt="" width="38">
      <p class="eyebrow">Custom rule example</p><h3>Pick the lock.</h3>
      <p>Your developer could write a rule that checks a character’s skill and spends one lockpick to open the door.</p>
    </div>
  </div>
  <p>Your setting can give characters their own sheets, skills and resources. Its code decides when event rules apply and which consequences last.</p>
</section>`;

const creator = `<section id="create-a-setting" class="own">
  <div id="run-your-own">
    <p class="eyebrow">Create a setting</p><h2>Start with a town you can walk through.</h2>
    <p>Copy Anytown, the starter game. It comes with a town where people can meet and talk.
      Give it your own look, draw maps in the browser and invite your first players.</p>
    <p>Define the setting’s character sheets and coded rules. Local teams can then run worlds of their own in it.</p>
    <p>Manytowns is free to run for your own players. Your team needs a server and someone to look after it.</p>
    <div class="actions"><a class="btn btn-primary" href="${RUN_YOUR_OWN}">Start with Anytown</a>
      <a href="${DOCS}/a-game.md">Build a game</a>
      <a href="${DOCS}/running.md">Server guide</a></div>
    <details><summary>For developers</summary>
      <p>Add rules, character sheets and connections to existing systems in your game’s own code.
        For the mill door, look at <code>openers</code> and <code>doorWork</code> in <code>town.ts</code>.</p>
      <p><a href="${DOCS}/a-game.md">How to build a game</a></p>
    </details>
  </div>
</section>`;

const play = `<section id="comes-with-manytowns" class="spread life">
  <div class="keepsakes">${show(HOME)}${show(LETTER)}</div>
  <div>
    <p class="eyebrow">Between events</p>
    <h2>A week later, the seal is broken.</h2>
    <p>You left a sealed letter on the mill floor. It’s still there when you come back.
      The wax tells you someone else has been inside.</p>
    <p>Players can furnish a home, lend a key and talk to whoever’s nearby. Staff can step into a townsperson’s shoes to start a scene.</p>
    <p>Anyone can pause or stop a scene, mute or report somebody, or call for help.</p>
  </div>
</section>`;

const more = (
  config: ApiConfig,
): string => `<section class="more" aria-label="More about Manytowns">
    <details><summary>What comes with Manytowns</summary>
      <ul class="has">${MANYTOWNS_HAS.map(feature).join("")}</ul></details>
    <details class="first-visit"><summary>How to play your first evening</summary>
      <ol class="steps" id="steps">${STEPS.map(step).join("")}</ol></details>
    <details id="our-art"><summary>How our art is made</summary>
      <p>We're a very small team without a budget for custom art. Our characters and most of our maps are drawn from the
        work of artists who share it freely, most of them from the Liberated Pixel Cup. They're named on our
        <a href="${esc(creditsUrl(config))}">Credits page</a>. Some of the props you can put on a map, and most of the
        small pictures on our screens, were made with AI tools. So were our logo, icon and sign-in picture. We only make
        AI art ourselves as a placeholder, when we can't find suitable art.</p>
      <p>If you're an artist and would like to replace a piece, we'd love to pay you for it, as funds allow. Write
        to <a href="mailto:${ART_MAIL}">${ART_MAIL}</a> with the piece and your price, and we'll agree on both before you
        start. Your name goes in the credits, and the piece is shared under a free license, like the rest of our art.</p>
      <p>This is about Manytowns itself. Games made with it have art of their own.</p>
    </details>
  </section>`;

export function registerAboutRoute(
  app: FastifyInstance,
  config: ApiConfig,
  /** `settings`: directory records, read only on the site that keeps the directory. */
  {
    canTry = false,
    settings,
  }: { canTry?: boolean; settings?: () => Promise<readonly Setting[]> } = {},
): void {
  const directory = hasSettingsPage(config);
  const logIn = config.emailAccounts ? "Log in or sign up" : "Log in to play";
  const actions = `<div class="actions">
      <a class="btn btn-primary" href="#create-a-setting">Create a setting</a>
      ${directory ? '<a class="btn" href="/settings">Explore settings</a>' : ""}
    </div>
    <p class="cost">Each world’s team hosts its server. Custom rules need code.</p>
    <div class="play">
      ${canTry ? '<a href="/try">Try a town</a>' : ""}
      <a href="#several-scenes">Hear a scene</a>
      <a href="/login-screen">${logIn}</a>
    </div>
    <p class="facts">${canTry ? "Temporary demo. No account needed. " : ""}${config.isFree ? "Free to play. " : ""}Adults 18+.</p>`;

  // The game checks for this route before sending a new visitor here. No directory read for that.
  app.head("/about", (_request, reply) =>
    reply.code(200).header("cache-control", "no-store").send(),
  );
  app.get("/about", async (_request, reply) => {
    let examples: readonly Setting[] = [];
    if (directory && settings) {
      // The examples can be left out if the directory is slow. Keep the link either way.
      const deadline = Promise.withResolvers<never>();
      const timer = setTimeout(
        () => deadline.reject(new Error("Settings timed out")),
        1_000,
      ).unref();
      try {
        const list = await Promise.race([settings(), deadline.promise]);
        examples = list.filter((one) => one.isShown).slice(0, 3);
      } catch (err) {
        app.log.warn({ err }, "Could not load setting examples for /about");
      } finally {
        clearTimeout(timer);
      }
    }
    return sendPublicPage(reply, config, {
      path: "/about",
      title: "About Manytowns",
      headline: "Create a setting many worlds can share.",
      lead: "Manytowns is an engine for roleplaying in a browser. You shape the look, lore and rules. Local teams host their own worlds in your setting.",
      actions,
      heroAside: STYLE + fire,
      body:
        SEAM +
        voiceDemo +
        SEAM +
        settingRules +
        SEAM +
        connectedWorlds +
        creator +
        (directory ? SEAM + settingExamples(examples) + SEAM : "") +
        play +
        more(config),
      script: `${FIRE_SCRIPT_SOURCE} ${VOICE_SCRIPT_SOURCE}`,
      audioFiles: DEMO_AUDIO_FILES,
      linkPicture: {
        file: "about/link.png",
        alt: "People talking round a campfire in a small pixel town",
      },
      cache: directory ? "no-store" : "public, max-age=300",
    });
  });
}
