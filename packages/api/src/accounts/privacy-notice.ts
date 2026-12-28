import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import type { ApiConfig } from "../config.ts";
import { esc, layout } from "../routes/_layout.ts";
import type { EmailAccounts } from "./email-accounts.ts";

/** Web and mail addresses only, so that a notice can't carry a script. */
const LINK = /\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/gu;

const inline = (text: string): string =>
  esc(text).replace(LINK, (_all, label: string, to: string) => `<a href="${to}">${label}</a>`);

/** Headings, paragraphs, lists and links: all a notice needs. Anything else shows as it is written. */
export function renderNotice(markdown: string): { title: string; body: string } {
  let title = "Privacy";
  const blocks: string[] = [];
  for (const block of markdown.replaceAll("\r\n", "\n").split(/\n{2,}|\n(?=#)|(?<=^#.*)\n/mu)) {
    const text = block.trim();
    if (!text) continue;
    const lines = text.split("\n");
    if (text.startsWith("# ")) title = text.slice(2).trim();
    else if (text.startsWith("## ")) blocks.push(`<h2>${inline(text.slice(3).trim())}</h2>`);
    else if (lines.every((line) => line.startsWith("- "))) {
      const items = lines.map((line) => `<li>${inline(line.slice(2).trim())}</li>`);
      blocks.push(`<ul>${items.join("")}</ul>`);
    } else blocks.push(`<p>${inline(lines.join(" "))}</p>`);
  }
  return { title, body: blocks.join("\n") };
}

/** Open to everybody: people read it before they sign up. */
export function registerPrivacyNotice(
  app: FastifyInstance,
  config: ApiConfig,
  { privacyNoticeFile }: EmailAccounts,
): void {
  app.get("/privacy", async (_request, reply) => {
    const { title, body } = renderNotice(await readFile(privacyNoticeFile, "utf8"));
    const style = `<style>.notice{display:grid;gap:.75rem;max-width:38rem}.notice ul{display:grid;gap:.35rem;padding-left:1.2rem}</style>`;
    return reply
      .header("Cache-Control", "public, max-age=300")
      .type("text/html")
      .send(
        // Without the usual links: most who read this have no account yet.
        layout(
          config,
          title,
          `${style}<p class="back-link"><a href="/">&larr; ${esc(config.brandName)}</a></p>
<h1>${esc(title)}</h1><div class="notice">${body}</div>`,
          { showHeader: false, showTitle: false },
        ),
      );
  });
}
