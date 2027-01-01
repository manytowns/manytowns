/**
 * What staff give a setting in the directory for its card: pictures, and lettering with its license.
 * Every picture is drawn again here, so only its pixels are kept.
 */
import type { FastifyReply } from "fastify";
import sharp from "sharp";
import { and, eq, schema, type Db } from "@manytowns/db";

const { listedSettings, listedSettingFiles } = schema;
export type Kind = (typeof listedSettingFiles.$inferSelect)["kind"];

const MB = 1024 * 1024;
interface Picture {
  /** The biggest it gets here, about twice what the page shows of it. */
  width: number;
  height: number;
}
const WIDE: Picture = { width: 1920, height: 1200 };
const PHONE: Picture = { width: 1200, height: 1600 };
/** What each is served as. Those with a size are pictures. */
export const FILES: Record<Kind, { file: string; type: string; most: number; fits?: Picture }> = {
  banner: picture("banner", WIDE),
  front: picture("front", WIDE),
  phone: picture("phone", PHONE),
  "phone-front": picture("phone-front", PHONE),
  logo: picture("logo", { width: 1056, height: 768 }),
  panel: picture("panel", { width: 512, height: 512 }),
  post: picture("post", { width: 64, height: 256 }),
  font: { file: "font.woff2", type: "font/woff2", most: 512 * 1024 },
  license: { file: "license.txt", type: "text/plain; charset=utf-8", most: 64 * 1024 },
};
export const KINDS = Object.keys(FILES) as Kind[];
export const isPicture = (kind: Kind): boolean => FILES[kind].fits !== undefined;

/**
 * What stands in front of which picture. It is a file of its own, so that art under different licenses
 * can be shown together without becoming one picture.
 */
export const IN_FRONT = [
  { front: "front", behind: "banner" },
  { front: "phone-front", behind: "phone" },
] as const satisfies readonly { front: Kind; behind: Kind }[];

const MOST_PIXELS = 40_000_000;
/** All of them in one form. */
export const MOST_FORM_BYTES = 20 * MB;

function picture(name: string, fits: Picture) {
  return { file: `${name}.webp`, type: "image/webp", most: 8 * MB, fits };
}

async function drawAgain(bytes: Uint8Array, fits: Picture): Promise<Buffer | null> {
  try {
    const sent = sharp(bytes, { limitInputPixels: MOST_PIXELS });
    if (!["png", "jpeg", "webp"].includes((await sent.metadata()).format)) return null;
    const drawn = sent.rotate().resize({ ...fits, fit: "inside", withoutEnlargement: true });
    // Pixel art stays as it is, and is small that way. A painting isn't.
    const exact = await drawn.clone().webp({ lossless: true }).toBuffer();
    return exact.length <= MB / 2 ? exact : await drawn.webp({ quality: 88 }).toBuffer();
  } catch {
    return null;
  }
}

/** As we keep it. Null when it isn't what it should be. */
export async function readFile(kind: Kind, sent: File): Promise<Buffer | null> {
  const { most, fits } = FILES[kind];
  if (sent.size > most) return null;
  const bytes = Buffer.from(await sent.arrayBuffer());
  if (fits) return drawAgain(bytes, fits);
  if (kind === "font") return bytes.subarray(0, 4).toString("latin1") === "wOF2" ? bytes : null;
  return bytes.includes(0) ? null : bytes;
}

/** Whether one lies on the other without a gap or a shift, once both are as wide. */
export async function isSameShape(front: Buffer, behind: Buffer): Promise<boolean> {
  const [a, b] = await Promise.all([sharp(front).metadata(), sharp(behind).metadata()]);
  return Math.abs((a.height * b.width) / a.width - b.height) <= 1;
}

export async function storedFile(db: Db, setting: string, kind: Kind): Promise<Buffer | null> {
  const [found] = await db
    .select({ bytes: listedSettingFiles.bytes })
    .from(listedSettingFiles)
    .where(and(eq(listedSettingFiles.setting, setting), eq(listedSettingFiles.kind, kind)));
  return found?.bytes ?? null;
}

export const saveFiles = async (
  db: Pick<Db, "insert" | "delete">,
  setting: string,
  files: Partial<Record<Kind, Buffer | null>>,
): Promise<void> => {
  for (const [kind, bytes] of Object.entries(files) as [Kind, Buffer | null][]) {
    if (bytes) {
      await db
        .insert(listedSettingFiles)
        .values({ setting, kind, bytes })
        .onConflictDoUpdate({
          target: [listedSettingFiles.setting, listedSettingFiles.kind],
          set: { bytes },
        });
    } else {
      await db
        .delete(listedSettingFiles)
        .where(and(eq(listedSettingFiles.setting, setting), eq(listedSettingFiles.kind, kind)));
    }
  }
};

/** Answers with one of them. Those of a setting that isn't on the page yet are only for staff. */
export async function sendFile(
  reply: FastifyReply,
  db: Db,
  { setting, file }: { setting: string; file: string },
  { forStaff }: { forStaff: boolean },
) {
  const kind = KINDS.find((one) => FILES[one].file === file.replace(/-\d+(?=\.[^.]+$)/u, ""));
  const [found] = kind
    ? await db
        .select({ bytes: listedSettingFiles.bytes, updatedAt: listedSettings.updatedAt })
        .from(listedSettingFiles)
        .innerJoin(listedSettings, eq(listedSettings.setting, listedSettingFiles.setting))
        .where(
          and(
            eq(listedSettingFiles.setting, setting),
            eq(listedSettingFiles.kind, kind),
            forStaff ? undefined : eq(listedSettings.isShown, true),
          ),
        )
    : [];
  if (
    !kind ||
    !found ||
    (file !== FILES[kind].file && file !== versionedFile(kind, found.updatedAt))
  ) {
    return reply.code(404).header("cache-control", "no-store").send();
  }
  return (
    reply
      // Its address changes with it (fileUrl).
      .header("cache-control", forStaff ? "no-store" : "public, max-age=3600")
      .header("x-content-type-options", "nosniff")
      .type(FILES[kind].type)
      .send(found.bytes)
  );
}

export const fileUrl = (
  under: string,
  { setting, updatedAt }: { setting: string; updatedAt: Date },
  kind: Kind,
): string => `${under}/${setting}/${versionedFile(kind, updatedAt)}`;

/** Put the revision in the filename too, for caches that discard query strings. */
const versionedFile = (kind: Kind, updatedAt: Date): string =>
  FILES[kind].file.replace(".", `-${updatedAt.getTime()}.`);
