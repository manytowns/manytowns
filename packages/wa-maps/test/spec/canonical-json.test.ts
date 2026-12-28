import { describe, expect, it } from "vitest";
import {
  CanonicalJsonError,
  canonicalJsonBytes,
  canonicalJsonSha256,
  canonicalJsonString,
  compareUtf8,
  framedSha256,
} from "../../src/spec/canonical-json.ts";

describe("dystopia-cjson-v1", () => {
  it("matches the RFC canonical UTF-8 and framed-hash golden vector", () => {
    const logicalInput = { z: [3, 2, 1], a: "e\u0301" };
    const expected = '{"a":"é","z":[3,2,1]}';

    expect(canonicalJsonString(logicalInput)).toBe(expected);
    expect(canonicalJsonBytes(logicalInput).equals(Buffer.from(expected, "utf8"))).toBe(true);
    expect(canonicalJsonSha256("dystopia/canonical-json-test/v1", logicalInput)).toBe(
      "8379fc4537ba01cda7ff286c79d7f1328fd9cfb8fcb788a584afe0c547054c26",
    );
    expect(framedSha256("dystopia/canonical-json-test/v1", Buffer.from(expected, "utf8"))).toBe(
      "8379fc4537ba01cda7ff286c79d7f1328fd9cfb8fcb788a584afe0c547054c26",
    );
  });

  it("sorts normalized object keys by unsigned UTF-8 bytes", () => {
    const value = { "\u{10000}": 4, z: 2, "\ue000": 3, a: 1 };

    expect(canonicalJsonString(value)).toBe('{"a":1,"z":2,"":3,"𐀀":4}');
    expect(compareUtf8("z", "\ue000")).toBeLessThan(0);
  });

  it("uses the specified escapes and leaves slash and Unicode scalars unescaped", () => {
    const value = '\u0000\b\t\n\f\r"\\/é𐀀';

    expect(canonicalJsonString(value)).toBe(String.raw`"\u0000\b\t\n\f\r\"\\/é𐀀"`);
  });

  it("emits integer spellings directly and normalizes negative zero", () => {
    expect(canonicalJsonString([0, -0, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER])).toBe(
      "[0,0,-9007199254740991,9007199254740991]",
    );
  });

  it.each([
    ["fraction", 1.25],
    ["NaN", Number.NaN],
    ["positive infinity", Number.POSITIVE_INFINITY],
    ["negative infinity", Number.NEGATIVE_INFINITY],
    ["unsafe positive integer", Number.MAX_SAFE_INTEGER + 1],
    ["unsafe negative integer", Number.MIN_SAFE_INTEGER - 1],
  ])("rejects %s", (_name, value) => {
    expect(() => canonicalJsonString(value)).toThrow(/finite safe integers/);
  });

  it.each([
    ["undefined", undefined],
    ["BigInt", 1n],
    ["symbol", Symbol("x")],
    ["function", () => 1],
    ["date", new Date(0)],
    ["map", new Map()],
    ["set", new Set()],
    ["typed array", new Uint8Array([1])],
    ["class instance", new (class Example {})()],
  ])("rejects unsupported %s values", (_name, value) => {
    expect(() => canonicalJsonString(value)).toThrow(CanonicalJsonError);
  });

  it("rejects sparse arrays and non-index array properties", () => {
    expect(() => canonicalJsonString(new Array(1))).toThrow(/sparse array/);

    const withProperty = [1] as number[] & { note?: string };
    withProperty.note = "not a JSON array entry";
    expect(() => canonicalJsonString(withProperty)).toThrow(/non-index array property/);
  });

  it("rejects undefined members rather than silently omitting them", () => {
    expect(() => canonicalJsonString({ accepted: 1, omitted: undefined })).toThrow(
      /\$\["omitted"\]/,
    );
    expect(() => canonicalJsonString([1, undefined])).toThrow(/\$\[1\]/);
  });

  it("normalizes keys before detecting duplicates", () => {
    expect(() => canonicalJsonString({ é: 1, "e\u0301": 2 })).toThrow(
      /duplicates "é" after NFC normalization/,
    );
  });

  it.each([
    ["unpaired high surrogate", "\ud800"],
    ["unpaired low surrogate", "\udc00"],
  ])("rejects an %s", (_name, value) => {
    expect(() => canonicalJsonString(value)).toThrow(/unpaired/);
  });

  it("rejects accessors without invoking them", () => {
    let invoked = false;
    const value = Object.defineProperty({}, "secret", {
      enumerable: true,
      get() {
        invoked = true;
        return 1;
      },
    });

    expect(() => canonicalJsonString(value)).toThrow(/enumerable data properties/);
    expect(invoked).toBe(false);
  });

  it("rejects cycles but permits the same acyclic object in two branches", () => {
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    expect(() => canonicalJsonString(cyclic)).toThrow(/cyclic/);

    const shared = { value: 1 };
    expect(canonicalJsonString([shared, shared])).toBe('[{"value":1},{"value":1}]');
  });

  it("accepts plain objects with a null prototype", () => {
    const value = Object.create(null) as Record<string, number>;
    value.answer = 42;
    expect(canonicalJsonString(value)).toBe('{"answer":42}');
  });

  it("rejects malformed hash domains", () => {
    expect(() => framedSha256("bad\0domain", new Uint8Array())).toThrow(/NUL delimiter/);
    expect(() => framedSha256("e\u0301", new Uint8Array())).toThrow(/NFC-normalized/);
  });
});
