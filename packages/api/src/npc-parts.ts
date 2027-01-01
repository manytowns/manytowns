/**
 * The NPCs people can play: town folk, a game's cast and ready-made kinds,
 * who staff picked to play each, and stepping in and out of them. Ready-made kinds, sheets
 * and drawn figures come from the game (`npcs` in game/town.ts).
 *
 * Staff play any NPC at any time. A player plays only what staff assigned to them,
 * and only while a game is on. What a play is, and what ends one, is in npc-plays.ts.
 */
import { randomUUID } from "node:crypto";
import type { Db } from "@manytowns/db";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, schema, sql } from "@manytowns/db";
import {
  avatarEffectiveCacheComponent,
  avatarPolicyCacheComponent,
  type AvatarRegistryRecord,
} from "./asset-registry/index.ts";
import { loadAvatarRegistryRecords } from "./asset-registry/repository.ts";
import { loadSelectedCharacter, loadShownCharacter } from "./character-selection.ts";
import { plain } from "./chat/rp-names.ts";
import type { NpcAnswer, NpcEntry, NpcHere, NpcOffer, NpcTurn } from "./chat/rp-npc.ts";
import type { ApiConfig } from "./config.ts";
import type { GameParts } from "./game/game.ts";
import type { NpcKind, NpcLook } from "./game/town.ts";
import { currentGame } from "./game-host.ts";
import { findOrCreatePlayerByIdentifier, nameForOthers } from "./identity.ts";
import { getCatalog } from "./lpc-catalog.ts";
import { NpcError } from "./npc-error.ts";
import { npcSourceUuid } from "./npc-source.ts";
import {
  endPlays,
  holdStage,
  standingPlay,
  sweepQuietPlays,
  playTransaction,
  tellPlay,
  type DbLike,
  type PlayNotice,
} from "./npc-plays.ts";
import { isUniqueViolation } from "./routes/manager/write-errors.ts";
import { materializeGeneratedAppearance } from "./routes/viewer/creator-input.ts";
import { characterAvatarPreviewUrl } from "./woka.ts";

const { npcAssignments, npcNotes, npcParts, npcPlays, npcRuntimes, characters, players } = schema;

export const NOTE_MAX = 600;
export const LINE_MAX = 120;
export const HOW_MAX = 600;
/** A scene that runs past the end of the game is not cut off at once. */
const RUNNING_OVER_MS = 30 * 60_000;
/** With no game set up here, a cast this close is still the one staff want to see. */
const NEAR_GAME_MS = 3 * 24 * 3_600_000;
/** Early arrivals count as being at the game. */
const EARLY_MS = 3_600_000;
/** Saving again this soon changes the last note instead of adding a version. */
const SAME_NOTE = sql`interval '10 minutes'`;
const VERSIONS_SHOWN = 10;

export interface NpcPlayer {
  id: string;
  isStaff: boolean;
  isGm: boolean;
}

export const runsGames = (player: Pick<NpcPlayer, "isStaff" | "isGm">): boolean =>
  player.isStaff || player.isGm;

/** What the game says about NPCs. */
export type NpcGame = Pick<GameParts, "npcs">;

/** How many people can be one ready-made kind at once. */
const KIND_PLACES = 8;
/** Without a game's own kinds there is one: whoever passes through. */
const KINDS: Readonly<Record<string, NpcKind>> = {
  passerby: {
    name: "Passer-by",
    line: "Someone passing through.",
    howToPlay: "Make them up as you go. They want a meal, a bed or a way out.",
    invents: true,
  },
};
const kindsOf = ({ npcs }: NpcGame) => npcs?.kinds ?? KINDS;

/** Invented passers-by. Each keeps one face, so meeting one again is meeting them again. */
const PEOPLE: readonly [name: string, frame: "male" | "female"][] = [
  ["Tobin Slate", "male"],
  ["Ada Creel", "female"],
  ["Moss Harrow", "male"],
  ["Junie Pike", "female"],
  ["Cal Ferris", "male"],
  ["Nettie Vance", "female"],
  ["Orrin Bask", "male"],
  ["Lil Tarrow", "female"],
  ["Dov Prentiss", "male"],
  ["Hattie Sorrel", "female"],
  ["Wes Cutler", "male"],
  ["Bree Oakum", "female"],
  ["Silas Tock", "male"],
  ["Marnie Quill", "female"],
  ["Jory Fenn", "male"],
  ["Opal Drace", "female"],
  ["Amos Birdsall", "male"],
  ["Cass Whitlow", "female"],
  ["Rudd Kessler", "male"],
  ["Fern Hadley", "female"],
  ["Eli Copperway", "male"],
  ["Dinah Marsh", "female"],
  ["Gus Pellam", "male"],
  ["Tess Overby", "female"],
  ["Lon Haskett", "male"],
  ["Ruth Candle", "female"],
  ["Virgil Stope", "male"],
  ["Posy Larkin", "female"],
  ["Hank Drummle", "male"],
  ["Ivy Teague", "female"],
  ["Nils Barrow", "male"],
  ["Greta Shoal", "female"],
];

export const PEOPLE_NAMES = PEOPLE.map(([name]) => name);

/** One NPC as the server knows it, whatever it comes from. */
export interface Part {
  id: string;
  shelf: NpcEntry["shelf"];
  /** Town folk keep their player from game to game. */
  isTown: boolean;
  isCast: boolean;
  name: string;
  line: string;
  /** Whether the body is out on its own, for town folk nobody has written a line about. */
  state: string;
  howToPlay: string;
  places: number;
  invents: boolean;
  /** The ready-made kind it is one of. */
  kind: string | null;
  runtimeId: string | null;
  /** On duty, so its own body is somewhere in town. */
  walks: boolean;
  /** Set for town folk; the others are found by name. */
  characterId: string | null;
  isKept: boolean;
  /** The seat a GM holds from the manager rather than from here. */
  heldElsewhere: string | null;
  handedBackBy: string | null;
  /** As the kit has it, with its stat card. */
  kitNpc: CastNpc | null;
}

type Game = Awaited<ReturnType<typeof currentGame>>;

const isOn = (game: Game, now: Date): boolean =>
  !!game?.startsAt && !!game.endsAt && game.startsAt <= now && now <= game.endsAt;

/** The game that is on, for what a new game starts afresh. */
export const startedGame = (game: Game, now: Date): Game => (isOn(game, now) ? game : undefined);

/** Whether somebody already playing may carry on. */
const isStillOn = (game: Game, now: Date): boolean =>
  !!game?.startsAt &&
  !!game.endsAt &&
  game.startsAt <= now &&
  now.getTime() <= game.endsAt.getTime() + RUNNING_OVER_MS;

