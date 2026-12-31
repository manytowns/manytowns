import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { readTheme, type Place, type Theme } from "../src/index.ts";
import { contrast } from "../src/readable.ts";

const at = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const MANYTOWNS = at("packages/theme/manytowns");
const PLACES: Place[] = ["map", "pages", "screens", "chat"];

/** A folder with this theme.json, and any other files. */
function pack(theme: unknown, files: Record<string, string> = {}): string {
  const folder = mkdtempSync(join(tmpdir(), "theme-"));
  mkdirSync(join(folder, "fonts"));
  writeFileSync(join(folder, "theme.json"), JSON.stringify(theme));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  return folder;
}

test("what a game leaves out comes from Manytowns", () => {
  const base = readTheme(MANYTOWNS);
  const game = pack({ colors: { accent: "#123456" } }, { "icon.png": "x" });
  const theme = readTheme(MANYTOWNS, game);
  assert.equal(theme.values("map").colors.accent, "#123456");
  assert.equal(theme.values("map").colors.ink, base.values("map").colors.ink);
  assert.deepEqual(theme.values("map").fonts, base.values("map").fonts);
  assert.equal(theme.file("icon.png")!.path, join(game, "icon.png"));
  assert.equal(theme.file("logo.webp")!.path, join(MANYTOWNS, "logo.webp"));
});

test("a game's color wins over what Manytowns says about one place", () => {
  const base = pack({ colors: { ink: "#000000" }, pages: { colors: { ink: "#111111" } } });
  assert.equal(readTheme(base).values("pages").colors.ink, "#111111");
  const game = pack({ colors: { ink: "#222222" }, map: { colors: { ink: "#333333" } } });
  assert.equal(readTheme(base, game).values("pages").colors.ink, "#222222");
  assert.equal(readTheme(base, game).values("map").colors.ink, "#333333");
});

test("the CSS has the colors, shapes and fonts by name", () => {
  const font = {
    family: "Sign",
    fallback: "serif",
    weight: 400,
    faces: [{ file: "fonts/a.ttf", weight: "400" }],
  };
  const folder = pack(
    { colors: { onAccent: "#123456" }, fonts: { heading: font }, shape: { pressBy: "2px" } },
    { "fonts/a.ttf": "x" },
  );
  const css = readTheme(folder).css("map", "/theme");
  for (const part of [
    "--on-accent:#123456",
    '--font-heading:"Sign", serif',
    "--weight-heading:400",
    "--press-by:2px",
    'src:url("/theme/fonts/a.ttf")',
  ]) {
    assert.ok(css.includes(part), part);
  }
});

test("a pack with a mistake in it is refused", () => {
  for (const [wrong, about] of [
    [{ colours: {} }, /colours/u],
    [{ colors: { ink: "red" } }, /ink/u],
    [{ colors: { "ink:x": "#123456" } }, /ink:x/u],
    [{ shape: { radius: "1px;}body{display:none" } }, /radius/u],
    [{ map: { shape: { radius: "</style>" } } }, /radius/u],
    [{ fonts: { body: { fallback: "serif" } } }, /body/u],
    [
      {
        fonts: {
          body: {
            family: "A",
            fallback: "serif",
            weight: 400,
            faces: [{ file: "no.ttf", weight: "400" }],
          },
        },
      },
      /no\.ttf/u,
    ],
  ] as const) {
    assert.throws(() => readTheme(MANYTOWNS, pack(wrong)), about);
  }
});

test("only fonts, pictures, recorded audio and styles in the folder can be asked for", () => {
  const folder = pack({}, { "a.png": "x", "try.css": "x", "scene.mp3": "x" });
  symlinkSync(join(MANYTOWNS, "icon.png"), join(folder, "link.png"));
  const theme = readTheme(folder);
  assert.equal(theme.file("a.png")!.type, "image/png");
  assert.equal(theme.file("try.css")!.type, "text/css");
  assert.equal(theme.file("scene.mp3")!.type, "audio/mpeg");
  for (const name of [
    "theme.json",
    "link.png",
    "none.png",
    "",
    "a.png\0",
    `../${MANYTOWNS}/icon.png`,
    join(MANYTOWNS, "icon.png"),
  ]) {
    assert.equal(theme.file(name), undefined, name);
  }
});

