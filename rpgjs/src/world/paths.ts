/** Finding the way round walls. Cells are [column, row]. */
export type Cell = readonly [column: number, row: number];

const STEPS = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
] as const;

/**
 * The cells to walk through after `from`, never past the corner of a wall. Where `to` can't be
 * reached, to the nearest place that can. In `grid`, everything but 0 is solid.
 */
export function findWay(grid: readonly (readonly number[])[], from: Cell, to: Cell): Cell[] {
  const width = grid[0]?.length ?? 0;
  const isOpen = (x: number, y: number) => grid[y]?.[x] === 0;
  const key = ([x, y]: Cell) => y * width + x;
  const left = ([x, y]: Cell) => Math.hypot(to[0] - x, to[1] - y);

  const walked = new Map([[key(from), 0]]);
  const before = new Map<number, Cell>();
  // Sorted by how long the whole way would be at best.
  const next = [{ cell: from, best: left(from) }];
  let nearest = from;
  while (next.length) {
    const { cell } = next.pop()!;
    if (left(cell) < left(nearest)) nearest = cell;
    if (left(cell) === 0) break;
    const [x, y] = cell;
    for (const [right, down, length] of STEPS) {
      const there: Cell = [x + right, y + down];
      if (!isOpen(...there) || !isOpen(x + right, y) || !isOpen(x, y + down)) continue;
      const far = walked.get(key(cell))! + length;
      if (far >= (walked.get(key(there)) ?? Infinity) - 1e-9) continue;
      walked.set(key(there), far);
      before.set(key(there), cell);
      const best = far + left(there);
      let at = next.length;
      while (at > 0 && next[at - 1]!.best < best) at--;
      next.splice(at, 0, { cell: there, best });
    }
  }
  const way: Cell[] = [];
  for (let cell = nearest; cell !== from; cell = before.get(key(cell))!) way.unshift(cell);
  return way;
}
