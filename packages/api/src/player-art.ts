/**
 * Storage for art people add to the game: who may see it, who may place it, and
 * the pictures themselves. Callers have already worked out who is asking.
 */
import sharp from "sharp";
import { and, desc, eq, ne, or, schema, sql, type Db } from "@manytowns/db";
import { loadPlayedCharacter, loadSelectedCharacter } from "./character-selection.ts";
import {
  ART_MAX_WAITING,
  ART_NAME_MAX,
  ART_REASON_MAX,
  ART_SITS,
  ART_WHO_MAX,
  type ArtEntry,
  type ArtSit,
} from "./chat/rp-art.ts";
import { MAX_SPRITE, TILE } from "./chat/rp-art-cut.ts";
import { nameForOthers } from "./identity.ts";

/** The second collection a map may place from, beside the reviewed one. */
export const PLAYER_ART_COLLECTION_NAME = "Player Art";
export const PLAYER_ART_PREFAB_PREFIX = "art:";
/** Keeps one account from filling the database. */
const MAX_PER_PLAYER = 300;
const MAX_LISTED = 500;
const MAX_PICTURE_SIDE = 640;
const MAX_INPUT_PIXELS = 4_000_000;

export interface ArtViewer {
  id: string;
  displayName: string;
  email: string;
  isStaff: boolean;
  isGm: boolean;
}

export const reviewsArt = (player: Pick<ArtViewer, "isStaff" | "isGm">): boolean =>
  player.isStaff || player.isGm;

/** Something wrong with what was sent; the message is shown to the sender. */
export class ArtError extends Error {}

export interface ArtSubmission {
  name: string;
  artist: string | null;
  sit: ArtSit;
  sprite: Buffer;
  picture: Buffer;
  /** The sender's own turned-down picture that this one takes the place of. */
  replaces: string | null;
}

export const ART_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

/** One line of text, or "" when there is nothing readable in it. */
export function oneLine(value: unknown, most: number): string {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFC")
    .replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, " ")
    .trim()
    .slice(0, most)
    .trim();
}

function imageBytes(value: unknown): Buffer {
  const match =
    typeof value === "string"
      ? /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/u.exec(value)
      : null;
  if (!match) throw new ArtError("The picture did not arrive in one piece. Try again.");
  return Buffer.from(match[1]!, "base64");
}

/** Check the words of a submission and unpack its two images. */
export function readSubmission(body: unknown): ArtSubmission {
  const sent = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const name = oneLine(sent.name, ART_NAME_MAX);
  if (!name) throw new ArtError("Give it a name first.");
  if (sent.permission !== true) {
    throw new ArtError("Tick the box to say you made it or have permission to use it.");
  }
  const sit = ART_SITS.find((known) => known.id === sent.sit)?.id;
  if (!sit) throw new ArtError("Choose how it sits.");
  return {
    name,
    artist: oneLine(sent.artist, ART_WHO_MAX) || null,
    sit,
    sprite: imageBytes(sent.sprite),
    picture: imageBytes(sent.picture),
    replaces:
      typeof sent.replaces === "string" && ART_ID.test(sent.replaces) ? sent.replaces : null,
  };
}

