import { randomInt } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { PLAIN_LOOK, setTableLook } from "../src/chat/rp-table-look.ts";
import { PLAIN_SETUP, type Rules } from "../src/chat/rp-table-games.ts";
import { rolesFor, sideOf, type Role, werewolfLine } from "../src/chat/rp-werewolf-words.ts";
import type { WerewolfView } from "../src/chat/rp-werewolf.ts";
import type { TableAction } from "../src/game-tables/table-game.ts";
import { werewolf, type WerewolfState } from "../src/game-tables/werewolf.ts";

const person = (id: string) => ({ id, name: id.toUpperCase(), face: null });
const act = (t: WerewolfState, id: string, move: TableAction) =>
  werewolf.act(t, id, { game: t.games, step: t.step, ...move }, Infinity);
const pick = (t: WerewolfState, id: string, who: string | null) => act(t, id, { do: "pick", who });
const view = (t: WerewolfState, id: string | null) => werewolf.view(t, id) as WerewolfView;
const next = (t: WerewolfState) => werewolf.timeOut(t, "clock");
const one = (t: WerewolfState, id: string) => t.players.find((player) => player.id === id)!;
const said = (t: WerewolfState) => t.log.filter((l) => !l.staffOnly).map(({ text }) => text);
const inNow = (t: WerewolfState) => t.players.filter(({ out }) => !out);

const SEVEN: Record<string, Role> = {
  ...{ a: "wolf", b: "wolf", c: "seer", d: "healer" },
  ...{ e: "villager", f: "villager", g: "villager" },
};

/** A game with these roles, on its first night. */
function playing(roles: Record<string, Role> = SEVEN, rules: Rules = {}): WerewolfState {
  const t = werewolf.create({ ...PLAIN_SETUP, rules });
  const ids = Object.keys(roles);
  for (const id of ids) werewolf.sit(t, person(id), Infinity);
  act(t, ids[0]!, { do: "start" });
  for (const player of t.players) player.role = roles[player.id]!;
  return t;
}
/** Everybody is there, and picks nobody unless said otherwise. */
function allPick(t: WerewolfState, picks: Record<string, string> = {}): void {
  const { step } = t;
  for (const { id } of inNow(t)) if (t.step === step) pick(t, id, picks[id] ?? null);
}
/** The night of the second day, with everybody still in. */
function secondNight(roles = SEVEN, rules: Rules = {}): WerewolfState {
  const t = playing(roles, rules);
  allPick(t);
  next(t);
  next(t);
  allPick(t);
  expect([t.phase, t.day, inNow(t).length]).toEqual(["night", 2, Object.keys(roles).length]);
  return t;
}

afterEach(() => setTableLook(PLAIN_LOOK));

