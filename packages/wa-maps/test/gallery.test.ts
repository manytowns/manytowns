import { describe, expect, it } from "vitest";
import { CASES } from "../src/gallery/index.ts";
import { standardRoom } from "../src/gallery/standard-room.ts";

/**
 * THE TEST GALLERY runner: one assertion per registered case,
 * named by its id so `vitest -t "depth/wall-course"` runs exactly one.
 * render → build + assert; reject → build must throw; probe → run it.
 * Each render/reject case builds in its own isolated bay-sized room at
 * origin {0,0}.
 */
const BAY = { w: 12, h: 11 };
const O = { x: 0, y: 0 };

describe("gallery cases", () => {
  for (const c of CASES) {
    it(c.id, () => {
      if (c.kind === "probe") {
        c.probe!();
        return;
      }
      const size = c.size ?? BAY;
      const build = () => {
        const r = standardRoom(size.w, size.h);
        c.build!(r, O);
        return r.build();
      };
      if (c.kind === "reject") {
        expect(build).toThrow(c.rejects);
        return;
      }
      // render: build + assert, prefixing the case id onto any failure so a
      // broken pack/recipe names itself at the CASE boundary instead of deep
      // in RoomBuilder. The assert is MANDATORY — a render
      // case with no assertion is a silent no-op and fails here.
      try {
        const tmj = build();
        if (!c.assert)
          throw new Error("render case has no assertion — add an assert or make it a probe/reject");
        c.assert(tmj, O);
      } catch (e) {
        throw new Error(`gallery case ${c.id}: ${(e as Error).message}`);
      }
    });
  }

  it("every render case asserts something (no silent c.assert?.() no-ops)", () => {
    const naked = CASES.filter((c) => c.kind === "render" && !c.assert).map((c) => c.id);
    expect(naked, `render cases missing an assertion: ${naked.join(", ") || "(none)"}`).toEqual([]);
  });

  it("every case id is unique and well-formed", () => {
    const ids = CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z]+\/[a-z0-9-]+$/);
  });
});
