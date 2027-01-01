/** A setting-owned invitation, with product evidence and an on-site inquiry path. */
import type { SettingPageImage, SettingPageProfile } from "../setting-page-profile.ts";
import { esc } from "./_layout.ts";
import type { PublicPage } from "./public-page.ts";
import { settingAppearance, settingFonts, settingNotice } from "./setting-presentation.ts";
import type { Setting } from "./world-lists.ts";

/** Shared by the invitation and its inquiry pages. No setting supplies CSS or HTML. */
export const SETTING_PROFILE_STYLE = `<style>
  body.page-sheet:has(.setting-profile){max-width:1248px;padding-inline:24px}
  .top-profile{container:profile-hero/inline-size;min-height:0;padding:1.25rem max(24px,calc(50vw - 600px)) 3rem;gap:2.25rem;margin-bottom:0}
  .top-profile::before{display:none}
  .top-profile::after{background:radial-gradient(ellipse at 85% 50%,var(--do-amber-wash),transparent 65%)}
  .top-profile .top-grid{display:grid;grid-template-columns:minmax(0,.92fr) minmax(0,1.08fr);gap:2.75rem;align-items:center;width:100%}
  .top-profile .top-copy,.top-profile .top-aside{min-width:0}
  .top-profile .login-logo{max-width:min(18rem,100%);width:auto;max-height:5.5rem;margin:0 0 1.5rem;object-fit:contain;object-position:left;image-rendering:auto}
  .top-profile .public-identity-name{color:var(--do-dim);font-size:.85rem;margin-bottom:1rem}
  .top-profile .public-eyebrow{font:700 .8rem/1.5 var(--font-body);letter-spacing:.06em;color:var(--do-amber);margin:0 0 .85rem;max-width:36rem}
  .top-profile h1{font-size:clamp(2.1rem,3.3vw,3.15rem);line-height:1.1;letter-spacing:-.02em;text-wrap:balance;overflow-wrap:anywhere;margin:0 0 1rem}
  .top-profile .lead{max-width:37rem;font-size:1.0625rem;line-height:1.65;overflow-wrap:anywhere;margin:0 0 1.4rem}
  .profile-actions{display:flex;gap:.7rem;align-items:center;flex-wrap:wrap}
  .profile-actions .btn{min-height:44px;padding:.8rem 1.1rem;text-align:center;font-size:1rem;line-height:1.4;white-space:normal}
  .profile-actions .profile-jump{padding:.7rem 0;font-size:.95rem;text-decoration:underline;text-underline-offset:.2em}
  .top-profile .profile-assurance{font-size:.85rem;line-height:1.5;color:var(--do-dim);max-width:36rem;margin:.9rem 0 0}
  .top-profile .profile-player-link{font-size:.875rem;color:var(--do-dim);margin:1rem 0 0;max-width:36rem}
  .profile-player-link a{text-decoration:underline;text-underline-offset:.15em}
  .profile-picture{margin:0;min-width:0;background:var(--do-black);border:1px solid var(--do-line-2);box-shadow:6px 6px 0 var(--do-black)}
  .profile-picture>a{display:block}
  .profile-picture img{display:block;width:100%;height:auto;image-rendering:auto}
  .profile-picture figcaption{display:flex;justify-content:space-between;gap:.5rem 1rem;align-items:baseline;padding:.8rem 1rem;font-size:.8rem;line-height:1.5;color:var(--do-dim);overflow-wrap:anywhere}
  .profile-picture figcaption a{flex-shrink:0;color:var(--do-ink);text-decoration:underline;text-underline-offset:.15em}
  .setting-profile{container:profile-content/inline-size;font-size:1rem;line-height:1.65;overflow-wrap:anywhere}
  .setting-profile a:not(.btn){text-decoration:underline;text-underline-offset:.18em}
  .setting-profile section{margin:0;padding:3rem 0;border-top:1px solid var(--do-line)}
  .setting-profile h2{font-size:clamp(1.8rem,2.7vw,2.5rem);line-height:1.15;text-wrap:balance;max-width:40rem;margin:0 0 1.5rem}
  .setting-profile h3{font:700 1.25rem/1.35 var(--font-body);color:var(--do-ink);margin:0 0 .7rem;text-wrap:balance}
  .setting-profile p{margin:0 0 1rem}
  .setting-profile .profile-kicker{font-size:.8rem;letter-spacing:.08em;font-weight:700;text-transform:uppercase;color:var(--do-dim);margin:0 0 .7rem}
  .profile-flow{display:flex;gap:0;flex-wrap:wrap;margin:0 0 2.5rem;padding:0;list-style:none}
  .profile-flow li{flex:1 1 13rem;min-width:0;display:flex;gap:.65rem;align-items:baseline;padding:.8rem 1rem .8rem 0;border-bottom:2px solid var(--do-line-2);font-size:.9rem;line-height:1.5}
  .profile-flow a{color:var(--do-ink)}
  .profile-flow span,.profile-step-number{font-family:var(--font-display);color:var(--do-amber)}
  .profile-flow span{flex:0 0 auto;min-width:2ch;white-space:nowrap}
  .profile-proof{display:grid;gap:3.5rem}
  .profile-proof article{display:grid;grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr);align-items:center;gap:3rem}
  .profile-proof article:nth-child(even) .profile-proof-copy{order:2}
  .profile-proof article:nth-child(even){grid-template-columns:minmax(0,1.2fr) minmax(0,.8fr)}
  .profile-proof article:nth-child(even) .profile-picture{order:1}
  .profile-proof .profile-step-number{display:block;font-size:1.1rem;margin-bottom:.7rem}
  .profile-proof-copy{min-width:0;max-width:35rem}
  .profile-proof-copy p{margin:0;color:var(--do-ink)}
  .profile-proof article:has(.profile-proof-copy:only-child){display:block;padding:1.5rem;border-left:2px solid var(--do-amber);background:var(--do-panel)}
  .profile-facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1.75rem 3rem;margin:0;padding:0;list-style:none}
  .profile-facts li{border-top:2px solid var(--do-line-2);padding-top:1.2rem;min-width:0}
  .profile-facts h3{color:var(--do-amber);font-size:1.1rem}
  .profile-facts p{margin:0;max-width:36rem}
  .profile-faq{display:grid;grid-template-columns:minmax(0,.6fr) minmax(0,1fr);gap:3rem}
  .profile-faq details{border-bottom:1px solid var(--do-line);padding:0 0 1rem;margin-bottom:1rem}
  .profile-faq summary{font-weight:700;color:var(--do-ink);padding:.4rem 0;cursor:pointer}
  .profile-faq details p{margin:.7rem 0 0;max-width:42rem}
  .profile-inquiry{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2rem;align-items:center;background:var(--do-panel);border-top:2px solid var(--do-amber)!important;padding:2rem!important;margin:0 0 2.5rem!important}
  .profile-inquiry h2{margin-bottom:.8rem}
  .profile-inquiry p{max-width:42rem;margin-bottom:0}
  .profile-inquiry .btn{max-width:22rem}
  .setting-profile .profile-network{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:1rem 3rem;align-items:center;padding-top:0;border-top:0}
  .profile-network h2{font:700 1.1rem/1.4 var(--font-body);color:var(--do-ink);margin-bottom:.5rem}
  .profile-network p{max-width:46rem;margin:0;color:var(--do-dim);font-size:.9rem}
  .profile-network>a{font-size:.95rem}
  .profile-credits{border-top:1px solid var(--do-line);padding-top:1.5rem;color:var(--do-dim);font-size:.85rem}
  .profile-credits .notice p{margin:0 0 .5rem}
  .profile-credits summary{cursor:pointer;color:var(--do-ink);padding:.35rem 0;text-decoration:underline}
  .profile-credits .fonts{margin-top:1rem}
  .setting-profile a:focus-visible,.top-profile a:focus-visible,.setting-profile summary:focus-visible{outline:var(--focus-ring);outline-offset:4px}
  .setting-profile [id]{scroll-margin-top:1.5rem}
  @container profile-hero (max-width:48rem){.top-profile .top-grid{grid-template-columns:minmax(0,1fr);gap:2rem}.top-profile .top-copy{max-width:44rem}.top-profile .top-aside{max-width:48rem}}
  @container profile-content (max-width:42rem){
    .profile-proof article,.profile-proof article:nth-child(even),.profile-faq,.profile-inquiry,.setting-profile .profile-network{grid-template-columns:minmax(0,1fr);gap:1.25rem}
    .profile-proof article:nth-child(even) .profile-proof-copy,.profile-proof article:nth-child(even) .profile-picture{order:initial}
    .profile-facts{grid-template-columns:minmax(0,1fr);gap:1.5rem}
    .profile-inquiry{padding:20px!important}.profile-proof{gap:2.5rem}.profile-flow li{flex-basis:45%}
  }
  @media(max-width:600px){
    body.page-sheet:has(.setting-profile){padding-inline:16px}
    .top-profile{padding:.75rem 16px 2rem;gap:1.25rem}
    .top-profile nav{font-size:.875rem;gap:.25rem 1rem}
    .top-profile::after{height:auto;bottom:0}
    .top-profile .login-logo{margin:0 0 1rem;max-width:min(13rem,100%);max-height:3.5rem}
    .top-profile h1{font-size:2.15rem}.top-profile .lead{font-size:1rem}
    .profile-actions{gap:.5rem 1rem}.profile-actions .btn{flex:1 1 auto}
    .profile-picture{box-shadow:4px 4px 0 var(--do-black)}
    .profile-picture figcaption{flex-wrap:wrap;padding:.7rem .8rem}
    .setting-profile section{padding-block:2rem}.profile-flow{margin-bottom:2rem}
    .profile-flow li{flex-basis:100%;padding-block:.65rem}
  }
</style>`;

