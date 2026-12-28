import { expect, it } from "vitest";
import { inOrder } from "../src/chat/rp-who.ts";
import type { HerePerson } from "../src/whos-here.ts";

it("puts whoever is here before whoever signed up and isn't", () => {
  const person = (id: string, room: string | null): HerePerson => ({
    ...{ id, name: id, character: id, picture: null, playing: null, room },
  });
  const people = [person("a", null), person("b", "The mill"), person("c", null), person("d", "x")];
  expect(inOrder({ game: true, people }).map(({ id }) => id)).toEqual(["b", "d", "a", "c"]);
});
