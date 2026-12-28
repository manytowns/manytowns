import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { shippedAttributionEntries } from "@manytowns/wa-maps/src/attribution.ts";
import { creditsHtml } from "../src/credits.ts";

const at = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const page = creditsHtml([]);

describe("credits", () => {
  it("links every set the maps are made from, with its license", () => {
    for (const { folder, originUrls, electedLicense } of shippedAttributionEntries()) {
      if (electedLicense !== "project-owned") expect(page, folder).toContain(originUrls[0]);
    }
    expect(page).not.toMatch(/see attribution notice|curated extraction|build artifacts/u);
  });

  it("says what was made with AI tools", () => {
    expect(page).toContain("<h2>Made with AI tools</h2>");
  });

  it("names everybody whose sounds the game plays", () => {
    const names = [...at("rpgjs/assets/sounds/CREDITS.txt").matchAll(/ by (\w+)/gu)];
    expect(names.length).toBeGreaterThan(10);
    for (const [, name] of names) expect(page).toContain(name);
  });

  it("carries what the game asks for", () => {
    const entry = { title: "Hats & Coats", by: "Ada", license: "CC0" };
    const own = creditsHtml([], { notice: "<p>Made by fans.</p>", entries: [entry] });
    expect(own).toMatch(/^<p>Made by fans\.<\/p>/u);
    expect(own).toContain("<li>Hats &#38; Coats by Ada (CC0)</li>");
    expect(page).not.toContain("This game");
    expect(page).toContain("and pictures of the map, are shared under CC BY-SA 4.0.");
  });
});
