import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes as nodeRandomBytes,
  timingSafeEqual,
} from "node:crypto";
import { promises as nodeFs } from "node:fs";
import { isAbsolute, join, parse, resolve } from "node:path";
import { and, asc, eq, ne, schema, sql, type Db } from "@manytowns/db";
import sharp from "sharp";
import type { FeedbackMediaConfig } from "../config.ts";

export const FEEDBACK_MEDIA_FORMAT_VERSION = 1;
export const FEEDBACK_MEDIA_MAX_INPUT_BYTES = 8 * 1024 * 1024;
export const FEEDBACK_MEDIA_MAX_EDGE = 4_096;
export const FEEDBACK_MEDIA_MAX_PIXELS = 8_000_000;
export const FEEDBACK_MEDIA_UPLOAD_WINDOW_MS = 15 * 60 * 1_000;
export const DEFAULT_FEEDBACK_MEDIA_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const STORAGE_KEY = /^[0-9a-f]{64}\.bin$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const GCM_NONCE_BYTES = 12;
const GCM_TAG_BYTES = 16;
const MAX_STORAGE_ATTEMPTS = 4;
const MAX_RECONCILE_LIMIT = 1_000;

type AttachmentRow = typeof schema.feedbackAttachments.$inferSelect;
type FeedbackMediaTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type FeedbackPngValidationCode =
  "payload_too_large" | "invalid_png" | "animated_or_multipage" | "invalid_dimensions";

export class FeedbackPngValidationError extends Error {
  readonly code: FeedbackPngValidationCode;

  constructor(code: FeedbackPngValidationCode, message: string) {
    super(message);
    this.name = "FeedbackPngValidationError";
    this.code = code;
  }
}

class FeedbackMediaIntegrityError extends Error {
  constructor() {
    super("Feedback media integrity check failed.");
    this.name = "FeedbackMediaIntegrityError";
  }
}

class FeedbackMediaPublishCleanupError extends AggregateError {
  constructor(errors: readonly unknown[]) {
    super(errors, "Feedback media publish cleanup failed.");
    this.name = "FeedbackMediaPublishCleanupError";
  }
}

export interface SanitizedFeedbackPng {
  bytes: Buffer;
  width: number;
  height: number;
  /** SHA-256 and byte count both describe the sanitized plaintext PNG. */
  plaintextSha256: string;
  byteCount: number;
}

export interface FeedbackMediaAttachment {
  id: string;
  captureId: string;
  width: number;
  height: number;
  byteCount: number;
  plaintextSha256: string;
  expiresAt: Date;
  readyAt: Date;
}

export type FeedbackMediaUploadResult =
  | {
      ok: true;
      outcome: "stored" | "already_stored";
      attachment: FeedbackMediaAttachment;
    }
  | {
      ok: false;
      reason:
        | "not_found_or_forbidden"
        | "upload_expired"
        | "upload_in_progress"
        | "payload_too_large"
        | "invalid_image"
        | "storage_unavailable";
    };

export type FeedbackMediaReadResult =
  | {
      ok: true;
      contentType: "image/png";
      bytes: Buffer;
      attachment: FeedbackMediaAttachment;
    }
  | {
      ok: false;
      reason: "not_found" | "expired" | "corrupt" | "storage_unavailable";
    };

export type FeedbackMediaPurgeResult =
  | { ok: true; outcome: "purged" | "already_absent" }
  | { ok: false; reason: "not_found" | "storage_unavailable" };

export interface FeedbackMediaReconcileResult {
  examined: number;
  pendingDeleted: number;
  readyPurged: number;
  skipped: number;
  failed: number;
}

export interface FeedbackMediaService {
  uploadOwnedBugCapture(input: {
    captureId: string;
    reporterAuthentikSub: string;
    bytes: Uint8Array;
  }): Promise<FeedbackMediaUploadResult>;
  /** Authorization is performed by the staff-only route before this call. */
  readForStaff(attachmentId: string): Promise<FeedbackMediaReadResult>;
  /** Authorization is performed by the staff-only route before this call. */
  purgeForStaff(attachmentId: string): Promise<FeedbackMediaPurgeResult>;
  reconcileExpired(limit?: number): Promise<FeedbackMediaReconcileResult>;
}