/** Both images are decoded and written again, so nothing else in the upload is kept. */
async function cleanImages(submission: ArtSubmission) {
  const unreadable = new ArtError("That picture could not be read. Try another file.");
  try {
    const decoded = await sharp(submission.sprite, { limitInputPixels: MAX_SPRITE * MAX_SPRITE })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { width, height, channels } = decoded.info;
    if (width % TILE !== 0 || height % TILE !== 0 || channels !== 4) throw unreadable;
    if (!decoded.data.some((value, at) => at % 4 === 3 && value > 0)) {
      throw new ArtError("Nothing is left of the picture. Go back and keep more of it.");
    }
    const sprite = await sharp(decoded.data, { raw: { width, height, channels } })
      .png({ palette: true, quality: 100, dither: 0 })
      .toBuffer();
    const picture = await sharp(submission.picture, { limitInputPixels: MAX_INPUT_PIXELS })
      .resize(MAX_PICTURE_SIDE, MAX_PICTURE_SIDE, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer();
    return { sprite, picture, width, height };
  } catch (error) {
    throw error instanceof ArtError ? error : unreadable;
  }
}

const NO_NAME = "A player";

/** The name on the credit: their character, as other players know them. */
export async function creditName(db: Db, player: ArtViewer): Promise<string> {
  // Their own character first, so a GM holding an NPC is still credited as themselves.
  const character =
    (await loadSelectedCharacter(db, player.id)) ?? (await loadPlayedCharacter(db, player.id));
  return character?.name ?? nameForOthers(player) ?? NO_NAME;
}

/** The credit a picture was kept with. Some were kept with an account's email address. */
function creditOf(credit: string, artist: Pick<ArtViewer, "displayName" | "email">): string {
  if (/\S@\S/u.test(credit)) return NO_NAME;
  return credit === artist.displayName ? (nameForOthers(artist) ?? NO_NAME) : credit;
}

/** Keep a picture. Staff art is approved by the person sending it; the rest waits. */
export async function submitArt(
  db: Db,
  player: ArtViewer,
  submission: ArtSubmission,
): Promise<string> {
  const [images, credit, [held]] = await Promise.all([
    cleanImages(submission),
    creditName(db, player),
    db
      .select({
        all: sql<number>`count(*)::int`,
        waiting: sql<number>`count(*) filter (where ${schema.playerArt.state} = 'waiting')::int`,
      })
      .from(schema.playerArt)
      .where(eq(schema.playerArt.playerId, player.id)),
  ]);
  const now = new Date();
  const approved = reviewsArt(player);
  if (!approved && held!.waiting >= ART_MAX_WAITING) {
    throw new ArtError(
      `You have ${ART_MAX_WAITING} pictures waiting. Send more once staff have looked at those.`,
    );
  }
  const values = {
    playerId: player.id,
    creditName: credit,
    artistName: submission.artist,
    name: submission.name,
    sit: submission.sit,
    ...images,
    state: approved ? ("approved" as const) : ("waiting" as const),
    reason: null,
    reviewedByPlayerId: approved ? player.id : null,
    reviewedAt: approved ? now : null,
    updatedAt: now,
  };
  if (submission.replaces) {
    const [again] = await db
      .update(schema.playerArt)
      .set({ ...values, createdAt: now })
      .where(
        and(
          eq(schema.playerArt.id, submission.replaces),
          eq(schema.playerArt.playerId, player.id),
          eq(schema.playerArt.state, "turned_down"),
        ),
      )
      .returning({ id: schema.playerArt.id });
    if (again) return again.id;
  }
  if (held!.all >= MAX_PER_PLAYER) {
    throw new ArtError(
      `You have ${MAX_PER_PLAYER} pictures already, which is the most there can be.`,
    );
  }
  const [added] = await db
    .insert(schema.playerArt)
    .values(values)
    .returning({ id: schema.playerArt.id });
  return added!.id;
}

/**
 * What this person sees: all of their own, everything approved, and what is waiting,
 * marked as such. Why something was turned down stays between its sender and staff,
 * and only staff see who reviewed it.
 */
export async function listArt(db: Db, player: ArtViewer): Promise<ArtEntry[]> {
  const staff = reviewsArt(player);
  const mine = eq(schema.playerArt.playerId, player.id);
  const others = and(
    ne(schema.playerArt.state, "turned_down"),
    staff ? undefined : eq(schema.playerArt.hidden, false),
  );
  const rows = await db
    .select({
      art: schema.playerArt,
      artist: { displayName: schema.players.displayName, email: schema.players.email },
      reviewer: sql<
        string | null
      >`(select reviewer.display_name from ${schema.players} as reviewer where reviewer.id = ${schema.playerArt.reviewedByPlayerId})`,
    })
    .from(schema.playerArt)
    .innerJoin(schema.players, eq(schema.players.id, schema.playerArt.playerId))
    .where(or(mine, others))
    .orderBy(
      desc(sql`${schema.playerArt.state} = 'waiting'`),
      desc(mine),
      desc(schema.playerArt.createdAt),
    )
    .limit(MAX_LISTED);
  return rows.map(({ art, artist, reviewer }) => ({
    id: art.id,
    name: art.name,
    by: creditOf(art.creditName, artist),
    artist: art.artistName,
    sit: art.sit,
    sprite: `data:image/png;base64,${art.sprite.toString("base64")}`,
    state: art.state,
    reason: art.playerId === player.id ? art.reason : null,
    mine: art.playerId === player.id,
    hidden: art.hidden,
    ...(staff && reviewer ? { reviewedBy: reviewer } : {}),
  }));
}

/** Approve a waiting picture, or turn it down when there is a reason. False if it is not waiting. */
export async function reviewArt(
  db: Db,
  reviewerId: string,
  id: string,
  reason: string | null,
): Promise<boolean> {
  const now = new Date();
  const rows = await db
    .update(schema.playerArt)
    .set({
      state: reason === null ? "approved" : "turned_down",
      reason: reason === null ? null : reason.slice(0, ART_REASON_MAX),
      reviewedByPlayerId: reviewerId,
      reviewedAt: now,
      updatedAt: now,
    })
    .where(and(eq(schema.playerArt.id, id), eq(schema.playerArt.state, "waiting")))
    .returning({ id: schema.playerArt.id });
  return rows.length === 1;
}

/** Take approved art out of the game, placed copies included, or bring it back. */
export async function hideArt(db: Db, id: string, hidden: boolean): Promise<boolean> {
  const rows = await db
    .update(schema.playerArt)
    .set({ hidden, updatedAt: new Date() })
    .where(and(eq(schema.playerArt.id, id), eq(schema.playerArt.state, "approved")))
    .returning({ id: schema.playerArt.id });
  return rows.length === 1;
}

/** The sender takes back something that never went into the game. */
export async function removeArt(db: Db, playerId: string, id: string): Promise<boolean> {
  const rows = await db
    .delete(schema.playerArt)
    .where(
      and(
        eq(schema.playerArt.id, id),
        eq(schema.playerArt.playerId, playerId),
        ne(schema.playerArt.state, "approved"),
      ),
    )
    .returning({ id: schema.playerArt.id });
  return rows.length === 1;
}

/** The picture somebody started from, for its sender and for staff. */
export async function loadArtPicture(
  db: Db,
  player: ArtViewer,
  id: string,
): Promise<Buffer | null> {
  const [row] = await db
    .select({ picture: schema.playerArt.picture })
    .from(schema.playerArt)
    .where(
      and(
        eq(schema.playerArt.id, id),
        reviewsArt(player) ? undefined : eq(schema.playerArt.playerId, player.id),
      ),
    );
  return row?.picture ?? null;
}

const inTheGame = and(eq(schema.playerArt.state, "approved"), eq(schema.playerArt.hidden, false));

/** The sprite of approved art. Anything else is as good as missing. */
export async function loadArtSprite(db: Db, id: string): Promise<Buffer | null> {
  const [row] = await db
    .select({ sprite: schema.playerArt.sprite })
    .from(schema.playerArt)
    .where(and(eq(schema.playerArt.id, id), inTheGame));
  return row?.sprite ?? null;
}

/**
 * How each sit behaves in the game. An entity is drawn in order of its bottom edge
 * plus `depthOffset`: art lying flat sorts from its top edge so people walk over it,
 * and art on a table sorts a tile and a pixel lower so it covers the table it stands on.
 * Only standing art blocks the way, along its bottom row.
 */
function behaviour(sit: ArtSit, width: number, height: number) {
  if (sit === "flat") return { depthOffset: -height };
  if (sit === "table") return { depthOffset: TILE + 1 };
  if (sit === "wall") return {};
  const [across, down] = [width / TILE, height / TILE];
  return {
    collisionGrid: Array.from({ length: down }, (_, row) =>
      Array<number>(across).fill(row === down - 1 ? 1 : 0),
    ),
  };
}

/**
 * Every approved picture as a prop collection, so that placed art draws
 * for everyone. It is public like the built-in collection, so it names nobody.
 */
export async function artCollection(db: Db) {
  const rows = await db
    .select({
      id: schema.playerArt.id,
      sit: schema.playerArt.sit,
      width: schema.playerArt.width,
      height: schema.playerArt.height,
    })
    .from(schema.playerArt)
    .where(inTheGame)
    .orderBy(schema.playerArt.createdAt);
  return {
    collectionName: PLAYER_ART_COLLECTION_NAME,
    tags: [],
    version: "1.0",
    collection: rows.map(({ id, sit, width, height }) => ({
      id: `${PLAYER_ART_PREFAB_PREFIX}${id}`,
      name: "Added art",
      tags: [],
      imagePath: `art/${id}.png`,
      direction: "Down",
      color: "",
      ...behaviour(sit, width, height),
    })),
  };
}

const placeableBy = (player: ArtViewer) =>
  and(inTheGame, reviewsArt(player) ? undefined : eq(schema.playerArt.playerId, player.id));

/** What this person may place, newest first, and for staff how many are waiting. */
export async function artPalette(db: Db, player: ArtViewer) {
  const staff = reviewsArt(player);
  const [rows, [waiting]] = await Promise.all([
    db
      .select({
        id: schema.playerArt.id,
        name: schema.playerArt.name,
        by: schema.playerArt.creditName,
        playerId: schema.playerArt.playerId,
        displayName: schema.players.displayName,
        email: schema.players.email,
      })
      .from(schema.playerArt)
      .innerJoin(schema.players, eq(schema.players.id, schema.playerArt.playerId))
      .where(placeableBy(player))
      .orderBy(desc(schema.playerArt.createdAt)),
    db
      .select({ waiting: sql<number>`count(*)::int` })
      .from(schema.playerArt)
      .where(eq(schema.playerArt.state, "waiting")),
  ]);
  return {
    label: staff ? "Added art" : "Your art",
    toReview: staff ? waiting!.waiting : 0,
    art: rows.map((row) => ({
      id: `${PLAYER_ART_PREFAB_PREFIX}${row.id}`,
      name: row.playerId === player.id ? row.name : `${row.name}, by ${creditOf(row.by, row)}`,
    })),
  };
}

export async function mayPlaceArt(db: Db, player: ArtViewer, prefabId: string): Promise<boolean> {
  const id = prefabId.slice(PLAYER_ART_PREFAB_PREFIX.length);
  if (!prefabId.startsWith(PLAYER_ART_PREFAB_PREFIX) || !ART_ID.test(id)) return false;
  const [row] = await db
    .select({ id: schema.playerArt.id })
    .from(schema.playerArt)
    .where(and(eq(schema.playerArt.id, id), placeableBy(player)));
  return row !== undefined;
}
