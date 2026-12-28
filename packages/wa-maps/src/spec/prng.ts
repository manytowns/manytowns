import { createHash } from "node:crypto";

export const PRNG_VERSION_V1 = "xoshiro256ss-sha256-v1" as const;
const MASK64 = (1n << 64n) - 1n;
const TWO64 = 1n << 64n;
const ZERO_STATE_FALLBACK = 0x9e3779b97f4a7c15n;

export class PrngContractError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = "PrngContractError";
  }
}

function normalizedScalarString(value: string, label: string): string {
  if (typeof value !== "string") {
    throw new PrngContractError(`${label} must be a string`);
  }
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!Number.isInteger(next) || next < 0xdc00 || next > 0xdfff) {
        throw new PrngContractError(`${label} contains an unpaired high surrogate`);
      }
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new PrngContractError(`${label} contains an unpaired low surrogate`);
    }
  }
  return value.normalize("NFC");
}

function frame(value: string, label: string): Buffer {
  const payload = Buffer.from(normalizedScalarString(value, label), "utf8");
  if (payload.byteLength > 0xffff_ffff) {
    throw new PrngContractError(`${label} exceeds the U32 framing limit`);
  }
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.byteLength);
  return Buffer.concat([length, payload]);
}

function u32be(value: number): Buffer {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new PrngContractError("U32 frame value is out of range");
  }
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

export function deriveMasterKey(
  seed: string,
  worldId: string,
  prngVersion: string = PRNG_VERSION_V1,
): Buffer {
  return createHash("sha256")
    .update("dystopia-mapgen/root/v1\0", "utf8")
    .update(frame(seed, "seed"))
    .update(frame(worldId, "worldId"))
    .update(frame(prngVersion, "prngVersion"))
    .digest();
}

export function deriveForkKey(masterKey: Uint8Array, parts: readonly string[]): Buffer {
  if (masterKey.byteLength !== 32) {
    throw new PrngContractError("masterKey must contain exactly 32 bytes");
  }
  if (!Array.isArray(parts) || Object.getPrototypeOf(parts) !== Array.prototype) {
    throw new PrngContractError("fork parts must be a plain dense array");
  }
  if (parts.length > 0xffff_ffff) {
    throw new PrngContractError("fork parts exceed the U32 count limit");
  }
  for (let index = 0; index < parts.length; index += 1) {
    if (!Object.hasOwn(parts, index)) {
      throw new PrngContractError(`parts[${index}] is a sparse entry`);
    }
  }
  for (const key of Reflect.ownKeys(parts)) {
    if (typeof key === "symbol" || (key !== "length" && !/^(0|[1-9][0-9]*)$/.test(key))) {
      throw new PrngContractError("fork parts cannot contain non-index properties");
    }
  }
  const hash = createHash("sha256")
    .update("dystopia-mapgen/fork/v1\0", "utf8")
    .update(masterKey)
    .update(u32be(parts.length));
  parts.forEach((part, index) => hash.update(frame(part, `parts[${index}]`)));
  return hash.digest();
}

function rotl64(value: bigint, count: bigint): bigint {
  return ((value << count) | (value >> (64n - count))) & MASK64;
}

function stateFromKey(key: Uint8Array): [bigint, bigint, bigint, bigint] {
  if (key.byteLength !== 32) throw new PrngContractError("forkKey must contain exactly 32 bytes");
  const bytes = Buffer.from(key);
  const state: [bigint, bigint, bigint, bigint] = [
    bytes.readBigUInt64LE(0),
    bytes.readBigUInt64LE(8),
    bytes.readBigUInt64LE(16),
    bytes.readBigUInt64LE(24),
  ];
  if (state.every((word) => word === 0n)) state[0] = ZERO_STATE_FALLBACK;
  return state;
}

export class Xoshiro256StarStarV1 {
  private constructor(private readonly state: [bigint, bigint, bigint, bigint]) {}

  static fromForkKey(forkKey: Uint8Array): Xoshiro256StarStarV1 {
    return new Xoshiro256StarStarV1(stateFromKey(forkKey));
  }

  /** Diagnostic/test snapshot; returned values cannot mutate the generator. */
  stateWords(): readonly [bigint, bigint, bigint, bigint] {
    return [...this.state] as [bigint, bigint, bigint, bigint];
  }

  nextU64(): bigint {
    let [s0, s1, s2, s3] = this.state;
    let result = rotl64((s1 * 5n) & MASK64, 7n);
    result = (result * 9n) & MASK64;
    const t = (s1 << 17n) & MASK64;
    s2 ^= s0;
    s3 ^= s1;
    s1 ^= s2;
    s0 ^= s3;
    s2 ^= t;
    s3 = rotl64(s3, 45n);
    this.state[0] = s0 & MASK64;
    this.state[1] = s1 & MASK64;
    this.state[2] = s2 & MASK64;
    this.state[3] = s3 & MASK64;
    return result;
  }

  uniformBelow(limitExclusive: bigint): bigint {
    if (limitExclusive <= 0n || limitExclusive > TWO64) {
      throw new PrngContractError("uniformBelow limit must be in 1..2^64");
    }
    const acceptanceLimit = TWO64 - (TWO64 % limitExclusive);
    for (;;) {
      const value = this.nextU64();
      if (value < acceptanceLimit) return value % limitExclusive;
    }
  }

  weightedIndex(weights: readonly number[]): number {
    if (weights.length === 0) throw new PrngContractError("weighted choice requires candidates");
    let total = 0;
    for (const [index, weight] of weights.entries()) {
      if (!Number.isSafeInteger(weight) || weight <= 0) {
        throw new PrngContractError(`weights[${index}] must be a positive safe integer`);
      }
      total += weight;
      if (!Number.isSafeInteger(total)) {
        throw new PrngContractError("weighted choice total exceeds 2^53-1");
      }
    }
    const selected = Number(this.uniformBelow(BigInt(total)));
    let cursor = 0;
    for (let index = 0; index < weights.length; index++) {
      cursor += weights[index]!;
      if (selected < cursor) return index;
    }
    throw new Error("unreachable weighted-choice state");
  }
}

/** Create an isolated mutable stream from stable semantic fork parts. */
export function forkPrng(masterKey: Uint8Array, parts: readonly string[]): Xoshiro256StarStarV1 {
  return Xoshiro256StarStarV1.fromForkKey(deriveForkKey(masterKey, parts));
}