// ── What there is to play ───────────────────────────────────────────────────

export async function kitFor(db: Db, rules: NpcGame, game: Game, now: Date) {
  const kits = await db.query.runnerKits.findMany();
  if (game) {
    const key = rules.npcs?.kitKey?.(game) ?? game.id;
    return kits.find((kit) => kit.gameKey === key) ?? null;
  }
  const distance = (startsAt: string | null) =>
    Math.abs(Date.parse(startsAt ?? "") - now.getTime());
  return (
    kits
      .filter((kit) => distance(kit.startsAt) <= NEAR_GAME_MS)
      .sort((a, b) => distance(a.startsAt) - distance(b.startsAt))[0] ?? null
  );
}

/** Somebody in a module's cast, as the kit keeps them. Only the game can read the card. */
export interface CastNpc {
  id: string;
  role: string;
  count: number;
  notes: string;
  costume: string;
  card: unknown;
}

export interface CastModule {
  name: string;
  cast: readonly CastNpc[];
}

interface CastMember {
  key: string;
  name: string;
  count: number;
  modules: { name: string; npc: CastNpc }[];
}

/** A game's cast by name: somebody who turns up in three modules is one NPC. */
export function castOf(modules: readonly CastModule[]): CastMember[] {
  const cast = new Map<string, CastMember>();
  for (const module of modules) {
    for (const npc of module.cast) {
      const key = plain(npc.role);
      const member = cast.get(key) ?? { key, name: npc.role, count: 0, modules: [] };
      member.count = Math.max(member.count, npc.count);
      member.modules.push({ name: module.name, npc });
      cast.set(key, member);
    }
  }
  return [...cast.values()];
}

/** What the kit says about playing them, naming the module when there is more than one. */
function castNotes(member: CastMember): string {
  return member.modules
    .map(({ name, npc }) => {
      const text = [npc.notes, npc.costume && `Wears: ${npc.costume}`].filter(Boolean).join("\n");
      return text && member.modules.length > 1 ? `${name}: ${text}` : text;
    })
    .filter(Boolean)
    .join("\n\n");
}

const castLine = (member: CastMember): string =>
  `In ${[...new Set(member.modules.map(({ name }) => name))].join(" and ")}.`;

const castNpc = (member: CastMember): CastNpc | null =>
  member.modules.find(({ npc }) => npc.card)?.npc ?? null;

export interface Stable {
  game: Game;
  /** The game the cast is from, when there is a cast. */
  castFrom: { key: string; name: string } | null;
  parts: Part[];
}

export async function loadStable(db: Db, rules: NpcGame, now: Date): Promise<Stable> {
  const kinds = kindsOf(rules);
  const game = await currentGame(db, now);
  const kit = await kitFor(db, rules, game, now);
  const cast = kit ? castOf(kit.modules as CastModule[]) : [];
  await db.execute(sql`
    INSERT INTO npc_parts (runtime_id) SELECT id FROM npc_runtimes
    WHERE id NOT IN (SELECT runtime_id FROM npc_parts WHERE runtime_id IS NOT NULL)
    ON CONFLICT DO NOTHING`);
  const wanted: (typeof npcParts.$inferInsert)[] = [
    ...Object.keys(kinds).map((kind) => ({ kind })),
    ...cast.map(({ key }) => ({ kitId: kit!.id, castKey: key })),
  ];
  await db.insert(npcParts).values(wanted).onConflictDoNothing();
  const rows = await db
    .select({
      part: npcParts,
      runtime: npcRuntimes,
      keptName: characters.name,
      handedBackBy: players.displayName,
      handedBackEmail: players.email,
    })
    .from(npcParts)
    .leftJoin(npcRuntimes, eq(npcRuntimes.id, npcParts.runtimeId))
    .leftJoin(characters, eq(characters.id, npcParts.characterId))
    .leftJoin(players, eq(players.id, npcParts.handedBackBy))
    .where(isNull(npcParts.removedAt));

  const byName = (a: Part, b: Part) => a.name.localeCompare(b.name);
  const common = (row: (typeof rows)[number]) => ({
    id: row.part.id,
    heldElsewhere: null,
    handedBackBy:
      row.handedBackBy === null
        ? null
        : playerName({ displayName: row.handedBackBy, email: row.handedBackEmail ?? "" }),
    runtimeId: null,
    walks: false,
    characterId: null,
    isKept: false,
    isTown: false,
    isCast: false,
    invents: false,
    kind: null,
    kitNpc: null,
    state: "",
  });
  const town: Part[] = [];
  const waste: Part[] = [];
  const members: Part[] = [];
  const left = new Map(cast.map((member) => [member.key, member]));
  for (const row of rows) {
    const { part, runtime } = row;
    if (part.kitId || part.kind) continue;
    const name = runtime?.displayName ?? row.keptName!;
    const tonight = left.get(plain(name));
    left.delete(plain(name));
    town.push({
      ...common(row),
      shelf: tonight ? "cast" : "town",
      isTown: true,
      name,
      line: part.line,
      state: !runtime ? "" : runtime.enabled ? "Walks their own rounds." : "Off duty.",
      howToPlay: [part.howToPlay, tonight && castNotes(tonight)].filter(Boolean).join("\n\n"),
      places: 1,
      runtimeId: part.runtimeId,
      walks: runtime?.enabled ?? false,
      characterId: runtime?.characterId ?? part.characterId,
      isKept: part.characterId !== null,
      heldElsewhere: runtime?.possessedByPlayerId ?? null,
      kitNpc: tonight ? castNpc(tonight) : null,
    });
  }
  for (const row of rows) {
    const { part } = row;
    const kind = part.kind ? kinds[part.kind] : undefined;
    const member = part.castKey && part.kitId === kit?.id ? left.get(part.castKey) : undefined;
    if (kind) {
      waste.push({
        ...common(row),
        ...kind,
        shelf: "waste",
        places: KIND_PLACES,
        invents: kind.invents ?? false,
        kind: part.kind,
      });
    } else if (member) {
      members.push({
        ...common(row),
        shelf: "cast",
        isCast: true,
        name: member.name,
        line: castLine(member),
        howToPlay: castNotes(member),
        places: member.count,
        kitNpc: castNpc(member),
      });
    }
  }
  const order = Object.values(kinds).map(({ name }) => name);
  return {
    game,
    castFrom: kit ? { key: kit.gameKey, name: kit.gameName } : null,
    parts: [
      ...members.sort(byName),
      ...town.sort(byName),
      ...waste.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name)),
    ],
  };
}

// ── The characters behind them ──────────────────────────────────────────────

/** The account that owns every NPC with no rounds of its own. Nobody signs in as it. */
const STABLE_SUB = "manytowns:npc-stable";

