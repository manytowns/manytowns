import { describe, expect, it } from "vitest";
import { roundTripErrors } from "../src/validate.ts";
import type { WamFile } from "../src/wam.ts";

/**
 * Round-trip / no-one-way-trap check. Synthetic room graphs — the
 * function only reads path + areas[].properties[].{type,url}, so flat paths with
 * `<target>.wam` exits are enough. A relative exit resolves against the room's
 * dir; top-level rooms make `b.wam` -> `b`.
 */

const room = (path: string, ...exits: string[]) => ({
  path,
  wam: {
    areas: exits.map((t, i) => ({
      name: `exit-${i}`,
      properties: [{ type: "exit", url: `${t}.wam` }],
    })),
  } as unknown as WamFile,
});

describe("roundTripErrors", () => {
  it("passes a two-room round trip (a<->b)", () => {
    expect(roundTripErrors([room("a", "b"), room("b", "a")], "a")).toEqual([]);
  });

  it("passes a longer cycle back to root (a->b->c->a)", () => {
    const rooms = [room("a", "b"), room("b", "c"), room("c", "a")];
    expect(roundTripErrors(rooms, "a")).toEqual([]);
  });

  it("BITES on a dead-end target (a->b, b has no exit)", () => {
    const errs = roundTripErrors([room("a", "b"), room("b")], "a");
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/"b" is reachable from "a".*one-way trap/);
  });

  it("BITES on a chain that never returns (a->b->c, no returns)", () => {
    const rooms = [room("a", "b"), room("b", "c"), room("c")];
    const errs = roundTripErrors(rooms, "a");
    // both b and c are reachable from a but cannot get back
    expect(errs).toEqual([
      expect.stringMatching(/"b" is reachable/),
      expect.stringMatching(/"c" is reachable/),
    ]);
  });

  it("does NOT flag a dead-end that is unreachable from root", () => {
    // d is a dead-end but nothing leads to it from a — not on the player flow.
    const rooms = [room("a", "b"), room("b", "a"), room("d")];
    expect(roundTripErrors(rooms, "a")).toEqual([]);
  });

  it("ignores external scheme:// exits when resolving the graph", () => {
    // b's only exit leaves the game world → within the map graph it can't return.
    const rooms = [room("a", "b"), { ...room("b") }];
    (rooms[1]!.wam.areas as unknown[]).push({
      name: "external",
      properties: [{ type: "exit", url: "https://vtt.example/x" }],
    });
    const errs = roundTripErrors(rooms, "a");
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/"b" is reachable/);
  });
});