export interface FeedbackMediaFileHandle {
  writeFile(data: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface FeedbackMediaFileSystem {
  mkdir(path: string, options: { recursive: true; mode: number }): Promise<unknown>;
  chmod(path: string, mode: number): Promise<void>;
  open(path: string, flags: string, mode?: number): Promise<FeedbackMediaFileHandle>;
  link(existingPath: string, newPath: string): Promise<void>;
  unlink(path: string): Promise<void>;
  readFile(path: string): Promise<Buffer>;
}

export interface FeedbackMediaServiceOptions {
  /** Screenshot retention starts only after the ciphertext becomes ready. */
  retentionMs?: number;
  now?: () => Date;
  /** Test seam. Production must use the cryptographic default. */
  randomBytes?: (size: number) => Uint8Array;
  /** Narrow failure-injection seam; unspecified methods use node:fs/promises. */
  fileSystem?: Partial<FeedbackMediaFileSystem>;
}

const NODE_FILE_SYSTEM: FeedbackMediaFileSystem = {
  async mkdir(path, options) {
    await nodeFs.mkdir(path, options);
  },
  async chmod(path, mode) {
    await nodeFs.chmod(path, mode);
  },
  async open(path, flags, mode) {
    return nodeFs.open(path, flags, mode);
  },
  async link(existingPath, newPath) {
    await nodeFs.link(existingPath, newPath);
  },
  async unlink(path) {
    await nodeFs.unlink(path);
  },
  async readFile(path) {
    return nodeFs.readFile(path);
  },
};

function pngError(code: FeedbackPngValidationCode, message: string): never {
  throw new FeedbackPngValidationError(code, message);
}

function inputBuffer(value: Uint8Array): Buffer {
  if (!(value instanceof Uint8Array)) {
    return pngError("invalid_png", "Screenshot input must be bytes.");
  }
  if (value.byteLength > FEEDBACK_MEDIA_MAX_INPUT_BYTES) {
    return pngError("payload_too_large", "Screenshot input exceeds 8 MiB.");
  }
  if (value.byteLength < 24) {
    return pngError("invalid_png", "Screenshot input is not a PNG.");
  }
  return Buffer.from(value);
}

function pngHeaderDimensions(input: Buffer): { width: number; height: number } {
  if (!input.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    return pngError("invalid_png", "Screenshot input is not a PNG.");
  }
  if (input.readUInt32BE(8) !== 13 || input.toString("ascii", 12, 16) !== "IHDR") {
    return pngError("invalid_png", "Screenshot PNG has an invalid header.");
  }
  const width = input.readUInt32BE(16);
  const height = input.readUInt32BE(20);
  if (
    width < 1 ||
    height < 1 ||
    width > FEEDBACK_MEDIA_MAX_EDGE ||
    height > FEEDBACK_MEDIA_MAX_EDGE ||
    width * height > FEEDBACK_MEDIA_MAX_PIXELS
  ) {
    return pngError("invalid_dimensions", "Screenshot dimensions exceed the accepted bounds.");
  }
  return { width, height };
}

function containsAnimationChunks(input: Buffer): boolean {
  let offset = PNG_SIGNATURE.length;
  while (offset + 12 <= input.length) {
    const dataLength = input.readUInt32BE(offset);
    const nextOffset = offset + 12 + dataLength;
    if (!Number.isSafeInteger(nextOffset) || nextOffset > input.length) return false;
    const type = input.toString("ascii", offset + 4, offset + 8);
    if (type === "acTL" || type === "fcTL" || type === "fdAT") return true;
    offset = nextOffset;
    if (type === "IEND") return false;
  }
  return false;
}

/** Decode and re-encode one bounded PNG. Sharp strips EXIF/ICC/XMP by default. */
export async function sanitizeFeedbackPng(value: Uint8Array): Promise<SanitizedFeedbackPng> {
  const input = inputBuffer(value);
  const header = pngHeaderDimensions(input);
  if (containsAnimationChunks(input)) {
    return pngError("animated_or_multipage", "Animated screenshots are not accepted.");
  }

  let metadata: Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;
  try {
    metadata = await sharp(input, {
      animated: true,
      failOn: "error",
      limitInputPixels: FEEDBACK_MEDIA_MAX_PIXELS,
      sequentialRead: true,
    }).metadata();
  } catch {
    return pngError("invalid_png", "Screenshot PNG could not be decoded.");
  }
  if (metadata.format !== "png") {
    return pngError("invalid_png", "Screenshot decoded format is not PNG.");
  }
  if ((metadata.pages ?? 1) !== 1) {
    return pngError("animated_or_multipage", "Animated screenshots are not accepted.");
  }
  if (
    metadata.width !== header.width ||
    metadata.height !== header.height ||
    metadata.width > FEEDBACK_MEDIA_MAX_EDGE ||
    metadata.height > FEEDBACK_MEDIA_MAX_EDGE ||
    metadata.width * metadata.height > FEEDBACK_MEDIA_MAX_PIXELS
  ) {
    return pngError("invalid_dimensions", "Screenshot dimensions exceed the accepted bounds.");
  }

  let output: Buffer;
  let info: { format: string; width: number; height: number; pages?: number };
  try {
    const encoded = await sharp(input, {
      animated: false,
      page: 0,
      pages: 1,
      failOn: "error",
      limitInputPixels: FEEDBACK_MEDIA_MAX_PIXELS,
      sequentialRead: true,
    })
      .png({
        adaptiveFiltering: true,
        compressionLevel: 9,
        palette: false,
        progressive: false,
      })
      .toBuffer({ resolveWithObject: true });
    output = encoded.data;
    info = encoded.info;
  } catch {
    return pngError("invalid_png", "Screenshot PNG could not be sanitized.");
  }
  if (
    info.format !== "png" ||
    info.width !== header.width ||
    info.height !== header.height ||
    (info.pages ?? 1) !== 1 ||
    !output.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
  ) {
    return pngError("invalid_png", "Sanitized screenshot output is invalid.");
  }
  return {
    bytes: output,
    width: info.width,
    height: info.height,
    plaintextSha256: createHash("sha256").update(output).digest("hex"),
    byteCount: output.byteLength,
  };
}

/** Accept one exact 32-byte key encoded as canonical hex/base64, or injected bytes. */
export function parseFeedbackMediaEncryptionKey(value: string | Uint8Array): Buffer {
  if (value instanceof Uint8Array) {
    if (value.byteLength !== 32) throw new Error("Feedback media key must be exactly 32 bytes.");
    return Buffer.from(value);
  }
  if (typeof value !== "string" || value !== value.trim()) {
    throw new Error("Feedback media key must be exactly 32 bytes in canonical hex or base64.");
  }
  if (/^[0-9a-fA-F]{64}$/u.test(value)) return Buffer.from(value, "hex");
  if (/^[A-Za-z0-9+/]{43}=$/u.test(value)) {
    const decoded = Buffer.from(value, "base64");
    if (decoded.byteLength === 32 && decoded.toString("base64") === value) return decoded;
  }
  throw new Error("Feedback media key must be exactly 32 bytes in canonical hex or base64.");
}

function checkedNow(now: () => Date): Date {
  const value = now();
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new Error("Feedback media clock returned an invalid date.");
  }
  return new Date(value.getTime());
}

function checkedRetention(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error("Feedback media retention must be a positive integer.");
  }
  return value;
}