const text = (value: string): string => esc(value).replaceAll("\n", "<br>");

const picture = (image: SettingPageImage, eager = false): string => {
  const destination = esc(image.fullSrc ?? image.src);
  const label = image.fullSrc ? "Full image" : "View image";
  const description = image.fullSrc ? "View full image" : "View image";
  return `<figure class="profile-picture"><a href="${destination}" aria-label="${description}: ${esc(image.alt)}"><img src="${esc(image.src)}" alt="${esc(image.alt)}"${image.width && image.height ? ` width="${image.width}" height="${image.height}"` : ""}${eager ? ' fetchpriority="high"' : ' loading="lazy"'}></a><figcaption><span>${text(image.caption)}</span><a href="${destination}">${label}</a></figcaption></figure>`;
};

export function profilePicturesFrom(setting: Setting, page: SettingPageProfile): string[] {
  const images = [page.hero, ...page.proof.flatMap((step) => (step.image ? [step.image] : []))];
  return [
    ...new Set([
      ...settingAppearance(setting).picturesFrom,
      ...images.filter(({ src }) => !src.startsWith("/")).map(({ src }) => new URL(src).origin),
    ]),
  ];
}

export function settingProfilePage(setting: Setting, page: SettingPageProfile): PublicPage {
  const art = settingAppearance(setting);
  const fonts = settingFonts([setting]);
  const path = `/settings/${setting.setting}` as const;
  const contact = `${path}/contact`;
  const siteLink = setting.site
    ? `<p class="profile-player-link"><a href="${esc(setting.site)}" rel="noopener">${esc(setting.siteWords ?? `Visit ${setting.name}`)}</a></p>`
    : "";
  return {
    path,
    title: `${setting.name} for game organizers`,
    headline: page.headline,
    eyebrow: page.audience,
    lead: text(page.lead),
    identity: { name: setting.name, logo: art.logo },
    variant: "profile",
    heroAside: picture(page.hero, true),
    actions: `<div class="profile-actions"><a class="btn btn-primary" href="${contact}">${esc(page.inquiry.button)}</a><a class="profile-jump" href="#in-play">See the mechanics and staff tools</a></div>${page.inquiry.note ? `<p class="profile-assurance">${esc(page.inquiry.note)}</p>` : ""}${siteLink}`,
    body: `${SETTING_PROFILE_STYLE}${fonts.style}<div class="setting-profile">
      <section id="in-play" aria-labelledby="in-play-title"><p class="profile-kicker">Inside the game</p><h2 id="in-play-title">See the game and staff tools at work.</h2>
        <ol class="profile-flow">${page.proof.map((step, i) => `<li><span aria-hidden="true">${String(i + 1).padStart(2, "0")}</span><a href="#proof-${i + 1}">${esc(step.title)}</a></li>`).join("")}</ol>
        <div class="profile-proof">${page.proof.map((step, i) => `<article id="proof-${i + 1}"><div class="profile-proof-copy"><span class="profile-step-number" aria-hidden="true">${String(i + 1).padStart(2, "0")}</span><h3>${esc(step.title)}</h3><p>${text(step.text)}</p></div>${step.image ? picture(step.image) : ""}</article>`).join("")}</div>
      </section>
      <section aria-labelledby="fit-title"><p class="profile-kicker">For your game</p><h2 id="fit-title">What to plan for your group.</h2><ul class="profile-facts">${page.facts.map((fact) => `<li><h3>${esc(fact.title)}</h3><p>${text(fact.text)}</p></li>`).join("")}</ul></section>
      ${page.faq.length ? `<section class="profile-faq" aria-labelledby="questions-title"><div><p class="profile-kicker">Before you commit</p><h2 id="questions-title">Questions worth asking.</h2></div><div>${page.faq.map((faq) => `<details><summary>${esc(faq.question)}</summary><p>${text(faq.answer)}</p></details>`).join("")}</div></section>` : ""}
      <section class="profile-inquiry" aria-labelledby="inquiry-title"><div><h2 id="inquiry-title">${esc(page.inquiry.title)}</h2><p>${text(page.inquiry.text)}</p></div><div class="profile-actions"><a class="btn btn-primary" href="${contact}">${esc(page.inquiry.button)}</a></div></section>
      ${page.network ? `<section class="profile-network" aria-labelledby="network-title"><div><h2 id="network-title">${esc(page.network.title)}</h2><p>${text(page.network.text)}</p></div><a href="${path}/network">${esc(page.network.button)}</a></section>` : ""}
      ${siteLink}
      ${art.home ? `<p class="profile-player-link">Here to play? <a href="${esc(art.home)}/worlds" rel="noopener">Find a world</a>, or use your group’s invitation.</p>` : ""}
      <div class="profile-credits">${settingNotice(setting.notice, setting.name)}${fonts.licenses}</div>
    </div>`,
    picturesFrom: profilePicturesFrom(setting, page),
    linkPicture: { url: page.hero.src, alt: page.hero.alt },
    cache: "no-store",
  };
}
