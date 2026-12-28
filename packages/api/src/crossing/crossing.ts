/**
 * From one world to another, on another site. The town's server (rpgjs/src/server/crossing.ts) does
 * the walking between browsers and sites; what may happen is decided here.
 *
 *   home  /leave    may they go there, and do they know who runs it?
 *   there /visit    notes in their browser that they are on the way
 *   home  /leave    gives the pass, for that note
 *   there /arrive   reads it, and lets them in
 *
 * Somebody who opens the other world's address starts at its /visit, and the rest is the same.
 */
import { and, eq, schema, type Db } from "@manytowns/db";
import { loadPlayedCharacter } from "../character-selection.ts";
import type { ApiConfig } from "../config.ts";
import type { GameParts } from "../game/game.ts";
import { findPlayerByIdentifier, homeOf, isVisitor } from "../identity.ts";
import { activeBanForPlayer } from "../player-management/moderation.ts";
import { admit, createPasswordCheck, isAdmitted, isInvite, readGate } from "./gate.ts";
import { readFinds } from "./finder.ts";
import { guestName, letGuestIn } from "./guests.ts";
import {
  askWorld,
  findOtherWorld,
  IS_HERE,
  listOtherWorlds,
  ownAddress,
  plainWords,
  worldAddress,
  worldKey,
  type OtherWorld,
} from "./other-worlds.ts";
import { markOf, QUIET_MS, type Found } from "./listed.ts";
import { idAt, LONGEST_PASS, readPass, writePass } from "./pass.ts";
import { readPublic } from "./read-public.ts";

export interface Refusal {
  refused: string;
  title: string;
}
/** Somebody at our gate: they are in, or not, or the password is needed first. */
export type Arriving =
  Refusal | { who: string } | { askPassword: { isWrong: boolean; name: string } };
export type Leaving =
  | Refusal
  /** They have to be told first whose place it is. */
  | { ask: Pick<OtherWorld, "address" | "name" | "runBy"> }
  | { go: string };

/** What the Travel tab shows of the worlds beyond this one. */
export interface OtherWorlds {
  /** Where a guest came from. */
  home: { address: string; name: string } | null;
  worlds: (Pick<Found, "address" | "name" | "runBy" | "lock" | "isOfficial" | "isUp"> & {
    /** Null: nobody told us lately. */
    people: number | null;
    /** With their own character. Otherwise it is an address to open, like any other. */
    canWalk: boolean;
  })[];
}

const NO_NAME = "somebody who gives no name";
/** A world that only a player told us of isn't asked more often than this, nor more of them at once. */
const ASK_AGAIN_MS = 60_000;
const MOST_ASKED = 100;
const STATE = /^[\w-]{20,100}$/u;
const refuse = (title: string, refused: string): Refusal => ({ title, refused });
const NO_WAY = refuse(
  "This way is shut",
  "It leads to another world, and staff here haven't opened the way.",
);