function checkedRoot(directory: string): string {
  if (!directory || !isAbsolute(directory) || directory.includes("\0")) {
    throw new Error("Feedback media directory must be an absolute path.");
  }
  const root = resolve(directory);
  if (root === parse(root).root) {
    throw new Error("Feedback media directory cannot be a filesystem root.");
  }
  return root;
}

function checkedRandomBytes(randomBytes: (size: number) => Uint8Array, size: number): Buffer {
  const value = randomBytes(size);
  if (!(value instanceof Uint8Array) || value.byteLength !== size) {
    throw new Error("Feedback media random source returned the wrong byte count.");
  }
  return Buffer.from(value);
}

function errno(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function storagePath(root: string, storageKey: string): string {
  if (!STORAGE_KEY.test(storageKey)) {
    throw new Error("Feedback media storage metadata is invalid.");
  }
  return join(root, storageKey);
}

function temporaryStoragePath(root: string, storageKey: string): string {
  if (!STORAGE_KEY.test(storageKey)) {
    throw new Error("Feedback media storage metadata is invalid.");
  }
  return join(root, `.${storageKey}.tmp`);
}

function encryptionAad(
  attachmentId: string,
  captureId: string,
  storageKey: string,
  plaintextSha256: string,
): Buffer {
  return Buffer.from(
    [
      "feedback-media",
      String(FEEDBACK_MEDIA_FORMAT_VERSION),
      attachmentId,
      captureId,
      storageKey,
      plaintextSha256,
    ].join("\0"),
    "utf8",
  );
}

function encryptPng(
  plaintext: Buffer,
  key: Buffer,
  randomBytes: (size: number) => Uint8Array,
  attachmentId: string,
  captureId: string,
  storageKey: string,
  plaintextSha256: string,
): Buffer {
  const nonce = checkedRandomBytes(randomBytes, GCM_NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: GCM_TAG_BYTES });
  cipher.setAAD(encryptionAad(attachmentId, captureId, storageKey, plaintextSha256));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
}

