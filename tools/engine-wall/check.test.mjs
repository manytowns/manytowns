import assert from "node:assert/strict";
import { test } from "node:test";
import { compare, linksToGames, namesAGame, shrink } from "./check.mjs";

const games = new Map([["@manytowns/chess", "games/chess"]]);

test("finds every way a file can point at a game", () => {
  const source = `
    import { a } from "../../../games/chess/api/src/bench.ts";
    const b = await import('@manytowns/chess/api/src/bleeding.ts');
    const c = new URL("../../../games/chess/api/src/data/rules.json", import.meta.url);
    import { d } from "@manytowns/api/src/app.ts";
    import { e } from "./games/draughts.ts";
    // games/chess is only named here
  `;
  assert.deepEqual(linksToGames("packages/api/src/app.ts", source, games), [
    "games/chess/api/src/bench.ts",
    "games/chess/api/src/bleeding.ts",
    "games/chess/api/src/data/rules.json",
  ]);
});

test("knows a game's words from everyday ones", () => {
  const words = [/\bXO\b/, /\bkobolds?\b/i];
  for (const text of ["the XO sheet", "maps/kobold.tmj", "Kobolds"])
    assert.equal(namesAGame(text, words), true, text);
  for (const text of ["XOR", "a town hall"]) assert.equal(namesAGame(text, words), false, text);
});

const known = { links: { "a.ts": ["games/x/1.ts", "games/x/2.ts"] }, words: ["a.ts", "b.ts"] };
const found = { links: { "a.ts": ["games/x/2.ts", "games/x/3.ts"] }, words: ["b.ts", "c.ts"] };

test("tells what is new from what is gone", () => {
  assert.deepEqual(compare(known, found), {
    links: { added: ["a.ts -> games/x/3.ts"], gone: ["a.ts -> games/x/1.ts"] },
    words: { added: ["c.ts"], gone: ["a.ts"] },
  });
});

test("only ever takes lines off the list", () => {
  assert.deepEqual(shrink(known, found), {
    links: { "a.ts": ["games/x/2.ts"] },
    words: ["b.ts"],
  });
});
