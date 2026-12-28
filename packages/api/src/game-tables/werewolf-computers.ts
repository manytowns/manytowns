/**
 * How computer players play werewolf. They know what a person in their seat would see on the
 * screen (WerewolfView), what was said at the table and who voted for whom, and nothing else.
 */
import { randomInt } from "node:crypto";
import { aRole, roleName } from "../chat/rp-werewolf-words.ts";
import type { WerewolfPlayerView, WerewolfView } from "../chat/rp-werewolf.ts";

export type SpokenKind = "suspect" | "trust" | "ask" | "seer" | "result" | "other";

/** One line said at the table. `result` is what a seer, or somebody who says they are, saw. */
export interface Spoken {
  by: string;
  day: number;
  kind: SpokenKind;
  text: string;
  who?: string;
  isWolf?: boolean;
}

export interface CastVote {
  day: number;
  by: string;
  who: string;
}

/** What everybody at the table has heard and seen in this game. */
export interface Heard {
  said: readonly Spoken[];
  votes: readonly CastVote[];
}

/** What a computer player keeps in mind through a game. */
export interface Mind {
  seed: number;
  /** From 0 to 1: how soon it speaks up. */
  bold: number;
  /** Has said that it is the seer, truly or not. */
  hasClaimed: boolean;
  /** What a lying wolf says it saw. */
  made: Array<{ id: string; isWolf: boolean }>;
  /** Whose results it has told. */
  told: string[];
}

interface Thought {
  id: string;
  score: number;
  why: string;
}

const chance = (): number => randomInt(1_000_000) / 1_000_000;
const oneOf = <T>(list: readonly T[]): T => list[randomInt(list.length)]!;

export const newMind = (): Mind => ({
  seed: randomInt(2 ** 31),
  bold: chance(),
  hasClaimed: false,
  made: [],
  told: [],
});

/** The same feeling about the same person all game, from -1 to 1. */
function feelingAbout(id: string, seed: number): number {
  let hash = 2166136261 ^ seed;
  for (const letter of id) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
  hash = Math.imul(hash ^ (hash >>> 15), 2246822507);
  return ((hash >>> 8) % 2001) / 1000 - 1;
}

const myself = ({ players, me }: WerewolfView): WerewolfPlayerView =>
  players.find(({ id }) => id === me!.id)!;
const othersIn = ({ players, me }: WerewolfView): WerewolfPlayerView[] =>
  players.filter(({ id, out }) => !out && id !== me!.id);

/** Everybody who says they are the seer. */
const seersSaid = ({ said }: Heard): string[] => [
  ...new Set(said.filter(({ kind }) => kind === "seer" || kind === "result").map(({ by }) => by)),
];

/**
 * How much each of the others is suspected, most first. A wolf thinks as a villager would, so that
 * it sounds like one.
 */
