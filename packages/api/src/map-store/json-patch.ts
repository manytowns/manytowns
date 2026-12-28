import { isDeepStrictEqual } from "node:util";

export interface PatchStep {
  op: "add" | "remove" | "replace" | "test";
  path: string;
  value?: unknown;
}

/** The change can't be made to the file as it is now. */
export class PatchRefused extends Error {}

type Inside = Record<string, unknown> | unknown[];

const isInside = (value: unknown): value is Inside => typeof value === "object" && value !== null;

export function isPatch(value: unknown): value is PatchStep[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (step) =>
        isInside(step) &&
        !Array.isArray(step) &&
        ["add", "remove", "replace", "test"].includes(String(step.op)) &&
        typeof step.path === "string" &&
        step.path.startsWith("/") &&
        (step.op === "remove" || Object.hasOwn(step, "value")),
    )
  );
}

/** Where in a list a step points. Only `add` may point just past its end. */
function indexIn(list: unknown[], key: string, isAdd: boolean): number {
  if (isAdd && key === "-") return list.length;
  const index = /^(0|[1-9]\d*)$/u.test(key) ? Number(key) : NaN;
  if (!(index < list.length + (isAdd ? 1 : 0))) throw new PatchRefused("No such place in a list");
  return index;
}

function read(inside: Inside, key: string): unknown {
  if (Array.isArray(inside)) return inside[indexIn(inside, key, false)];
  if (!Object.hasOwn(inside, key)) throw new PatchRefused(`Nothing at ${key}`);
  return inside[key];
}

/**
 * RFC 6902, without `move` and `copy`, which nothing of ours sends. All of it happens or none: the
 * file given is left alone and the changed one returned.
 */
export function applyPatch<T>(file: T, steps: readonly PatchStep[]): T {
  const changed = structuredClone(file);
  for (const { op, path, value } of steps) {
    const way = path
      .slice(1)
      .split("/")
      .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
    if (way.includes("__proto__")) throw new PatchRefused("That name can't be used");
    const last = way.pop()!;
    let inside: unknown = changed;
    for (const part of way) {
      if (!isInside(inside)) throw new PatchRefused(`Nothing at ${path}`);
      inside = read(inside, part);
    }
    if (!isInside(inside)) throw new PatchRefused(`Nothing at ${path}`);
    if (op === "add") {
      const now = structuredClone(value);
      if (Array.isArray(inside)) inside.splice(indexIn(inside, last, true), 0, now);
      else inside[last] = now;
      continue;
    }
    const before = read(inside, last);
    if (op === "test") {
      if (!isDeepStrictEqual(before, value)) throw new PatchRefused(`${path} has changed`);
    } else if (op === "replace") {
      if (Array.isArray(inside)) inside[Number(last)] = structuredClone(value);
      else inside[last] = structuredClone(value);
    } else if (Array.isArray(inside)) inside.splice(Number(last), 1);
    else delete inside[last];
  }
  return changed;
}
