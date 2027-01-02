/**
 * The pages anybody can read on the game's own address: /about, /worlds and /settings. Each opens on the
 * picture and logo that people see where they log in, with the way to the others under it.
 */
import type { FastifyReply } from "fastify";
import type { ApiConfig } from "../config.ts";
import { THEME_URL } from "../theme.ts";
import { esc, layout, type PageConfig } from "./_layout.ts";

export type DirectoryConfig = PageConfig &
  Pick<ApiConfig, "appExternalUrl" | "setting" | "worldLists" | "hasAboutPage">;

type PublicPath = "/about" | "/settings" | "/worlds";

export interface PublicPage {
  path: PublicPath | `/settings/${string}`;
  title: string;
  /** On the picture, where it says something else than the title. */
  headline?: string;
  /** A short, plain-text audience label above the heading. */
  eyebrow?: string;
  /** What the page is about, on the picture. Also what other sites show under a link to it. */
  lead: string;
  /** Under the lead, such as the main button. */
  actions?: string;
  /** An optional demonstration beside the introduction. Other public pages keep their usual header. */
  heroAside?: string;
  /** A directory entry keeps its own identity inside the directory's page chrome. */
  identity?: { name: string; logo: string | null };
  variant?: "setting" | "profile";
  /** Only a page with an on-site submission form may post back to this origin. */
  forms?: true;
  body: string;
  /** Other sites that pictures on this page come from. */
  picturesFrom?: readonly string[];
  /** Script hashes allowed by the content-security-policy. Without them none may run. */
  script?: string;
  /** The exact recordings an example may fetch after the visitor presses Play. */
  audioFiles?: readonly string[];
  /** What other sites show with a link to it: a picture of 1200 by 630, in the look's folder. */
  linkPicture?: { file: string; alt: string } | { url: string; alt: string };
  cache: string;
}

/** This town keeps the directory of settings, so it has a page for them. */
export const hasSettingsPage = ({
  setting,
  worldLists,
}: Pick<ApiConfig, "setting" | "worldLists">): boolean =>
  !setting && worldLists?.keepsList === true;

export const creditsUrl = ({ appExternalUrl }: Pick<ApiConfig, "appExternalUrl">): string =>
  new URL("/chat/credits", appExternalUrl).href;

const STYLE = `<style>
  body.page-sheet{padding-top:0;overflow-x:clip}
  .top{position:relative;isolation:isolate;margin:0 calc(50% - 50vw) 2.5rem;padding:1.25rem max(1rem,calc(50vw - 480px + 1rem)) 3rem;
    display:flex;flex-direction:column;align-items:flex-start;gap:1rem;min-height:min(35rem,88vh)}
  .top::before,.top::after{content:"";position:absolute;inset:0;z-index:-1}
  .top::before{background:url("${THEME_URL}/sign-in.webp") right 100%/cover;image-rendering:pixelated}
  .top::after{background:linear-gradient(0deg,var(--do-bg),transparent 14%),linear-gradient(90deg,var(--do-bg) 5%,color-mix(in srgb,var(--do-bg) 85%,transparent) 40%,transparent 75%)}
  .top nav{display:flex;flex-wrap:wrap;gap:.25rem 1.5rem}
  .top nav a{padding:.35rem 0;color:var(--do-ink);border-bottom:2px solid transparent}
  .top nav a[aria-current]{border-color:var(--do-amber)}
  .top .login-logo{margin-top:auto}
  .top h1{font-size:2.6rem;line-height:1;margin:.5rem 0 0}
  .top p{max-width:24rem}
  .town h2{border:0;padding:0;margin:0 0 .75rem;font-size:2rem;line-height:1.05;color:var(--do-amber)}
  .town section{margin-bottom:3rem}
  .town section>p{max-width:38rem;margin-bottom:1.25rem}
  .town ul,.town ol{list-style:none;padding:0;overflow-wrap:anywhere}
  .town h3{font:700 1.05rem/1.3 var(--font-body);color:var(--do-ink);text-transform:none;letter-spacing:0;margin:0 0 .2rem}
  .seam{height:20px;margin:0 0 3rem;background:url("${THEME_URL}/art/seam.png") center/76px 20px no-repeat,
    linear-gradient(var(--do-line),var(--do-line)) 0 100%/calc(50% - 50px) 2px no-repeat,
    linear-gradient(var(--do-line),var(--do-line)) 100% 100%/calc(50% - 50px) 2px no-repeat;image-rendering:pixelated}
  .foot{margin-top:2.5rem;display:flex;flex-wrap:wrap;gap:1rem 1.5rem;align-items:center}
  @media(max-width:600px){
    .top{min-height:0;padding-top:.75rem;padding-bottom:2rem}
    .top::before{bottom:auto;height:21rem;background-position:68% 100%}
    .top::after{bottom:auto;height:21rem;background:linear-gradient(0deg,var(--do-bg),transparent 45%),linear-gradient(180deg,var(--do-bg),transparent 40%)}
    .top .login-logo{margin-top:11rem;width:220px}
    .top h1{font-size:2.2rem}
  }
</style>`;