describe("a game of werewolf", () => {
  it("needs five, takes twelve, and deals a seer and few enough wolves", () => {
    const t = werewolf.create(PLAIN_SETUP);
    for (const id of ["a", "b", "c", "d"]) werewolf.sit(t, person(id), Infinity);
    expect(view(t, "a").canStart).toBe(false);
    expect(() => act(t, "a", { do: "start" })).toThrow("5 people");
    for (let i = 0; i < 8; i += 1) werewolf.sit(t, person(`p${i}`), Infinity);
    expect(() => werewolf.sit(t, person("late"), Infinity)).toThrow("taken");
    for (let n = 5; n <= 12; n += 1) {
      const roles = rolesFor(n);
      const count = (role: Role) => roles.filter((r) => r === role).length;
      expect([roles.length, count("wolf"), count("seer"), count("healer")]).toEqual([
        ...[n, n < 7 ? 1 : 2, 1, n < 7 ? 0 : 1],
      ]);
    }
  });

  it("takes nobody the first night, and one person the next", () => {
    const t = playing();
    allPick(t, { a: "e", b: "e" });
    expect(t.phase).toBe("night");
    next(t);
    expect([t.phase, inNow(t).length]).toEqual(["day", 7]);
    const later = secondNight();
    allPick(later, { a: "e", b: "e" });
    next(later);
    expect(one(later, "e").out).toBe("night");
    expect(said(later)).toContain("Morning comes, and E is gone.");
    expect(said(later)).toContain("E was a villager.");
  });

  it("lets the healer keep somebody safe, but not twice running", () => {
    const t = secondNight();
    allPick(t, { a: "e", b: "e", d: "e" });
    next(t);
    expect([one(t, "e").out, said(t).at(-1)]).toEqual([
      null,
      "Morning comes, and nobody is missing.",
    ]);
    next(t);
    allPick(t);
    expect(view(t, "d").me?.kept).toBe("e");
    expect(() => pick(t, "d", "e")).toThrow("last night");
    pick(t, "d", "d");
    expect(() => pick(t, "e", "e")).toThrow("somebody else");
  });

  it("tells the seer in the morning, and nobody else", () => {
    const t = playing();
    allPick(t, { c: "a" });
    expect(view(t, "c").me?.seen).toEqual([]);
    next(t);
    expect(view(t, "c").me?.seen).toEqual([{ id: "a", isWolf: true, day: 1 }]);
    for (const id of ["a", "b", "d", "e", null]) {
      expect(JSON.stringify(view(t, id))).not.toContain("isWolf");
    }
  });

  it("counts votes: most goes, a tie or most for nobody doesn't", () => {
    const vote = (picks: Record<string, string>) => {
      const t = playing();
      allPick(t);
      next(t);
      next(t);
      expect(t.phase).toBe("vote");
      allPick(t, picks);
      return t;
    };
    expect(inNow(vote({ c: "a", d: "a", e: "a", f: "a" })).map(({ id }) => id)).not.toContain("a");
    expect(inNow(vote({ c: "a", d: "a", e: "b", f: "b" })).length).toBe(7);
    expect(inNow(vote({ c: "a", d: "a" })).length).toBe(7);
  });

  it("votes sooner once more than half want to", () => {
    const t = playing();
    allPick(t);
    next(t);
    for (const id of ["a", "b", "c"]) act(t, id, { do: "vote-now" });
    act(t, "c", { do: "vote-now" });
    expect(t.phase).toBe("day");
    act(t, "d", { do: "vote-now" });
    expect(t.phase).toBe("vote");
    expect(() => act(t, "d", { do: "vote-now" })).toThrow("moved on");
  });

  it("refuses a pick that is too late, by somebody out, or of a wolf's own kind", () => {
    const t = secondNight();
    expect(() => pick(t, "a", "b")).toThrow("your own");
    expect(() => pick(t, "a", "nobody")).toThrow("still in");
    expect(() => werewolf.act(t, "a", { do: "pick", who: "e", step: 1 }, 0)).toThrow("moved on");
    allPick(t, { a: "e", b: "e" });
    next(t);
    expect(() => act(t, "e", { do: "vote-now" })).toThrow("out of this game");
    werewolf.sit(t, person("late"), Infinity);
    expect(() => act(t, "late", { do: "vote-now" })).toThrow("next game");
  });
});

