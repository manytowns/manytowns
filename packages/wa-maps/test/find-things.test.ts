import { describe, expect, it } from "vitest";
import { findThings } from "../src/plan/find-things.ts";

const NAMES = [
  "Market stall vegetables",
  "End table dark",
  "Card table",
  "Dome ribbed",
  "Bed single",
  "Iron street lamp lit",
  "Oak tree",
  "Tall pine",
  "Sofa brown",
  "Sedan red",
  "Car blue",
  "Crates stacked",
  "Benches two",
];
const find = (asked: string) => findThings(NAMES, asked, (name) => [name]);

describe("finding a thing", () => {
  it("goes by whole words", () => {
    expect(find("table")).toEqual(["End table dark", "Card table"]);
    expect(find("bed")).toEqual(["Bed single"]);
    expect(find("tree")).toEqual(["Oak tree", "Tall pine"]);
  });

  it("puts the word itself before what is like it", () => {
    expect(find("car")).toEqual(["Car blue", "Sedan red", "Card table"]);
  });

  it("knows everyday words, plurals and the start of a word", () => {
    expect(find("couch")).toEqual(["Sofa brown"]);
    expect(find("street light")).toEqual(["Iron street lamp lit"]);
    expect(find("streetlights")).toEqual(["Iron street lamp lit"]);
    expect(find("crate")).toEqual(["Crates stacked"]);
    expect(find("bench")).toEqual(["Benches two"]);
    expect(find("sof")).toEqual(["Sofa brown"]);
  });

  it("looks inside words only when nothing else fits", () => {
    expect(find("bbed")).toEqual(["Dome ribbed"]);
    expect(find("zeppelin")).toEqual([]);
    expect(find(" ")).toEqual(NAMES);
  });

  it("finds a thing by its other names after those called so", () => {
    const things = [
      ["Hay trough", "BENCH_HAY"],
      ["Bench", "SEAT_A"],
    ] as const;
    expect(findThings(things, "bench", ([name, other]) => [name, other]).map(([n]) => n)).toEqual([
      "Bench",
      "Hay trough",
    ]);
  });

  it("puts what is called just that first", () => {
    const barrels = ["Barrel of apples", "Water barrel", "Barrel"];
    expect(findThings(barrels, "barrels", (name) => [name])).toEqual([
      "Barrel",
      "Barrel of apples",
      "Water barrel",
    ]);
  });
});
