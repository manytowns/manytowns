/**
 * What Manytowns is: a scene in a town, what comes with it, the first steps, what a setting adds, and
 * how to run a town of your own. It is /about on the game's own address, for anybody. It is also the front page for whoever
 * isn't signed in (rpgjs/src/entries/node.ts). A game asks for it with
 * `site.hasAboutPage`. Which settings there are is on a page of its own (world-lists.ts), so that this one
 * stays as it is when one is added.
 *
 * Its pictures are in packages/theme/manytowns/about. When the engine gains something players can do,
 * it gets its line in MANYTOWNS_HAS.
 */
import type { FastifyInstance } from "fastify";
import type { ApiConfig } from "../config.ts";
import { THEME_URL } from "../theme.ts";
import { esc } from "./_layout.ts";
import { creditsUrl, hasSettingsPage, SEAM, sendPublicPage } from "./public-page.ts";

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

/**
 * What is said in the scene at the fire, over evening.webp. It ends where the reader would speak. `at` is
 * where in that picture somebody stands (STYLE), and `side` is where their words go on a computer.
 */
const SCENE: readonly { at: string; side: "left" | "right"; who: string; says: string }[] = [
  { at: "otis", side: "left", who: "Otis", says: "The mill light was on again." },
  { at: "robin", side: "right", who: "Robin", says: "Nobody has lived there for years." },
  { at: "sami", side: "left", who: "Sami", says: "And that door is always locked." },
  { at: "marta", side: "right", who: "Old Marta", says: "Then somebody here has the key." },
];

