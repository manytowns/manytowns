/** A published setting's invitation to the people who run a chapter, troupe or campaign. */
import { THEME_URL } from "../theme.ts";
import { esc } from "./_layout.ts";
import { SEAM, type PublicPage } from "./public-page.ts";
import { settingAppearance, settingFonts, settingNotice } from "./setting-presentation.ts";
import { settingProfilePage } from "./setting-profile-page.ts";
import type { Setting } from "./world-lists.ts";

const SERVER_GUIDE = "https://github.com/manytowns/manytowns/blob/main/docs/running.md";

const STYLE = `<style>
  body.page-sheet:has(.setting-page){max-width:1200px;padding-inline:16px}
  .top-setting{container:setting-hero/inline-size;min-height:0;padding:1.25rem max(16px,calc(50vw - 584px)) 2.5rem;gap:1.75rem}
  .top-setting::before{display:none}
  .top-setting::after{background:radial-gradient(ellipse at 88% 30%,var(--do-panel-2),transparent 65%)}
  .top-setting .top-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:3rem;align-items:center;width:100%}
  .top-setting .top-copy{min-width:0}
  .top-setting .login-logo{margin:0 0 1.2rem;max-width:min(18rem,100%);max-height:6rem;width:auto;object-fit:contain;object-position:left;image-rendering:auto}
  .top-setting .public-identity-name{margin-bottom:.75rem;color:var(--do-dim);font-size:.85rem}
  .top-setting h1{font-family:var(--setting-font,var(--font-display));font-size:clamp(2rem,3.5vw,3rem);line-height:1.12;overflow-wrap:anywhere;margin:0 0 .75rem}
  .top-setting .lead{max-width:34rem;font-size:1.0625rem;line-height:1.5;overflow-wrap:anywhere}
  .setting-intro{max-width:34rem;margin:.9rem 0 1rem;font-size:1.0625rem;color:var(--do-ink)}
  .setting-actions{display:flex;flex-wrap:wrap;gap:.65rem;align-items:center}
  .setting-actions .btn{padding:.65rem .9rem;text-align:center;min-height:44px}
  .setting-status{margin:1rem 0 0;font-size:.875rem;color:var(--do-dim)}
  .setting-status strong{color:var(--do-ink)}
  .setting-art{margin:0;border:1px solid var(--do-line);background:var(--do-black);box-shadow:8px 8px 0 var(--do-black)}
  .setting-art-scene{position:relative}
  .setting-art picture,.setting-art img{display:block;width:100%}
  .setting-art img{height:auto;aspect-ratio:5/4;object-fit:cover;image-rendering:auto}
  .setting-art-front{position:absolute;inset:0;pointer-events:none}
  .setting-art-front img{height:100%}
  .setting-art-front.phone-only{display:none}
  .setting-art figcaption{padding:.7rem 1rem;font-size:.8rem;color:var(--do-dim);background:var(--do-black)}
  .setting-art-blank{display:flex;align-items:center;justify-content:center;min-height:18rem;padding:2rem;text-align:center;background:linear-gradient(145deg,var(--do-panel),var(--do-black));color:var(--do-ink)}
  .setting-art-blank p{max-width:22rem;font-size:1.25rem;font-family:var(--font-display);color:var(--do-amber)}
  .setting-art-blank span{display:block;margin-top:1rem;font:400 1rem/1.5 var(--font-body);color:var(--do-ink)}
  .setting-page{container:setting-content/inline-size;font-size:1rem;line-height:1.6;overflow-wrap:anywhere}
  .setting-page a:not(.btn),.top-setting .setting-status a{text-decoration:underline;text-underline-offset:.15em}
  .setting-page p{margin-bottom:.85rem}
  .setting-page section{margin-bottom:3.5rem}
  .setting-page h2{font-size:clamp(1.8rem,3vw,2.25rem);line-height:1.15;text-wrap:balance}
  .setting-page h3{font-size:1.1rem;line-height:1.4;color:var(--do-amber);margin-bottom:.4rem}
  .setting-page .kicker{font-size:.8rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--do-dim);margin-bottom:.75rem}
  .setting-page .notice{font-size:.85rem;line-height:1.55;color:var(--do-dim);overflow-wrap:anywhere;white-space:pre-line}
  .setting-page .setting-notice{border-left:2px solid var(--do-line);padding-left:1rem;margin-bottom:2.5rem}
  .setting-page .setting-split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:3rem;align-items:center}
  .setting-page .setting-split>div{min-width:0}
  .setting-page .setting-split p{max-width:36rem}
  .setting-room{position:relative;margin:0;padding:0 2.5rem 2rem 0}
  .setting-room .room{display:block;width:100%;height:auto;image-rendering:pixelated;border:1px solid var(--do-line)}
  .setting-room .letter{position:absolute;width:40%;height:auto;right:0;bottom:1rem;rotate:-8deg;image-rendering:pixelated;filter:drop-shadow(4px 5px 0 var(--do-black))}
  .setting-example{font-size:.8rem;line-height:1.5;color:var(--do-dim);margin-top:.7rem;max-width:34rem}
  .world-plan{padding:1.5rem;background:var(--do-panel);border:1px solid var(--do-line);min-width:0}
  .world-plan .setting-root{text-align:center;max-width:23rem;margin:0 auto;padding:.85rem 1rem;background:var(--do-black);border:1px solid var(--do-line-2);overflow-wrap:anywhere}
  .world-plan .setting-root strong{display:block;color:var(--do-amber);font-size:1.1rem}
  .world-plan .setting-root span{font-size:.875rem;color:var(--do-dim)}
  .world-plan .world-branch{width:1px;height:1.5rem;margin:0 auto;background:var(--do-line-2)}
  .world-plan .your-world{padding:1.25rem;border:2px solid var(--do-amber);background:var(--do-black)}
  .world-plan .your-world strong{font-family:var(--font-display);font-size:1.3rem;color:var(--do-amber)}
  .world-plan .your-world p{margin:.3rem 0 0}
  .world-plan .your-world small{display:block;color:var(--do-dim);font-size:.85rem;margin-top:.6rem}
  .world-plan .world-visit{display:flex;align-items:center;justify-content:center;gap:.75rem;margin-top:1rem;padding-top:1rem;border-top:1px dashed var(--do-line-2);font-size:.875rem;text-align:center;flex-wrap:wrap}
  .world-plan .world-visit span{color:var(--do-dim)}
  .world-plan .world-visit strong{color:var(--do-ink)}
  .setting-decisions{margin:1rem 0 1.25rem;display:grid;grid-template-columns:6rem minmax(0,1fr);gap:.5rem .75rem}
  .setting-decisions dt{font-weight:700;color:var(--do-amber)}
  .setting-decisions dd{margin:0}
  .setting-page .setting-boundary{margin-top:1.25rem;padding-top:1rem;border-top:1px solid var(--do-line);font-size:.9rem;color:var(--do-dim)}
  .organizer-guide{background:var(--do-panel);padding:2rem;border-top:2px solid var(--do-amber);scroll-margin-top:1rem}
  .organizer-guide>p{max-width:44rem}
  .setting-page .organizer-steps{list-style:decimal;padding-left:1.5rem;margin:1.5rem 0}
  .organizer-steps li{padding-left:.5rem;margin-bottom:1.4rem;max-width:50rem}
  .organizer-steps li::marker{font-weight:700;color:var(--do-amber)}
  .organizer-steps p{margin-bottom:.4rem}
  .setting-reference{display:flex;gap:.4rem 1rem;align-items:center;flex-wrap:wrap;padding-top:1rem;border-top:1px solid var(--do-line);overflow-wrap:anywhere}
  .setting-reference span{font-size:.875rem;color:var(--do-dim)}
  .organizer-steps .setting-reference{border:0;padding-top:.25rem;margin-bottom:.5rem;font-size:.95rem}
  .setting-players{scroll-margin-top:1rem}
  .setting-players .setting-actions{margin:1.25rem 0}
  .setting-players .player-note{font-size:.9rem;color:var(--do-dim);margin-bottom:0}
  .setting-page .fonts{font-size:.85rem;color:var(--do-dim);margin-top:1.5rem}
  .setting-page a:focus-visible{outline:var(--focus-ring);outline-offset:4px}
  @media(max-width:800px){
    .top-setting .top-grid{gap:1.5rem}
    .setting-page .setting-split{gap:1.5rem}
    .setting-decisions{grid-template-columns:5.25rem minmax(0,1fr)}
  }
  @container setting-hero (max-width:45rem){
    .top-setting .top-grid{grid-template-columns:minmax(0,1fr);gap:1.5rem}
  }
  @container setting-content (max-width:40rem){
    .setting-page .setting-split{grid-template-columns:minmax(0,1fr);gap:1.25rem}
    .setting-decisions{grid-template-columns:minmax(0,1fr);gap:.15rem}
    .setting-decisions dd{margin-bottom:.6rem}
    .setting-page .organizer-guide{padding:16px}
    .setting-page .organizer-steps{padding-left:24px}
    .setting-page .organizer-steps li{padding-left:6px}
    .world-plan,.world-plan .setting-root,.world-plan .your-world{padding:12px}
  }
  @media(max-width:600px){
    .top-setting{padding:.75rem 16px 1.5rem;gap:1.25rem;margin-bottom:1.75rem}
    .top-setting::after{height:auto;bottom:0}
    .top-setting nav{gap:.25rem 1rem;font-size:.875rem}
    .top-setting .top-grid{grid-template-columns:minmax(0,1fr);gap:1.5rem}
    .top-setting .login-logo{margin:0 0 .8rem;max-height:4.5rem;max-width:min(14rem,100%)}
    .top-setting h1{font-size:2rem;line-height:1.12}
    .top-setting .lead,.setting-intro{font-size:1rem}
    .setting-intro{margin:.75rem 0 1rem}
    .setting-status{margin:.8rem 0 0}
    .setting-art img{aspect-ratio:16/9}
    .setting-art .authored-phone img{aspect-ratio:auto}
    .setting-art-front.wide-only{display:none}
    .setting-art-front.phone-only{display:block}
    .setting-art-blank{min-height:11rem;padding:1.5rem}
    .setting-art-blank p{font-size:1.15rem}
    .setting-page .setting-split{grid-template-columns:minmax(0,1fr);gap:1.25rem}
    .setting-page section{margin-bottom:2.5rem}
    .setting-room{max-width:30rem;margin:0 auto;padding-right:2rem}
    .setting-page .setting-split:first-of-type .setting-visual{order:2}
    .setting-decisions{grid-template-columns:minmax(0,1fr);gap:.15rem}
    .setting-decisions dd{margin-bottom:.6rem}
    .setting-actions .btn{flex:1 1 auto}
  }
</style>`;

