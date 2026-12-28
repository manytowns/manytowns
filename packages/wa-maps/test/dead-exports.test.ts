import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Dead-export lint: every symbol EXPORTED from the pack
 * modules must be referenced somewhere else in the tree. LPCT_TREE_PREFABS
 * (~90 LOC, 0 refs) sat dead until the manual audit caught it — this makes the
 * next orphan a red test at the export boundary. Scoped to the pack files
 * (whose exports are all consumed within wa-maps); barrels and *.generated.ts
 * are excluded. Broad allowlist for anything intentionally export-only.
 */

const PKG = dirname(dirname(fileURLToPath(import.meta.url)));

/** Pack modules to check — big export lists, prone to orphans. */
const TARGETS = ["packs/lpc-imported.ts", "packs/lpc-revised.ts", "packs/prop-prefabs.ts"];

/** Exports intentionally kept for external/uncertain consumers — start broad. */
const ALLOW = new Set<string>([
  // Consumed by the api's Buildings studio (cross-package): the facade-door
  // catalog the manager validates against and serves to the client.
  "buildingDoorPrefabs",
  "buildingSignPrefabs",
]);

function walkTs(dir: string, out: { path: string; text: string }[]): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === "dist") continue;
      walkTs(p, out);
    } else if (e.name.endsWith(".ts") && !e.name.endsWith(".generated.ts")) {
      out.push({ path: p, text: readFileSync(p, "utf8") });
    }
  }
}

describe("no dead exports", () => {
  it("every pack export is referenced elsewhere in the tree", () => {
    const files: { path: string; text: string }[] = [];
    for (const d of ["src", "test", "tools", "packs"]) walkTs(join(PKG, d), files);
    // A game may use what the engine's packs draw; a checkout of the engine alone has none.
    const games = join(dirname(dirname(PKG)), "games");
    if (existsSync(games)) walkTs(games, files);

    const dead: string[] = [];
    for (const target of TARGETS) {
      const abs = join(PKG, target);
      const decl = readFileSync(abs, "utf8");
      const names = [
        ...decl.matchAll(/export (?:const|function|class|interface|type|enum) (\w+)/g),
      ].map((m) => m[1]!);
      for (const name of names) {
        if (ALLOW.has(name)) continue;
        // Count EVERY occurrence tree-wide: the declaration contributes exactly
        // one, so total <= 1 means the symbol is referenced nowhere — not even
        // its own file's aggregate list (which is how a pack ships without a
        // by-name import). That is the LPCT_TREE_PREFABS signature.
        const re = new RegExp(`\\b${name}\\b`, "g");
        let total = 0;
        for (const f of files) total += (f.text.match(re) ?? []).length;
        if (total <= 1) dead.push(`${target}: ${name}`);
      }
    }
    expect(dead, `dead exports (un-export or delete):\n  ${dead.join("\n  ")}`).toEqual([]);
  });
});
