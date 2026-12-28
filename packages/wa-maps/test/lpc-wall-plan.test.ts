import { describe, expect, it } from "vitest";
import {
  cellKey,
  planLpcWalls,
  LpcWallPlanError,
  type LpcWallPlanInput,
} from "../src/interiors/lpc-wall-plan.ts";

/** 1-tile ring around a (x,y,w,h) bounds with an optional taller north band. */
function ringWalls(x: number, y: number, w: number, h: number, northRows = 1): Set<string> {
  const cells = new Set<string>();
  for (let ty = y; ty < y + h; ty++) {
    for (let tx = x; tx < x + w; tx++) {
      if (ty < y + northRows || tx === x || tx === x + w - 1 || ty === y + h - 1) {
        cells.add(cellKey(tx, ty));
      }
    }
  }
  return cells;
}

function interiorFloor(
  x: number,
  y: number,
  w: number,
  h: number,
  walls: Set<string>,
): Set<string> {
  const cells = new Set<string>();
  for (let ty = y; ty < y + h; ty++) {
    for (let tx = x; tx < x + w; tx++) {
      const key = cellKey(tx, ty);
      if (!walls.has(key)) cells.add(key);
    }
  }
  return cells;
}

function plan(
  input: Partial<LpcWallPlanInput> & Pick<LpcWallPlanInput, "wallCells" | "floorCells">,
) {
  return planLpcWalls({ faceRows: 0, facePlacement: "overhang", ...input });
}

function signatureAt(result: ReturnType<typeof planLpcWalls>, x: number, y: number): string {
  const pick = result.ceiling.find((cell) => cell.x === x && cell.y === y);
  if (!pick) throw new Error(`no ceiling pick at (${x},${y})`);
  return pick.signature;
}