async function stableOwner(db: Db): Promise<string> {
  const known = await db.query.players.findFirst({
    columns: { id: true, isNpc: true },
    where: eq(players.authentikSub, STABLE_SUB),
  });
  if (known?.isNpc) return known.id;
  const { id } = known ?? (await findOrCreatePlayerByIdentifier(db, STABLE_SUB));
  await db
    .update(players)
    .set({ displayName: "NPC stable", isNpc: true, updatedAt: sql`now()` })
    .where(eq(players.id, id));
  return id;
}

export interface Body {
  name: string;
  /** Null for somebody who looks like anybody. */
  look: NpcLook | null;
}

const frameOf = (name: string) => PEOPLE.find(([person]) => person === name)?.[1];

/** One of a part's bodies, under the name it goes by. */
const bodyOf = ({ npcs }: NpcGame, part: Pick<Part, "kind" | "kitNpc">, name: string): Body => ({
  name,
  look: npcs?.look?.({ name, kind: part.kind, card: part.kitNpc?.card ?? null }) ?? null,
});

/** A browser names a part; its name, body and picture are always chosen here. */
export async function bodyToPlace(
  db: Db,
  rules: NpcGame,
  player: NpcPlayer,
  npc: string,
  character?: string,
): Promise<{
  npcId: string;
  characterId: string;
  name: string;
  single: boolean;
  sourceUuid?: string;
}> {
  if (!runsGames(player)) throw new NpcError("Only staff can do that.");
  const { part } = await findPart(db, rules, player, npc, new Date());
  const single = part.places === 1;
  if (
    single &&
    (await db.query.npcPlays.findFirst({
      columns: { id: true },
      where: and(eq(npcPlays.partId, part.id), standingPlay),
    }))
  )
    throw new NpcError("Somebody is playing them now.");
  if (part.characterId) {
    const sourceUuid = part.runtimeId ? await npcSourceUuid(db, part.characterId) : undefined;
    if (part.runtimeId && !sourceUuid) throw new NpcError("Their own figure is not ready yet.");
    return {
      npcId: part.id,
      characterId: part.characterId,
      name: part.name,
      single,
      ...(sourceUuid && { sourceUuid }),
    };
  }
  if (part.invents) {
    const free = await freePeople(db);
    const bodies = await bodiesFor(
      db,
      free.map((name) => bodyOf(rules, part, name)),
    );
    const chosen = [...bodies].find(([, id]) => id === character);
    if (!chosen) throw new NpcError("Pick someone from the list first.");
    return { npcId: part.id, characterId: chosen[1], name: chosen[0], single };
  }
  const name = placeName(part, 1);
  const bodies = await bodiesFor(db, [bodyOf(rules, part, name)]);
  return { npcId: part.id, characterId: bodies.get(name)!, name: part.name, single };
}

/** How a new body looks. The seed settles whatever its look leaves open. */
function dress({ name, look }: Body, seed: string, registryRows: readonly AvatarRegistryRecord[]) {
  const { drawn, skin } = look ?? {};
  const bodyType = drawn?.bodyType ?? frameOf(name);
  const rolled = materializeGeneratedAppearance({
    seed,
    policy: "npc",
    ...(bodyType && { bodyType }),
    registryRows,
    authority: "public",
    ...(skin && { lookGuide: { bodyBase: skin, defaultTint: skin, allowedTints: [skin] } }),
  });
  // A drawn figure is the whole picture: nothing from the wardrobe goes over it.
  return drawn ? { ...rolled, layers: {}, markerBody: drawn.markerBody } : rolled;
}

/** The characters of these names, made the first time they are wanted. */
export async function bodiesFor(db: Db, bodies: Body[]): Promise<Map<string, string>> {
  if (bodies.length === 0) return new Map();
  const playerId = await stableOwner(db);
  const read = async () =>
    new Map(
      (
        await db
          .select({ id: characters.id, name: characters.name })
          .from(characters)
          .where(
            and(
              eq(characters.playerId, playerId),
              inArray(
                characters.name,
                bodies.map(({ name }) => name),
              ),
            ),
          )
      ).map(({ id, name }) => [name, id]),
    );
  const known = await read();
  const missing = new Map(
    bodies.filter(({ name }) => !known.has(name)).map((body) => [body.name, body]),
  );
  const drawn = bodies.flatMap((body) => {
    const id = known.get(body.name);
    const figure = body.look?.drawn;
    return id && figure ? [{ id, body, figure }] : [];
  });
  const worn = drawn.length
    ? await db
        .select({
          id: schema.characterAppearance.characterId,
          markerBody: schema.characterAppearance.markerBody,
        })
        .from(schema.characterAppearance)
        .where(
          inArray(
            schema.characterAppearance.characterId,
            drawn.map(({ id }) => id),
          ),
        )
    : [];
  // A body made before its figure was drawn, or before the figure changed, takes the figure now.
  const stale = drawn.filter(
    ({ id, figure }) => worn.find((row) => row.id === id)?.markerBody !== figure.markerBody,
  );
  if (missing.size === 0 && stale.length === 0) return known;
  const registryRows = await loadAvatarRegistryRecords(db);
  for (const { id, body } of stale) {
    const appearance = dress(body, id, registryRows);
    await db
      .insert(schema.characterAppearance)
      .values({ characterId: id, ...appearance })
      .onConflictDoUpdate({
        target: schema.characterAppearance.characterId,
        set: { ...appearance, updatedAt: new Date() },
      });
  }
  if (missing.size === 0) return known;
  for (const body of missing.values()) {
    const id = randomUUID();
    const { name } = body;
    const appearance = dress(body, id, registryRows);
    await playTransaction(db, async (tx) => {
      const [made] = await tx
        .insert(characters)
        .values({ id, playerId, name })
        .onConflictDoNothing()
        .returning({ id: characters.id });
      if (made) {
        await tx.insert(schema.characterAppearance).values({ characterId: id, ...appearance });
      }
    });
  }
  return read();
}

const placeName = (part: Pick<Part, "name" | "places">, place: number): string =>
  part.places > 1 ? `${part.name} ${place}` : part.name;

type Pictures = (characterIds: string[]) => Promise<Map<string, string>>;

