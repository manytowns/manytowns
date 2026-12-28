import type { RoomBuilder } from "../builder.ts";
import type { TmjMap } from "../tmj.ts";

/**
 * THE TEST GALLERY.
 *
 * One GalleryCase compiles to BOTH a headless assertion
 * (test/gallery.test.ts) and a walkable/rendered bay (src/rooms/zoo/<hall>).
 * No more keeping scenarios.test.ts and zoo.ts in sync by hand.
 *
 * `build` draws at a bay ORIGIN so one hall-builder can hold every bay
 * (real depth sorting across the hall, no gid remapping): a case writes
 * `o.x + col, o.y + row`. In the test the origin is {0,0} in a bay-sized
 * builder; in the hall it is the bay's grid slot in the big builder. Kinds:
 *
 *   render — a correct, drawable composition. `build` runs; `assert` checks
 *            tiles/layers; it becomes a walkable bay + a rendered crop.
 *   reject — a composition that MUST fail the build. `build` is expected to
 *            THROW `rejects`; no bay (documented as a contact-sheet placard).
 *   probe  — a headless numeric/image check with no bay; `probe` asserts.
 */
export interface Origin {
  x: number;
  y: number;
}

export interface GalleryCase {
  /** Addressable id "<hall>/<slug>" — the vitest name and CLI selector. */
  id: string;
  hall: string;
  title: string;
  /** One-line intent, shown on the bay placard / contact sheet. */
  proves: string;
  kind: "render" | "reject" | "probe";
  /** Bay size in tiles (render/reject). Default from the hall. */
  size?: { w: number; h: number };
  /** Draw the case at the bay origin (render/reject). */
  build?: (r: RoomBuilder, o: Origin) => void;
  /** render: tile-level checks on the built bay (origin passed for indexing). */
  assert?: (tmj: TmjMap, o: Origin) => void;
  /** reject: the build must throw an error matching this. */
  rejects?: RegExp;
  /** probe: headless assertion (throws on failure). */
  probe?: () => void;
}

/** The registry — aggregated from per-hall case files via defineCases. */
export const CASES: GalleryCase[] = [];

export function defineCases(...cases: GalleryCase[]): void {
  for (const c of cases) {
    if (CASES.some((x) => x.id === c.id))
      throw new Error(`duplicate gallery case id "${c.id}"`);
    CASES.push(c);
  }
}

export function casesInHall(hall: string): GalleryCase[] {
  return CASES.filter((c) => c.hall === hall);
}

export function halls(): string[] {
  return [...new Set(CASES.map((c) => c.hall))];
}
