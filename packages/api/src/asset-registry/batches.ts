/** Rows for one INSERT: a statement takes 65,535 values at most, and a row here has some 25. */
const ROWS = 1_000;

export function batchesOf<T>(rows: readonly T[]): T[][] {
  return Array.from({ length: Math.ceil(rows.length / ROWS) }, (_, i) =>
    rows.slice(i * ROWS, (i + 1) * ROWS),
  );
}
