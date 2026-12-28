/**
 * The pages on a handout: pictures, and PDFs the Guide's browser drew as pictures. What arrives is
 * drawn anew here, so nothing hides in a file, and is kept encrypted like the words.
 */
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { and, asc, eq, inArray, notExists, schema, type Db } from "@manytowns/db";
import { PICTURE_SIDE, PICTURES_MAX, type PaperPicture } from "./chat/rp-paper-types.ts";
import type { WhisperKeyring } from "./chat/whisper-escrow.ts";
import { PaperError } from "./paper-error.ts";
import { hidePicture, readPicture } from "./paper-words.ts";

const MAX_INPUT_PIXELS = 20_000_000;

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
interface NewPage extends PaperPicture {
  picture: Buffer;
}
/** A new page, or the number of one the handout has already. */
type Page = NewPage | number;

async function readPage(value: unknown): Promise<Page> {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  const sent =
    typeof value === "string"
      ? /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/u.exec(value)
      : null;
  if (!sent) throw new PaperError("A picture didn't arrive in one piece. Try again.");
  try {
    const { data, info } = await sharp(Buffer.from(sent[1]!, "base64"), {
      limitInputPixels: MAX_INPUT_PIXELS,
    })
      .rotate()
      .resize(PICTURE_SIDE, PICTURE_SIDE, { fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#fff" })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return { picture: data, width: info.width, height: info.height };
  } catch (cause) {
    throw new PaperError("One of the pictures can't be read. Save it as a PNG or JPEG.", { cause });
  }
}

export function createPaperPictures(db: Db, keyring: WhisperKeyring) {
  const { paperPictures: pages, papers } = schema;

  return {
    /** What a Guide sent, in order. */
    async take(value: unknown): Promise<Page[]> {
      if (value === undefined) return [];
      if (!Array.isArray(value)) throw new PaperError("Pick the pictures again.");
      if (value.length > PICTURES_MAX) {
        throw new PaperError(`A handout has room for ${PICTURES_MAX} pages.`);
      }
      const taken: Page[] = [];
      for (const one of value) taken.push(await readPage(one));
      return taken;
    },

    /** Keep them, and say as what. `old` stays when it has just these pages. */
    async keep(tx: Tx, wanted: Page[], old: string | null): Promise<string | null> {
      if (!wanted.length) return null;
      const had = old
        ? await tx.select().from(pages).where(eq(pages.setId, old)).orderBy(asc(pages.page))
        : [];
      if (had.length === wanted.length && wanted.every((one, at) => one === at)) return old;
      const setId = randomUUID();
      await tx.insert(pages).values(
        wanted.map((one, page) => {
          if (typeof one !== "number") {
            const { picture, width, height } = one;
            return { setId, page, width, height, ...hidePicture(keyring, picture) };
          }
          const kept = had[one];
          if (!kept) {
            throw new PaperError("Somebody else changed this handout. Open it again first.");
          }
          return { ...kept, setId, page };
        }),
      );
      return setId;
    },

    /** Unless another copy still shows them. */
    async drop(tx: Tx, setId: string | null): Promise<void> {
      if (!setId) return;
      const [other] = await tx
        .select({ id: papers.id })
        .from(papers)
        .where(eq(papers.pictureSet, setId))
        .limit(1);
      if (!other) await tx.delete(pages).where(eq(pages.setId, setId));
    },

    /** Those of papers that are gone for good. */
    async sweep(tx: Tx): Promise<void> {
      const shown = tx.select().from(papers).where(eq(papers.pictureSet, pages.setId));
      await tx.delete(pages).where(notExists(shown));
    },

    /** How big the pages of each set are, in order. */
    async sizes(of: { pictureSet: string | null }[]): Promise<Map<string | null, PaperPicture[]>> {
      const sets = [...new Set(of.flatMap(({ pictureSet }) => pictureSet ?? []))];
      const sizes = new Map<string | null, PaperPicture[]>(sets.map((id) => [id, []]));
      if (!sets.length) return sizes;
      const found = await db
        .select({ setId: pages.setId, width: pages.width, height: pages.height })
        .from(pages)
        .where(inArray(pages.setId, sets))
        .orderBy(asc(pages.page));
      for (const { setId, ...size } of found) sizes.get(setId)!.push(size);
      return sizes;
    },

    async read(setId: string | null, page: number): Promise<Buffer | null> {
      if (!setId || !Number.isInteger(page)) return null;
      const found = await db.query.paperPictures.findFirst({
        where: and(eq(pages.setId, setId), eq(pages.page, page)),
      });
      return found ? readPicture(keyring, found) : null;
    },
  };
}