describe("planLpcWalls ceilings", () => {
  it("resolves a 1-tile rectangle ring: edges, inner-corner ring corners", () => {
    const walls = ringWalls(2, 2, 8, 6);
    const floor = interiorFloor(2, 2, 8, 6, walls);
    const result = plan({ wallCells: walls, floorCells: floor });

    expect(signatureAt(result, 5, 2)).toBe("0011"); // north run: trim faces the floor south
    expect(signatureAt(result, 5, 7)).toBe("1100"); // south run: trim faces north
    expect(signatureAt(result, 2, 4)).toBe("0110"); // west run: trim faces east
    expect(signatureAt(result, 9, 4)).toBe("1001"); // east run: trim faces west
    expect(signatureAt(result, 2, 2)).toBe("0010"); // NW ring corner wraps toward SE floor
    expect(signatureAt(result, 9, 2)).toBe("0001"); // NE ring corner
    expect(signatureAt(result, 2, 7)).toBe("0100"); // SW ring corner
    expect(signatureAt(result, 9, 7)).toBe("1000"); // SE ring corner
    expect(result.ceiling).toHaveLength(walls.size);
    expect(result.faces).toHaveLength(0);
  });

  it("caps door jambs with single-corner tiles", () => {
    const walls = ringWalls(0, 0, 10, 8);
    // South-wall doorway at x=4..5.
    walls.delete(cellKey(4, 7));
    walls.delete(cellKey(5, 7));
    const floor = interiorFloor(0, 0, 10, 8, walls);
    const result = plan({ wallCells: walls, floorCells: floor });

    expect(signatureAt(result, 3, 7)).toBe("1110"); // west jamb wraps toward the gap
    expect(signatureAt(result, 6, 7)).toBe("1101"); // east jamb
  });

  it("resolves a concave L room with a single-corner cap at the notch", () => {
    // Floor: an L = (2,2)-(9,4) horizontal bar + (2,2)-(4,9) vertical bar.
    const floor = new Set<string>();
    for (let y = 2; y <= 4; y++) for (let x = 2; x <= 9; x++) floor.add(cellKey(x, y));
    for (let y = 2; y <= 9; y++) for (let x = 2; x <= 4; x++) floor.add(cellKey(x, y));
    // Walls: every non-floor cell within 1 tile of floor (8-neighbourhood).
    const walls = new Set<string>();
    for (let y = 0; y <= 11; y++) {
      for (let x = 0; x <= 11; x++) {
        const key = cellKey(x, y);
        if (floor.has(key)) continue;
        let touches = false;
        for (let dy = -1; dy <= 1 && !touches; dy++) {
          for (let dx = -1; dx <= 1 && !touches; dx++) {
            if (floor.has(cellKey(x + dx, y + dy))) touches = true;
          }
        }
        if (touches) walls.add(key);
      }
    }
    const result = plan({ wallCells: walls, floorCells: floor });
    // The notch cell diagonal to the concave floor corner (floor NW of it)
    // opens on three corners: the blob's convex-corner piece.
    expect(signatureAt(result, 5, 5)).toBe("1101");
    // Straight stretches still resolve as edges.
    expect(signatureAt(result, 5, 1)).toBe("0011");
    expect(signatureAt(result, 1, 5)).toBe("0110");
  });

  it("resolves a 2-thick cross junction with fills and inner corners", () => {
    // Four floor quadrants separated by a 2-thick '+' of wall.
    const floor = new Set<string>();
    const walls = new Set<string>();
    for (let y = 0; y < 12; y++) {
      for (let x = 0; x < 12; x++) {
        const wallBand = x === 5 || x === 6 || y === 5 || y === 6;
        (wallBand ? walls : floor).add(cellKey(x, y));
      }
    }
    const result = plan({ wallCells: walls, floorCells: floor });
    expect(result.ceiling).toHaveLength(walls.size);
    // A 2-thick junction has no dead core — every band cell touches a
    // quadrant. Its center is the four convex-corner pieces, one per quadrant.
    expect(signatureAt(result, 5, 5)).toBe("1000");
    expect(signatureAt(result, 6, 5)).toBe("0100");
    expect(signatureAt(result, 5, 6)).toBe("0001");
    expect(signatureAt(result, 6, 6)).toBe("0010");
    // Arm columns resolve as straight runs facing their quadrant.
    expect(signatureAt(result, 5, 0)).toBe("1001");
    expect(signatureAt(result, 6, 0)).toBe("0110");
  });

  it("rejects a 1-tile wall between two floors (the annotated piece ships blank art)", () => {
    const walls = new Set([cellKey(1, 1)]);
    const floor = new Set([cellKey(0, 1), cellKey(2, 1)]);
    expect(() => plan({ wallCells: walls, floorCells: floor })).toThrow(LpcWallPlanError);
    expect(() => plan({ wallCells: walls, floorCells: floor })).toThrow(/invisible collided wall/);
  });

  it("rejects wall cores 3+ cells thick (no interior fill on the sheet)", () => {
    const walls = new Set<string>();
    for (let y = 1; y <= 3; y++) for (let x = 1; x <= 3; x++) walls.add(cellKey(x, y));
    const floor = new Set<string>();
    for (let y = 0; y <= 4; y++) {
      for (let x = 0; x <= 4; x++) {
        const key = cellKey(x, y);
        if (!walls.has(key)) floor.add(key);
      }
    }
    expect(() => plan({ wallCells: walls, floorCells: floor })).toThrow(LpcWallPlanError);
    expect(() => plan({ wallCells: walls, floorCells: floor })).toThrow(/interior fill/);
  });

  it("rejects diagonal floor contact (the sheet ships no diagonal tiles)", () => {
    const walls = new Set([
      cellKey(1, 1),
      cellKey(0, 1),
      cellKey(1, 0),
      cellKey(2, 1),
      cellKey(1, 2),
    ]);
    const floor = new Set([cellKey(0, 0), cellKey(2, 2)]);
    expect(() => plan({ wallCells: walls, floorCells: floor })).toThrow(/diagonal/);
  });

  it("rejects a cell listed as both wall and floor", () => {
    expect(() =>
      plan({ wallCells: new Set([cellKey(1, 1)]), floorCells: new Set([cellKey(1, 1)]) }),
    ).toThrow(/both wall and floor/);
  });

  it("is deterministic and sorted", () => {
    const walls = ringWalls(0, 0, 9, 7);
    const floor = interiorFloor(0, 0, 9, 7, walls);
    const first = plan({ wallCells: walls, floorCells: floor });
    const second = plan({ wallCells: new Set([...walls].reverse()), floorCells: floor });
    expect(second).toEqual(first);
    const order = first.ceiling.map((cell) => cell.y * 100 + cell.x);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

describe("planLpcWalls faces", () => {
  it("hangs overhang faces on the floor row south of a north run, trimmed at jambs", () => {
    const walls = ringWalls(0, 0, 10, 8);
    walls.delete(cellKey(4, 0)); // doorway in the NORTH wall
    walls.delete(cellKey(5, 0));
    const floor = interiorFloor(0, 0, 10, 8, walls);
    const result = plan({ wallCells: walls, floorCells: floor, faceRows: 1 });

    // Faces exist exactly under north-run cells (not under ring corners or gaps).
    const faceKeys = result.faces.map((face) => cellKey(face.x, face.y));
    expect(faceKeys).toEqual([1, 2, 3, 6, 7, 8].map((x) => cellKey(x, 1)));
    const roleAt = (x: number) => result.faces.find((face) => face.x === x)!.role;
    expect(roleAt(2)).toBe("mid");
    expect(roleAt(3)).toBe("mid-right"); // trim toward the doorway
    expect(roleAt(6)).toBe("mid-left");
    // Run ends against the side walls stay trimless (the wall bounds them).
    expect(roleAt(1)).toBe("mid");
    expect(roleAt(8)).toBe("mid");
  });

  it("rejects an overhang face that would land on another wall", () => {
    const walls = new Set([cellKey(0, 0), cellKey(0, 2)]);
    const floor = new Set([cellKey(0, 1)]);
    expect(() => plan({ wallCells: walls, floorCells: floor, faceRows: 2 })).toThrow(
      /collides with wall cell/,
    );
  });

  it("assigns in-band faces the band bottom and keeps a ceiling row above", () => {
    const walls = ringWalls(0, 0, 9, 7, 2);
    const floor = interiorFloor(0, 0, 9, 7, walls);
    const result = plan({
      wallCells: walls,
      floorCells: floor,
      faceRows: 1,
      facePlacement: "in-band",
    });
    // Band bottom (y=1) between the side columns becomes face cells.
    const faceKeys = new Set(result.faces.map((face) => cellKey(face.x, face.y)));
    for (let x = 1; x <= 7; x++) expect(faceKeys.has(cellKey(x, 1))).toBe(true);
    // The ceiling row above them trims toward the face band below it.
    expect(signatureAt(result, 4, 0)).toBe("0011");
    // Side columns are ceilings all the way down (no floor directly south).
    expect(faceKeys.has(cellKey(0, 1))).toBe(false);
    expect(signatureAt(result, 0, 1)).toBe("0110");
  });

  it("rejects in-band faces that would consume the whole band", () => {
    const walls = ringWalls(0, 0, 9, 7, 1);
    const floor = interiorFloor(0, 0, 9, 7, walls);
    expect(() =>
      plan({ wallCells: walls, floorCells: floor, faceRows: 1, facePlacement: "in-band" }),
    ).toThrow(/no wall row for the ceiling/);
  });

  it("uses top/bottom rows for two-row faces", () => {
    const walls = ringWalls(0, 0, 9, 8, 3);
    const floor = interiorFloor(0, 0, 9, 8, walls);
    const result = plan({
      wallCells: walls,
      floorCells: floor,
      faceRows: 2,
      facePlacement: "in-band",
    });
    const roleAt = (x: number, y: number) =>
      result.faces.find((face) => face.x === x && face.y === y)!.role;
    expect(roleAt(4, 1)).toBe("top");
    expect(roleAt(4, 2)).toBe("bottom");
  });
});