function decryptPngUnchecked(envelope: Buffer, key: Buffer, row: AttachmentRow): Buffer {
  if (
    row.encryptionVersion !== FEEDBACK_MEDIA_FORMAT_VERSION ||
    !row.storageKey ||
    !STORAGE_KEY.test(row.storageKey) ||
    !row.plaintextSha256 ||
    !/^[0-9a-f]{64}$/u.test(row.plaintextSha256) ||
    envelope.byteLength <= GCM_NONCE_BYTES + GCM_TAG_BYTES
  ) {
    throw new Error("Feedback media integrity check failed.");
  }
  const nonce = envelope.subarray(0, GCM_NONCE_BYTES);
  const tag = envelope.subarray(GCM_NONCE_BYTES, GCM_NONCE_BYTES + GCM_TAG_BYTES);
  const ciphertext = envelope.subarray(GCM_NONCE_BYTES + GCM_TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce, {
    authTagLength: GCM_TAG_BYTES,
  });
  decipher.setAAD(encryptionAad(row.id, row.captureId, row.storageKey, row.plaintextSha256));
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  const expectedSha = Buffer.from(row.plaintextSha256, "hex");
  const actualSha = createHash("sha256").update(plaintext).digest();
  if (
    expectedSha.byteLength !== actualSha.byteLength ||
    !timingSafeEqual(expectedSha, actualSha) ||
    row.byteCount !== plaintext.byteLength ||
    !plaintext.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
  ) {
    throw new Error("Feedback media integrity check failed.");
  }
  return plaintext;
}

function decryptPng(envelope: Buffer, key: Buffer, row: AttachmentRow): Buffer {
  try {
    return decryptPngUnchecked(envelope, key, row);
  } catch {
    throw new FeedbackMediaIntegrityError();
  }
}

function attachmentView(row: AttachmentRow): FeedbackMediaAttachment {
  if (
    row.state !== "ready" ||
    row.width === null ||
    row.height === null ||
    row.byteCount === null ||
    row.plaintextSha256 === null ||
    row.readyAt === null ||
    row.storageKey === null ||
    row.encryptionVersion !== FEEDBACK_MEDIA_FORMAT_VERSION ||
    row.width < 1 ||
    row.height < 1 ||
    row.byteCount < 1 ||
    !/^[0-9a-f]{64}$/u.test(row.plaintextSha256) ||
    !STORAGE_KEY.test(row.storageKey) ||
    !Number.isFinite(row.readyAt.getTime()) ||
    !Number.isFinite(row.expiresAt.getTime()) ||
    row.expiresAt.getTime() < row.readyAt.getTime()
  ) {
    throw new Error("Feedback media ready metadata is incomplete.");
  }
  return {
    id: row.id,
    captureId: row.captureId,
    width: row.width,
    height: row.height,
    byteCount: row.byteCount,
    plaintextSha256: row.plaintextSha256,
    expiresAt: new Date(row.expiresAt.getTime()),
    readyAt: new Date(row.readyAt.getTime()),
  };
}

interface CaptureAccessRow {
  id: string;
  itemType: string;
  reporterAuthentikSub: string;
  createdAt: Date;
  screenshotUploadExpiresAt: Date;
}

function captureDeadline(row: CaptureAccessRow): number {
  return Math.min(
    row.screenshotUploadExpiresAt.getTime(),
    row.createdAt.getTime() + FEEDBACK_MEDIA_UPLOAD_WINDOW_MS,
  );
}

function captureAccess(
  row: CaptureAccessRow | undefined,
  reporterAuthentikSub: string,
  now: Date,
): "available" | "not_found_or_forbidden" | "upload_expired" {
  if (
    !row ||
    row.itemType !== "bug" ||
    row.reporterAuthentikSub !== reporterAuthentikSub ||
    !Number.isFinite(row.createdAt.getTime()) ||
    !Number.isFinite(row.screenshotUploadExpiresAt.getTime())
  ) {
    return "not_found_or_forbidden";
  }
  if (now.getTime() < row.createdAt.getTime() || now.getTime() >= captureDeadline(row)) {
    return "upload_expired";
  }
  return "available";
}

function validUploadIdentity(captureId: string, reporterAuthentikSub: string): boolean {
  return (
    UUID.test(captureId) && reporterAuthentikSub.length > 0 && reporterAuthentikSub.length <= 4_096
  );
}

function validAttachmentId(attachmentId: string): boolean {
  return UUID.test(attachmentId);
}

function mapPngValidation(error: FeedbackPngValidationError): FeedbackMediaUploadResult {
  return {
    ok: false,
    reason: error.code === "payload_too_large" ? "payload_too_large" : "invalid_image",
  };
}