/** The blank game, made to be copied. Its README has the steps. */
const RUN_YOUR_OWN = "https://github.com/manytowns/anytown";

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
      Whisper is for one person. To talk aloud, turn on your microphone.`,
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
  /** How wide its picture is on a computer. Three small ones, or two halves, fill a row. */
  size?: "half" | "third" | "wide";
}

const BUILDER = picture("builder.webp", "A town in the map builder, seen from above", 632, 395);

/** What the engine brings, by what a player would look for. The ones with a picture come first. */
const MANYTOWNS_HAS: readonly Feature[] = [
  {
    name: "Look how you like",
    about: "Hundreds of faces, hairstyles and clothes to mix, and a wheelchair.",
    picture: picture("people.webp", "Four characters, one of them in a wheelchair", 360, 225),
    size: "half",
  },
  {
    name: "Have a place of your own",
    about: "Claim an empty house or shop, furnish it, and choose who gets a key.",
    picture: picture("homes.webp", "A small home with a bed, a rug and a bookcase", 494, 309),
    size: "half",
  },
  {
    name: "Game night",
    about:
      "Cards, dice, darts, dominoes, chess, backgammon and more, with others or against the computer. Watch a table, or enter a tournament. Whatever you play for is only pretend.",
    picture: picture(
      "games.webp",
      "Three games: a hand of poker, a dart in a dartboard, and a long line of dominoes",
      1120,
      430,
    ),
    size: "wide",
  },
  {
    name: "Letters",
    about: "Write one, seal it, and hand it over or mail it. A broken seal shows.",
    picture: picture("letters.webp", "An envelope with a red wax seal", 392, 245),
    size: "third",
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
    size: "third",
  },
  {
    name: "Townspeople",
    about: "Some walk their own rounds. Staff can step into any of them.",
    picture: picture("townspeople.webp", "Two townspeople by a campfire", 320, 200),
    size: "third",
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
    size: "wide",
  },
  {
    name: "Werewolf",
    about: "Somebody at the table is lying. The table runs the game, so everybody gets to play.",
  },
  {
    name: "Voice and cameras",
    about: "Louder the closer you are, and muffled through walls.",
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

/** What the engine leaves to a game on purpose (docs/a-game.md), beside what there is without one. */
const A_SETTING_ADDS: readonly [what: string, without: string, within: string][] = [
  ["The story", "You make it up together.", "A world with a past, and its own look."],
  ["Your character", "A name and a look.", "Also a sheet, with skills or classes."],
  ["A fight", "You agree how it goes.", "The rules decide, with or without dice."],
  ["Getting hurt", "Only if you say so.", "Health, healing, and maybe death."],
  ["What you carry", "Papers and keys.", "Also gear, crafting and money."],
  ["A locked door", "Opens for a key or a guest list.", "Can also open for a skill."],
  ["Evenings", "Whoever is around.", "Events to sign up for."],
];

export const aboutUrl = ({ playUrl }: Pick<ApiConfig, "playUrl">): string =>
  new URL("/about", playUrl).href;

const STYLE = `<style>
  .top h1{max-width:24rem;font-size:3.1rem;line-height:.95}
  .top .lead{font-size:1.15rem;line-height:1.5;max-width:24rem}
  .enter{font-size:1.15rem;padding:.7rem 1.6rem}
  .town figure{margin:0}
  .town img{display:block;width:100%;height:auto;border-radius:6px}
  .town li p{color:var(--do-dim-strong)}
  .steps{display:grid;gap:3.5rem;margin-top:2rem}
  .steps li{position:relative;display:grid;grid-template-columns:minmax(0,5fr) minmax(0,6fr);gap:2.5rem;align-items:center}
  .steps li:nth-child(even){grid-template-columns:minmax(0,6fr) minmax(0,5fr)}
  .steps li:nth-child(even)>div{order:2}
  .steps li+li::before{content:"";position:absolute;left:50%;top:-3.1rem;height:2.7rem;border-left:6px dotted var(--do-line-2)}
  .steps b{display:block;font:400 4rem/.75 var(--font-display);color:var(--do-amber);margin-bottom:.9rem}
  .steps h3{font:400 1.7rem/1.1 var(--font-display);margin-bottom:.5rem}
  .steps img{border:1px solid var(--do-line)}
  kbd{display:inline-block;min-width:1.6em;padding:0 .4em;font:700 .85em/1.6 var(--font-body);text-align:center;color:var(--do-ink);
    background:var(--do-panel-2);border:1px solid var(--do-line-2);border-bottom-width:3px;border-radius:4px}
  .has{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:2rem 1.5rem;margin-top:1.5rem}
  .has h3,.also h3{font:400 1.45rem/1.1 var(--font-display);margin:.8rem 0 .25rem}
  .has .half{grid-column:span 3}
  .has .third{grid-column:span 2}
  .has .wide{grid-column:1/-1}
  .has .half img,.has .third img{aspect-ratio:8/5;object-fit:cover}
  .also{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.5rem 2.5rem;margin-top:2rem;padding-top:.75rem!important;border-top:1px solid var(--do-line)}
  .sheet{background:#ead4b0;color:#30232c;border-radius:4px;padding:1.75rem 2rem;box-shadow:0 0 0 1px #30232c,inset 0 0 0 4px #ead4b0,inset 0 0 0 5px #a8875c}
  .sheet table{width:100%;border-collapse:collapse;table-layout:fixed}
  .sheet th,.sheet td{padding:.7rem 1rem .7rem 0;text-align:left;vertical-align:baseline;border:0;border-bottom:1px solid #bd9d70;
    background:none;color:inherit;text-transform:none;letter-spacing:0;font:400 1rem/1.4 var(--font-body)}
  .sheet thead th,.sheet tbody th{font:400 1.35rem/1.1 var(--font-display)}
  .sheet thead td{width:24%}
  .sheet thead th:last-child{width:43%}
  .sheet tbody tr:last-child>*{border-bottom:0}
  .top{margin-bottom:0;min-height:min(33rem,74vh);padding-bottom:2.2rem}
  .top .actions,.night .actions{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center}
  .second{padding:.7rem 1.3rem;font-size:1.05rem;color:var(--do-ink);background:color-mix(in srgb,var(--do-bg) 70%,transparent)}
  .top .facts{max-width:none;color:var(--do-dim-strong);font-size:.95rem}
  .scene{margin:0 calc(50% - 50vw) 4rem!important;overflow:hidden;view-timeline:--scene}
  .stage{position:relative;width:min(100%,1440px);margin:0 auto;aspect-ratio:1120/460;
    background:linear-gradient(180deg,var(--do-bg),transparent 12%,transparent 82%,var(--do-bg)),url("${THEME_URL}/about/evening.webp") 0 0/100% 100%}
  @media(min-width:1441px){.stage{mask:linear-gradient(90deg,transparent,#000 12%,#000 88%,transparent)}}
  .say{position:absolute;margin:0;max-width:15rem;padding:.5rem .8rem;background:#ead4ad;color:#1f1b2c;border:2px solid #1f1b2c;border-radius:8px;line-height:1.35}
  .say::after{content:"";position:absolute;top:50%;width:10px;height:10px;background:inherit;border:solid #1f1b2c;border-width:2px 2px 0 0}
  .say.left{transform:translate(-100%,-50%)}
  .say.right{transform:translate(0,-50%)}
  .say.left::after{right:-7px;transform:translateY(-50%) rotate(45deg)}
  .say.right::after{left:-7px;transform:translateY(-50%) rotate(225deg)}
  .say span{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
  .otis{left:46.6%;top:40%}
  .robin{left:65.8%;top:30%}
  .sami{left:42.4%;top:71%}
  .marta{left:65.4%;top:72%}
  .you{position:absolute;left:51.35%;top:8.8%;transform:translate(-50%,-50%);padding:.12rem .7rem;border-radius:4px;background:var(--do-amber);color:var(--do-on-amber);font-weight:700}
  .turn{display:grid;justify-items:center;gap:1rem;padding:.5rem 1rem 0;text-align:center}
  .turn h2{font-size:2.6rem;margin:0}
  .turn a{display:flex;align-items:center;gap:1rem;width:min(34rem,100%);padding:.5rem .5rem .5rem 1.1rem;background:var(--do-panel);
    border:2px solid var(--do-amber);border-radius:8px;text-decoration:none;color:var(--do-dim-panel);font-size:1.1rem;text-align:left}
  .turn a span{flex:1;padding-left:.4rem;border-left:2px solid var(--do-amber)}
  .turn a b{padding:.55rem 1.2rem;border-radius:5px;background:var(--do-amber);color:var(--do-on-amber)}
  .turn a:hover b{background:var(--do-amber-hover)}
  /* They speak one after another as the page is scrolled. Where a browser can't do that, all of it is there. */
  @supports(animation-timeline:view()){@media(prefers-reduced-motion:no-preference){
    .say{animation:say linear both;animation-timeline:--scene;animation-range:entry 30% entry 36%}
    .robin{animation-range:entry 46% entry 52%}
    .sami{animation-range:entry 62% entry 68%}
    .marta{animation-range:entry 78% entry 84%}
  }}
  @keyframes say{from{opacity:0}}
  .own{display:grid;grid-template-columns:minmax(0,6fr) minmax(0,5fr);gap:2.5rem;align-items:center}
  .own p{margin-bottom:1rem}
  .night{position:relative;margin:4.5rem calc(50% - 50vw) 0!important;display:grid;justify-items:center;gap:1.25rem;text-align:center}
  .night .actions{justify-content:center}
  .night::after{content:"";width:100%;height:max(460px,41vw);background:linear-gradient(180deg,var(--do-bg),transparent 25%,transparent 75%,var(--do-bg)),
    url("${THEME_URL}/sign-in.webp") 50% 100%/cover;image-rendering:pixelated}
  .night h2{font-size:2.6rem;margin:0}
  @media(max-width:800px){
    .stage{left:50%;width:1072px;margin:0 0 0 -589px}
    .say{width:max-content;max-width:8.4rem;padding:.35rem .6rem;font-size:.92rem;line-height:1.25}
    .say.left,.say.right{transform:translate(-50%,-100%)}
    .say.left::after,.say.right::after{inset:auto auto -7px 50%;transform:translateX(-50%) rotate(135deg)}
    .otis{left:43.7%;top:27%;width:7.8rem}
    .say.otis::after{left:92%}
    .robin{left:62.3%;top:16.5%}
    .sami{left:44.6%;top:58%}
    .marta{left:62.6%;top:58%}
  }
  @media(max-width:389px){
    .stage{width:880px;margin-left:-483px}
    .say{max-width:7.2rem;font-size:.8rem}
    .otis{width:6.5rem}
    .robin,.marta{max-width:8.2rem}
    .robin{margin-left:.4rem}
    .turn a{gap:.5rem;padding-left:.7rem;font-size:1rem}
    .turn a b{padding-inline:.9rem}
    .you{padding:.1rem .4rem;font-size:.8rem}
  }
  @media(max-width:600px){
    .top{min-height:0;padding-bottom:1.25rem}
    .top::before,.top::after{height:17rem}
    .top .login-logo{margin-top:7rem;width:200px}
    .top h1{font-size:2.6rem}
    .top .btn{width:100%;text-align:center}
    .turn h2{font-size:2.1rem}
    .steps{gap:3rem}
    .steps li,.steps li:nth-child(even){grid-template-columns:minmax(0,1fr);gap:1rem}
    .steps li>div,.steps li:nth-child(even)>div{order:2;display:grid;grid-template-columns:auto minmax(0,1fr);gap:0 1rem}
    .steps li+li::before{top:-2.6rem;height:2.2rem}
    .steps b{grid-row:span 2;margin:0}
    .has .half,.has .third{grid-column:1/-1}
    .also,.own{grid-template-columns:minmax(0,1fr);gap:1rem 0}
    .sheet{padding:1rem 1.25rem}
    .sheet thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
    .sheet tr{display:block;padding:.8rem 0;border-bottom:1px solid #bd9d70}
    .sheet tbody tr:last-child{border:0}
    .sheet tbody th,.sheet td{display:block;padding:0;border:0}
    .sheet tbody th{margin-bottom:.3rem}
    .sheet td::before{content:attr(data-in) ": ";font-weight:700}
    .night{margin-top:3rem!important}
    .night::after{height:380px}
  }
</style>`;

const show = ({ file, alt, width, height }: Picture): string =>
  `<img src="${THEME_URL}/about/${file}" alt="${esc(alt)}" width="${width}" height="${height}" loading="lazy">`;

const step = ({ title, says, picture: shown }: Step, at: number): string =>
  `<li><div><b aria-hidden="true">${at + 1}</b><h3>${esc(title)}</h3><p>${says}</p></div>${show(shown)}</li>`;

const feature = ({ name, about, picture: shown, size }: Feature): string =>
  `<li${size ? ` class="${size}"` : ""}>${shown ? show(shown) : ""}<div><h3>${esc(name)}</h3><p>${esc(about)}</p></div></li>`;

const ANY_TOWN = "In any town";
const IN_A_SETTING = "In a setting";

const compared = `<div class="sheet"><table>
  <thead><tr><td></td><th scope="col">${ANY_TOWN}</th><th scope="col">${IN_A_SETTING}</th></tr></thead>
  <tbody>${A_SETTING_ADDS.map(
    ([what, without, within]) =>
      `<tr><th scope="row">${esc(what)}</th><td data-in="${ANY_TOWN}">${esc(without)}</td><td data-in="${IN_A_SETTING}">${esc(within)}</td></tr>`,
  ).join("")}</tbody></table></div>`;

const says = ({ at, side, who, says: words }: (typeof SCENE)[number]): string =>
  `<p class="say ${at} ${side}"><span>${esc(who)}: </span>${esc(words)}</p>`;

export function registerAboutRoute(
  app: FastifyInstance,
  config: ApiConfig,
  /** `canTry`: people may come in without an account (game/visitors.ts). */
  { canTry = false }: { canTry?: boolean } = {},
): void {
  // Whoever is signed in already goes straight through the log-in into the town.
  const logIn = config.emailAccounts ? "Log in or sign up" : "Log in to play";
  const enter = `<div class="actions">${
    canTry
      ? `<a class="btn btn-primary enter" href="/try">Try it without an account</a><a class="btn second" href="/login-screen">${logIn}</a>`
      : `<a class="btn btn-primary enter" href="/login-screen">${logIn}</a>`
  }</div>`;
  const facts = `<p class="facts">${config.isFree ? "Free to play. " : ""}For adults, 18 and over. Nothing to install.</p>`;
  const body = `${STYLE}
    <section class="scene" aria-label="An evening at the fire">
      <div class="stage">${SCENE.map(says).join("")}<span class="you" aria-hidden="true">You</span></div>
      <div class="turn"><h2>The key is in your pocket.</h2>
        <a href="${canTry ? "/try" : "/login-screen"}"><span>What do you say?</span><b>Walk in</b></a></div></section>
    <section id="comes-with-manytowns"><h2>What you can get up to</h2>
      <p>All of it works in every town.</p>
      <ul class="has">${MANYTOWNS_HAS.filter((one) => one.picture)
        .map(feature)
        .join("")}</ul>
      <ul class="also">${MANYTOWNS_HAS.filter((one) => !one.picture)
        .map(feature)
        .join("")}</ul></section>
    ${SEAM}
    <section id="steps"><h2>Your first evening</h2>
      <ol class="steps">${STEPS.map(step).join("")}</ol></section>
    ${SEAM}
    <section id="a-setting-adds"><h2>Some towns have a world and rules</h2>
      <p>A town works fine with nothing but people in it. Some are also part of a setting, a game with a world and
        rules of its own.${hasSettingsPage(config) ? ` <a href="/settings">See the supported settings</a>.` : ""}</p>
      ${compared}</section>
    ${SEAM}
    <section id="run-your-own" class="own">${show(BUILDER)}
      <div><h2>Have a game of your own?</h2>
        <p>Give your players somewhere to meet between events. Draw an old village or a modern street in your
          browser, play its people yourself, and add your own rules, sheets and look.</p>
        <p>Manytowns is free to run for your own players. You need a server, and somebody who is at home with one.</p>
        <a class="btn second" href="${RUN_YOUR_OWN}">Run your own town</a></div></section>
    ${SEAM}
    <section id="our-art"><h2>How our art is made</h2>
      <p>We're a very small team without a budget for custom art. Our characters and most of our maps are drawn from the
        work of artists who share it freely, most of them from the Liberated Pixel Cup. They're named on our
        <a href="${esc(creditsUrl(config))}">Credits page</a>. About a fifth of the props you can put on a map, and most of
        the small pictures on our screens, were made with AI tools. So were our logo, icon and sign-in picture.</p>
      <p>If you're an artist and would like to replace an AI-made piece, we'd love to pay you for it, as funds allow. Write
        to <a href="mailto:${ART_MAIL}">${ART_MAIL}</a> with the piece and your price, and we'll agree on both before you
        start. Your name goes in the credits, and the piece is shared under a free license, like the rest of our art.</p>
      <p>This is about Manytowns itself. Games made with it have art of their own.</p></section>
    <section class="night"><h2>The fire is lit.</h2>${enter}</section>`;

  app.get("/about", async (_request, reply) =>
    sendPublicPage(reply, config, {
      path: "/about",
      title: "About Manytowns",
      headline: "Be somebody else for an evening",
      lead: "Small pixel towns where people meet and play characters, right in your browser.",
      actions: enter + facts,
      body,
      linkPicture: {
        file: "about/link.png",
        alt: "People talking round a campfire in a small pixel town",
      },
      cache: "public, max-age=300",
    }),
  );
}
