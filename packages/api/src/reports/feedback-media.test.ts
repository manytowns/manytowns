import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, databaseUrl, eq, schema } from "@manytowns/db";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createFeedbackMediaService,
  FEEDBACK_MEDIA_FORMAT_VERSION,
  FEEDBACK_MEDIA_MAX_INPUT_BYTES,
  FeedbackPngValidationError,
  parseFeedbackMediaEncryptionKey,
  sanitizeFeedbackPng,
  type FeedbackMediaServiceOptions,
} from "./feedback-media.ts";

const TEST_DB = "platform_test_feedback_media";
const KEY_BYTES = Buffer.alloc(32, 0xa5);
const KEY = KEY_BYTES.toString("base64");
const OTHER_KEY = Buffer.alloc(32, 0x5a).toString("hex");
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const OWNER = "authentik-media-owner";

let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let mediaRoot: string;
let nowMs = Date.UTC(2026, 6, 18, 12, 0, 0);

function service(options: FeedbackMediaServiceOptions = {}, secret = KEY) {
  return createFeedbackMediaService(
    db,
    { secret, directory: mediaRoot },
    {
      retentionMs: 60_000,
      now: () => new Date(nowMs),
      ...options,
    },
  );
}

async function pngWithPrivateMetadata(width = 8, height = 6): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 32, g: 96, b: 160, alpha: 0.75 },
    },
  })
    .withMetadata({ exif: { IFD0: { Artist: "PRIVATE_SCREENSHOT_ARTIST" } } })
    .png()
    .toBuffer();
}

