/** Whose work a town is made of, for the credits page (/chat/credits), with what its game adds. */
import { readFileSync } from "node:fs";
import type { PackCatalogEntry } from "@manytowns/wa-maps/packs/catalog/schema.ts";
import { shippedAttributionEntries } from "@manytowns/wa-maps/src/attribution.ts";
import type { EventRules } from "./game/events.ts";
import { getCatalog } from "./lpc-catalog.ts";

export const escape = (text: string) =>
  text.replace(/[&<>"]/gu, (mark) => `&#${mark.charCodeAt(0)};`);

export const link = (address: string, text: string) =>
  `<a href="${escape(address)}">${escape(text)}</a>`;

const LICENSES: Partial<Record<NonNullable<PackCatalogEntry["electedLicense"]>, [string, string]>> =
  {
    "CC0-1.0": ["CC0", "https://creativecommons.org/publicdomain/zero/1.0/"],
    "CC-BY-3.0": ["CC BY 3.0", "https://creativecommons.org/licenses/by/3.0/"],
    "CC-BY-4.0": ["CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/"],
    "CC-BY-SA-3.0": ["CC BY-SA 3.0", "https://creativecommons.org/licenses/by-sa/3.0/"],
    "CC-BY-SA-4.0": ["CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0/"],
    "OGA-BY-3.0": ["OGA-BY 3.0", "https://static.opengameart.org/OGA-BY-3.0.txt"],
    "OGA-BY-4.0": ["OGA-BY 4.0", "https://static.opengameart.org/OGA-BY-4.0.txt"],
    "GPL-2.0": ["GPL 2.0", "https://www.gnu.org/licenses/old-licenses/gpl-2.0.html"],
    "GPL-3.0": ["GPL 3.0", "https://www.gnu.org/licenses/gpl-3.0.html"],
    "LGPL-3.0": ["LGPL 3.0", "https://www.gnu.org/licenses/lgpl-3.0.html"],
  };

/** Where the catalog's own words are for whoever builds the maps. */
const IN_PLAIN_WORDS: Record<string, { title: string; by?: string }> = {
  "lpc-composed": {
    title: "Buildings and props we put together from these sets",
    by: "Eliza Wyatt, bluecarrot16 and others",
  },
  "lpc-modern-streets": { title: "Modern Streets" },
  "lpc-revised-exterior-tilesets": { title: "LPC Revised terrain and buildings" },
  "lpc-revised-upstream": { title: "LPC Revised", by: "Eliza Wyatt and others" },
  "minzinn-vehicles": { title: "Pixel Vehicles, which we rusted and burnt", by: "MinZinn" },
  "ranitaya-city-shops": {
    title: "City Essential, which we rebuilt larger and ruined",
    by: "Ranitaya Studios",
  },
  "lpcr-paneled-house": { title: "LPC Revised Paneled House" },
  "lpcr-roofing": { title: "LPC Revised Roofing" },
};
/** Named under Characters. */
const FIGURES = new Set(["universal-lpc-generator", "undead lpc pack"]);

/** Bought art. Only a game can have it. */
const isNotFree = ({ electedLicense }: PackCatalogEntry) =>
  electedLicense === "custom-no-redistribution";

function mapLine(entry: PackCatalogEntry): string {
  const { folder, authors, originUrls, electedLicense } = entry;
  const page = originUrls[0];
  const terms = electedLicense && LICENSES[electedLicense];
  const isBought = isNotFree(entry);
  if (!page || !(terms || isBought)) throw new Error(`the credits page can't name ${folder}`);
  const plain = IN_PLAIN_WORDS[folder];
  const title = plain?.title ?? entry.title.replace(/^\[LPC\] /u, "");
  const by = plain?.by ?? authors.join(", ").replace(/, et al\..*$/u, " and others");
  const may = terms ? link(terms[1], terms[0]) : "not free to copy";
  const name = /^https?:\/\//u.test(page) ? link(page, title) : escape(title);
  return `<li>${name} by ${escape(by)} (${may})</li>`;
}

/** Read from what the maps are built with, so a new set can't be left out. */
function mapCredits(): string {
  const sets = shippedAttributionEntries().filter(
    ({ folder, electedLicense }) => !FIGURES.has(folder) && electedLicense !== "project-owned",
  );
  // CC BY-SA asks the first half of us. Pictures of the map we can only share as far as they are ours to
  // share, which bought art in them isn't.
  const shared = sets.some(isNotFree)
    ? `Our changed versions of CC BY-SA art are shared under CC BY-SA 4.0. So are pictures of the map, except
for the art in them that this list calls not free to copy.`
    : "Our changed versions of CC BY-SA art, and pictures of the map, are shared under CC BY-SA 4.0.";
  return `<ul>${sets.map(mapLine).join("")}</ul>
<p>${shared}</p>`;
}

const REST = readFileSync(new URL("./assets/credits.html", import.meta.url), "utf8");

export interface SongCredit {
  license: string;
  credit: string;
}

/** What the station has loaded, with the license and the credit no song is loaded without. */
export const songCredits = (
  program: { clips: { license?: string | null; credit?: string | null }[] } | null | undefined,
): SongCredit[] =>
  (program?.clips ?? []).flatMap(({ license, credit }) =>
    license && credit ? { license, credit } : [],
  );

/** The station's own form: "Title" by Artist, address, licensed under NAME (address). */
const SONG = /^(".+" by .+?), (https:\/\/\S+), licensed under (.+?) \((https:\/\/\S+)\)\./u;

function songLine({ credit, license }: SongCredit): string {
  const [, song, page, terms, address] = SONG.exec(credit) ?? [];
  if (song && page && terms && address) return `${link(page, song)} (${link(address, terms)})`;
  return escape(credit.includes(license) ? credit : `${credit} (${license})`);
}

/** The radio's songs come with a file, so what they ask for is read from what is loaded. */
function radioCredits(songs: readonly SongCredit[]): string {
  if (songs.length === 0) return "";
  const named = songs.filter(({ license }) => !/^public domain/iu.test(license));
  const list = named.map((song) => `<li>${songLine(song)}</li>`).join("");
  return `<h2>Radio</h2>
${list && `<ul>${list}</ul><p>We evened out their volume, and our host may talk at the start and the end.</p>`}
${songs.length > named.length ? "<p>The other songs are old records, in the public domain in the United States.</p>" : ""}`;
}

/** The game client's address has the notices its packages ask for. */
export const softwareNotices = (playUrl = ""): string =>
  `<p>${link(`${playUrl.replace(/\/+$/u, "")}/third-party-notices.txt`, "Notices of the software in this game")}</p>`;

/** Who drew the game's own character parts. A license the page has no address for is named only. */
function ownPartCredits(): string {
  const { credits = [] } = getCatalog();
  if (credits.length === 0) return "";
  const terms = (license: string) => {
    const known = Object.entries(LICENSES).find(
      ([, [name]]) => plainName(name) === plainName(license),
    );
    return known ? link(known[1][1], known[1][0]) : escape(license);
  };
  const lines = credits.map(
    ({ authors, licenses, urls }) =>
      `<li>${link(urls[0]!, authors.join(", "))} (${licenses.map(terms).join(" or ")})</li>`,
  );
  return `<h2>Character parts of this game's own</h2><ul>${lines.join("")}</ul>`;
}
const plainName = (license: string) => license.replace(/[ +-]/gu, "");

type GameCredits = NonNullable<EventRules["credits"]>;

function gameCredits({ entries }: GameCredits): string {
  if (entries.length === 0) return "";
  const line = ({ title, by, license, link: page }: GameCredits["entries"][number]) =>
    `<li>${page ? link(page, title) : escape(title)} by ${escape(by)} (${escape(license)})</li>`;
  return `<h2>This game</h2><ul>${entries.map(line).join("")}</ul>`;
}

export const creditsHtml = (
  songs: readonly SongCredit[],
  game: GameCredits = { entries: [] },
) => `${game.notice ?? ""}
<h2>Map and props</h2>
<p>From the Liberated Pixel Cup (LPC) and its artists. We changed colors, cut pieces out and joined
them. Each set's page names everybody who drew for it.</p>
${mapCredits()}
${REST}${ownPartCredits()}${gameCredits(game)}${radioCredits(songs)}`;