/** Portraits, at addresses that change when the look does. */
export function npcPictures(
  db: Db,
  config: Pick<ApiConfig, "avatarPublicUrl" | "avatarInternalToken">,
  /** A portrait, or with `characterAvatarUrl` the sheet the game draws them from. */
  urlOf: typeof characterAvatarPreviewUrl = characterAvatarPreviewUrl,
): Pictures {
  const urls = {
    avatarPublicUrl: config.avatarPublicUrl,
    avatarCacheSigningKey: config.avatarInternalToken,
  };
  return async (characterIds) => {
    if (characterIds.length === 0) return new Map();
    const [registryRows, looks] = await Promise.all([
      loadAvatarRegistryRecords(db),
      db.query.characterAppearance.findMany({
        columns: { characterId: true, updatedAt: true },
        where: inArray(schema.characterAppearance.characterId, characterIds),
      }),
    ]);
    const policy = avatarPolicyCacheComponent(getCatalog(), registryRows);
    return new Map(
      looks.map(({ characterId, updatedAt }) => [
        characterId,
        urlOf(characterId, urls, avatarEffectiveCacheComponent(updatedAt, policy, "public")),
      ]),
    );
  };
}

/** Passers-by who are neither being played nor kept in town folk. */
export async function freePeople(db: Db): Promise<string[]> {
  const playerId = await stableOwner(db);
  const taken = await db
    .select({ name: characters.name })
    .from(characters)
    .leftJoin(npcParts, eq(npcParts.characterId, characters.id))
    .leftJoin(npcPlays, and(eq(npcPlays.characterId, characters.id), isNull(npcPlays.endedAt)))
    .where(
      and(
        eq(characters.playerId, playerId),
        sql`(${npcParts.id} IS NOT NULL OR ${npcPlays.id} IS NOT NULL)`,
      ),
    );
  const names = new Set(taken.map(({ name }) => name));
  return PEOPLE_NAMES.filter((name) => !names.has(name));
}

/** Somebody to be, other than the one on the screen now. */
export async function offerPerson(
  db: Db,
  pictures: Pictures,
  not?: string,
): Promise<NpcOffer | null> {
  const free = (await freePeople(db)).filter((name) => name !== not);
  const name = free[Math.floor(Math.random() * free.length)];
  if (!name) return null;
  const id = (await bodiesFor(db, [{ name, look: null }])).get(name)!;
  return { character: id, name, picture: (await pictures([id])).get(id) ?? null };
}

// ── Who may play what ───────────────────────────────────────────────────────

interface Assignment {
  partId: string;
  playerId: string;
  everyGame: boolean;
}

/** The assignments that count at this game. */
async function loadAssignments(db: DbLike, game: Game): Promise<Assignment[]> {
  const rows = await db
    .select({
      partId: npcAssignments.partId,
      playerId: npcAssignments.playerId,
      everyGame: npcAssignments.everyGame,
      eventId: npcAssignments.eventId,
      castKey: npcParts.castKey,
    })
    .from(npcAssignments)
    .innerJoin(npcParts, eq(npcParts.id, npcAssignments.partId))
    .where(isNull(npcParts.removedAt))
    .orderBy(asc(npcAssignments.assignedAt));
  // One for a single game names it, except a cast's: the cast is only in its own game.
  return rows.filter(
    ({ everyGame, eventId, castKey }) =>
      everyGame || (eventId === null ? castKey !== null : eventId === game?.id),
  );
}

/** Whoever staff picked for this game, or else whoever plays it at every game. */
function castFor(assignments: Assignment[], partId: string): Assignment[] {
  const all = assignments.filter((row) => row.partId === partId);
  const tonight = all.filter(({ everyGame }) => !everyGame);
  return tonight.length > 0 ? tonight : all;
}

const isAssigned = (assignments: Assignment[], partId: string, playerId: string): boolean =>
  castFor(assignments, partId).some((row) => row.playerId === playerId);

/** What staff call a player. */
export function playerName(player: { displayName: string; email: string }): string {
  return nameForOthers(player) ?? "No name on file";
}

/** Everybody who can come into the game, by the name staff know them by. */
export async function loadPlayers(db: Db, game: Game, now: Date) {
  const rows = await db
    .select({
      id: players.id,
      displayName: players.displayName,
      email: players.email,
      character: characters.name,
      lastAccessAt: schema.playerRoomPresence.lastAccessAt,
    })
    .from(players)
    // Without a character there is no way into the game.
    .innerJoin(
      schema.playerCharacterSelections,
      eq(schema.playerCharacterSelections.playerId, players.id),
    )
    .innerJoin(characters, eq(characters.id, schema.playerCharacterSelections.characterId))
    .leftJoin(schema.playerRoomPresence, eq(schema.playerRoomPresence.playerId, players.id))
    .where(and(eq(players.isNpc, false), eq(players.identityActive, true)));
  const since = isOn(game, now) ? game!.startsAt!.getTime() - EARLY_MS : null;
  const named = rows.map((row) => {
    const name = playerName(row);
    return {
      id: row.id,
      // Two people with no name still have to be told apart.
      name: name === "No name on file" ? `${name} (${row.character})` : name,
      here: since === null || (row.lastAccessAt?.getTime() ?? 0) >= since,
    };
  });
  return named.sort((a, b) => a.name.localeCompare(b.name));
}

// ── The screen ──────────────────────────────────────────────────────────────