test("a look can bring pictures and names for the game tables", () => {
  const game = pack({
    table: {
      names: { spades: "swords" },
      lines: { night: "The {wolves} wake." },
      isPixelArt: true,
    },
  });
  mkdirSync(join(game, "table"));
  for (const file of ["card-back.webp", "card-queen-hearts.png", "LICENSE.txt"]) {
    writeFileSync(join(game, "table", file), "x");
  }
  assert.deepEqual(readTheme(MANYTOWNS, game).table, {
    pictures: {
      "card-back": "table/card-back.webp",
      "card-queen-hearts": "table/card-queen-hearts.png",
    },
    names: { spades: "swords" },
    lines: { night: "The {wolves} wake." },
    isPixelArt: true,
    decks: {},
  });
  assert.deepEqual(readTheme(MANYTOWNS).table, {
    pictures: {},
    names: {},
    lines: {},
    isPixelArt: false,
    decks: {},
  });
  writeFileSync(join(game, "table", "card-qeen.png"), "x");
  assert.throws(() => readTheme(MANYTOWNS, game), /card-qeen/u);
  for (const [wrong, about] of [
    [{ names: { swords: "spades" } }, /swords/u],
    [{ names: { spades: "" } }, /spades/u],
    [{ lines: { nigth: "Lights out." } }, /nigth/u],
    [{ lines: { night: "{name} sleeps." } }, /\{name\}/u],
    [{ lines: { "dawn-out": "Somebody is gone." } }, /\{name\}/u],
    [{ pictures: {} }, /pictures/u],
    [[], /table/u],
  ] as const) {
    assert.throws(() => readTheme(MANYTOWNS, pack({ table: wrong })), about);
  }
});

const withDecks = (table: object, files: readonly string[]): string => {
  const game = pack({ table });
  for (const file of files) {
    mkdirSync(join(game, file, ".."), { recursive: true });
    writeFileSync(join(game, file), "x");
  }
  return game;
};

test("a look can bring decks of cards to pick from", () => {
  const files = [
    "decks/old-ship/card-back.webp",
    "decks/roses/card-king.png",
    "decks/gone/notes.txt",
  ];
  const roses = { title: "The rose deck", names: { hearts: "roses" }, isPixelArt: true };
  const decks = {
    roses: { ...roses, pictures: { "card-king": "decks/roses/card-king.png" } },
    "old-ship": {
      title: "Old ship",
      pictures: { "card-back": "decks/old-ship/card-back.webp" },
      names: {},
      isPixelArt: false,
    },
  };
  const theme = readTheme(MANYTOWNS, withDecks({ decks: { roses } }, files));
  assert.deepEqual(theme.table.decks, decks);
  assert.deepEqual(Object.keys(theme.table.decks), ["roses", "old-ship"]);
  assert.ok(theme.file("decks/roses/card-king.png"));

  // With other cards on every table, the engine's own are one more deck.
  const plain = { title: "Bare", pictures: {}, names: {}, isPixelArt: false };
  const own = withDecks({ decks: { roses }, names: { "plain-deck": "Bare" } }, [
    ...files,
    "table/card-back.png",
  ]);
  assert.deepEqual(readTheme(MANYTOWNS, own).table.decks, { ...decks, plain });

  for (const [table, extra, about] of [
    [{ decks: { rosse: {} } }, [], /rosse/u],
    [{ decks: { roses: { names: { roses: "hearts" } } } }, [], /no suit "roses"/u],
    [{ decks: { roses: { names: { hearts: "" } } } }, [], /hearts/u],
    [{ decks: { roses: { title: " " } } }, [], /title/u],
    [{ decks: { roses: { pictures: {} } } }, [], /pictures/u],
    [{ decks: { roses: [] } }, [], /roses/u],
    [{ decks: [] }, [], /decks/u],
    [{}, ["decks/roses/die-1.png"], /die-1/u],
    [{}, ["decks/plain/card-back.png"], /plain/u],
    [{}, ["decks/Old Ship/card-back.png"], /Old Ship/u],
    [{ decks: { empty: {} } }, ["decks/empty/notes.txt"], /empty/u],
  ] as const) {
    assert.throws(() => readTheme(MANYTOWNS, withDecks(table, [...files, ...extra])), about);
  }
});

