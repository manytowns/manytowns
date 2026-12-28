import { createHash } from "node:crypto";

/**
 * The value domain accepted by `dystopia-cjson-v1`.
 *
 * This intentionally excludes JavaScript's wider collection and numeric
 * domains. In particular, canonical inputs cannot contain floating-point
 * values, `undefined`, sparse arrays, or objects with custom prototypes.
 */
export type CanonicalJsonValueV1 =
  null | boolean | number | string | CanonicalJsonValueV1[] | CanonicalJsonObjectV1;

export interface CanonicalJsonObjectV1 {
  [key: string]: CanonicalJsonValueV1;
}

/** A validation error with the location of the rejected value. */
export class CanonicalJsonError extends TypeError {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`Invalid dystopia-cjson-v1 value at ${path}: ${message}`);
    this.name = "CanonicalJsonError";
    this.path = path;
  }
}

/**
 * Compare strings by their unsigned UTF-8 byte sequences.
 *
 * Callers are responsible for NFC normalization when comparing authored
 * values. Canonical object encoding normalizes keys before invoking this
 * comparator. `localeCompare` must never be substituted here: its result can
 * vary with locale and ICU data.
 */
export function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function assertUnicodeScalarString(value: string, path: string): void {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!Number.isInteger(next) || next < 0xdc00 || next > 0xdfff) {
        throw new CanonicalJsonError(path, "string contains an unpaired high surrogate");
      }
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      throw new CanonicalJsonError(path, "string contains an unpaired low surrogate");
    }
  }
}

function normalizeString(value: string, path: string): string {
  assertUnicodeScalarString(value, path);
  return value.normalize("NFC");
}

function escapeString(value: string): string {
  let encoded = '"';

  for (const character of value) {
    const codePoint = character.codePointAt(0)!;
    switch (codePoint) {
      case 0x08:
        encoded += "\\b";
        break;
      case 0x09:
        encoded += "\\t";
        break;
      case 0x0a:
        encoded += "\\n";
        break;
      case 0x0c:
        encoded += "\\f";
        break;
      case 0x0d:
        encoded += "\\r";
        break;
      case 0x22:
        encoded += '\\"';
        break;
      case 0x5c:
        encoded += "\\\\";
        break;
      default:
        encoded += codePoint <= 0x1f ? `\\u${codePoint.toString(16).padStart(4, "0")}` : character;
    }
  }

  return `${encoded}"`;
}

function objectMemberPath(path: string, key: string): string {
  return `${path}[${escapeString(key)}]`;
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isCanonicalArrayIndex(key: string, length: number): boolean {
  if (key === "" || key === "-0") return false;
  const index = Number(key);
  return Number.isInteger(index) && index >= 0 && index < length && String(index) === key;
}

function encodeArray(value: unknown[], path: string, ancestors: WeakSet<object>): string {
  if (Object.getPrototypeOf(value) !== Array.prototype) {
    throw new CanonicalJsonError(
      path,
      "array subclasses and arrays with custom prototypes are unsupported",
    );
  }

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol") {
      throw new CanonicalJsonError(path, "symbol-keyed array properties are unsupported");
    }
    if (key !== "length" && !isCanonicalArrayIndex(key, value.length)) {
      throw new CanonicalJsonError(
        path,
        `non-index array property ${escapeString(key)} is unsupported`,
      );
    }
  }

  const encoded: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      throw new CanonicalJsonError(`${path}[${index}]`, "sparse array entries are unsupported");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor == null || !("value" in descriptor) || !descriptor.enumerable) {
      throw new CanonicalJsonError(
        `${path}[${index}]`,
        "array entries must be enumerable data properties",
      );
    }
    encoded.push(encodeValue(descriptor.value, `${path}[${index}]`, ancestors));
  }

  return `[${encoded.join(",")}]`;
}

interface NormalizedObjectEntry {
  key: string;
  path: string;
  value: unknown;
}

