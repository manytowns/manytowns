/**
 * The words and pictures of a paper, encrypted the way whispers are (chat/whisper-escrow.ts): the database
 * alone can't be read. Same secrets, another purpose, so neither opens the other.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import type { WhisperKeyring } from "./chat/whisper-escrow.ts";

const PURPOSE = "dystopia-online:papers:aes-256-gcm:v1";
const TAG_BYTES = 16;

export interface Words {
  text: string;
  /** What a Lore finds in it. */
  extra?: string;
}
interface Sealed<Hidden> {
  ciphertext: Hidden;
  nonce: string;
  keySalt: string;
  keyVersion: number;
}
export type SealedWords = Sealed<string>;
export type SealedPicture = Sealed<Buffer>;

const keyFor = (secret: string, salt: Buffer) =>
  Buffer.from(hkdfSync("sha256", Buffer.from(secret, "utf8"), salt, PURPOSE, 32));

export function hidePicture({ current, secrets }: WhisperKeyring, picture: Buffer): SealedPicture {
  const [salt, nonce] = [randomBytes(16), randomBytes(12)];
  const cipher = createCipheriv("aes-256-gcm", keyFor(secrets.get(current)!, salt), nonce);
  return {
    ciphertext: Buffer.concat([cipher.update(picture), cipher.final(), cipher.getAuthTag()]),
    nonce: nonce.toString("base64"),
    keySalt: salt.toString("base64"),
    keyVersion: current,
  };
}

/** Null when its secret is gone or the row was tampered with. */
export function readPicture({ secrets }: WhisperKeyring, sealed: SealedPicture): Buffer | null {
  const secret = secrets.get(sealed.keyVersion);
  if (!secret) return null;
  try {
    const raw = sealed.ciphertext;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      keyFor(secret, Buffer.from(sealed.keySalt, "base64")),
      Buffer.from(sealed.nonce, "base64"),
    );
    decipher.setAuthTag(raw.subarray(-TAG_BYTES));
    return Buffer.concat([decipher.update(raw.subarray(0, -TAG_BYTES)), decipher.final()]);
  } catch {
    return null;
  }
}

export function hideWords(keyring: WhisperKeyring, words: Words): SealedWords {
  const { ciphertext, ...rest } = hidePicture(keyring, Buffer.from(JSON.stringify(words), "utf8"));
  return { ciphertext: ciphertext.toString("base64"), ...rest };
}

export function readWords(keyring: WhisperKeyring, sealed: SealedWords): Words | null {
  const ciphertext = Buffer.from(sealed.ciphertext, "base64");
  const shown = readPicture(keyring, { ...sealed, ciphertext });
  return shown && (JSON.parse(shown.toString("utf8")) as Words);
}