function thoughtsOf(view: WerewolfView, mind: Mind, heard: Heard): Thought[] {
  const me = myself(view);
  const amWolf = me.role === "wolf";
  const [wolf, seer] = [aRole(roleName("wolf")), roleName("seer")];
  const nameOf = (id: string) =>
    id === me.id ? "me" : view.players.find((one) => one.id === id)!.name;
  /** What somebody who is out turned out to be; null while that isn't known. */
  const wasWolf = (id: string): boolean | null => {
    const one = view.players.find((player) => player.id === id)!;
    return one.out && one.role ? one.role === "wolf" : null;
  };
  const claims = seersSaid(heard);
  const results = heard.said.filter(({ kind }) => kind === "result");
  const hasLied = (by: string): boolean =>
    (me.role === "seer" && by !== me.id) ||
    view.players.some(({ id, out, role }) => out && role === "seer" && id !== by) ||
    results.some((one) => {
      if (one.by !== by) return false;
      const was = wasWolf(one.who!);
      return (was !== null && was !== one.isWolf) || (one.who === me.id && one.isWolf && !amWolf);
    });
  const honest = claims.filter((id) => !hasLied(id));

  const reasons = new Map<string, Array<[number, string]>>();
  const add = (id: string, weight: number, why = "") => {
    reasons.set(id, [...(reasons.get(id) ?? []), [weight, why]]);
  };
  const today = heard.said.filter(({ day }) => day === view.day);
  for (const { id, computer } of othersIn(view)) {
    add(id, 0.45 * feelingAbout(id, mind.seed));
    if (claims.includes(id)) {
      if (hasLied(id)) add(id, 7, `isn't the ${seer}, whatever they say`);
      else if (honest.length > 1) add(id, 0.7, `may be lying about being the ${seer}`);
      else add(id, -2.5);
    }
    // People may be talking out loud or in chat, where no computer player hears them.
    if (computer && today.length > 5 && !today.some(({ by }) => by === id)) {
      add(id, 0.25, "is very quiet");
    }
  }
  for (const { by, who, isWolf } of results) {
    if ((by === me.id && !amWolf) || hasLied(by)) continue;
    const weight = honest.length > 1 ? 1 : 3.2;
    if (!isWolf) add(who!, -weight);
    else if (by === me.id) add(who!, weight, `is ${wolf}, I saw it myself`);
    else add(who!, weight, `was seen by ${nameOf(by)}`);
  }
  for (const { id, isWolf } of view.me!.seen) {
    add(id, isWolf ? 50 : -50, isWolf && mind.hasClaimed ? `is ${wolf}, I saw it myself` : "");
  }
  const counted = new Set<string>();
  for (const { by, who, kind, day } of heard.said) {
    if (!who || (kind !== "suspect" && kind !== "trust")) continue;
    const key = `${by} ${who} ${kind} ${day}`;
    if (counted.has(key)) continue;
    counted.add(key);
    const was = wasWolf(who);
    const isAgainst = kind === "suspect";
    if (was === null) {
      if (day === view.day) {
        add(who, isAgainst ? 0.3 : -0.25, chance() < 0.35 ? `worries ${nameOf(by)} too` : "");
      }
      if (who === me.id && isAgainst) add(by, 0.3, "was quick to point at me");
    } else if (was) {
      add(by, isAgainst ? -0.7 : 1, `spoke up for ${nameOf(who)}, who was ${wolf}`);
    } else if (isAgainst) add(by, 0.3, `was after ${nameOf(who)}, who wasn't ${wolf}`);
  }
  for (const { by, who } of heard.votes) {
    const was = wasWolf(who);
    if (was === true) add(by, -1.1);
    else if (was === false) add(by, 0.55, `voted for ${nameOf(who)}, who wasn't ${wolf}`);
    else if (who === me.id) add(by, 0.25, "voted for me");
  }
  return othersIn(view)
    .map(({ id, role }) => {
      const list = reasons.get(id) ?? [];
      let score = list.reduce((sum, [weight]) => sum + weight, 0);
      // A wolf doesn't point at the other one, until everybody does.
      if (amWolf && role === "wolf") score -= score > 3 ? 0.5 : 2.5;
      const [best] = list
        .filter(([weight, why]) => weight > 0 && why)
        .sort(([one], [other]) => other - one);
      return { id, score, why: best?.[1] ?? "" };
    })
    .sort((one, other) => other.score - one.score);
}

export function pickAtNight(view: WerewolfView, mind: Mind, heard: Heard): string | null {
  const me = myself(view);
  const others = othersIn(view);
  const seers = seersSaid(heard).filter((id) =>
    others.some((one) => one.id === id && one.role !== "wolf"),
  );
  if (me.role === "wolf") {
    const partner = others.find(({ role, pick }) => role === "wolf" && pick);
    if (partner) return partner.pick!;
    if (seers.length > 0 && chance() < 0.75) return oneOf(seers);
    // Those nobody suspects do the village most good.
    const heat = (id: string) =>
      heard.said.filter(({ kind, who }) => kind === "suspect" && who === id).length + chance();
    const prey = others
      .filter(({ role }) => role !== "wolf")
      .map(({ id }) => [heat(id), id] as const);
    return prey.sort(([one], [other]) => one - other)[0]?.[1] ?? null;
  }
  if (me.role === "healer") {
    const { kept } = view.me!;
    const good = seers.filter((id) => id !== kept);
    if (good.length > 0) return oneOf(good);
    return oneOf([me, ...others].map(({ id }) => id).filter((id) => id !== kept));
  }
  const known = new Set(view.me!.seen.map(({ id }) => id));
  return thoughtsOf(view, mind, heard).find(({ id }) => !known.has(id))?.id ?? null;
}