export function createFeedbackMediaService(
  db: Db,
  config: FeedbackMediaConfig,
  options: FeedbackMediaServiceOptions = {},
): FeedbackMediaService {
  const root = checkedRoot(config.directory);
  const key = parseFeedbackMediaEncryptionKey(config.secret);
  const retentionMs = checkedRetention(options.retentionMs ?? DEFAULT_FEEDBACK_MEDIA_RETENTION_MS);
  const now = options.now ?? (() => new Date());
  const randomBytes = options.randomBytes ?? nodeRandomBytes;
  const fileSystem: FeedbackMediaFileSystem = {
    ...NODE_FILE_SYSTEM,
    ...options.fileSystem,
  };

  async function ensureRoot(): Promise<void> {
    await fileSystem.mkdir(root, { recursive: true, mode: 0o700 });
    await fileSystem.chmod(root, 0o700);
  }

  async function syncRoot(): Promise<void> {
    const handle = await fileSystem.open(root, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async function unlinkIfPresent(path: string): Promise<boolean> {
    try {
      await fileSystem.unlink(path);
      return true;
    } catch (error) {
      if (errno(error) === "ENOENT") return false;
      throw error;
    }
  }

  async function atomicWrite(storageKey: string, bytes: Buffer): Promise<void> {
    await ensureRoot();
    const finalPath = storagePath(root, storageKey);
    const temporaryPath = temporaryStoragePath(root, storageKey);
    let temporaryExists = false;
    let finalCreated = false;
    try {
      const handle = await fileSystem.open(temporaryPath, "wx", 0o600);
      temporaryExists = true;
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fileSystem.chmod(temporaryPath, 0o600);
      // A hard link is an atomic publish that refuses to replace an existing key.
      await fileSystem.link(temporaryPath, finalPath);
      finalCreated = true;
      await fileSystem.unlink(temporaryPath);
      temporaryExists = false;
      await syncRoot();
    } catch (error) {
      const cleanupErrors: unknown[] = [];
      if (finalCreated) {
        try {
          await unlinkIfPresent(finalPath);
        } catch (cleanupError) {
          cleanupErrors.push(cleanupError);
        }
      }
      if (temporaryExists) {
        try {
          await unlinkIfPresent(temporaryPath);
        } catch (cleanupError) {
          cleanupErrors.push(cleanupError);
        }
      }
      if (cleanupErrors.length > 0) {
        throw new FeedbackMediaPublishCleanupError([error, ...cleanupErrors]);
      }
      throw error;
    }
  }

  async function removeStoredFile(storageKey: string): Promise<void> {
    const finalRemoved = await unlinkIfPresent(storagePath(root, storageKey));
    const temporaryRemoved = await unlinkIfPresent(temporaryStoragePath(root, storageKey));
    if (finalRemoved || temporaryRemoved) await syncRoot();
  }

  async function inspectCapture(
    captureId: string,
    reporterAuthentikSub: string,
    at: Date,
  ): Promise<
    | { kind: "available" }
    | { kind: "existing"; row: AttachmentRow }
    | { kind: "unavailable"; reason: "not_found_or_forbidden" | "upload_expired" }
  > {
    const [capture] = await db
      .select({
        id: schema.feedbackCaptures.id,
        itemType: schema.feedbackItems.type,
        reporterAuthentikSub: schema.feedbackCaptures.reporterAuthentikSub,
        createdAt: schema.feedbackCaptures.createdAt,
        screenshotUploadExpiresAt: schema.feedbackCaptures.screenshotUploadExpiresAt,
      })
      .from(schema.feedbackCaptures)
      .innerJoin(schema.feedbackItems, eq(schema.feedbackItems.id, schema.feedbackCaptures.itemId))
      .where(eq(schema.feedbackCaptures.id, captureId))
      .limit(1);
    const access = captureAccess(capture, reporterAuthentikSub, at);
    if (access !== "available") return { kind: "unavailable", reason: access };
    const [existing] = await db
      .select()
      .from(schema.feedbackAttachments)
      .where(eq(schema.feedbackAttachments.captureId, captureId))
      .limit(1);
    return existing ? { kind: "existing", row: existing } : { kind: "available" };
  }

  async function reserveAttachment(
    captureId: string,
    reporterAuthentikSub: string,
    storageKey: string,
    at: Date,
  ): Promise<
    | { kind: "reserved"; row: AttachmentRow }
    | { kind: "existing"; row: AttachmentRow }
    | { kind: "unavailable"; reason: "not_found_or_forbidden" | "upload_expired" }
  > {
    return db.transaction(async (tx) => {
      const [capture] = await tx
        .select({
          id: schema.feedbackCaptures.id,
          itemType: schema.feedbackItems.type,
          reporterAuthentikSub: schema.feedbackCaptures.reporterAuthentikSub,
          createdAt: schema.feedbackCaptures.createdAt,
          screenshotUploadExpiresAt: schema.feedbackCaptures.screenshotUploadExpiresAt,
        })
        .from(schema.feedbackCaptures)
        .innerJoin(
          schema.feedbackItems,
          eq(schema.feedbackItems.id, schema.feedbackCaptures.itemId),
        )
        .where(eq(schema.feedbackCaptures.id, captureId))
        .limit(1)
        .for("update");
      const access = captureAccess(capture, reporterAuthentikSub, at);
      if (access !== "available") return { kind: "unavailable", reason: access } as const;
      if (!capture) throw new Error("Feedback media capture disappeared while locked.");

      const [existing] = await tx
        .select()
        .from(schema.feedbackAttachments)
        .where(eq(schema.feedbackAttachments.captureId, captureId))
        .limit(1)
        .for("update");
      if (existing) return { kind: "existing", row: existing } as const;

      const deadline = new Date(captureDeadline(capture));
      const [reserved] = await tx
        .insert(schema.feedbackAttachments)
        .values({
          captureId,
          state: "pending",
          storageKey,
          encryptionVersion: FEEDBACK_MEDIA_FORMAT_VERSION,
          expiresAt: deadline,
          createdAt: at,
        })
        .returning();
      if (!reserved) throw new Error("Feedback media reservation failed.");
      return { kind: "reserved", row: reserved } as const;
    });
  }

  async function deletePendingReservation(row: AttachmentRow): Promise<void> {
    if (!row.storageKey) throw new Error("Feedback media reservation has no storage key.");
    const storageKey = row.storageKey;
    await db
      .delete(schema.feedbackAttachments)
      .where(
        and(
          eq(schema.feedbackAttachments.id, row.id),
          eq(schema.feedbackAttachments.captureId, row.captureId),
          eq(schema.feedbackAttachments.state, "pending"),
          eq(schema.feedbackAttachments.storageKey, storageKey),
        ),
      );
  }

  async function finalizeAttachment(
    reserved: AttachmentRow,
    sanitized: SanitizedFeedbackPng,
    at: Date,
  ): Promise<AttachmentRow> {
    const expiresAtMs = at.getTime() + retentionMs;
    if (!Number.isSafeInteger(expiresAtMs) || !Number.isFinite(expiresAtMs)) {
      throw new Error("Feedback media retention overflowed the clock.");
    }
    return db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(schema.feedbackAttachments)
        .where(eq(schema.feedbackAttachments.id, reserved.id))
        .limit(1)
        .for("update");
      if (
        !current ||
        current.state !== "pending" ||
        current.captureId !== reserved.captureId ||
        current.storageKey !== reserved.storageKey
      ) {
        throw new Error("Feedback media reservation changed before finalization.");
      }
      const [ready] = await tx
        .update(schema.feedbackAttachments)
        .set({
          state: "ready",
          plaintextSha256: sanitized.plaintextSha256,
          byteCount: sanitized.byteCount,
          width: sanitized.width,
          height: sanitized.height,
          encryptionVersion: FEEDBACK_MEDIA_FORMAT_VERSION,
          expiresAt: new Date(expiresAtMs),
          readyAt: at,
          purgedAt: null,
        })
        .where(
          and(
            eq(schema.feedbackAttachments.id, reserved.id),
            eq(schema.feedbackAttachments.state, "pending"),
          ),
        )
        .returning();
      if (!ready) throw new Error("Feedback media finalization failed.");
      return ready;
    });
  }

  async function readyAfterAmbiguousFailure(
    reserved: AttachmentRow,
  ): Promise<AttachmentRow | null> {
    try {
      const [row] = await db
        .select()
        .from(schema.feedbackAttachments)
        .where(eq(schema.feedbackAttachments.id, reserved.id))
        .limit(1);
      return row?.state === "ready" && row.storageKey === reserved.storageKey ? row : null;
    } catch {
      return null;
    }
  }

  type PurgeOutcome = "pending_deleted" | "ready_purged" | "already_absent" | "not_found";

  async function purgeLocked(
    tx: FeedbackMediaTransaction,
    row: AttachmentRow,
    at: Date,
  ): Promise<PurgeOutcome> {
    if (row.state === "purged") return "already_absent";
    if (row.state === "pending") {
      if (row.storageKey) await removeStoredFile(row.storageKey);
      await tx.delete(schema.feedbackAttachments).where(eq(schema.feedbackAttachments.id, row.id));
      return "pending_deleted";
    }
    if (row.state !== "ready" || !row.storageKey) {
      throw new Error("Feedback media purge metadata is invalid.");
    }
    await removeStoredFile(row.storageKey);
    const purgedAt = new Date(Math.max(at.getTime(), row.createdAt.getTime()));
    const [purged] = await tx
      .update(schema.feedbackAttachments)
      .set({
        state: "purged",
        storageKey: null,
        plaintextSha256: null,
        byteCount: null,
        width: null,
        height: null,
        encryptionVersion: null,
        purgedAt,
      })
      .where(
        and(
          eq(schema.feedbackAttachments.id, row.id),
          eq(schema.feedbackAttachments.state, "ready"),
        ),
      )
      .returning({ id: schema.feedbackAttachments.id });
    if (!purged) throw new Error("Feedback media purge state changed unexpectedly.");
    return "ready_purged";
  }

  async function purgeOne(
    attachmentId: string,
    at: Date,
    onlyIfExpired: boolean,
  ): Promise<PurgeOutcome | "not_expired"> {
    return db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.feedbackAttachments)
        .where(eq(schema.feedbackAttachments.id, attachmentId))
        .limit(1)
        .for("update");
      if (!row) return "not_found" as const;
      if (onlyIfExpired && row.expiresAt.getTime() > at.getTime()) return "not_expired" as const;
      return purgeLocked(tx, row, at);
    });
  }

  return {
    async uploadOwnedBugCapture(input) {
      if (!validUploadIdentity(input.captureId, input.reporterAuthentikSub)) {
        return { ok: false, reason: "not_found_or_forbidden" };
      }
      let preflightAt: Date;
      let preflight: Awaited<ReturnType<typeof inspectCapture>>;
      try {
        preflightAt = checkedNow(now);
        preflight = await inspectCapture(input.captureId, input.reporterAuthentikSub, preflightAt);
      } catch {
        return { ok: false, reason: "storage_unavailable" };
      }
      if (preflight.kind === "unavailable") return { ok: false, reason: preflight.reason };
      if (preflight.kind === "existing") {
        if (preflight.row.state === "ready") {
          try {
            return {
              ok: true,
              outcome: "already_stored",
              attachment: attachmentView(preflight.row),
            };
          } catch {
            return { ok: false, reason: "storage_unavailable" };
          }
        }
        return {
          ok: false,
          reason:
            preflight.row.state === "pending" ? "upload_in_progress" : "not_found_or_forbidden",
        };
      }

      let sanitized: SanitizedFeedbackPng;
      try {
        sanitized = await sanitizeFeedbackPng(input.bytes);
      } catch (error) {
        if (error instanceof FeedbackPngValidationError) return mapPngValidation(error);
        return { ok: false, reason: "invalid_image" };
      }

      let reserved: AttachmentRow | undefined;
      for (let attempt = 0; attempt < MAX_STORAGE_ATTEMPTS && !reserved; attempt += 1) {
        const storageKey = `${checkedRandomBytes(randomBytes, 32).toString("hex")}.bin`;
        let reservation: Awaited<ReturnType<typeof reserveAttachment>>;
        try {
          reservation = await reserveAttachment(
            input.captureId,
            input.reporterAuthentikSub,
            storageKey,
            checkedNow(now),
          );
        } catch (error) {
          if (errno(error) === "23505") continue;
          return { ok: false, reason: "storage_unavailable" };
        }
        if (reservation.kind === "unavailable") {
          return { ok: false, reason: reservation.reason };
        }
        if (reservation.kind === "existing") {
          if (reservation.row.state === "ready") {
            try {
              return {
                ok: true,
                outcome: "already_stored",
                attachment: attachmentView(reservation.row),
              };
            } catch {
              return { ok: false, reason: "storage_unavailable" };
            }
          }
          return {
            ok: false,
            reason:
              reservation.row.state === "pending" ? "upload_in_progress" : "not_found_or_forbidden",
          };
        }
        reserved = reservation.row;
      }
      if (!reserved?.storageKey) return { ok: false, reason: "storage_unavailable" };

      let envelope: Buffer;
      try {
        envelope = encryptPng(
          sanitized.bytes,
          key,
          randomBytes,
          reserved.id,
          reserved.captureId,
          reserved.storageKey,
          sanitized.plaintextSha256,
        );
      } catch {
        try {
          await deletePendingReservation(reserved);
        } catch {
          // An expired-pending reconciliation can safely finish this cleanup.
        }
        return { ok: false, reason: "storage_unavailable" };
      }
      try {
        await atomicWrite(reserved.storageKey, envelope);
      } catch (error) {
        if (!(error instanceof FeedbackMediaPublishCleanupError)) {
          try {
            await deletePendingReservation(reserved);
          } catch {
            // An expired-pending reconciliation can safely finish this cleanup.
          }
        }
        return { ok: false, reason: "storage_unavailable" };
      }

      try {
        const ready = await finalizeAttachment(reserved, sanitized, checkedNow(now));
        return { ok: true, outcome: "stored", attachment: attachmentView(ready) };
      } catch {
        const recovered = await readyAfterAmbiguousFailure(reserved);
        if (recovered) {
          try {
            return { ok: true, outcome: "stored", attachment: attachmentView(recovered) };
          } catch {
            // Fall through to removal when a nominal ready row is incomplete.
          }
        }
        let fileRemoved = false;
        try {
          await removeStoredFile(reserved.storageKey);
          fileRemoved = true;
        } catch {
          // The pending row retains the key so reconciliation can retry unlinking it.
        }
        if (fileRemoved) {
          try {
            await deletePendingReservation(reserved);
          } catch {
            // The upload still fails closed; expiry reconciliation handles residue.
          }
        }
        return { ok: false, reason: "storage_unavailable" };
      }
    },

    async readForStaff(attachmentId) {
      if (!validAttachmentId(attachmentId)) return { ok: false, reason: "not_found" };
      let result:
        | { kind: "ready"; bytes: Buffer; row: AttachmentRow }
        | { kind: "not_found" }
        | { kind: "expired" };
      try {
        const at = checkedNow(now);
        result = await db.transaction(async (tx) => {
          const [row] = await tx
            .select()
            .from(schema.feedbackAttachments)
            .where(eq(schema.feedbackAttachments.id, attachmentId))
            .limit(1)
            .for("update");
          if (!row || row.state !== "ready" || !row.storageKey) {
            return { kind: "not_found" } as const;
          }
          if (row.expiresAt.getTime() <= at.getTime()) {
            await purgeLocked(tx, row, at);
            return { kind: "expired" } as const;
          }
          const envelope = await fileSystem.readFile(storagePath(root, row.storageKey));
          const bytes = decryptPng(envelope, key, row);
          return { kind: "ready", bytes, row } as const;
        });
      } catch (error) {
        if (errno(error) === "ENOENT" || error instanceof FeedbackMediaIntegrityError) {
          return { ok: false, reason: "corrupt" };
        }
        return { ok: false, reason: "storage_unavailable" };
      }
      if (result.kind === "not_found") return { ok: false, reason: "not_found" };
      if (result.kind === "expired") return { ok: false, reason: "expired" };
      try {
        return {
          ok: true,
          contentType: "image/png",
          bytes: result.bytes,
          attachment: attachmentView(result.row),
        };
      } catch {
        return { ok: false, reason: "corrupt" };
      }
    },

    async purgeForStaff(attachmentId) {
      if (!validAttachmentId(attachmentId)) return { ok: false, reason: "not_found" };
      try {
        const outcome = await purgeOne(attachmentId, checkedNow(now), false);
        if (outcome === "not_found") return { ok: false, reason: "not_found" };
        return {
          ok: true,
          outcome:
            outcome === "already_absent" || outcome === "not_expired" ? "already_absent" : "purged",
        };
      } catch {
        return { ok: false, reason: "storage_unavailable" };
      }
    },

    async reconcileExpired(limit = 100) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_RECONCILE_LIMIT) {
        throw new Error(
          `Feedback media reconcile limit must be between 1 and ${MAX_RECONCILE_LIMIT}.`,
        );
      }
      const at = checkedNow(now);
      const candidates = await db
        .select({ id: schema.feedbackAttachments.id })
        .from(schema.feedbackAttachments)
        .where(
          and(
            ne(schema.feedbackAttachments.state, "purged"),
            sql`${schema.feedbackAttachments.expiresAt} <= ${at}`,
          ),
        )
        .orderBy(asc(schema.feedbackAttachments.expiresAt), asc(schema.feedbackAttachments.id))
        .limit(limit);
      const summary: FeedbackMediaReconcileResult = {
        examined: candidates.length,
        pendingDeleted: 0,
        readyPurged: 0,
        skipped: 0,
        failed: 0,
      };
      for (const candidate of candidates) {
        try {
          const outcome = await purgeOne(candidate.id, at, true);
          if (outcome === "pending_deleted") summary.pendingDeleted += 1;
          else if (outcome === "ready_purged") summary.readyPurged += 1;
          else summary.skipped += 1;
        } catch {
          summary.failed += 1;
        }
      }
      return summary;
    },
  };
}