export async function npcAnswer(
  db: Db,
  rules: NpcGame,
  pictures: Pictures,
  player: NpcPlayer,
  now = new Date(),
): Promise<NpcAnswer> {
  await sweepQuietPlays(db, rules.npcs?.played);
  const isStaff = runsGames(player);
  const { game, castFrom, parts } = await loadStable(db, rules, now);
  const assignments = await loadAssignments(db, game);
  const shown = isStaff
    ? parts
    : parts.filter((part) => isAssigned(assignments, part.id, player.id));
  const town = shown.filter(({ isTown }) => isTown).map(({ id }) => id);
  const [bodies, people, plays, notes, own] = await Promise.all([
    bodiesFor(
      db,
      shown.flatMap((part) =>
        part.characterId || part.invents ? [] : [bodyOf(rules, part, placeName(part, 1))],
      ),
    ),
    loadPlayers(db, game, now),
    db
      .select({
        partId: npcPlays.partId,
        playerId: npcPlays.playerId,
        name: npcPlays.name,
        isStaff: sql<boolean>`${players.isStaff} OR ${players.isGm}`,
        displayName: players.displayName,
        email: players.email,
      })
      .from(npcPlays)
      .innerJoin(players, eq(players.id, npcPlays.playerId))
      .where(standingPlay)
      .orderBy(asc(npcPlays.startedAt)),
    loadNotes(db, town),
    loadSelectedCharacter(db, player.id),
  ]);
  const holders = new Map(
    (
      await db.query.players.findMany({
        columns: { id: true, displayName: true, email: true },
        where: inArray(
          players.id,
          shown.flatMap(({ heldElsewhere }) => heldElsewhere ?? []),
        ),
      })
    ).map((row) => [row.id, playerName(row)]),
  );
  const characterOf = (part: Part) =>
    part.characterId ?? bodies.get(placeName(part, 1)) ?? undefined;
  const portraits = await pictures(shown.flatMap((part) => characterOf(part) ?? []));
  const names = new Map(people.map((person) => [person.id, person]));
  const more = await rules.npcs?.about?.(
    shown.map(({ id }) => id),
    {
      ...{ playerId: player.id, isStaff, game: startedGame(game, now) },
      nameOf: (id) => names.get(id)?.name ?? null,
    },
  );

  const npcs = shown.map((part): NpcEntry => {
    const playing = plays
      .filter(({ partId }) => partId === part.id)
      .map((play) => ({
        name: isStaff ? playerName(play) : play.isStaff ? "staff" : "another player",
        isYou: play.playerId === player.id,
        isStaff: play.isStaff,
      }));
    if (playing.length === 0 && part.heldElsewhere) {
      playing.push({
        name: isStaff ? (holders.get(part.heldElsewhere) ?? "staff") : "staff",
        isYou: part.heldElsewhere === player.id,
        isStaff: true,
      });
    }
    const versions = notes.get(part.id) ?? [];
    return {
      ...more?.get(part.id),
      id: part.id,
      shelf: part.shelf,
      isTown: part.isTown,
      name: part.name,
      picture: portraits.get(characterOf(part) ?? "") ?? null,
      line: part.line,
      state: part.state,
      howToPlay: part.howToPlay,
      places: part.places,
      invents: part.invents,
      walks: part.walks,
      isKept: part.isKept,
      card: part.kitNpc?.card ? (rules.npcs?.cardLine?.(part.kitNpc.card) ?? null) : null,
      playing,
      assigned: isStaff
        ? assignments
            .filter(({ partId }) => partId === part.id)
            .map(({ playerId, everyGame }) => ({
              player: playerId,
              name: names.get(playerId)?.name ?? "No name on file",
              everyGame,
              here: names.get(playerId)?.here ?? false,
            }))
            .sort((a, b) => Number(b.everyGame) - Number(a.everyGame))
        : [],
      handedBackBy: isStaff ? part.handedBackBy : null,
      remember: part.isTown ? (versions[0]?.body ?? "") : null,
      earlier: isStaff
        ? versions
            .slice(1)
            .filter(({ body }) => body)
            .map(({ id, body, by, at }) => ({ id, body, by, at: at.toISOString() }))
        : [],
    };
  });
  const mine = plays.find(({ playerId }) => playerId === player.id);
  return {
    ...rules.npcs?.view?.(isStaff),
    character: own?.name ?? "Your character",
    isStaff,
    isGm: player.isGm,
    game: game ? { name: game.name, isOn: isOn(game, now) } : null,
    castFrom: castFrom?.name ?? null,
    npcs,
    offer: shown.some(({ invents }) => invents) ? await offerPerson(db, pictures) : null,
    playing: mine ? { npc: mine.partId, name: mine.name } : null,
    players: isStaff ? people : [],
  };
}

// ── What to remember ────────────────────────────────────────────────────────

async function loadNotes(db: Db, partIds: string[]) {
  const byPart = new Map<string, { id: string; body: string; by: string | null; at: Date }[]>();
  if (partIds.length === 0) return byPart;
  const rows = await db
    .select({
      id: npcNotes.id,
      partId: npcNotes.partId,
      body: npcNotes.body,
      at: npcNotes.writtenAt,
      displayName: players.displayName,
      email: players.email,
    })
    .from(npcNotes)
    .leftJoin(players, eq(players.id, npcNotes.writtenBy))
    .where(inArray(npcNotes.partId, partIds))
    .orderBy(desc(npcNotes.writtenAt), desc(npcNotes.id));
  for (const { partId, displayName, email, ...row } of rows) {
    const versions = byPart.get(partId) ?? [];
    if (versions.length > VERSIONS_SHOWN) continue;
    versions.push({
      ...row,
      by: displayName === null ? null : playerName({ displayName, email: email ?? "" }),
    });
    byPart.set(partId, versions);
  }
  return byPart;
}

export async function findPart(db: Db, rules: NpcGame, player: NpcPlayer, id: string, now: Date) {
  const stable = await loadStable(db, rules, now);
  const assignments = await loadAssignments(db, stable.game);
  const part = stable.parts.find((entry) => entry.id === id);
  if (!part || !(runsGames(player) || isAssigned(assignments, id, player.id))) {
    throw new NpcError("That NPC isn't yours to play any more.");
  }
  return { ...stable, part, assignments };
}

/** Save the note. The people who play an NPC and staff can write it. */
export async function saveNote(
  db: Db,
  rules: NpcGame,
  player: NpcPlayer,
  id: string,
  body: string,
  now = new Date(),
): Promise<void> {
  if (body.length > NOTE_MAX) throw new NpcError(`Keep it to ${NOTE_MAX} characters.`);
  const { part } = await findPart(db, rules, player, id, now);
  if (!part.isTown) throw new NpcError("Only town folk have a note to keep.");
  const last = await db.query.npcNotes.findFirst({
    where: eq(npcNotes.partId, id),
    orderBy: [desc(npcNotes.writtenAt), desc(npcNotes.id)],
  });
  if ((last?.body ?? "") === body) return;
  const [changed] = last
    ? await db
        .update(npcNotes)
        .set({ body, writtenAt: sql`now()` })
        .where(
          and(
            eq(npcNotes.id, last.id),
            eq(npcNotes.writtenBy, player.id),
            sql`${npcNotes.writtenAt} > now() - ${SAME_NOTE}`,
          ),
        )
        .returning({ id: npcNotes.id })
    : [];
  if (!changed) await db.insert(npcNotes).values({ partId: id, body, writtenBy: player.id });
}

/** Put an earlier note back, as a new version, so nothing is lost by doing it. */
export async function restoreNote(
  db: Db,
  player: NpcPlayer,
  id: string,
  noteId: string,
): Promise<void> {
  const note = await db.query.npcNotes.findFirst({
    where: and(eq(npcNotes.id, noteId), eq(npcNotes.partId, id)),
  });
  if (!note) throw new NpcError("That version is gone.");
  await db.insert(npcNotes).values({ partId: id, body: note.body, writtenBy: player.id });
}

// ── Stepping in and out ─────────────────────────────────────────────────────

export interface Spot {
  x: number;
  y: number;
}

export interface StepIn {
  npc: string;
  /** Which passer-by, for a traveller. */
  character?: string;
  /** Where the player stands, and where the NPC stood when it was in sight. */
  own: Spot | null;
  at: Spot | null;
  /** The page of the room they are in. */
  roomPath: string;
  /** Only from the game server's placed-figure record, never a browser body. */
  placed?: { id: string; characterId: string; name: string };
}