/** Who it votes for, or null for nobody. The votes so far pull a little. */
export function voteOf(view: WerewolfView, mind: Mind, heard: Heard): string | null {
  const votes = (id: string) => view.players.filter((one) => !one.out && one.pick === id).length;
  const [best] = thoughtsOf(view, mind, heard)
    .map(({ id, score }) => ({ id, score: score + 0.35 * votes(id) + chance() * 0.2 }))
    .sort((one, other) => other.score - one.score);
  return best && best.score > (view.day === 1 ? 0.55 : 0.35) ? best.id : null;
}

/** What it says now, or null for nothing. `asked` is what somebody has just said to it. */
export function speak(
  view: WerewolfView,
  mind: Mind,
  heard: Heard,
  asked?: SpokenKind,
): Spoken | null {
  const me = myself(view);
  const { said } = heard;
  const [seer, wolf] = [roleName("seer"), aRole(roleName("wolf"))];
  const nameOf = (id: string) => view.players.find((one) => one.id === id)!.name;
  const isIn = (id: string) => view.players.some((one) => one.id === id && !one.out);
  /** One of these lines, and not one that was just heard. */
  const say = (
    kind: SpokenKind,
    lines: readonly string[],
    about: Pick<Spoken, "who" | "isWolf"> = {},
  ): Spoken => {
    const fresh = lines.filter((line) => !said.some(({ text }) => text === line));
    return { by: me.id, day: view.day, kind, text: oneOf(fresh.length ? fresh : lines), ...about };
  };
  const today = said.filter(({ day }) => day === view.day);
  const mine = today.filter(({ by }) => by === me.id);
  const spokeAfter = (one: Spoken) => mine.some((line) => said.indexOf(line) > said.indexOf(one));
  const against = today.filter(
    ({ who, kind, isWolf }) =>
      who === me.id && (kind === "suspect" || (kind === "result" && isWolf)),
  );
  const list = thoughtsOf(view, mind, heard);
  const top = list[0];
  const calm = list.at(-1);

  const pointAt = ({ id, score, why }: Thought): Spoken => {
    const name = nameOf(id);
    if (score > 2.5)
      return say("suspect", [`It's ${name}. ${name} ${why || "has to go"}.`], { who: id });
    const lines = why
      ? [
          `I suspect ${name}, who ${why}.`,
          `What about ${name}? ${name} ${why}.`,
          `${name} ${why}. I don't like it.`,
          `Has nobody noticed? ${name} ${why}.`,
        ]
      : [
          `It's only a feeling, but I'd watch ${name}.`,
          `${name} looked away just now.`,
          `I don't know why, but ${name} worries me.`,
        ];
    return say("suspect", lines, { who: id });
  };

  // A wolf who is found out, or whose partner is, may say the seer is lying.
  if (me.role === "wolf" && !mind.hasClaimed) {
    const teller = today.find(
      ({ kind, who, isWolf }) =>
        kind === "result" && isWolf && view.players.some((p) => p.id === who && p.role === "wolf"),
    );
    if (teller && isIn(teller.by) && chance() < (teller.who === me.id ? 0.6 : 0.15)) {
      const name = nameOf(teller.by);
      mind.hasClaimed = true;
      mind.made.push({ id: teller.by, isWolf: true });
      mind.told.push(teller.by);
      const line = `${name} is lying. I'm the ${seer}, and I saw ${name}: ${wolf}!`;
      return say("result", [line], { who: teller.by, isWolf: true });
    }
  }
  // The seer speaks up with something to tell, or in danger.
  if (me.role === "seer") {
    const fresh = view.me!.seen.filter(({ id }) => !mind.told.includes(id) && isIn(id));
    const isInDanger = against.length > 1 || seersSaid(heard).some((id) => id !== me.id);
    const speaksUp =
      isInDanger ||
      (fresh.some(({ isWolf }) => isWolf) && chance() < 0.45 + 0.4 * mind.bold + 0.2 * view.day) ||
      (view.day > 2 && fresh.length > 0 && chance() < 0.5);
    if (mind.hasClaimed || speaksUp) {
      const isFirst = !mind.hasClaimed;
      const told = fresh.find(({ isWolf }) => isWolf) ?? fresh.at(-1);
      mind.hasClaimed = true;
      if (told) {
        mind.told.push(told.id);
        const what = `${told.isWolf ? "" : "not "}${wolf}`;
        const line = isFirst
          ? `I have to tell you: I'm the ${seer}. I looked at ${nameOf(told.id)}, and that's ${what}.`
          : `I looked at ${nameOf(told.id)}: ${what}.`;
        return say("result", [line], { who: told.id, isWolf: told.isWolf });
      }
      if (isFirst) return say("seer", [`Stop. I'm the ${seer}. Send me away and you're blind.`]);
    }
  }
  if (asked === "ask") {
    if (top && top.score > 0.2) return pointAt(top);
    return say("other", [
      "I really can't tell yet.",
      "Nobody stands out to me so far.",
      "Ask me again tomorrow. If I'm still here.",
    ]);
  }
  const last = against.at(-1);
  if (last && (asked || mine.length < 3) && !spokeAfter(last)) {
    const name = nameOf(last.by);
    if (last.kind === "result") {
      return say(
        "suspect",
        [
          `${name} is no ${seer}. ${wolf[0]!.toUpperCase()}${wolf.slice(1)} would say exactly that.`,
          `That's a lie! Look at ${name}, not at me.`,
        ],
        { who: last.by },
      );
    }
    if (isIn(last.by) && chance() < 0.45) {
      return say(
        "suspect",
        [
          `Me? And why is ${name} so sure of that?`,
          `Funny that ${name} points at me. I'd look there.`,
        ],
        { who: last.by },
      );
    }
    return say("other", [
      "Me? I was asleep like everybody else.",
      "It isn't me. You'll be sorry if you send me away.",
      `I'm not ${wolf}. What else can I say?`,
      "Then you'll find out tomorrow that you were wrong.",
      `You have the wrong one, ${name}.`,
      ...(view.day > 1 ? ["Look at my votes. I have nothing to hide."] : []),
    ]);
  }
  const claim = today
    .filter(({ kind, by, who }) => kind === "result" && by !== me.id && who !== me.id && isIn(by))
    .at(-1);
  if (claim && !spokeAfter(claim)) {
    const scoreOf = (id: string) => list.find((one) => one.id === id)?.score ?? 0;
    const [teller, whom] = [nameOf(claim.by), nameOf(claim.who!)];
    if (scoreOf(claim.by) > 0.5) {
      return say(
        "suspect",
        [
          `I don't believe ${teller}.`,
          `Anybody can say they're the ${seer}, ${teller}.`,
          `${teller}, the ${seer}? No.`,
        ],
        { who: claim.by },
      );
    }
    if (claim.isWolf && scoreOf(claim.who!) > 0.8) {
      return say(
        "suspect",
        [
          `Then it's ${whom}. I believe ${teller}.`,
          `That's good enough for me. ${whom} has to go.`,
        ],
        { who: claim.who! },
      );
    }
  }
  if (
    top &&
    top.score > 0.3 &&
    !mine.some(({ who, kind }) => kind === "suspect" && who === top.id)
  ) {
    return pointAt(top);
  }
  if (calm && calm.score < -0.5 && !mine.some(({ kind }) => kind === "trust") && chance() < 0.5) {
    const name = nameOf(calm.id);
    return say(
      "trust",
      [
        `I trust ${name}.`,
        `Leave ${name} alone, I'd say.`,
        `If anybody is honest here, it's ${name}.`,
      ],
      { who: calm.id },
    );
  }
  if (mine.length > 0) return null;
  return say(
    "other",
    view.day === 1
      ? [
          "Well. One of us isn't what they seem.",
          "I slept badly. Did anybody hear anything?",
          "Let's not send somebody away for nothing.",
          "Somebody here is very calm about all this.",
          "I don't like the first day. We know nothing.",
        ]
      : [
          "We can't go on like this.",
          "Think about who voted for whom.",
          "Somebody here is smiling.",
          "I still don't know. Convince me.",
          "Who has been quiet? That's what I'd ask.",
        ],
  );
}
