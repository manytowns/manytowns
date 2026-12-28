import { type BuildExtraConfigColumns, getTableColumns, getTableName } from "drizzle-orm";
import {
  type PgColumnBuilderBase,
  type PgTable,
  type PgTableExtraConfigValue,
  pgTable,
} from "drizzle-orm/pg-core";

type Columns = Record<string, PgColumnBuilderBase>;
type Both<C extends Columns, M extends Columns> = Omit<C, keyof M> & M;

/** Where Drizzle keeps the checks and indexes a table was made with. */
const RULES = Symbol.for("drizzle:ExtraConfigBuilder");

const before = new Map<string, readonly string[]>();

/** The columns an engine's table had before a game added its own; undefined when none did. */
export const columnsBefore = (table: string): readonly string[] | undefined => before.get(table);

/**
 * Gives one of the engine's tables a game's own columns beside the engine's.
 *
 * There is only the one table: the engine's own code reads and writes the wider rows from then
 * on, so a row it hands to the game has the game's columns in it, and what the game asks it to
 * write is written. The engine's types don't say so. A game's package does this as it loads,
 * before anything makes a database client.
 *
 * The engine adds rows without knowing the other columns: every column added here has to be
 * nullable or have a default. A column named as one of the engine's takes its place, to give it
 * a narrower type.
 */
export function widen<N extends string, C extends Columns, M extends Columns>(
  base: PgTable & { _: { name: N } },
  columns: C,
  more: M,
  rules: (
    table: BuildExtraConfigColumns<N, Both<C, M>, "pg">,
  ) => PgTableExtraConfigValue[] = () => [],
) {
  const name = getTableName(base) as N;
  if (before.has(name)) throw new Error(`${name} already has a game's columns.`);
  before.set(
    name,
    Object.values(getTableColumns(base)).map((column) => column.name),
  );
  const own = (
    base as unknown as Record<symbol, ((table: unknown) => PgTableExtraConfigValue[]) | undefined>
  )[RULES];
  const wide = pgTable(name, { ...columns, ...more } as Both<C, M>, (table) => [
    ...(own?.(table) ?? []),
    ...rules(table),
  ]);
  for (const column of Object.values(getTableColumns(wide))) {
    (column as { table: unknown }).table = base;
  }
  return Object.assign(base, wide) as unknown as typeof wide;
}