test("a look can bring pictures, names and handwritings for letters", () => {
  const game = pack(
    {
      letters: {
        names: { kalam: "Runes", crow: "Raven" },
        hands: { kalam: { file: "fonts/runes.woff2", sizeAdjust: "120%" } },
        isPixelArt: false,
      },
    },
    { "fonts/runes.woff2": "x" },
  );
  mkdirSync(join(game, "letters"));
  for (const file of ["desk.webp", "envelope-plain-back.png", "LICENSE.txt"]) {
    writeFileSync(join(game, "letters", file), "x");
  }
  assert.deepEqual(readTheme(MANYTOWNS, game).letters, {
    // By the names the engine's own have.
    pictures: { desk: "letters/desk.webp", "e-plain-b": "letters/envelope-plain-back.png" },
    names: { kalam: "Runes", crow: "Raven" },
    hands: { kalam: { file: "fonts/runes.woff2", sizeAdjust: "120%" } },
    isPixelArt: false,
    isPlainDesk: false,
  });
  writeFileSync(join(game, "letters", "dekk.png"), "x");
  assert.throws(() => readTheme(MANYTOWNS, game), /dekk/u);
  for (const [wrong, about] of [
    [{ names: { raven: "Crow" } }, /raven/u],
    [{ names: { crow: "" } }, /crow/u],
    [{ hands: { runes: { file: "fonts/a.ttf" } } }, /runes/u],
    [{ hands: { kalam: { file: "fonts/none.woff2" } } }, /none\.woff2/u],
    [{ hands: { kalam: { file: "../theme.json" } } }, /theme\.json/u],
    [{ hands: { kalam: "fonts/a.ttf" } }, /kalam/u],
    [{ ink: "#123456" }, /ink/u],
    [[], /letters/u],
  ] as const) {
    assert.throws(() => readTheme(MANYTOWNS, pack({ letters: wrong })), about);
  }
});

test("a game that only gives the desk a color has no wood on it", () => {
  const isPlain = (theme: unknown) => readTheme(MANYTOWNS, pack(theme)).letters.isPlainDesk;
  assert.equal(readTheme(MANYTOWNS).letters.isPlainDesk, false);
  assert.equal(isPlain({ colors: { ink: "#ffffff" } }), false);
  assert.equal(isPlain({ screens: { colors: { desk: "#20303a" } } }), true);
  const game = pack({ colors: { desk: "#20303a" } });
  mkdirSync(join(game, "letters"));
  writeFileSync(join(game, "letters", "desk.png"), "x");
  assert.equal(readTheme(MANYTOWNS, game).letters.isPlainDesk, false);
});

test("a game that only gives the tarot backs a color doesn't get our picture on them", () => {
  const back = (theme: unknown) => readTheme(MANYTOWNS, pack(theme)).tarot.back;
  assert.ok(back({ colors: { ink: "#ffffff" } }));
  assert.equal(back({ screens: { colors: { tarotBack: "#7a2f4d" } } }), undefined);
});

/** What has to be read on what (4.5 to 1), and the edges that have to be seen (3 to 1). */
const READ: [string, string[]][] = [
  ["ink", ["ground", "well", "strip", "panel", "raised"]],
  ["accent", ["ground", "panel"]],
  ["onAction", ["action", "actionHover"]],
  ["onAccent", ["accent"]],
  ["onPicked", ["picked"]],
  ["onBubble", ["bubble"]],
  ["ink", ["label", "note"]],
  ["onLeading", ["leading"]],
];
const SEEN: [string, string[]][] = [
  ["edge", ["ground", "panel"]],
  ["focus", ["ground", "panel"]],
];
function check(theme: Theme, place: Place) {
  const { colors } = theme.values(place);
  // On the pages, `quietPanel` is the one for panels.
  const quiet: [string, string[]] = [
    colors.quietPanel ? "quietPanel" : "quiet",
    ["ground", "panel"],
  ];
  // Only the screens over the map have game tables.
  if (place === "screens") {
    for (const [front, back] of [
      ["ink", "felt"],
      ["quiet", "felt"],
      ["cardInk", "card"],
      ["cardRed", "card"],
    ] as const) {
      const found = contrast(colors[front]!, colors[back]!);
      assert.ok(found >= 4.5, `${front} on ${back} is ${found.toFixed(2)} to 1`);
    }
  }
  if (place === "screens") {
    for (const [fronts, back] of [
      [["deskInk", "deskQuiet", "deskHeading", "deskAccent", "deskBad"], "desk"],
      [["deskInk", "deskQuiet", "deskAccent"], "deskButton"],
      [["deskInk", "deskQuiet"], "deskWell"],
      [["onDeskAccent"], "deskAccent"],
      [["onDeskAccent"], "deskBad"],
      [["onDeskPicked"], "deskPicked"],
      [["onDeskTag"], "deskTag"],
      [["onPaperAccent"], "paperAccent"],
      [["paperInk", "paperQuiet", "paperAccent"], "paper"],
      [["dieInk"], "die"],
      [["onWheel"], "wheelRed"],
      [["onWheel"], "wheelBlack"],
      [["onWheel"], "wheelGreen"],
    ] as const) {
      for (const front of fronts) {
        const found = contrast(colors[front]!, colors[back]!);
        assert.ok(found >= 4.5, `${front} on ${back} is ${found.toFixed(2)} to 1`);
      }
    }
  }
  // The screens over the map put fields and quiet words on these as well.
  const screens = place === "screens" ? ["well", "raised"] : [];
  for (const [pairs, least] of [
    [[...READ, quiet, ["quiet", screens]], 4.5],
    [[...SEEN, ["edge", screens]], 3],
  ] as [[string, string[]][], number][]) {
    for (const [front, backs] of pairs) {
      for (const back of backs) {
        const found = contrast(colors[front]!, colors[back]!);
        assert.ok(found >= least, `${place}: ${front} on ${back} is ${found.toFixed(2)} to 1`);
      }
    }
  }
}