export async function stepIn(
  db: Db,
  rules: NpcGame,
  player: NpcPlayer,
  step: StepIn,
  now = new Date(),
): Promise<NpcTurn & { playId: string }> {
  await sweepQuietPlays(db, rules.npcs?.played);
  const { part, game } = await findPart(db, rules, player, step.npc, now);
  if (!runsGames(player) && !isOn(game, now)) {
    throw new NpcError("You can step in when the game is on.");
  }
  const why = await rules.npcs?.whyNotPlay?.(part, startedGame(game, now), player.id);
  if (why) throw new NpcError(why);
  const busy = new NpcError(
    part.places > 1
      ? "They are all being played."
      : `Somebody else is playing ${part.name} right now.`,
  );
  let choices: { id: string; name: string }[];
  if (step.placed && runsGames(player)) {
    if (part.isTown || part.places === 1) {
      choices = [{ id: step.placed.characterId, name: step.placed.name }];
    } else {
      const names = Array.from({ length: part.places }, (_, index) => placeName(part, index + 1));
      const bodies = await bodiesFor(
        db,
        names.map((name) => bodyOf(rules, part, name)),
      );
      choices = names.map((name) => ({ id: bodies.get(name)!, name: step.placed!.name }));
    }
  } else if (part.characterId) {
    choices = [{ id: part.characterId, name: part.name }];
  } else if (part.invents) {
    const free = await freePeople(db);
    const bodies = await bodiesFor(
      db,
      free.map((name) => bodyOf(rules, part, name)),
    );
    choices = [...bodies]
      .map(([name, id]) => ({ id, name }))
      .filter((it) => it.id === step.character);
    if (choices.length === 0) throw new NpcError("Somebody just took them. Pick someone else.");
  } else {
    const names = Array.from({ length: part.places }, (_, index) => placeName(part, index + 1));
    const bodies = await bodiesFor(
      db,
      names.map((name) => bodyOf(rules, part, name)),
    );
    choices = names.map((name) => ({ id: bodies.get(name)!, name }));
  }
  try {
    const turn = await playTransaction(db, async (tx) => {
      await endPlays(tx, [player.id], "player", rules.npcs?.played);
      const taken = new Set(
        (
          await tx
            .select({ id: npcPlays.characterId })
            .from(npcPlays)
            .where(isNull(npcPlays.endedAt))
        ).map(({ id }) => id),
      );
      const choice = choices.find(({ id }) => !taken.has(id));
      if (!choice) throw busy;
      if (step.placed && choice.id !== step.placed.characterId) {
        const source = await tx.query.characterAppearance.findFirst({
          where: eq(schema.characterAppearance.characterId, step.placed.characterId),
        });
        if (source) {
          const { characterId: _sourceId, ...look } = source;
          await tx
            .update(schema.characterAppearance)
            .set({ ...look, updatedAt: new Date() })
            .where(eq(schema.characterAppearance.characterId, choice.id));
        }
      }
      if (part.places > 1) {
        const [count] = await tx
          .select({ playing: sql<number>`count(*)::int` })
          .from(npcPlays)
          .where(and(eq(npcPlays.partId, part.id), isNull(npcPlays.endedAt)));
        if (count!.playing >= part.places) throw busy;
      }
      if (part.runtimeId && !(await holdStage(tx, part.runtimeId, player.id))) throw busy;
      // Going from one NPC to another, "own" is still where their own character stood.
      const before = await tx.query.npcPlays.findFirst({
        where: and(eq(npcPlays.playerId, player.id), sql`${npcPlays.endedAt} = now()`),
      });
      const arrive = step.at ?? step.own;
      const [play] = await tx
        .insert(npcPlays)
        .values({
          partId: part.id,
          playerId: player.id,
          characterId: choice.id,
          name: choice.name,
          roomPath: before?.roomPath ?? step.roomPath,
          ownX: before ? before.ownX : step.own?.x,
          ownY: before ? before.ownY : step.own?.y,
          arriveX: arrive?.x,
          arriveY: arrive?.y,
        })
        .returning({ id: npcPlays.id });
      return { name: choice.name, roomPath: step.roomPath, playId: play!.id };
    });
    await tellPlay(rules.npcs?.played, {
      playerId: player.id,
      npc: { id: part.id, name: turn.name },
      action: "in",
      why: "player",
    });
    return turn;
  } catch (error) {
    if (isUniqueViolation(error)) throw busy;
    throw error;
  }
}

/** Back to their own character, where it stood. Null when they were not playing. */
export async function stepOut(
  db: Db,
  playerId: string,
  rules?: NpcGame,
  beforeCommit?: () => Promise<void>,
): Promise<NpcTurn | null> {
  await playTransaction(db, async (tx) => {
    await endPlays(tx, [playerId], "player", rules?.npcs?.played);
    await beforeCommit?.();
  });
  return turnBack(db, playerId);
}

async function turnBack(db: Db, playerId: string): Promise<NpcTurn | null> {
  const [last, own] = await Promise.all([
    db.query.npcPlays.findFirst({
      where: and(eq(npcPlays.playerId, playerId), isNotNull(npcPlays.endedAt)),
      orderBy: [desc(npcPlays.endedAt)],
    }),
    // Under a disguise they come back in it.
    loadShownCharacter(db, playerId),
  ]);
  return last ? { name: own?.name ?? "your character", roomPath: last.roomPath } : null;
}

const TOLD = {
  staff: (npc: string, own: string) => `Staff unassigned you from ${npc}. You're ${own} again.`,
  "game-over": (_npc: string, own: string) => `The game is over. You're ${own} again.`,
  gone: (npc: string) => `The game lost you for a while, so ${npc} is free again.`,
  died: (npc: string, own: string) => `${npc} is gone for good. You're ${own} again.`,
  player: () => null,
};

/**
 * A player's game saying it is still here. Ends a play they may no longer have, and
 * tells the page when it is showing the wrong person. `shown` is the play the page
 * loaded with. It is undefined in the first word after a load, which is the one that
 * gets to be put in the right spot.
 */
