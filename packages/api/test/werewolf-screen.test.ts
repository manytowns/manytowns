import { describe, expect, it } from "vitest";
import {
  canPick,
  standingOf,
  werewolfChoices,
  werewolfHeadline,
  type WerewolfPlayerView,
  type WerewolfView,
} from "../src/chat/rp-werewolf.ts";

const player = (id: string, over: Partial<WerewolfPlayerView> = {}): WerewolfPlayerView => ({
  ...{ id, name: id.toUpperCase(), face: null, role: null, out: null, left: false },
  ...over,
});
const me = (over: object = {}): WerewolfView["me"] => ({
  ...{ id: "a", in: false, role: "villager", isPlaying: true, seen: [], kept: null },
  ...over,
});
const view = (over: Partial<WerewolfView> = {}): WerewolfView => ({
  ...{ kind: "werewolf", phase: "night", games: 1, step: 3, day: 2, waiting: [], me: me() },
  players: ["a", "b", "c", "d", "e"].map((id) => player(id)),
  ...{ ready: [], stops: [], canStop: false, news: [], winner: null, hasWon: false },
  ...{ canStart: false, hasFreeSeat: true, log: [] },
  ...over,
});
const say = (over: Partial<WerewolfView>) => werewolfChoices(view(over), { mode: null }).say;
const labels = (over: Partial<WerewolfView>) =>
  werewolfChoices(view(over), { mode: null }).buttons.map(({ label }) => label);

describe("the werewolf screen", () => {
  it("lets each role pick only what the server takes", () => {
    const picks = (over: Partial<WerewolfView>) => {
      const now = view(over);
      return now.players.filter((one) => canPick(now, one)).map(({ id }) => id);
    };
    expect(picks({})).toEqual(["b", "c", "d", "e"]);
    expect(picks({ me: me({ role: "healer", kept: "b" }) })).toEqual(["a", "c", "d", "e"]);
    const seen = [{ id: "c", isWolf: false, day: 1 }];
    expect(picks({ me: me({ role: "seer", seen }) })).toEqual(["b", "d", "e"]);
    const players = [player("a", { role: "wolf" }), player("b", { role: "wolf" }), player("c")];
    expect(picks({ me: me({ role: "wolf" }), players })).toEqual(["c"]);
    expect(picks({ phase: "day" })).toEqual([]);
    expect(picks({ me: me({ isPlaying: false }) })).toEqual([]);
    expect(picks({ me: null })).toEqual([]);
  });

  it("tells the seer in the morning, and only then", () => {
    const seer = me({ role: "seer", seen: [{ id: "c", isWolf: true, day: 2 }] });
    expect(say({ phase: "day", me: seer })).toBe("You looked at C: a wolf.");
    expect(say({ phase: "day", me: seer, day: 3 })).toBe("Talk it over.");
    expect(standingOf(view({ me: seer }), player("c"))).toBe("A wolf");
  });

  it("says who is still missing before a game, and who won after one", () => {
    const waiting = ["a", "b", "c"].map((id) => ({ id, name: id, face: null, in: true }));
    const between: Partial<WerewolfView> = { phase: "between", players: [], waiting };
    expect(say({ ...between, me: me({ in: true }) })).toBe("Waiting for 2 more. 3 are ready.");
    const over = { phase: "between", winner: "wolves" } as const;
    expect(say({ ...over, hasWon: true })).toBe("You won.");
    expect(say(over)).toBe("You lost.");
    expect(say({ ...over, me: me({ role: null }) })).toBe("");
    expect(werewolfHeadline(view({ phase: "between", winner: null }))).toBe("That game stopped");
  });

  it("offers to stop only where the table does, and once", () => {
    expect(labels({ phase: "day" })).toEqual(["I'm ready to vote"]);
    expect(labels({ phase: "day", canStop: true })).toHaveLength(2);
    expect(labels({ phase: "day", canStop: true, stops: ["a"] })).toHaveLength(1);
  });
});