describe("what a screen in werewolf is told", () => {
  it("is the same for a villager and a watcher whatever the others do at night", () => {
    const quiet = secondNight();
    const busy = structuredClone(quiet);
    allPick(busy, { a: "e", b: "f", c: "a", d: "c" });
    delete one(busy, "g").pick;
    for (const id of ["g", null]) expect(view(busy, id)).toEqual(view(quiet, id));
    expect(werewolf.turn(busy)).toEqual(werewolf.turn(quiet));
  });

  it("shows wolves each other and what they pick, and everybody else only themselves", () => {
    const t = secondNight();
    allPick(t, { a: "e", c: "a" });
    const known = (id: string | null) =>
      view(t, id)
        .players.flatMap((p) => (p.role ? [p.id] : []))
        .join("");
    expect(["a", "b", "c", "d", "g", null].map(known)).toEqual(["ab", "ab", "c", "d", "g", ""]);
    const picks = (id: string) =>
      view(t, id)
        .players.flatMap((p) => (p.pick === undefined ? [] : [p.id]))
        .join("");
    expect(["b", "c", "g"].map(picks)).toEqual(["ab", "c", "g"]);
  });

  it("keeps roles back until the end where that is the rule, but not from who is out", () => {
    const t = secondNight(SEVEN, { show: false });
    allPick(t, { a: "e", b: "e" });
    next(t);
    expect(said(t).join(" ")).not.toContain("was a");
    expect(view(t, "f").players.find(({ id }) => id === "e")?.role).toBeNull();
    expect(view(t, "e").players.every(({ role }) => role)).toBe(true);
  });

  it("gives staff the secrets only when the game is over", () => {
    const t = secondNight();
    const rounds = () => JSON.stringify(werewolf.rounds([{ at: new Date(), state: t }]));
    expect(rounds()).not.toContain("is a wolf");
    werewolf.stop!(t);
    expect(rounds()).toContain("is a wolf");
  });
});

describe("people who leave werewolf", () => {
  it("are out, and the game goes on or ends", () => {
    const t = playing();
    werewolf.leave(t, "e");
    expect([t.phase, one(t, "e").out]).toEqual(["night", "left"]);
    werewolf.leave(t, "a");
    werewolf.leave(t, "b");
    expect([t.phase, t.winner]).toEqual(["between", "village"]);
    const ended = werewolf.ended(t)!;
    expect(ended.winners.sort()).toEqual(["c", "d", "f", "g"]);
    expect(ended.players).toHaveLength(7);
  });

  it("are out after two misses in a row, but a sign in between is enough", () => {
    const t = playing();
    for (const id of ["a", "b", "c", "d", "e", "f"]) pick(t, id, null);
    next(t);
    next(t);
    for (const id of ["a", "b", "c", "d", "e"]) pick(t, id, null);
    next(t);
    expect([one(t, "g").out, one(t, "f").out]).toEqual(["missing", null]);
  });

  it("are no longer voted for", () => {
    const t = playing();
    allPick(t);
    next(t);
    next(t);
    for (const id of ["a", "b", "c"]) pick(t, id, "g");
    werewolf.leave(t, "g");
    expect(view(t, "a").players.find(({ id }) => id === "a")?.pick).toBeUndefined();
    for (const id of ["a", "b", "c", "d", "e", "f"]) pick(t, id, null);
    expect(t.phase).toBe("night");
  });

  it("let those left stop when it gets too few", () => {
    const t = playing({ a: "wolf", b: "seer", c: "villager", d: "villager", e: "villager" });
    expect(() => act(t, "a", { do: "stop" })).toThrow("enough");
    werewolf.leave(t, "e");
    werewolf.leave(t, "d");
    expect(view(t, "a").canStop).toBe(true);
    act(t, "a", { do: "stop" });
    act(t, "b", { do: "stop" });
    expect([t.phase, t.winner, werewolf.ended(t)?.players]).toEqual(["between", null, []]);
  });
});