export async function npcHere(
  db: Db,
  rules: NpcGame,
  player: NpcPlayer,
  roomPath: string,
  shown: string | null | undefined,
  now = new Date(),
): Promise<NpcHere> {
  const game = await currentGame(db, now);
  const assignments = await loadAssignments(db, game);
  const play = await db.query.npcPlays.findFirst({
    where: and(eq(npcPlays.playerId, player.id), isNull(npcPlays.endedAt)),
  });
  let standing = false;
  if (play) {
    const mayPlay =
      runsGames(player) ||
      (play.partId !== null && isAssigned(assignments, play.partId, player.id));
    const ending = !mayPlay
      ? "staff"
      : !runsGames(player) && !isStillOn(game, now)
        ? "game-over"
        : null;
    if (!ending) {
      const seen = await db
        .update(npcPlays)
        .set({ seenAt: sql`now()` })
        .where(and(eq(npcPlays.id, play.id), standingPlay))
        .returning({ id: npcPlays.id });
      standing = seen.length === 1;
    }
    if (!standing)
      await playTransaction(db, (tx) =>
        endPlays(tx, [player.id], ending ?? "gone", rules.npcs?.played),
      );
  }
  let arrive: Spot | null = null;
  let told: string | null = null;
  if (shown === undefined) {
    const last = await db.query.npcPlays.findFirst({
      where: and(
        eq(npcPlays.playerId, player.id),
        sql`coalesce(${npcPlays.endedAt}, now()) > now() - interval '10 minutes'`,
      ),
      orderBy: [desc(npcPlays.startedAt)],
    });
    if (last && !last.toldAt) {
      await db
        .update(npcPlays)
        .set({ arriveX: null, arriveY: null, toldAt: standing ? null : sql`now()` })
        .where(eq(npcPlays.id, last.id));
      if (last.arriveX !== null && (standing || last.roomPath === roomPath)) {
        arrive = { x: last.arriveX, y: last.arriveY! };
      }
      const own = (await loadShownCharacter(db, player.id))?.name ?? "yourself";
      if (last.endedBy) told = TOLD[last.endedBy](last.name, own);
    }
  }
  const mine = [...new Set(assignments.map(({ partId }) => partId))].filter((partId) =>
    isAssigned(assignments, partId, player.id),
  );
  return {
    isStaff: runsGames(player),
    playing: standing ? { id: play!.id, npc: play!.partId, name: play!.name } : null,
    turn:
      shown === undefined || shown === (standing ? play!.id : null)
        ? null
        : standing
          ? { name: play!.name, roomPath }
          : await turnBack(db, player.id),
    arrive,
    told,
    assigned: await partNames(db, rules, mine),
    isGameOn: isOn(game, now),
  };
}

/** What these NPCs are called. One that is gone is left out. */
export async function partNames(
  db: Db,
  rules: NpcGame,
  ids: string[],
): Promise<{ npc: string; name: string }[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      id: npcParts.id,
      runtime: npcRuntimes.displayName,
      character: characters.name,
      kind: npcParts.kind,
      castKey: npcParts.castKey,
      modules: schema.runnerKits.modules,
    })
    .from(npcParts)
    .leftJoin(npcRuntimes, eq(npcRuntimes.id, npcParts.runtimeId))
    .leftJoin(characters, eq(characters.id, npcParts.characterId))
    .leftJoin(schema.runnerKits, eq(schema.runnerKits.id, npcParts.kitId))
    .where(inArray(npcParts.id, ids));
  return rows.flatMap((row) => {
    const name =
      row.runtime ??
      row.character ??
      (row.kind
        ? kindsOf(rules)[row.kind]?.name
        : castOf((row.modules ?? []) as CastModule[]).find(({ key }) => key === row.castKey)?.name);
    return name ? [{ npc: row.id, name }] : [];
  });
}

// ── For the game's own acts ─────────────────────────────────────────────────

/** Somebody in town this is about, for a player who may play them. */
export async function townPart(
  db: Db,
  rules: NpcGame,
  player: NpcPlayer,
  id: string,
  now = new Date(),
): Promise<{ part: Part; started: Game }> {
  const { part, game } = await findPart(db, rules, player, id, now);
  if (!part.isTown) throw new NpcError("Only town folk have a sheet.");
  return { part, started: startedGame(game, now) };
}

/** The NPC this player is right now. */
export async function playedPart(
  db: Db,
  playerId: string,
): Promise<{ id: string; name: string } | null> {
  const [play] = await db
    .select({ id: npcPlays.partId, name: npcPlays.name })
    .from(npcPlays)
    .where(and(eq(npcPlays.playerId, playerId), standingPlay));
  return play?.id ? { id: play.id, name: play.name } : null;
}

// ── Assigning ───────────────────────────────────────────────────────────────

export async function assign(
  db: Db,
  rules: NpcGame,
  staff: NpcPlayer,
  want: { npc: string; player: string; everyGame: boolean },
  now = new Date(),
): Promise<string> {
  const { part, game } = await findPart(db, rules, staff, want.npc, now);
  const chosen = await db.query.players.findFirst({ where: eq(players.id, want.player) });
  if (!chosen || chosen.isNpc) throw new NpcError("That player is gone.");
  const everyGame = part.isTown && (want.everyGame || !game);
  if (!everyGame && !part.isCast && !game) {
    throw new NpcError("Set up a game under Game night first.");
  }
  await playTransaction(db, async (tx) => {
    // One change to an NPC's players at a time.
    await tx.execute(sql`SELECT id FROM npc_parts WHERE id = ${part.id} FOR UPDATE`);
    const tonight = (await loadAssignments(tx, game)).filter(
      (row) => row.partId === part.id && !row.everyGame,
    );
    if (part.places > 1 && tonight.length >= part.places) {
      throw new NpcError(`All ${part.places} have a player.`);
    }
    const eventId = everyGame || part.isCast ? null : game!.id;
    // A named NPC has one player for a game. Choosing one for every game settles this
    // one as well.
    if (part.places === 1) {
      await tx
        .delete(npcAssignments)
        .where(
          and(
            eq(npcAssignments.partId, part.id),
            everyGame
              ? undefined
              : and(
                  eq(npcAssignments.everyGame, false),
                  eventId ? eq(npcAssignments.eventId, eventId) : isNull(npcAssignments.eventId),
                ),
          ),
        );
    }
    await tx
      .insert(npcAssignments)
      .values({ partId: part.id, playerId: chosen.id, everyGame, eventId, assignedBy: staff.id })
      .onConflictDoNothing();
    await tx.update(npcParts).set({ handedBackBy: null }).where(eq(npcParts.id, part.id));
    if (part.places === 1) {
      const others = await tx
        .select({ playerId: npcPlays.playerId })
        .from(npcPlays)
        .innerJoin(players, eq(players.id, npcPlays.playerId))
        .where(
          and(
            eq(npcPlays.partId, part.id),
            isNull(npcPlays.endedAt),
            ne(npcPlays.playerId, chosen.id),
            eq(players.isStaff, false),
            eq(players.isGm, false),
          ),
        );
      await endPlays(
        tx,
        others.map(({ playerId }) => playerId),
        "staff",
        rules.npcs?.played,
      );
    }
  });
  return `${part.name} assigned to ${playerName(chosen)} for ${everyGame ? "every game" : "this game"}.`;
}

