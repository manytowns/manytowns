/**
 * The banner and logo that staff give a setting in the directory, for one that has no world to
 * fetch them from yet. Every picture is drawn again here, so only its pixels are kept.
 */
import type { FastifyReply } from "fastify";
import sharp from "sharp";
import { and, eq, schema, type Db } from "@manytowns/db";

export const PICTURES = ["banner", "logo"] as const;
export type Picture = (typeof PICTURES)[number];

/** The longest a picture gets here, twice what the page shows of it. */
const FITS: Record<Picture, { width: number; height: number }> = {
  banner: { width: 1920, height: 1080 },
  logo: { width: 528, height: 384 },
};
const KNOWN = new Set(["png", "jpeg", "webp"]);
const MOST_PIXELS = 40_000_000;
export const MOST_PICTURE_BYTES = 8 * 1024 * 1024;

/** Null when it isn't a picture we take. */
export async function drawPicture(kind: Picture, bytes: Uint8Array): Promise<Buffer | null> {
  try {
    const picture = sharp(bytes, { limitInputPixels: MOST_PIXELS });
    if (!KNOWN.has((await picture.metadata()).format)) return null;
    return await picture
      .rotate()
      .resize({ ...FITS[kind], fit: "inside", withoutEnlargement: true })
      .webp(kind === "logo" ? { lossless: true } : { quality: 90 })
      .toBuffer();
  } catch {
    return null;
  }
}

/** Answers with one of them. What staff haven't put on the page yet is only for them. */
export async function sendPicture(
  reply: FastifyReply,
  db: Db,
  { setting, file }: { setting: string; file: string },
  { forStaff }: { forStaff: boolean },
) {
  const kind = PICTURES.find((one) => file === `${one}.webp`);
  const { listedSettings } = schema;
  const [found] = kind
    ? await db
        .select({ bytes: listedSettings[kind] })
        .from(listedSettings)
        .where(
          and(
            eq(listedSettings.setting, setting),
            forStaff ? undefined : eq(listedSettings.isShown, true),
          ),
        )
    : [];
  if (!found?.bytes) return reply.code(404).header("cache-control", "no-store").send();
  return (
    reply
      // Its address changes with it (pictureUrl).
      .header("cache-control", forStaff ? "no-store" : "public, max-age=3600")
      .header("x-content-type-options", "nosniff")
      .type("image/webp")
      .send(found.bytes)
  );
}

export const pictureUrl = (
  under: string,
  { setting, updatedAt }: { setting: string; updatedAt: Date },
  kind: Picture,
): string => `${under}/${setting}/${kind}.webp?v=${updatedAt.getTime()}`;
