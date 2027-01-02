/** A bounded JSON reader for untrusted manifest bytes. It does not read files or load code. */
export const LIMITS = Object.freeze({
  manifestBytes: 1_048_576,
  depth: 32,
  nodes: 50_000,
  stringLength: 4_096,
  arrayLength: 4_096,
  objectKeys: 256,
});

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Read one value, rejecting ambiguity before any structural validation.
 * Depth counts nested containers. String length counts UTF-16 code units.
 * Numbers are canonical safe integers: no -0, decimal points or exponents.
 * The returned objects have no prototype; errors expose only a code and offset.
 */
export function parseStrictJson(input) {
  let position = 0;
  const fail = (code) => {
    const error = new Error(`${code} at offset ${position}`);
    error.code = code;
    error.offset = position;
    throw error;
  };

  let source;
  if (typeof input === "string") {
    if (input.length > LIMITS.manifestBytes || Buffer.byteLength(input) > LIMITS.manifestBytes)
      fail("JSON_SIZE");
    if (!input.isWellFormed()) fail("JSON_UTF8");
    source = input;
  } else if (input instanceof Uint8Array) {
    if (input.byteLength > LIMITS.manifestBytes) fail("JSON_SIZE");
    try {
      // Keeping the BOM makes it visible to the explicit rejection below.
      source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(input);
    } catch {
      fail("JSON_UTF8");
    }
  } else {
    fail("JSON_TYPE");
  }
  if (source.startsWith("\uFEFF")) fail("JSON_UTF8");

  let nodes = 0;
  const whitespace = () => {
    while (/[ \t\r\n]/u.test(source[position] ?? "")) position++;
  };

  function string() {
    if (source[position++] !== '"') fail("JSON_SYNTAX");
    let value = "";
    while (position < source.length) {
      let character = source[position++];
      if (character === '"') {
        if (!value.isWellFormed() || value.normalize("NFC") !== value) fail("JSON_STRING");
        return value;
      }
      if (character === "\\") {
        const escaped = source[position++];
        if (escaped === '"' || escaped === "\\" || escaped === "/") character = escaped;
        else if (escaped === "u") {
          const hex = source.slice(position, position + 4);
          if (!/^[0-9a-fA-F]{4}$/u.test(hex)) fail("JSON_SYNTAX");
          character = String.fromCharCode(Number.parseInt(hex, 16));
          position += 4;
        } else if (["b", "f", "n", "r", "t"].includes(escaped)) {
          fail("JSON_STRING");
        } else {
          fail("JSON_SYNTAX");
        }
      }
      const code = character.charCodeAt(0);
      if (code < 0x20 || code === 0x7f) fail("JSON_STRING");
      if (value.length + character.length > LIMITS.stringLength) fail("JSON_LIMIT");
      value += character;
    }
    fail("JSON_SYNTAX");
  }

  function number() {
    const start = position;
    if (source[position] === "-") position++;
    if (source[position] === "0") {
      position++;
      if (/[0-9]/u.test(source[position] ?? "")) fail("JSON_SYNTAX");
    } else {
      if (!/[1-9]/u.test(source[position] ?? "")) fail("JSON_SYNTAX");
      while (/[0-9]/u.test(source[position] ?? "")) position++;
    }
    if (/[.eE]/u.test(source[position] ?? "")) fail("JSON_NUMBER");
    const value = Number(source.slice(start, position));
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) fail("JSON_NUMBER");
    return value;
  }

  function container(nesting, object) {
    if (nesting >= LIMITS.depth) fail("JSON_DEPTH");
    position++;
    const close = object ? "}" : "]";
    const result = object ? Object.create(null) : [];
    const keys = new Set();
    let length = 0;
    whitespace();
    if (source[position] === close) {
      position++;
      return result;
    }
    while (position < source.length) {
      if (length >= (object ? LIMITS.objectKeys : LIMITS.arrayLength)) fail("JSON_LIMIT");
      if (object) {
        if (source[position] !== '"') fail("JSON_SYNTAX");
        const key = string();
        if (UNSAFE_KEYS.has(key)) fail("JSON_KEY");
        if (keys.has(key)) fail("JSON_DUPLICATE");
        keys.add(key);
        whitespace();
        if (source[position++] !== ":") fail("JSON_SYNTAX");
        result[key] = value(nesting + 1);
      } else {
        result.push(value(nesting + 1));
      }
      length++;
      whitespace();
      if (source[position] === close) {
        position++;
        return result;
      }
      if (source[position++] !== ",") fail("JSON_SYNTAX");
      whitespace();
      // An immediate close after a comma is never an empty value.
      if (source[position] === close) fail("JSON_SYNTAX");
    }
    fail("JSON_SYNTAX");
  }

  function value(nesting) {
    if (++nodes > LIMITS.nodes) fail("JSON_LIMIT");
    whitespace();
    const first = source[position];
    if (first === "{") return container(nesting, true);
    if (first === "[") return container(nesting, false);
    if (first === '"') return string();
    if (first === "-" || /[0-9]/u.test(first ?? "")) return number();
    for (const [literal, parsed] of [
      ["true", true],
      ["false", false],
      ["null", null],
    ]) {
      if (source.startsWith(literal, position)) {
        position += literal.length;
        return parsed;
      }
    }
    fail("JSON_SYNTAX");
  }

  const result = value(0);
  whitespace();
  if (position !== source.length) fail("JSON_SYNTAX");
  return result;
}