async function seedCapture(
  options: {
    type?: "bug" | "feature" | "asset";
    owner?: string;
    createdAtMs?: number;
    uploadExpiresAtMs?: number;
  } = {},
): Promise<{ itemId: string; captureId: string }> {
  const itemId = randomUUID();
  const captureId = randomUUID();
  const createdAtMs = options.createdAtMs ?? nowMs;
  const uploadExpiresAtMs = options.uploadExpiresAtMs ?? createdAtMs + 15 * 60_000;
  await pool.query("INSERT INTO feedback_items (id, type) VALUES ($1, $2)", [
    itemId,
    options.type ?? "bug",
  ]);
  await pool.query(
    `INSERT INTO feedback_captures
      (id, item_id, reporter_authentik_sub, created_at, screenshot_upload_expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [captureId, itemId, options.owner ?? OWNER, new Date(createdAtMs), new Date(uploadExpiresAtMs)],
  );
  return { itemId, captureId };
}

async function attachmentRows() {
  return db.select().from(schema.feedbackAttachments);
}

async function mediaFiles(): Promise<string[]> {
  try {
    return (await fs.readdir(mediaRoot)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function animationChunk(): Buffer {
  const chunk = Buffer.alloc(20);
  chunk.writeUInt32BE(8, 0);
  chunk.write("acTL", 4, "ascii");
  chunk.writeUInt32BE(2, 8);
  chunk.writeUInt32BE(0, 12);
  // The CRC is deliberately irrelevant: the intake rejects APNG controls
  // before passing attacker-controlled animation frames to a decoder.
  chunk.writeUInt32BE(0, 16);
  return chunk;
}

beforeAll(async () => {
  const adminUrl = databaseUrl();
  adminPool = new pg.Pool({ connectionString: adminUrl });
  await adminPool.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool.query(`CREATE DATABASE ${TEST_DB}`);
  const testUrl = new URL(adminUrl);
  testUrl.pathname = `/${TEST_DB}`;
  pool = new pg.Pool({ connectionString: testUrl.toString(), max: 20 });
  db = drizzle(pool, { schema });
  await pool.query(`
    CREATE TABLE feedback_items (
      id uuid PRIMARY KEY,
      type text NOT NULL
    );
    CREATE TABLE feedback_captures (
      id uuid PRIMARY KEY,
      item_id uuid NOT NULL REFERENCES feedback_items(id) ON DELETE CASCADE,
      reporter_authentik_sub text NOT NULL,
      created_at timestamptz NOT NULL,
      screenshot_upload_expires_at timestamptz NOT NULL
    );
    CREATE TABLE feedback_attachments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      capture_id uuid NOT NULL REFERENCES feedback_captures(id) ON DELETE CASCADE,
      state text NOT NULL DEFAULT 'pending',
      storage_key text,
      plaintext_sha256 text,
      byte_count integer,
      width integer,
      height integer,
      encryption_version integer,
      expires_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      ready_at timestamptz,
      purged_at timestamptz,
      CONSTRAINT feedback_attachments_capture_unique UNIQUE (capture_id),
      CONSTRAINT feedback_attachments_storage_key_unique UNIQUE (storage_key)
    );
  `);
});

beforeEach(async () => {
  nowMs = Date.UTC(2026, 6, 18, 12, 0, 0);
  mediaRoot = await fs.mkdtemp(join(tmpdir(), "feedback-media-test-"));
});

afterEach(async () => {
  await pool.query("DROP TRIGGER IF EXISTS feedback_media_fail_ready ON feedback_attachments");
  await pool.query("DROP FUNCTION IF EXISTS feedback_media_fail_ready()");
  await pool.query("TRUNCATE feedback_attachments, feedback_captures, feedback_items CASCADE");
  await fs.rm(mediaRoot, { recursive: true, force: true });
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("feedback screenshot image boundary", () => {
  it("parses only exact 32-byte canonical hex, base64, or injected keys", () => {
    expect(parseFeedbackMediaEncryptionKey(KEY)).toEqual(KEY_BYTES);
    expect(parseFeedbackMediaEncryptionKey(KEY_BYTES.toString("hex"))).toEqual(KEY_BYTES);
    expect(parseFeedbackMediaEncryptionKey(KEY_BYTES)).toEqual(KEY_BYTES);
    for (const invalid of [
      "short",
      `${KEY} `,
      Buffer.alloc(31).toString("base64"),
      "z".repeat(64),
    ]) {
      expect(() => parseFeedbackMediaEncryptionKey(invalid)).toThrow("32 bytes");
    }
    expect(() => parseFeedbackMediaEncryptionKey(Buffer.alloc(31))).toThrow("32 bytes");
  });

  it("decodes and re-encodes a single PNG while stripping private metadata", async () => {
    const input = await pngWithPrivateMetadata();
    expect(input.includes(Buffer.from("PRIVATE_SCREENSHOT_ARTIST"))).toBe(true);

    const sanitized = await sanitizeFeedbackPng(input);
    const metadata = await sharp(sanitized.bytes, { animated: true }).metadata();
    expect(sanitized).toMatchObject({ width: 8, height: 6, byteCount: sanitized.bytes.length });
    expect(sanitized.plaintextSha256).toBe(
      createHash("sha256").update(sanitized.bytes).digest("hex"),
    );
    expect(sanitized.bytes.subarray(0, 8)).toEqual(PNG_SIGNATURE);
    expect(sanitized.bytes.includes(Buffer.from("PRIVATE_SCREENSHOT_ARTIST"))).toBe(false);
    expect(metadata).toMatchObject({ format: "png", width: 8, height: 6 });
    expect(metadata.pages ?? 1).toBe(1);
    expect(metadata.exif).toBeUndefined();
    expect(metadata.icc).toBeUndefined();
    expect(metadata.xmp).toBeUndefined();
    expect(metadata.hasProfile).toBe(false);
  });

  it("rejects oversized, wrong-format, corrupt, animated, and over-dimension inputs", async () => {
    await expect(
      sanitizeFeedbackPng(Buffer.alloc(FEEDBACK_MEDIA_MAX_INPUT_BYTES + 1)),
    ).rejects.toMatchObject({ code: "payload_too_large" });
    const jpeg = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .jpeg()
      .toBuffer();
    await expect(sanitizeFeedbackPng(jpeg)).rejects.toMatchObject({ code: "invalid_png" });

    const valid = await pngWithPrivateMetadata(2, 2);
    const corrupt = Buffer.from(valid);
    corrupt.fill(0, 24);
    await expect(sanitizeFeedbackPng(corrupt)).rejects.toBeInstanceOf(FeedbackPngValidationError);

    const animated = Buffer.concat([valid.subarray(0, 33), animationChunk(), valid.subarray(33)]);
    await expect(sanitizeFeedbackPng(animated)).rejects.toMatchObject({
      code: "animated_or_multipage",
    });

    const tooWide = Buffer.from(valid);
    tooWide.writeUInt32BE(4_097, 16);
    await expect(sanitizeFeedbackPng(tooWide)).rejects.toMatchObject({
      code: "invalid_dimensions",
    });
    const tooManyPixels = Buffer.from(valid);
    tooManyPixels.writeUInt32BE(3_000, 16);
    tooManyPixels.writeUInt32BE(3_000, 20);
    await expect(sanitizeFeedbackPng(tooManyPixels)).rejects.toMatchObject({
      code: "invalid_dimensions",
    });
  });
});

describe("encrypted feedback media service", () => {
  it("stores only durable ciphertext with private modes and performs an authenticated read", async () => {
    const { captureId } = await seedCapture();
    const input = await pngWithPrivateMetadata();
    const uploaded = await service().uploadOwnedBugCapture({
      captureId,
      reporterAuthentikSub: OWNER,
      bytes: input,
    });
    expect(uploaded).toMatchObject({ ok: true, outcome: "stored" });
    if (!uploaded.ok) throw new Error("upload unexpectedly failed");

    const [row] = await attachmentRows();
    expect(row).toMatchObject({
      captureId,
      state: "ready",
      encryptionVersion: FEEDBACK_MEDIA_FORMAT_VERSION,
      width: 8,
      height: 6,
      readyAt: new Date(nowMs),
    });
    expect(row?.storageKey).toMatch(/^[0-9a-f]{64}\.bin$/);
    expect(row?.plaintextSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(uploaded.attachment).not.toHaveProperty("storageKey");

    const files = await mediaFiles();
    expect(files).toEqual([row!.storageKey]);
    const filePath = join(mediaRoot, row!.storageKey!);
    const ciphertext = await fs.readFile(filePath);
    expect(ciphertext.byteLength).toBe(row!.byteCount! + 12 + 16);
    expect(ciphertext.subarray(0, 8)).not.toEqual(PNG_SIGNATURE);
    expect(ciphertext.includes(PNG_SIGNATURE)).toBe(false);
    expect(ciphertext.includes(Buffer.from("PRIVATE_SCREENSHOT_ARTIST"))).toBe(false);
    expect((await fs.stat(mediaRoot)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(filePath)).mode & 0o777).toBe(0o600);

    const read = await service().readForStaff(uploaded.attachment.id);
    expect(read).toMatchObject({ ok: true, contentType: "image/png" });
    if (!read.ok) throw new Error("read unexpectedly failed");
    expect(read.bytes.subarray(0, 8)).toEqual(PNG_SIGNATURE);
    expect(createHash("sha256").update(read.bytes).digest("hex")).toBe(
      uploaded.attachment.plaintextSha256,
    );
    const metadata = await sharp(read.bytes).metadata();
    expect(metadata.exif).toBeUndefined();
    expect(metadata.icc).toBeUndefined();

    await expect(
      service().uploadOwnedBugCapture({
        captureId,
        reporterAuthentikSub: OWNER,
        bytes: input,
      }),
    ).resolves.toMatchObject({
      ok: true,
      outcome: "already_stored",
      attachment: { id: uploaded.attachment.id },
    });
    expect(await mediaFiles()).toHaveLength(1);
  });

  it("enforces bug ownership and the lesser of the stored and 15-minute deadline", async () => {
    const png = await pngWithPrivateMetadata();
    const owned = await seedCapture();
    await expect(
      service().uploadOwnedBugCapture({
        captureId: owned.captureId,
        reporterAuthentikSub: "different-player",
        bytes: png,
      }),
    ).resolves.toEqual({ ok: false, reason: "not_found_or_forbidden" });

    const feature = await seedCapture({ type: "feature" });
    await expect(
      service().uploadOwnedBugCapture({
        captureId: feature.captureId,
        reporterAuthentikSub: OWNER,
        bytes: png,
      }),
    ).resolves.toEqual({ ok: false, reason: "not_found_or_forbidden" });

    const atStoredDeadline = await seedCapture({ uploadExpiresAtMs: nowMs });
    await expect(
      service().uploadOwnedBugCapture({
        captureId: atStoredDeadline.captureId,
        reporterAuthentikSub: OWNER,
        bytes: png,
      }),
    ).resolves.toEqual({ ok: false, reason: "upload_expired" });

    const capped = await seedCapture({
      createdAtMs: nowMs - 16 * 60_000,
      uploadExpiresAtMs: nowMs + 60 * 60_000,
    });
    await expect(
      service().uploadOwnedBugCapture({
        captureId: capped.captureId,
        reporterAuthentikSub: OWNER,
        bytes: png,
      }),
    ).resolves.toEqual({ ok: false, reason: "upload_expired" });

    expect(await attachmentRows()).toHaveLength(0);
    expect(await mediaFiles()).toEqual([]);
    expect(
      (await pool.query("SELECT count(*)::int AS count FROM feedback_captures")).rows[0],
    ).toEqual({ count: 4 });
  });

  it("maps hostile image validation failures without creating attachment state", async () => {
    const { captureId } = await seedCapture();
    await expect(
      service().uploadOwnedBugCapture({
        captureId,
        reporterAuthentikSub: OWNER,
        bytes: Buffer.alloc(FEEDBACK_MEDIA_MAX_INPUT_BYTES + 1),
      }),
    ).resolves.toEqual({ ok: false, reason: "payload_too_large" });
    await expect(
      service().uploadOwnedBugCapture({
        captureId,
        reporterAuthentikSub: OWNER,
        bytes: Buffer.from("not a png"),
      }),
    ).resolves.toEqual({ ok: false, reason: "invalid_image" });
    expect(await attachmentRows()).toHaveLength(0);
    expect(await mediaFiles()).toEqual([]);
  });

  it("serializes concurrent same-capture uploads into one row and one file", async () => {
    const { captureId } = await seedCapture();
    const png = await pngWithPrivateMetadata();
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        service().uploadOwnedBugCapture({
          captureId,
          reporterAuthentikSub: OWNER,
          bytes: png,
        }),
      ),
    );

    expect(results.filter((result) => result.ok && result.outcome === "stored")).toHaveLength(1);
    expect(results.every((result) => result.ok || result.reason === "upload_in_progress")).toBe(
      true,
    );
    expect(await attachmentRows()).toHaveLength(1);
    expect(await mediaFiles()).toHaveLength(1);
  });

  it("uses random storage identities and ciphertext for identical sanitized images", async () => {
    const firstCapture = await seedCapture();
    const secondCapture = await seedCapture();
    const png = await pngWithPrivateMetadata();
    const [first, second] = await Promise.all([
      service().uploadOwnedBugCapture({
        captureId: firstCapture.captureId,
        reporterAuthentikSub: OWNER,
        bytes: png,
      }),
      service().uploadOwnedBugCapture({
        captureId: secondCapture.captureId,
        reporterAuthentikSub: OWNER,
        bytes: png,
      }),
    ]);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    const rows = await attachmentRows();
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.storageKey)).size).toBe(2);
    expect(new Set(rows.map((row) => row.plaintextSha256)).size).toBe(1);
    const [firstCiphertext, secondCiphertext] = await Promise.all(
      rows.map((row) => fs.readFile(join(mediaRoot, row.storageKey!))),
    );
    expect(firstCiphertext!.equals(secondCiphertext!)).toBe(false);
  });

  it("fails closed on the wrong key, ciphertext tampering, and plaintext SHA drift", async () => {
    const firstCapture = await seedCapture();
    const uploaded = await service().uploadOwnedBugCapture({
      captureId: firstCapture.captureId,
      reporterAuthentikSub: OWNER,
      bytes: await pngWithPrivateMetadata(),
    });
    if (!uploaded.ok) throw new Error("upload unexpectedly failed");
    await expect(service({}, OTHER_KEY).readForStaff(uploaded.attachment.id)).resolves.toEqual({
      ok: false,
      reason: "corrupt",
    });

    const [firstRow] = await attachmentRows();
    const firstPath = join(mediaRoot, firstRow!.storageKey!);
    const tampered = await fs.readFile(firstPath);
    const lastByte = tampered.length - 1;
    tampered[lastByte] = (tampered[lastByte] ?? 0) ^ 0xff;
    await fs.writeFile(firstPath, tampered);
    await expect(service().readForStaff(uploaded.attachment.id)).resolves.toEqual({
      ok: false,
      reason: "corrupt",
    });

    const secondCapture = await seedCapture();
    const second = await service().uploadOwnedBugCapture({
      captureId: secondCapture.captureId,
      reporterAuthentikSub: OWNER,
      bytes: await pngWithPrivateMetadata(4, 4),
    });
    if (!second.ok) throw new Error("second upload unexpectedly failed");
    await db
      .update(schema.feedbackAttachments)
      .set({ plaintextSha256: "0".repeat(64) })
      .where(eq(schema.feedbackAttachments.id, second.attachment.id));
    await expect(service().readForStaff(second.attachment.id)).resolves.toEqual({
      ok: false,
      reason: "corrupt",
    });
  });

  it("removes reservations on publish/finalize failures and never creates ready-before-durable", async () => {
    const linkFailureCapture = await seedCapture();
    const linkFailure = Object.assign(new Error("injected link failure"), { code: "EIO" });
    const failedWrite = await service({
      fileSystem: { link: async () => Promise.reject(linkFailure) },
    }).uploadOwnedBugCapture({
      captureId: linkFailureCapture.captureId,
      reporterAuthentikSub: OWNER,
      bytes: await pngWithPrivateMetadata(),
    });
    expect(failedWrite).toEqual({ ok: false, reason: "storage_unavailable" });
    expect(await attachmentRows()).toHaveLength(0);
    expect(await mediaFiles()).toEqual([]);

    const dbFailureCapture = await seedCapture();
    await pool.query(`
      CREATE FUNCTION feedback_media_fail_ready() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.state = 'ready' THEN RAISE EXCEPTION 'injected ready failure'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER feedback_media_fail_ready BEFORE UPDATE ON feedback_attachments
      FOR EACH ROW EXECUTE FUNCTION feedback_media_fail_ready();
    `);
    const failedFinalize = await service().uploadOwnedBugCapture({
      captureId: dbFailureCapture.captureId,
      reporterAuthentikSub: OWNER,
      bytes: await pngWithPrivateMetadata(),
    });
    expect(failedFinalize).toEqual({ ok: false, reason: "storage_unavailable" });
    expect(await attachmentRows()).toHaveLength(0);
    expect(await mediaFiles()).toEqual([]);
    expect(
      (await pool.query("SELECT count(*)::int AS count FROM feedback_captures")).rows[0],
    ).toEqual({ count: 2 });
  });

  it("retains a pending locator when publish cleanup fails so reconciliation removes residue", async () => {
    const { captureId } = await seedCapture();
    const linkFailure = Object.assign(new Error("injected link failure"), { code: "EIO" });
    const unlinkFailure = Object.assign(new Error("injected unlink failure"), {
      code: "EACCES",
    });
    await expect(
      service({
        fileSystem: {
          link: async () => Promise.reject(linkFailure),
          unlink: async () => Promise.reject(unlinkFailure),
        },
      }).uploadOwnedBugCapture({
        captureId,
        reporterAuthentikSub: OWNER,
        bytes: await pngWithPrivateMetadata(),
      }),
    ).resolves.toEqual({ ok: false, reason: "storage_unavailable" });

    const [pending] = await attachmentRows();
    expect(pending).toMatchObject({ state: "pending" });
    expect(await mediaFiles()).toEqual([`.${pending!.storageKey}.tmp`]);

    nowMs += 16 * 60_000;
    await expect(service().reconcileExpired()).resolves.toMatchObject({
      pendingDeleted: 1,
      failed: 0,
    });
    expect(await attachmentRows()).toEqual([]);
    expect(await mediaFiles()).toEqual([]);
  });

  it("atomically refuses a storage collision without overwriting the existing file", async () => {
    const { captureId } = await seedCapture();
    const collisionKey = `${"11".repeat(32)}.bin`;
    const existing = Buffer.from("existing-ciphertext-must-survive");
    await fs.writeFile(join(mediaRoot, collisionKey), existing, { mode: 0o600 });
    const deterministicRandom = (size: number): Uint8Array => {
      if (size === 32) return Buffer.alloc(size, 0x11);
      if (size === 12) return Buffer.alloc(size, 0x22);
      if (size === 16) return Buffer.alloc(size, 0x33);
      throw new Error("unexpected random request");
    };

    await expect(
      service({ randomBytes: deterministicRandom }).uploadOwnedBugCapture({
        captureId,
        reporterAuthentikSub: OWNER,
        bytes: await pngWithPrivateMetadata(),
      }),
    ).resolves.toEqual({ ok: false, reason: "storage_unavailable" });
    expect(await fs.readFile(join(mediaRoot, collisionKey))).toEqual(existing);
    expect(await attachmentRows()).toHaveLength(0);
    expect(await mediaFiles()).toEqual([collisionKey]);
  });

  it("purges only after unlink, clears ready metadata, and reconciles expired pending rows", async () => {
    const readyCapture = await seedCapture();
    const uploaded = await service({ retentionMs: 1_000 }).uploadOwnedBugCapture({
      captureId: readyCapture.captureId,
      reporterAuthentikSub: OWNER,
      bytes: await pngWithPrivateMetadata(),
    });
    if (!uploaded.ok) throw new Error("upload unexpectedly failed");

    const pendingCapture = await seedCapture();
    const pendingId = randomUUID();
    const pendingKey = `${"cd".repeat(32)}.bin`;
    await fs.writeFile(join(mediaRoot, pendingKey), Buffer.from("pending ciphertext"), {
      mode: 0o600,
    });
    await db.insert(schema.feedbackAttachments).values({
      id: pendingId,
      captureId: pendingCapture.captureId,
      state: "pending",
      storageKey: pendingKey,
      encryptionVersion: FEEDBACK_MEDIA_FORMAT_VERSION,
      expiresAt: new Date(nowMs + 500),
      createdAt: new Date(nowMs),
    });

    nowMs += 1_001;
    await expect(service().reconcileExpired()).resolves.toEqual({
      examined: 2,
      pendingDeleted: 1,
      readyPurged: 1,
      skipped: 0,
      failed: 0,
    });
    expect(await mediaFiles()).toEqual([]);
    const rows = await attachmentRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: uploaded.attachment.id,
      state: "purged",
      storageKey: null,
      plaintextSha256: null,
      byteCount: null,
      width: null,
      height: null,
      encryptionVersion: null,
      purgedAt: new Date(nowMs),
    });
  });

  it("does not mark a ready attachment purged when unlink fails", async () => {
    const { captureId } = await seedCapture();
    const uploaded = await service().uploadOwnedBugCapture({
      captureId,
      reporterAuthentikSub: OWNER,
      bytes: await pngWithPrivateMetadata(),
    });
    if (!uploaded.ok) throw new Error("upload unexpectedly failed");
    const unlinkFailure = Object.assign(new Error("injected unlink failure"), { code: "EACCES" });
    await expect(
      service({ fileSystem: { unlink: async () => Promise.reject(unlinkFailure) } }).purgeForStaff(
        uploaded.attachment.id,
      ),
    ).resolves.toEqual({ ok: false, reason: "storage_unavailable" });
    expect((await attachmentRows())[0]?.state).toBe("ready");
    expect(await mediaFiles()).toHaveLength(1);

    await expect(service().purgeForStaff(uploaded.attachment.id)).resolves.toEqual({
      ok: true,
      outcome: "purged",
    });
    expect((await attachmentRows())[0]?.state).toBe("purged");
    expect(await mediaFiles()).toEqual([]);
  });

  it("rejects unsafe storage metadata without traversing outside the media root", async () => {
    const { captureId } = await seedCapture();
    const uploaded = await service().uploadOwnedBugCapture({
      captureId,
      reporterAuthentikSub: OWNER,
      bytes: await pngWithPrivateMetadata(),
    });
    if (!uploaded.ok) throw new Error("upload unexpectedly failed");
    const outsidePath = join(mediaRoot, "..", `feedback-media-outside-${randomUUID()}`);
    await fs.writeFile(outsidePath, "do not delete", { mode: 0o600 });
    try {
      await db
        .update(schema.feedbackAttachments)
        .set({ storageKey: `../${outsidePath.split("/").at(-1)}` })
        .where(eq(schema.feedbackAttachments.id, uploaded.attachment.id));
      await expect(service().purgeForStaff(uploaded.attachment.id)).resolves.toEqual({
        ok: false,
        reason: "storage_unavailable",
      });
      expect(await fs.readFile(outsidePath, "utf8")).toBe("do not delete");
      expect((await attachmentRows())[0]?.state).toBe("ready");
    } finally {
      await fs.unlink(outsidePath);
    }
  });

  it("expires reads by unlinking first and committing the purged state", async () => {
    const { captureId } = await seedCapture();
    const uploaded = await service({ retentionMs: 500 }).uploadOwnedBugCapture({
      captureId,
      reporterAuthentikSub: OWNER,
      bytes: await pngWithPrivateMetadata(),
    });
    if (!uploaded.ok) throw new Error("upload unexpectedly failed");
    nowMs += 500;
    await expect(service().readForStaff(uploaded.attachment.id)).resolves.toEqual({
      ok: false,
      reason: "expired",
    });
    expect((await attachmentRows())[0]?.state).toBe("purged");
    expect(await mediaFiles()).toEqual([]);
  });
});