const games = (existsSync(at("games")) ? readdirSync(at("games")) : [])
  .map((game) => `games/${game}/theme`)
  .filter((theme) => existsSync(at(theme)));
for (const game of [undefined, ...games]) {
  test(`everything can be read in ${game ?? "Manytowns' own look"}`, () => {
    const theme = readTheme(MANYTOWNS, game && at(game));
    for (const place of PLACES) check(theme, place);
    for (const name of ["icon.png", "logo.webp", "sign-in.webp"]) assert.ok(theme.file(name), name);
  });
}

/** A browser that keeps `kept`, after a page of this look has opened in it. */
function opened(theme: Theme, kept: Record<string, string>): Record<string, string> {
  const localStorage = Object.create({
    getItem: (key: string) => (Object.hasOwn(localStorage, key) ? localStorage[key] : null),
    setItem: (key: string, value: string) => void (localStorage[key] = value),
  });
  Object.assign(localStorage, kept);
  runInNewContext(theme.formerNames.replace(/^<script>|<\/script>$/gu, ""), { localStorage });
  return { ...localStorage };
}
const renamed = (names: unknown) =>
  readTheme(MANYTOWNS, pack({}, { "former-names.json": JSON.stringify(names) }));

test("what a browser keeps under a former name is copied once", () => {
  const theme = renamed({ "mill-blocked": "town-blocked", "mill-mine:": "town-mine:" });
  const first = opened(theme, { "mill-blocked": '["a"]', "mill-mine:hat": "1", other: "2" });
  assert.equal(first["town-blocked"], '["a"]');
  assert.equal(first["town-mine:hat"], "1");
  assert.equal(first["mill-blocked"], '["a"]');
  assert.equal(first.other, "2");
  // They took the block back since. It stays taken back.
  const later = opened(theme, { ...first, "town-blocked": "[]" });
  assert.equal(later["town-blocked"], "[]");
  // A name the game adds later is still copied.
  const more = renamed({ "mill-blocked": "town-blocked", other: "town-other" });
  assert.equal(opened(more, later)["town-other"], "2");
  assert.equal(opened(more, later)["town-blocked"], "[]");
});

test("what is there under the new name stays, and two lists become one", () => {
  const theme = renamed({ a: "b", c: "d" });
  const kept = opened(theme, { a: '["x","y"]', b: '["y","z"]', c: "old", d: "new" });
  assert.deepEqual(JSON.parse(kept.b!), ["y", "z", "x"]);
  assert.equal(kept.d, "new");
});

test("a list of former names with a mistake in it is refused, and no list is no script", () => {
  assert.equal(readTheme(MANYTOWNS, pack({})).formerNames, "");
  for (const wrong of [["a"], { a: "" }, { a: 1 }, { a: "a" }, { "a:": "b" }]) {
    assert.throws(() => renamed(wrong), /former-names\.json/u);
  }
  assert.ok(!renamed({ "</script>": "b" }).formerNames.slice(8, -9).includes("</script"));
});