describe("computer players in werewolf", () => {
  /** A table filled up to seven, with these people. */
  const filled = (...ids: string[]) => {
    const t = werewolf.create({ ...PLAIN_SETUP, computers: 6 });
    for (const id of ids) werewolf.sit(t, person(id), Infinity);
    act(t, ids[0]!, { do: "start" });
    return t;
  };
  const bots = (t: WerewolfState) => inNow(t).filter(({ mind }) => mind);
  /** Gives somebody this role, from whoever has it. */
  const deal = (t: WerewolfState, id: string, role: Role) => {
    const [me, other] = [one(t, id), t.players.find((player) => player.role === role)!];
    [me.role, other.role] = [other.role, me.role];
  };
  const until = (t: WerewolfState, phase: WerewolfState["phase"]) => {
    for (let i = 0; t.phase !== phase; i += 1) {
      expect(i).toBeLessThan(500);
      next(t);
    }
  };
  const talk = (t: WerewolfState, id: string, line: string, who: string) =>
    act(t, id, { do: "say", line, who });

  it("fill the seats that people leave free, and only where the table chose them", () => {
    expect(filled("a").players).toHaveLength(7);
    const t = filled("a", "b", "c");
    expect(bots(t)).toHaveLength(4);
    const marked = view(t, "a").players.filter(({ computer }) => computer);
    expect(marked.map(({ id }) => id).sort()).toEqual(
      bots(t)
        .map(({ id }) => id)
        .sort(),
    );
    expect(werewolf.totals(t).map(({ id }) => id)).toEqual(["a", "b", "c"]);
    const alone = werewolf.create(PLAIN_SETUP);
    werewolf.sit(alone, person("a"), Infinity);
    expect(view(alone, "a")).toMatchObject({ canStart: false, waiting: [{ id: "a" }] });
    expect(() => act(alone, "a", { do: "start" })).toThrow("5 people");
  });

  it("have done everything when night has fallen, and leave the choice to a person", () => {
    const t = filled("a", "b");
    expect(bots(t).every(({ pick }) => pick !== undefined)).toBe(true);
    expect(werewolf.turn(t)).toMatchObject({ waitingOn: ["clock"], ms: 45_000 });
    deal(t, "a", "wolf");
    for (const { id } of bots(t)) if (one(t, id).role === "wolf") one(t, id).pick = "b";
    const partner = t.players.find(({ id, role }) => role === "wolf" && id !== "a")!;
    const whom = inNow(t).find(({ role }) => role !== "wolf")!.id;
    pick(t, "a", whom);
    if (partner.mind) expect(partner.pick).toBe(whom);
    expect(partner.mind ? werewolf.pair!(t) : null).toBeNull();
  });

  it("talk and vote one after the other, inside the time there is", () => {
    const t = filled("a");
    until(t, "day");
    const { step } = t;
    let ms = 0;
    for (; t.phase === "day"; next(t)) {
      const turn = werewolf.turn(t);
      expect(view(t, "a").laterMs).toBe(4 * 60_000 - ms - turn.ms!);
      ms += turn.ms!;
    }
    expect([ms, t.step]).toEqual([4 * 60_000, step + 1]);
    expect(new Set(t.said.map(({ by }) => by)).size).toBe(bots(t).length);
    for (let beat = 1; beat < 9; beat += 1) next(t);
    expect(bots(t).every(({ pick }) => pick !== undefined)).toBe(true);
    expect(t.phase).toBe("vote");
    pick(t, "a", null);
    expect(t.phase).not.toBe("vote");
  });

  it("don't count when people want to vote, and don't wait when none are left in", () => {
    const t = filled("a", "b", "c");
    until(t, "day");
    act(t, "a", { do: "vote-now" });
    expect(t.phase).toBe("day");
    act(t, "b", { do: "vote-now" });
    expect(t.phase).toBe("vote");
    const alone = filled("a");
    until(alone, "day");
    one(alone, "a").out = "vote";
    let beats = 0;
    for (; alone.phase === "day"; next(alone)) beats += 1;
    expect(beats).toBeLessThan(60);
  });

  it("answer what is said to them, and hear only the lines there are", () => {
    const t = filled("a", "b");
    expect(() => talk(t, "a", "suspect", bots(t)[0]!.id)).toThrow("moved on");
    until(t, "day");
    const [bot] = bots(t);
    talk(t, "a", "ask", bot!.id);
    next(t);
    expect(view(t, "b").said.map(({ by }) => by)).toEqual(["a", bot!.id]);
    talk(t, "a", "suspect", bot!.id);
    expect(() => talk(t, "a", "suspect", bot!.id)).toThrow("already");
    for (const line of ["constructor", "anything"]) {
      expect(() => talk(t, "a", line, bot!.id)).toThrow("nobody here");
    }
    expect(() => talk(t, "a", "suspect", "a")).toThrow("somebody else");
    expect(() => {
      for (let i = 0; i < 30; i += 1) talk(t, "a", "ask", bot!.id);
    }).toThrow("enough");
    const without = playing();
    allPick(without);
    next(without);
    expect(() => talk(without, "a", "suspect", "b")).toThrow("nobody here");
  });

  it("decide from what their own screen shows", () => {
    const t = filled("a");
    until(t, "day");
    const bot = bots(t).find(({ role }) => role === "villager")!;
    const shown = view(t, bot.id);
    expect(shown.players.filter(({ role }) => role).map(({ id }) => id)).toEqual([bot.id]);
    // Nothing they keep in mind leaves the server.
    expect(JSON.stringify(view(t, "a"))).not.toMatch(/mind|seed|hasClaimed/u);
  });

  it("always play a game to its end", () => {
    for (let game = 0; game < 60; game += 1) {
      const t = werewolf.create({ ...PLAIN_SETUP, computers: 4 + (game % 8) });
      werewolf.sit(t, person("a"), Infinity);
      act(t, "a", { do: "start" });
      if (game % 3 === 0) werewolf.leave(t, "a");
      until(t, "between");
      expect(t.winner).not.toBeNull();
    }
  });
});

