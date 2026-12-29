/**
 * A made-up game with props of its own, in a folder of its own under `games` for as long as the
 * test runs. Its two pictures are drawn here: one free to pass on, one bought.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { REPO_ROOT } from "../../src/env.ts";

const TOOL = fileURLToPath(new URL("../../tools/game_props.py", import.meta.url));

type Region = { rect: number[]; [field: string]: unknown };

/** Fills each region with bands of its own color, and leaves a rim of one pixel clear. */
function picture(width: number, height: number, regions: readonly Region[]): Buffer {
  const png = new PNG({ width, height });
  regions.forEach(({ rect: [left = 0, top = 0, w = 0, h = 0] }, number) => {
    for (let y = top + 1; y < top + h - 1; y++) {
      for (let x = left + 1; x < left + w - 1; x++) {
        const shade = 60 + ((x + y * 2) % 5) * 22;
        png.data.set([shade, shade - number * 12, 40 + number * 20, 255], (y * width + x) * 4);
      }
    }
  });
  return PNG.sync.write(png);
}

const thing = {
  class: "prop",
  semanticRoles: ["settlement-decor"],
  zoneTags: ["exterior", "settlement"],
  terrainTags: ["floor", "soil"],
  placementAnchors: ["freestanding"],
};

export const MILL_PROPS = {
  MILL_WHEEL: { ...thing, rect: [0, 0, 64, 64], category: "mt-millworks", tags: ["mill"] },
  MILL_LAMP: {
    ...thing,
    rect: [64, 0, 32, 64],
    category: "mt-fire-light",
    collision: { x: 0, width: 1, rows: 1 },
    seat: "left",
  },
  MILL_FENCE_SLANTED: {
    ...thing,
    rect: [96, 0, 96, 96],
    category: "mt-millworks",
    solid: ["..#", ".#."],
    group: { name: "Fence", look: "Slanted" },
  },
} satisfies Record<string, Region>;

export const BOUGHT_PROPS = {
  MILL_STATUE: { ...thing, rect: [0, 0, 32, 64], category: "mt-signs", tags: ["statue"] },
} satisfies Record<string, Region>;

const entry = {
  vendor: "A made-up shop",
  originUrls: ["https://example.com/art"],
  camera: "lpc",
  categories: ["props"],
  wang: "none",
  status: "active-lpc",
  utilized: true,
};

export class PropGame {
  readonly folder: string;
  readonly path: string;
  /** With another word than "mill", nothing in it has the same name, and it has no bought art. */
  constructor(
    readonly game: string,
    private readonly word = "mill",
  ) {
    this.folder = `games/${game}`;
    this.path = join(REPO_ROOT, this.folder);
    this.remove();
    const isMill = word === "mill";
    this.write(`assets/${word}-art/raw/${word}.png`, picture(192, 96, Object.values(MILL_PROPS)));
    if (isMill)
      this.write("assets/shop-art/raw/statue.png", picture(32, 64, Object.values(BOUGHT_PROPS)));
    this.write(`assets/${word}-art/CREDITS.txt`, "Drawn by the mill's painter.\n");
    if (isMill) this.write("assets/shop-art/LICENSE.txt", "Not to be passed on.\n");
    this.named("props/catalog.json", {
      schemaVersion: "game-prop-catalog@1",
      entries: [
        {
          ...entry,
          folder: "mill-art",
          title: "Things of the mill",
          license: ["CC-BY-4.0"],
          electedLicense: "CC-BY-4.0",
          licenseEvidence: "CREDITS.txt",
          shippable: true,
          committable: true,
          authors: ["The mill's painter"],
          creditsFile: "CREDITS.txt",
        },
        isMill && {
          ...entry,
          folder: "shop-art",
          title: "Bought statues",
          license: ["custom-no-redistribution"],
          electedLicense: "custom-no-redistribution",
          licenseEvidence: "LICENSE.txt",
          shippable: true,
          committable: false,
          authors: ["A made-up shop"],
          creditsFile: "LICENSE.txt",
        },
      ].filter(Boolean),
    });
    this.named("props/regions.json", {
      schemaVersion: "authored-prop-regions@1",
      categories: [
        { id: "mt-millworks", label: "The mill", description: "What a mill is made of." },
      ],
      sources: [
        this.source("authored-mill", "mill-art", "raw/mill.png", MILL_PROPS),
        isMill && this.source("authored-statues", "shop-art", "raw/statue.png", BOUGHT_PROPS),
      ].filter(Boolean),
    });
  }

  /** The mill's list, by this one's own word. */
  private named(file: string, content: unknown): void {
    const word = this.word;
    const text = JSON.stringify(content)
      .replaceAll(this.folder, "\0")
      .replace(/mill/giu, (as) => (as === "MILL" ? word.toUpperCase() : word))
      .replaceAll("\0", this.folder);
    this.json(file, JSON.parse(text));
  }

  private source(key: string, folder: string, image: string, prefabs: Record<string, Region>) {
    return {
      key,
      title: `Pictures of ${key}`,
      path: `${this.folder}/assets/${folder}/${image}`,
      promotion: { folder, packName: `props-${key}`, retone: "oklab", copyright: "Made up" },
      prefabs,
    };
  }

  write(file: string, content: string | Buffer): void {
    const path = join(this.path, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }

  json(file: string, content: unknown): void {
    this.write(file, `${JSON.stringify(content, null, 2)}\n`);
  }

  read<T>(file: string): T {
    return JSON.parse(readFileSync(join(this.path, file), "utf8")) as T;
  }

  /** The approvals the tool still wants, as it prints them. */
  pending(): Record<string, Record<string, string>> {
    return JSON.parse(execFileSync("python3", [TOOL, "pending", this.game], { encoding: "utf8" }));
  }

  /** What a person does who has looked at every prop and likes them all. */
  approveAll(): void {
    const reviewReference = "the miller's look";
    this.json("props/approvals.json", {
      schemaVersion: "authored-prop-approvals@1",
      reviews: { [reviewReference]: { reviewedAt: "2026-01-01T00:00:00+00:00" } },
      approvals: Object.fromEntries(
        Object.entries(this.pending()).map(([name, binding]) => [
          name,
          { ...binding, reviewReference },
        ]),
      ),
    });
  }

  removeFile(file: string): void {
    rmSync(join(this.path, file));
  }

  remove(): void {
    rmSync(this.path, { recursive: true, force: true });
  }
}
