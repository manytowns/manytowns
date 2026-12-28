# @manytowns/db

The engine's tables: what every game needs (players, towns, homes, chat, doors, events). Postgres is
the only system of record; every screen reads from here through the API.

A game with tables of its own keeps them in its own package, with its own migrations.

## Commands

```bash
pnpm db:generate:engine   # diff schema -> new SQL migration in migrations/engine
pnpm db:start:engine      # fill an EMPTY database with only the engine's tables (safe to rerun)
pnpm test                 # makes and drops a throwaway database
```

## What it exports

- `@manytowns/db`: `createDb`, the engine's `schema`, the query operators, and
  `startEngineDatabase({ url, worldName })`, which fills an empty database with one empty world.
- `@manytowns/db/schema` and `@manytowns/db/widen`: for a game's own schema. The engine
  exports the columns it knows, and a game adds its own to the same table with `widen`. There is
  one table object, so once a game has loaded, a row the engine reads holds the game's columns too.
  A column that a game adds must allow null or have a default, so that the engine can add a row
  without knowing about it.

A tested rule: nothing in here names a game or imports from one.