export async function unassign(
  db: Db,
  rules: NpcGame,
  staff: NpcPlayer,
  want: { npc: string; player: string; everyGame: boolean },
  now = new Date(),
): Promise<string> {
  const { part, game } = await findPart(db, rules, staff, want.npc, now);
  const player = await db.query.players.findFirst({ where: eq(players.id, want.player) });
  if (!player) throw new NpcError("That player is gone.");
  await playTransaction(db, (tx) =>
    dropAssignment(tx, part, player, want.everyGame, game, "staff", rules.npcs?.played),
  );
  return `${playerName(player)} unassigned from ${part.name}.`;
}

async function dropAssignment(
  tx: DbLike,
  part: Pick<Part, "id" | "isCast">,
  player: NpcPlayer,
  everyGame: boolean,
  game: Game,
  by: "staff" | "player",
  tell?: PlayNotice,
): Promise<void> {
  await tx
    .delete(npcAssignments)
    .where(
      and(
        eq(npcAssignments.partId, part.id),
        eq(npcAssignments.playerId, player.id),
        eq(npcAssignments.everyGame, everyGame),
        everyGame || part.isCast ? undefined : eq(npcAssignments.eventId, game?.id ?? randomUUID()),
      ),
    );
  if (runsGames(player) || isAssigned(await loadAssignments(tx, game), part.id, player.id)) return;
  const play = await tx.query.npcPlays.findFirst({
    where: and(
      eq(npcPlays.playerId, player.id),
      eq(npcPlays.partId, part.id),
      isNull(npcPlays.endedAt),
    ),
  });
  if (play) await endPlays(tx, [player.id], by, tell);
}

/** A player gives up an NPC they were assigned. Staff see who had it last. */
export async function handBack(
  db: Db,
  rules: NpcGame,
  player: NpcPlayer,
  npc: string,
  now = new Date(),
): Promise<{ message: string; turn: NpcTurn | null }> {
  const { part, game, assignments } = await findPart(db, rules, player, npc, now);
  const held = castFor(assignments, npc).find(({ playerId }) => playerId === player.id);
  if (!held) throw new NpcError("That NPC isn't assigned to you.");
  const wasPlaying = await db.query.npcPlays.findFirst({
    where: and(
      eq(npcPlays.playerId, player.id),
      eq(npcPlays.partId, npc),
      isNull(npcPlays.endedAt),
    ),
  });
  await playTransaction(db, async (tx) => {
    await dropAssignment(tx, part, player, held.everyGame, game, "player", rules.npcs?.played);
    await tx.update(npcParts).set({ handedBackBy: player.id }).where(eq(npcParts.id, npc));
  });
  return {
    message: `You handed ${part.name} back to staff.`,
    turn: wasPlaying ? await turnBack(db, player.id) : null,
  };
}

// ── Town folk ───────────────────────────────────────────────────────────────

/** Keep the passer-by a GM is playing, as somebody people in town know. */
export async function keepPerson(db: Db, rules: NpcGame, gm: NpcPlayer): Promise<string> {
  const kinds = Object.entries(kindsOf(rules)).filter(([, { invents }]) => invents);
  const called = kinds.map(([, { name }]) => name.toLowerCase()).join(" or a ");
  const [play] = await db
    .select({
      id: npcPlays.id,
      characterId: npcPlays.characterId,
      name: npcPlays.name,
      kind: npcParts.kind,
    })
    .from(npcPlays)
    .innerJoin(npcParts, eq(npcParts.id, npcPlays.partId))
    .where(and(eq(npcPlays.playerId, gm.id), isNull(npcPlays.endedAt)));
  const kind = kinds.find(([key]) => key === play?.kind)?.[1];
  if (!play || !kind) throw new NpcError(`Step into a ${called} first, then keep them.`);
  await playTransaction(db, async (tx) => {
    const [part] = await tx
      .insert(npcParts)
      .values({
        characterId: play.characterId,
        line: "Met on the road.",
        howToPlay: kind.howToPlay,
      })
      .returning({ id: npcParts.id });
    await tx.update(npcPlays).set({ partId: part!.id }).where(eq(npcPlays.id, play.id));
  });
  return `${play.name} is in town folk now, with the same face.`;
}

/** What staff say about somebody in town: one line, and how to play them. */
export async function describePart(
  db: Db,
  id: string,
  words: { line: string; howToPlay: string },
): Promise<void> {
  if (words.line.length > LINE_MAX) throw new NpcError(`Keep the line to ${LINE_MAX} characters.`);
  if (words.howToPlay.length > HOW_MAX) {
    throw new NpcError(`Keep how to play them to ${HOW_MAX} characters.`);
  }
  await db
    .update(npcParts)
    .set(words)
    .where(and(eq(npcParts.id, id), isNull(npcParts.kitId), isNull(npcParts.kind)));
}

/** Take somebody a GM kept out of town folk again. */
export async function removeKept(db: Db, id: string, rules?: NpcGame): Promise<string> {
  return playTransaction(db, async (tx) => {
    const [part] = await tx
      .update(npcParts)
      .set({ removedAt: sql`now()` })
      .where(and(eq(npcParts.id, id), isNotNull(npcParts.characterId)))
      .returning({ characterId: npcParts.characterId });
    if (!part) throw new NpcError("NPCs with rounds are removed on the manager's NPCs page.");
    const open = await tx
      .select({ playerId: npcPlays.playerId })
      .from(npcPlays)
      .where(and(eq(npcPlays.partId, id), isNull(npcPlays.endedAt)));
    await endPlays(
      tx,
      open.map(({ playerId }) => playerId),
      "staff",
      rules?.npcs?.played,
    );
    const character = await tx.query.characters.findFirst({
      where: eq(characters.id, part.characterId!),
    });
    return `${character?.name ?? "They"} left town folk.`;
  });
}

/** An NPC's card, for staff and whoever is assigned it. Null when there is none. */
export async function loadNpcCard(
  db: Db,
  rules: NpcGame,
  player: NpcPlayer,
  id: string,
  now = new Date(),
): Promise<{ game: NonNullable<Stable["castFrom"]>; npc: CastNpc } | null> {
  const { parts, castFrom, game } = await loadStable(db, rules, now);
  const part = parts.find((entry) => entry.id === id);
  if (!part?.kitNpc?.card || !castFrom) return null;
  if (!runsGames(player) && !isAssigned(await loadAssignments(db, game), id, player.id)) {
    return null;
  }
  // Six shamblers go to six players: each plays one.
  const npc = { ...part.kitNpc, count: 1, notes: part.howToPlay, costume: "" };
  return { game: castFrom, npc };
}