const reference = ({ site, siteWords }: Setting): string =>
  site && siteWords
    ? `<p class="setting-reference"><a href="${esc(site)}" rel="noopener">${esc(siteWords)}</a><span>${esc(new URL(site).host.replace(/^www\./u, ""))}</span></p>`
    : "";

/** Existing catalog data is enough for a truthful guide; it is not a chapter application or setup tool. */
export function settingPage(setting: Setting): PublicPage {
  if (setting.page) return settingProfilePage(setting, setting.page);
  const { name, about, notice } = setting;
  const art = settingAppearance(setting);
  const fonts = settingFonts([setting]);
  const hasReference = Boolean(setting.site && setting.siteWords);
  const foreground = art.front ?? art["phone-front"];
  const foregroundClass = art.front ? (art["phone-front"] ? "" : " wide-only") : " phone-only";
  const artwork = art.scene
    ? `<figure class="setting-art"><div class="setting-art-scene"><picture${art.phone ? ' class="authored-phone"' : ""}>${art.phone ? `<source media="(max-width:600px)" srcset="${esc(art.phone)}">` : ""}<img src="${esc(art.scene)}" alt="Artwork for ${esc(name)}" width="960" height="600"></picture>${foreground ? `<picture class="setting-art-front${foregroundClass}" aria-hidden="true">${art.phone && art["phone-front"] ? `<source media="(max-width:600px)" srcset="${esc(art["phone-front"])}">` : ""}<img src="${esc(foreground)}" alt="" width="960" height="600"></picture>` : ""}</div><figcaption>Explore the setting. Make a place for your own group.</figcaption></figure>`
    : `<div class="setting-art setting-art-blank"><p>Your group brings the people.<span>Start with the setting’s game, then shape a world for their stories.</span></p></div>`;
  const availability = art.home
    ? `<p class="setting-status">Looking to play? <a href="#players">Find a world.</a></p>`
    : `<p class="setting-status"><strong>World list coming soon.</strong> ${hasReference ? '<a href="#players">Looking to play?</a>' : "Already invited? Use your host’s link."}</p>`;
  return {
    path: `/settings/${setting.setting}`,
    title: `${name}: run a game for your group`,
    headline: name,
    lead: about
      ? esc(about).replaceAll("\n", "<br>")
      : "Explore this setting and what to arrange before running a world for your group.",
    identity: { name, logo: art.logo },
    variant: "setting",
    heroAside: artwork,
    actions: `<p class="setting-intro">For a chapter, troupe or campaign: a place to gather between sessions, run by your own team.</p>
      <div class="setting-actions"><a class="btn btn-primary" href="#organizers">How to run a group</a></div>${availability}`,
    body: `${STYLE}${fonts.style}${art.fontName && !setting.look.isFontForMark ? `<style>.top-setting{--setting-font:'${art.fontName}'}</style>` : ""}
      <div class="setting-page">
      ${notice ? `<aside class="setting-notice" aria-label="Setting notice">${settingNotice(notice)}</aside>` : ""}
      ${SEAM}
      <section class="setting-split" aria-labelledby="between-gatherings">
        <div class="setting-visual"><figure class="setting-room"><img class="room" src="${THEME_URL}/about/homes.webp" alt="A small furnished room with a bed, rug and bookcase" width="494" height="309"><img class="letter" src="${THEME_URL}/about/letters.webp" alt="A letter closed with a red wax seal" width="392" height="245"></figure><p class="setting-example">Manytowns example. Each setting and host chooses its spaces and tools.</p></div>
        <div><p class="kicker">Between gatherings</p><h2 id="between-gatherings">A place to come back to.</h2>
          <p>In this Manytowns example, staff leave a sealed letter in the meeting room after an event. Players return during the week, read it and decide who to tell.</p>
          <p>Give your group familiar rooms, nearby conversation and staff-led scenes between gatherings. Your setting and host choose which tools to use.</p>
          <p class="setting-boundary">The setting’s game supplies its rules. Event mechanics and house-rule choices depend on what it supports; changes can need a developer.</p></div>
      </section>
      ${SEAM}
      <section class="setting-split" aria-labelledby="your-world">
        <div><p class="kicker">Your world, within this setting</p><h2 id="your-world">Your team runs the gathering.</h2>
          <p>Start with the setting’s game. Build your group’s spaces, choose your staff and run your own scenes.</p>
          <dl class="setting-decisions"><dt>Official?</dt><dd>The setting’s staff decide which worlds they recognize.</dd><dt>Listed?</dt><dd>You choose whether your world is listed for others to find.</dd><dt>Visitors?</dt><dd>You choose which worlds’ players may visit, and any password or invitation they need.</dd></dl>
          <p>Public worlds in the same setting find one another. Being listed does not mean the door is open.</p>
          <p class="setting-boundary">Visitor controls apply to people arriving from other worlds. Your own players follow your world’s sign-in. Visitors bring their name and look where the art is supported; sheets, belongings and progress stay at home.</p></div>
        <div class="world-plan" aria-label="Example relationship between a setting and your group’s world">
          <div class="setting-root"><strong>${esc(name)}</strong><span>The setting’s game and organizing requirements</span></div><div class="world-branch" aria-hidden="true"></div>
          <div class="your-world"><strong>Your group’s world</strong><p>Your spaces · Your staff · Your scenes</p><small>Your team hosts and maintains its server.</small></div>
          <div class="world-visit"><strong>Other listed worlds</strong><span>Visits when the hosts allow them</span></div>
          <p class="setting-example">An example, not a list of worlds. Ask the setting’s makers what carries weight in their wider game.</p>
        </div>
      </section>
      ${SEAM}
      <section class="organizer-guide" id="organizers" aria-labelledby="organizer-heading">
        <p class="kicker">For game runners</p><h2 id="organizer-heading">What to arrange first.</h2>
        <p>Start with ${esc(name)}’s game and its makers’ guidance.</p>
        <ol class="organizer-steps"><li><h3>Agree on the game.</h3><p>Ask your chapter lead or the setting’s staff which game package and setup guide your group should use. Confirm permissions, chapter requirements, official recognition and what counts in the wider game.</p>${reference(setting) || '<p class="setting-reference"><span>No setting website or setup link is listed here yet.</span></p>'}</li>
          <li><h3>Choose who keeps it running.</h3><p>Your team needs a server and someone to maintain it. Agree who handles updates, backups and player support.</p><a href="${SERVER_GUIDE}" rel="noopener">Read the hosting and maintenance guide</a></li>
          <li><h3>Make the first place to meet.</h3><p>Use the setting’s maps and tools to build your group’s spaces. Pick staff, invite your players and decide whether to list the world or welcome visitors.</p></li></ol>
        <p class="setting-boundary">The server guide explains the engine. Get this setting’s game and its setup instructions from its makers.</p>
      </section>
      <section class="setting-players" id="players" aria-labelledby="player-heading">
        <p class="kicker">Looking to play?</p><h2 id="player-heading">${art.home ? "Find a world for your character." : "World list coming soon."}</h2>
        ${art.home ? `<p>Browse the setting’s listed worlds. Each host decides who can enter; a world may need a password or invitation.</p><div class="setting-actions"><a class="btn btn-primary" href="${esc(art.home)}/worlds" rel="noopener">See this setting’s worlds</a><a class="btn" href="${esc(art.home)}" rel="noopener">Visit the setting’s home</a></div>` : `<p>No world-list address has been published here for ${esc(name)} yet.${hasReference ? " The setting’s own links may offer other ways to play." : ""}</p>`}
        ${reference(setting)}<p class="player-note">Already have a group? Use your host’s address or invitation.</p>
      </section>${fonts.licenses}</div>`,
    picturesFrom: art.picturesFrom,
    ...(art.scene ? { linkPicture: { url: art.scene, alt: `Artwork for ${name}` } } : {}),
    cache: "no-store",
  };
}