function encodeObject(
  value: Record<string, unknown>,
  path: string,
  ancestors: WeakSet<object>,
): string {
  const entries: NormalizedObjectEntry[] = [];
  const normalizedKeys = new Set<string>();

  for (const rawKey of Reflect.ownKeys(value)) {
    if (typeof rawKey === "symbol") {
      throw new CanonicalJsonError(path, "symbol-keyed object properties are unsupported");
    }

    const rawPath = objectMemberPath(path, rawKey);
    const key = normalizeString(rawKey, rawPath);
    if (normalizedKeys.has(key)) {
      throw new CanonicalJsonError(
        rawPath,
        `object key duplicates ${escapeString(key)} after NFC normalization`,
      );
    }
    normalizedKeys.add(key);

    const descriptor = Object.getOwnPropertyDescriptor(value, rawKey);
    if (descriptor == null || !("value" in descriptor) || !descriptor.enumerable) {
      throw new CanonicalJsonError(rawPath, "object members must be enumerable data properties");
    }
    entries.push({ key, path: objectMemberPath(path, key), value: descriptor.value });
  }

  entries.sort((left, right) => compareUtf8(left.key, right.key));
  return `{${entries
    .map((entry) => `${escapeString(entry.key)}:${encodeValue(entry.value, entry.path, ancestors)}`)
    .join(",")}}`;
}

function encodeComposite(
  value: object,
  path: string,
  ancestors: WeakSet<object>,
  encode: () => string,
): string {
  if (ancestors.has(value)) {
    throw new CanonicalJsonError(path, "cyclic arrays and objects are unsupported");
  }

  ancestors.add(value);
  try {
    return encode();
  } finally {
    ancestors.delete(value);
  }
}

function encodeValue(value: unknown, path: string, ancestors: WeakSet<object>): string {
  if (value === null) return "null";

  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isSafeInteger(value)) {
        throw new CanonicalJsonError(path, "numbers must be finite safe integers");
      }
      return Object.is(value, -0) ? "0" : String(value);
    case "string":
      return escapeString(normalizeString(value, path));
    case "object":
      if (Array.isArray(value)) {
        return encodeComposite(value, path, ancestors, () => encodeArray(value, path, ancestors));
      }
      if (!isPlainObject(value)) {
        throw new CanonicalJsonError(
          path,
          "only plain objects with Object.prototype or null prototypes are supported",
        );
      }
      return encodeComposite(value, path, ancestors, () => encodeObject(value, path, ancestors));
    case "undefined":
    case "bigint":
    case "symbol":
    case "function":
      throw new CanonicalJsonError(path, `${typeof value} values are unsupported`);
  }

  // TypeScript models `typeof` as `string`, rather than as the finite set
  // handled above. Runtime JavaScript cannot reach this branch.
  throw new CanonicalJsonError(path, "value has an unsupported JavaScript type");
}

/** Serialize a runtime value according to `dystopia-cjson-v1`. */
export function canonicalJsonString(value: unknown): string {
  return encodeValue(value, "$", new WeakSet<object>());
}

/** Serialize a runtime value to the exact UTF-8 bytes used for hashing. */
export function canonicalJsonBytes(value: unknown): Buffer {
  return Buffer.from(canonicalJsonString(value), "utf8");
}

/** Lowercase SHA-256 of raw bytes (or the UTF-8 bytes of a string). */
export function sha256Hex(payload: string | Uint8Array): string {
  return createHash("sha256").update(payload).digest("hex");
}

function lengthU64Be(length: number): Buffer {
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new RangeError("Framed-hash payload length must be a non-negative safe integer");
  }
  const encoded = Buffer.alloc(8);
  encoded.writeBigUInt64BE(BigInt(length));
  return encoded;
}

/**
 * General framed hash:
 * `SHA256(UTF8(domain) || 0x00 || U64BE(payload.length) || payload)`.
 */
export function framedSha256(domain: string, payload: Uint8Array): string {
  assertUnicodeScalarString(domain, "$domain");
  if (domain !== domain.normalize("NFC")) {
    throw new CanonicalJsonError("$domain", "hash domains must already be NFC-normalized");
  }
  if (domain.includes("\0")) {
    throw new CanonicalJsonError("$domain", "hash domains cannot contain the NUL delimiter");
  }

  return createHash("sha256")
    .update(Buffer.from(domain, "utf8"))
    .update(Uint8Array.of(0))
    .update(lengthU64Be(payload.byteLength))
    .update(payload)
    .digest("hex");
}

/** Canonicalize a value and hash its exact UTF-8 bytes in one operation. */
export function canonicalJsonSha256(domain: string, value: unknown): string {
  return framedSha256(domain, canonicalJsonBytes(value));
}