export function createCrossing(
  db: Db,
  config: ApiConfig,
  game: Pick<GameParts, "rooms"> = {},
  ask: (address: string) => Promise<{ name: string; key: string } | null> = askWorld,
  /** For an address that only a player gave us. */
  askUnlisted: (address: string) => ReturnType<typeof askWorld> = (address) =>
    askWorld(address, IS_HERE.test(address) ? undefined : readPublic),
) {
  const own = ownAddress(config);

  const isRightPassword = createPasswordCheck();
  /**
   * Another world, by what our own staff say about it. When they say nothing: by the list of our
   * setting, where only the people who run the setting mark a world as official.
   */
  async function worldAt(address: string): Promise<OtherWorld | null> {
    const listed = await findOtherWorld(db, address);
    if (listed) return listed;
    const [gate, { worlds, heardAt }] = await Promise.all([readGate(db), readFinds(db)]);
    const found = worlds.find((world) => world.address === address);
    if (!found || address === own || !config.setting) return null;
    return {
      ...{ address, name: found.name, updatedAt: heardAt! },
      runBy: found.runBy ?? NO_NAME,
      leadsThere:
        gate.showsOthers &&
        found.welcomesOfficial &&
        worlds.some((world) => world.address === own && world.isOfficial),
      welcomes: gate.welcomesOfficial && found.isOfficial,
    };
  }

  const askedLately = new Map<string, { at: number; answer: ReturnType<typeof askWorld> }>();
  /**
   * A world that isn't public, which a player has the address of. Its own page says that it lets in
   * the players of official worlds, as the list would. Not one that was taken off the list.
   */
  async function unlistedAt(typed: string): Promise<OtherWorld | null> {
    const address = worldAddress(typed, own);
    if (!address || !config.setting) return null;
    const [gate, { worlds, leftOut }] = await Promise.all([readGate(db), readFinds(db)]);
    const weAreOfficial = worlds.some((world) => world.address === own && world.isOfficial);
    if (!gate.showsOthers || !weAreOfficial || leftOut.includes(markOf(address))) return null;
    const now = Date.now();
    for (const [one, { at }] of askedLately) if (now - at > ASK_AGAIN_MS) askedLately.delete(one);
    if (!askedLately.has(address)) {
      if (askedLately.size >= MOST_ASKED) return null;
      askedLately.set(address, { at: now, answer: askUnlisted(address) });
    }
    const there = await askedLately.get(address)!.answer;
    if (there?.said.setting !== config.setting || there.said.welcomesOfficial !== true) return null;
    return {
      ...{ address, name: plainWords(there.name) || new URL(address).host },
      ...{ runBy: plainWords(there.said.runBy) || NO_NAME, updatedAt: new Date(now) },
      ...{ leadsThere: true, welcomes: false },
    };
  }

  /**
   * `to` is a whole address there. `from` is the room here they walk out of, as a path, to come back
   * to. With `state` they are on the way, and get the pass.
   */
  async function leave(asked: {
    who: string;
    to: string;
    from?: string;
    state?: string;
    hasAgreed?: boolean;
  }): Promise<Leaving> {
    const { who, from, state, hasAgreed } = asked;
    if (!URL.canParse(asked.to)) return NO_WAY;
    const to = new URL(asked.to);
    const player = await findPlayerByIdentifier(db, who);
    if (!player?.identityActive || player.roomTokenReauthRequired) {
      return refuse("You are signed out", "Sign in again, then come back to this door.");
    }
    const home = homeOf(player.authentikSub);
    if (home === to.origin) return { go: to.href };
    const known = await worldAt(to.origin);
    const world = known ?? (await unlistedAt(to.origin));
    if (!world) return NO_WAY;
    if (!world.leadsThere) {
      // Its players come here. Anybody else goes by its own front door, without a pass.
      return world.welcomes ? { go: to.href } : NO_WAY;
    }
    if (home) return refuse("You are a guest here", "Go home first, and set out from there.");
    if (isVisitor(player)) {
      return refuse("You are visiting", "Only somebody with an account here can go there.");
    }

    const room = new URL(from ?? "/", own).href;
    const { ban } = await activeBanForPlayer(db, player.id, room);
    if (ban) return refuse("You can't leave from here", ban.reason);
    const whyNot = await game.rooms?.whyNotLeave?.(player, {
      address: world.address,
      name: world.name,
    });
    if (whyNot) return refuse("You can't leave now", whyNot);

    const character = await loadPlayedCharacter(db, player.id);
    if (character?.possessing) {
      return refuse(
        `You are playing ${character.possessing.displayName}`,
        "Only a character of your own can go there. Stop playing this one first.",
      );
    }
    const look =
      character &&
      (await db.query.characterAppearance.findFirst({
        where: eq(schema.characterAppearance.characterId, character.id),
      }));
    if (!look) return refuse("You have no character yet", "Make one first, then come back.");
    // With `state` they were there a moment ago.
    if (state === undefined && known && !(await ask(world.address))) {
      return refuse(`${world.name} is shut`, "Nobody answers there now. Try again later.");
    }

    if (hasAgreed) {
      await db
        .insert(schema.worldCrossings)
        .values({ playerId: player.id, address: world.address, runBy: world.runBy })
        .onConflictDoUpdate({
          target: [schema.worldCrossings.playerId, schema.worldCrossings.address],
          set: { runBy: world.runBy, agreedAt: new Date() },
        });
    } else {
      const agreed = await db.query.worldCrossings.findFirst({
        where: and(
          eq(schema.worldCrossings.playerId, player.id),
          eq(schema.worldCrossings.address, world.address),
          // They said yes to whoever ran it then.
          eq(schema.worldCrossings.runBy, world.runBy),
        ),
      });
      if (!agreed) return { ask: world };
    }

    if (state === undefined) {
      const visit = new URL("/visit", world.address);
      visit.searchParams.set("from", own);
      visit.searchParams.set("room", to.pathname + to.hash);
      if (from) visit.searchParams.set("back", from);
      return { go: visit.href };
    }
    if (!STATE.test(state)) return NO_WAY;
    const key = await worldKey(db);
    const { bodyType, skinTint, layers } = look;
    const pass = writePass(key, {
      ...{ from: own, to: world.address, state, name: character.name },
      id: idAt(key, world.address, player.id),
      look: { bodyType, skinTint, layers },
    });
    if (pass.length > LONGEST_PASS) {
      return refuse("You can't go there", "Something is wrong with your character's look.");
    }
    const arrive = new URL("/arrive", world.address);
    arrive.searchParams.set("pass", pass);
    return { go: arrive.href };
  }

  /** The worlds whose players may come in here. */
  async function welcomed(): Promise<{ address: string; name: string }[]> {
    const [listed, gate] = await Promise.all([listOtherWorlds(db), readGate(db)]);
    const found = gate.welcomesOfficial && config.setting ? (await readFinds(db)).worlds : [];
    const ours = new Set([own, ...listed.map(({ address }) => address)]);
    return [
      ...listed.filter(({ welcomes }) => welcomes),
      ...found.filter(({ address, isOfficial }) => isOfficial && !ours.has(address)),
    ].map(({ address, name }) => ({ address, name }));
  }

  const isInvited = async (code: string): Promise<boolean> => isInvite(await readGate(db), code);

  async function arrive(asked: {
    from: string;
    state: string;
    pass: string;
    /** What they typed at the gate. */
    password?: string;
    /** The end of the invite link they came with. */
    invite?: string;
  }): Promise<Arriving> {
    const { from, state, pass, password, invite } = asked;
    const world = await worldAt(from);
    if (!world?.welcomes) {
      return refuse("You can't come in", "Players from there aren't let in here.");
    }
    const there = await ask(world.address);
    if (!there) {
      return refuse("You can't come in now", `${world.name} doesn't answer. Try again later.`);
    }
    const read = readPass(pass, there.key, { from: world.address, to: own, state });
    if (!read) return refuse("That pass isn't good any more", "Set out again from the start.");

    const who = guestName(read);
    const gate = await readGate(db);
    const before = await findPlayerByIdentifier(db, who);
    const hasInvite = isInvite(gate, invite);
    let by: "invite" | "password" | null = hasInvite ? "invite" : null;
    const isIn = gate.lock === "open" || (before && (await isAdmitted(db, gate, before.id)));
    if (!isIn && !by) {
      if (gate.lock === "invited") {
        return refuse("This place is by invitation", "Ask whoever runs it for an invite link.");
      }
      if (!password) return { askPassword: { isWrong: false, name: config.brandName } };
      const tried = await isRightPassword(gate, who, password);
      if (tried === "wait") {
        return refuse("Too many tries", "Ask whoever runs this place, and try again in an hour.");
      }
      if (tried === "wrong") return { askPassword: { isWrong: true, name: config.brandName } };
      by = "password";
    }
    const guest = await letGuestIn(db, config, read);
    if (by) await admit(db, guest.playerId, by);
    return { who: guest.who };
  }

  /** Why a guest may not be here after all; null for anybody else, and for one who may. */
  async function whyNotHere(player: { id: string; authentikSub: string }): Promise<Refusal | null> {
    const home = homeOf(player.authentikSub);
    if (!home) return null;
    if (!(await worldAt(home))?.welcomes) {
      return refuse("You can't come in", "Players from your world aren't let in here any more.");
    }
    if (await isAdmitted(db, await readGate(db), player.id)) return null;
    return refuse("This place is locked now", "Go home, and come in again from there.");
  }

  /** The Travel tab's list of the other worlds of our setting, and for a guest the way home. */
  async function others(player: { authentikSub: string }): Promise<OtherWorlds> {
    const home = homeOf(player.authentikSub);
    if (home) {
      const name = (await worldAt(home))?.name ?? new URL(home).host;
      return { home: { address: home, name }, worlds: [] };
    }
    const [gate, { worlds, heardAt }] = await Promise.all([readGate(db), readFinds(db)]);
    if (!gate.showsOthers || !config.setting) return { home: null, worlds: [] };
    const listed = new Map((await listOtherWorlds(db)).map((world) => [world.address, world]));
    const weAreOfficial = worlds.some(({ address, isOfficial }) => address === own && isOfficial);
    const isFresh = heardAt !== null && Date.now() - heardAt.getTime() < QUIET_MS;
    return {
      home: null,
      worlds: worlds.flatMap(({ isUp, ...world }) => {
        const said = listed.get(world.address);
        // Staff who tick neither want nothing to do with it.
        if (world.address === own || (said && !said.leadsThere && !said.welcomes)) return [];
        const { address, name, runBy, lock, people, isOfficial } = world;
        return {
          ...{ address, name: said?.name ?? name, runBy: said?.runBy ?? runBy, lock, isOfficial },
          people: isFresh ? people : null,
          isUp: isUp || !isFresh,
          canWalk: said ? said.leadsThere : weAreOfficial && world.welcomesOfficial,
        };
      }),
    };
  }

  return { leave, welcomed, isInvited, arrive, whyNotHere, others };
}
export type Crossing = ReturnType<typeof createCrossing>;
