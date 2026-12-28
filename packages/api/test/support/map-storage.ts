import { expect } from "vitest";
import { config } from "./api-harness.ts";

/** Map storage with one room in it, and its PATCH for the operations we send. */
export function mapStorage(room: string, start: object) {
  let file = structuredClone(start) as any;
  const state = { refuseNext: 0, meanwhile: undefined as undefined | ((file: any) => void) };
  const at = (tree: any, path: string) => {
    const steps = path
      .slice(1)
      .split("/")
      .map((one) => one.replaceAll("~1", "/").replaceAll("~0", "~"));
    const last = steps.pop()!;
    return [steps.reduce((node, one) => node[one], tree), last] as const;
  };
  const fetchImpl = (async (url: URL, init: RequestInit = {}) => {
    expect(String(url)).toBe(new URL(room, config.internalMapStorageUrl).href);
    expect(new Headers(init.headers).get("authorization")).toBe(
      `Bearer ${config.mapStorageAuthenticationToken}`,
    );
    if (init.method !== "PATCH") return Response.json(file);
    state.meanwhile?.(file);
    state.meanwhile = undefined;
    if (state.refuseNext-- > 0) return new Response("no", { status: 500 });
    const next = structuredClone(file);
    for (const { op, path, value } of JSON.parse(String(init.body))) {
      const [node, name] = at(next, path);
      if (op === "add" || op === "replace") node[name] = value;
      else if (op === "remove") delete node[name];
      else if (JSON.stringify(node[name]) !== JSON.stringify(value))
        return new Response("test failed", { status: 400 });
    }
    file = next;
    return new Response(null, { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, state, file: () => file };
}
