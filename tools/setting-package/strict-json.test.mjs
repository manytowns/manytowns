import assert from "node:assert/strict";
import { test } from "node:test";
import { LIMITS, parseStrictJson } from "./strict-json.mjs";

function rejected(input, code) {
  assert.throws(
    () => parseStrictJson(input),
    (error) => {
      assert.equal(error.code, code);
      assert.equal(typeof error.offset, "number");
      assert.match(error.message, new RegExp(`^${code} at offset [0-9]+$`, "u"));
      return true;
    },
  );
}

test("reads data from UTF-8 bytes or strings without a prototype", () => {
  const source = '{"name":"Town", "data":[true,false,null,0,-7,9007199254740991]}';
  const parsed = parseStrictJson(source);
  assert.equal(Object.getPrototypeOf(parsed), null);
  assert.equal(parsed.name, "Town");
  assert.deepEqual(parsed.data, [true, false, null, 0, -7, Number.MAX_SAFE_INTEGER]);
  assert.deepEqual(parseStrictJson(Buffer.from(source)), parsed);
  assert.deepEqual(parseStrictJson(new TextEncoder().encode(source)), parsed);
  assert.equal(parseStrictJson('"\\u00e9/\\/\\\\\\\""'), 'é//\\"');
  assert.equal(parseStrictJson('"\\ud83c\\udfe1"'), "🏡");
  assert.equal(parseStrictJson('"🏡"'), "🏡");
  assert.equal(parseStrictJson(" \n\t null\r "), null);
});

test("rejects raw, escaped and nested duplicate keys before choosing a value", () => {
  rejected('{"version":1,"version":2}', "JSON_DUPLICATE");
  rejected('{"version":1,"vers\\u0069on":2}', "JSON_DUPLICATE");
  rejected('{"outer":{"key":true,"key":false}}', "JSON_DUPLICATE");
  rejected('{"é":1,"\\u00e9":2}', "JSON_DUPLICATE");
});

test("rejects prototype keys at every depth, including escaped spelling", () => {
  for (const key of ["__proto__", "constructor", "prototype", "constr\\u0075ctor"])
    rejected(`{"outer":{"${key}":true}}`, "JSON_KEY");
  assert.equal(Object.prototype.polluted, undefined);
});

test("requires strict UTF-8 without a BOM", () => {
  for (const input of [
    Buffer.from([0xff]),
    Buffer.from([0xc0, 0xaf]),
    Buffer.from([0xed, 0xa0, 0x80]),
    Buffer.from([0xe2, 0x82]),
    Buffer.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d]),
    "\uFEFF{}",
    '"\ud800"',
  ])
    rejected(input, "JSON_UTF8");
  assert.equal(parseStrictJson('"�"'), "�");
});

test("requires already-NFC strings, paired surrogates and no decoded controls", () => {
  for (const input of [
    '"e\u0301"',
    '"e\\u0301"',
    '{"e\\u0301":1}',
    '"\\ud800"',
    '"\\udfff"',
    '"\\ud800x"',
    '"\\u0000"',
    '"\\u007f"',
    '"line\\nbreak"',
    '"line\nbreak"',
    '"\\t"',
  ])
    rejected(input, "JSON_STRING");
});

test("rejects malformed JSON, trailing values, comments and trailing commas", () => {
  for (const input of [
    "",
    " ",
    "undefined",
    "NaN",
    "Infinity",
    "{",
    "[",
    '"',
    "{}[]",
    "true false",
    "nullx",
    "// town\n{}",
    "{/* town */}",
    "[1,]",
    '{"a":1,}',
    "[,1]",
    '{"a" 1}',
    "{a:1}",
    '{"a":}',
    "01",
    "+1",
    "-",
    '"\\x12"',
    '"\\u123"',
  ])
    rejected(input, "JSON_SYNTAX");
});

test("accepts only canonical safe integer numbers", () => {
  for (const input of ["1.5", "1.0", "1e0", "1E999", "-0", "9007199254740992", "-9007199254740992"])
    rejected(input, "JSON_NUMBER");
  assert.equal(parseStrictJson("-9007199254740991"), Number.MIN_SAFE_INTEGER);
});

test("bounds input bytes, including multibyte string inputs", () => {
  rejected(" ".repeat(LIMITS.manifestBytes + 1), "JSON_SIZE");
  rejected("é".repeat(LIMITS.manifestBytes / 2 + 1), "JSON_SIZE");
  rejected(new Uint8Array(LIMITS.manifestBytes + 1), "JSON_SIZE");
  assert.deepEqual(
    parseStrictJson("{}" + " ".repeat(LIMITS.manifestBytes - 2)),
    Object.create(null),
  );
});

test("bounds nesting, decoded strings, array entries and object members", () => {
  const nested = (depth) => "[".repeat(depth) + "null" + "]".repeat(depth);
  assert.ok(Array.isArray(parseStrictJson(nested(LIMITS.depth))));
  rejected(nested(LIMITS.depth + 1), "JSON_DEPTH");
  assert.equal(
    parseStrictJson(JSON.stringify("a".repeat(LIMITS.stringLength))).length,
    LIMITS.stringLength,
  );
  rejected(JSON.stringify("a".repeat(LIMITS.stringLength + 1)), "JSON_LIMIT");
  rejected('"' + "\\u0061".repeat(LIMITS.stringLength + 1) + '"', "JSON_LIMIT");
  assert.equal(
    parseStrictJson(JSON.stringify(Array(LIMITS.arrayLength).fill(0))).length,
    LIMITS.arrayLength,
  );
  rejected(JSON.stringify(Array(LIMITS.arrayLength + 1).fill(0)), "JSON_LIMIT");
  const object = (length) =>
    JSON.stringify(Object.fromEntries(Array.from({ length }, (_, i) => [`key${i}`, 0])));
  assert.equal(Object.keys(parseStrictJson(object(LIMITS.objectKeys))).length, LIMITS.objectKeys);
  rejected(object(LIMITS.objectKeys + 1), "JSON_LIMIT");
});

test("bounds total values even when individual arrays fit", () => {
  rejected(JSON.stringify(Array.from({ length: 13 }, () => Array(4_096).fill(null))), "JSON_LIMIT");
});

test("refuses unsupported inputs and never echoes supplied data in errors", () => {
  for (const input of [undefined, null, {}, [], 7]) rejected(input, "JSON_TYPE");
  rejected('{"private-value":1,"private-value":2}', "JSON_DUPLICATE");
  assert.throws(
    () => parseStrictJson('{"private-value":1,"private-value":2}'),
    (error) => {
      assert.doesNotMatch(error.message, /private-value/u);
      return true;
    },
  );
  assert.ok(Object.isFrozen(LIMITS));
});