it("says everything in a setting's own words", () => {
  setTableLook({
    ...PLAIN_LOOK,
    names: { wolf: "traitor", villager: "sailor" },
    lines: {
      "dawn-out": "{name} went overboard.",
      night: "Lights out.",
      "was-role": "A {role}: {name}.",
    },
  });
  const t = secondNight();
  expect(said(t).at(-1)).toBe("Lights out.");
  allPick(t, { a: "e", b: "e" });
  next(t);
  expect(said(t)).toEqual(expect.arrayContaining(["E went overboard.", "A sailor: E."]));
  // What isn't reworded still uses the new names.
  setTableLook({ ...PLAIN_LOOK, names: { wolf: "outlaw", wolves: "outlaws", village: "$& crew" } });
  expect(werewolfLine("about-seer")).toBe("Every night you learn whether one person is an outlaw.");
  expect(werewolfLine("village-wins")).toBe("No outlaw is left. The $& crew wins.");
  expect(werewolfLine("was-role", { name: "{role}", role: "outlaw" })).toBe(
    "{role} was an outlaw.",
  );
});

it("always comes to an end, with the right side as winner", () => {
  for (let game = 0; game < 400; game += 1) {
    const n = 5 + (game % 8);
    const t = werewolf.create(PLAIN_SETUP);
    const ids = Array.from({ length: n }, (_, i) => `p${i}`);
    for (const id of ids) werewolf.sit(t, person(id), Infinity);
    act(t, "p0", { do: "start" });
    for (let turn = 0; t.phase !== "between"; turn += 1) {
      expect(turn).toBeLessThan(200);
      const { step } = t;
      for (const { id } of inNow(t)) {
        if (t.step !== step || t.phase === "day") break;
        const dice = randomInt(20);
        if (dice === 0) werewolf.leave(t, id);
        else if (dice > 2) {
          try {
            pick(t, id, inNow(t)[randomInt(inNow(t).length)]!.id);
          } catch {
            pick(t, id, null);
          }
        }
      }
      if (t.step === step) next(t);
    }
    const wolves = inNow(t).filter(({ role }) => sideOf(role) === "wolves").length;
    if (t.winner === "village") expect(wolves).toBe(0);
    else if (t.winner === "wolves") expect(wolves * 2).toBeGreaterThanOrEqual(inNow(t).length);
    else expect(inNow(t)).toEqual([]);
  }
});