/**
 * Cloudflare, where a town is behind it, takes mail addresses off a page and has a script put them back. That
 * script may not run here, so nobody would see them. These tell it to leave what is between them alone.
 */
const WITH_ADDRESSES = ["<!--email_off-->", "<!--/email_off-->"] as const;

/** Between two parts of a page. */
export const SEAM = `<div class="seam"></div>`;

export function sendPublicPage(reply: FastifyReply, config: DirectoryConfig, page: PublicPage) {
  const {
    path,
    title,
    headline = title,
    eyebrow,
    lead,
    actions = "",
    heroAside,
    identity,
    variant,
    body,
    picturesFrom = [],
    script,
    audioFiles = [],
    linkPicture,
    cache,
    forms,
  } = page;
  const ways: [PublicPath, string, boolean][] = [
    ["/about", "About", config.hasAboutPage === true],
    ["/settings", "Supported settings", hasSettingsPage(config)],
    ["/worlds", config.setting ? "Worlds" : "Towns", config.worldLists?.keepsList === true],
  ];
  const open = ways.filter(([, , isHere]) => isHere);
  const nav =
    open.length < 2
      ? ""
      : `<nav aria-label="Pages">${open
          .map(
            ([to, label]) =>
              `<a href="${to}"${to === path ? ' aria-current="page"' : to === "/settings" && path.startsWith("/settings/") ? ' aria-current="location"' : ""}>${label}</a>`,
          )
          .join("")}</nav>`;
  const about = lead.replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ");
  const audioSources = audioFiles.map((file) => new URL(file, config.playUrl).href).join(" ");
  const head = [
    `<meta name="description" content="${about}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${esc(config.brandName)}">`,
    `<meta property="og:title" content="${esc(headline)}">`,
    `<meta property="og:description" content="${about}">`,
    `<meta property="og:url" content="${esc(new URL(path, config.playUrl).href)}">`,
    ...(linkPicture
      ? [
          `<meta property="og:image" content="${esc(new URL("file" in linkPicture ? `/theme/${linkPicture.file}` : linkPicture.url, config.playUrl).href)}">`,
          ...("file" in linkPicture
            ? [
                `<meta property="og:image:width" content="1200">`,
                `<meta property="og:image:height" content="630">`,
              ]
            : []),
          `<meta property="og:image:alt" content="${esc(linkPicture.alt)}">`,
          `<meta name="twitter:card" content="summary_large_image">`,
        ]
      : []),
  ].join("");
  const html = layout(
    config,
    title,
    `${STYLE}${WITH_ADDRESSES[0]}<div class="top${heroAside ? " top-with-aside" : ""}${variant ? ` top-${variant}` : ""}">${nav}
      ${heroAside ? '<div class="top-grid"><div class="top-copy">' : ""}
      ${identity ? (identity.logo ? `<img class="login-logo" src="${esc(identity.logo)}" alt="${esc(identity.name)}" width="264">` : '<p class="public-identity-name">A Manytowns setting</p>') : `<img class="login-logo" src="${THEME_URL}/logo.webp" alt="${esc(config.brandName)}" width="264">`}
      ${eyebrow ? `<p class="public-eyebrow">${esc(eyebrow)}</p>` : ""}<h1>${esc(headline)}</h1><p class="lead">${lead}</p>${actions}
      ${heroAside ? `</div><div class="top-aside">${heroAside}</div></div>` : ""}</div>${WITH_ADDRESSES[1]}
    <main class="town">${WITH_ADDRESSES[0]}${body}${WITH_ADDRESSES[1]}</main>
    <p class="foot"><a href="${esc(creditsUrl(config))}">Credits</a></p>`,
    { width: "sheet", showHeader: false, showTitle: false, head },
  );
  return (
    reply
      .header("cache-control", cache)
      .header(
        "content-security-policy",
        `default-src 'none';${script ? ` script-src ${script};` : ""}${audioSources ? ` connect-src ${audioSources};` : ""} style-src 'self' 'unsafe-inline'; font-src 'self'; img-src ${["'self'", ...picturesFrom].join(" ")}; base-uri 'none'; form-action '${forms ? "self" : "none"}'; frame-ancestors 'none'`,
      )
      // Native form POSTs need an origin. Chrome uses an opaque Origin with
      // no-referrer; keep same-origin context while suppressing external refs.
      .header("referrer-policy", forms ? "same-origin" : "no-referrer")
      .type("text/html")
      // On the game's own address the look is served by the game (rpgjs/src/server/theme.ts).
      .send(html.replaceAll(`"${THEME_URL}/`, `"/theme/`).replaceAll(`(${THEME_URL}/`, `(/theme/`))
  );
}
