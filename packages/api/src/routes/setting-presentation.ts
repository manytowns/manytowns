/** The identity and notices shared by a setting's catalog card and public page. */
import { fileUrl, type Kind } from "../setting-files.ts";
import { esc } from "./_layout.ts";
import type { Setting } from "./world-lists.ts";

/** Only a plain origin may become an image source or part of the image policy. */
const PLAIN_ADDRESS = /^https?:\/\/[a-z0-9.-]+(:\d+)?$/u;

const plainHome = (home: string | null): string | null => {
  if (!home || !PLAIN_ADDRESS.test(home)) return null;
  try {
    new URL(home);
    return home;
  } catch {
    return null;
  }
};

export function settingAppearance(setting: Setting): {
  home: string | null;
  scene: string | null;
  phone: string | null;
  front: string | null;
  "phone-front": string | null;
  logo: string | null;
  panel: string | null;
  post: string | null;
  style: string;
  fontName: string | null;
  picturesFrom: string[];
} {
  const { look, has } = setting;
  const home = plainHome(setting.home);
  const own = (kind: Kind) => (has.has(kind) ? fileUrl("/settings", setting, kind) : null);
  const scene = own("banner") ?? (home && `${home}/theme/sign-in.webp`);
  const logo = own("logo") ?? (home && `${home}/theme/logo.webp`);
  const phone = own("phone");
  const front = own("banner") && own("front");
  const pictures = {
    scene,
    front,
    phone,
    panel: own("panel"),
    post: own("post"),
    // Without a phone picture, the wide picture and its front layer stay together.
    "phone-front": phone ? own("phone-front") : front,
  };
  const style = [
    `--dark:${look.dark ?? "var(--do-black)"}`,
    `--ink:${look.ink ?? "var(--do-ink)"}`,
    `--mark:${look.mark ?? "currentColor"}`,
    `--link:${look.link ?? "inherit"}`,
    ...Object.entries(pictures).flatMap(([value, url]) =>
      url ? [`--${value}:url('${url}')`] : [],
    ),
  ].join(";");
  return {
    ...pictures,
    home,
    logo,
    style,
    fontName: has.has("font") ? fontOf(setting) : null,
    picturesFrom: home ? [home] : [],
  };
}

/** A setting's makers' notice belongs wherever the setting is shown. */
export const settingNotice = (notice: string | null, name?: string): string => {
  if (!notice) return "";
  const [first = "", ...rest] = notice.split("\n").map((line) => `<p>${withLinks(line)}</p>`);
  return `<div class="notice">${first}${
    rest.length
      ? `<details><summary${name ? ` aria-label="Full credits of ${esc(name)}"` : ""}>Full credits</summary>${rest.join("")}</details>`
      : ""
  }</div>`;
};

/** Credits can name a link, or leave its HTTPS address in the words. */
const withLinks = (text: string): string => {
  const links = /\[([^\]\r\n]+)\]\(((?:[^\s<>"()]|\([^()\s<>"\r\n]*\))*)\)|(https:\/\/[^\s"<>]+)/gu;
  let shown = "";
  let after = 0;
  for (const found of text.matchAll(links)) {
    const [whole, label, named, bare] = found;
    let address = named ?? bare ?? "";
    let ending = "";
    if (bare) {
      // Keep sentence punctuation outside a bare link, but retain balanced URL parentheses.
      address = bare.replace(/[.,;:!?]+$/u, "");
      while (address.endsWith(")") && address.split(")").length > address.split("(").length)
        address = address.slice(0, -1);
      ending = bare.slice(address.length);
    }
    shown += esc(text.slice(after, found.index));
    try {
      const url = new URL(address);
      if (url.protocol !== "https:" || url.username || url.password) throw new Error();
      shown += `<a href="${esc(address)}" rel="noopener">${esc(label ?? address)}</a>${esc(ending)}`;
    } catch {
      shown += esc(whole);
    }
    after = found.index + whole.length;
  }
  return shown + esc(text.slice(after));
};

const fontOf = ({ setting }: Setting): string => `setting-${setting}`;

/** The lettering settings bring, with links to the licenses it is passed on under. */
export const settingFonts = (settings: readonly Setting[]): { style: string; licenses: string } => {
  const withFont = settings.filter(({ has }) => has.has("font"));
  return {
    style: `<style>${withFont
      .map(
        (one) =>
          `@font-face{font-family:"${fontOf(one)}";src:url("${fileUrl("/settings", one, "font")}") format("woff2");font-display:swap}`,
      )
      .join("")}</style>`,
    licenses: withFont.length
      ? `<p class="fonts">Font licenses: ${withFont
          .map((one) => `<a href="${fileUrl("/settings", one, "license")}">${esc(one.name)}</a>`)
          .join(" · ")}</p>`
      : "",
  };
};
