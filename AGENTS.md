# Working on Manytowns

Manytowns is an engine for small pixel towns. Games are built on it, each in a folder or a repository of
its own. Read `README.md` for what is where. Some folders have an `AGENTS.md` of their own.

## Rules

- **The engine names no game.** No setting's people, places, skills or items, in code, comments, tests or
  examples. Make up plain ones: a cook, a mill, `town`. `node tools/engine-wall/check.mjs` looks for it.
- **The engine assumes nothing about how a game plays:** no dice, turns or health. Ask the game instead
  (`docs/a-game.md`), and do something sensible when it has no answer.
- **Only art that may be passed on** goes in: CC0, OGA-BY, CC BY or CC BY-SA. Add its line to
  `ART-CREDITS.md` in the same change (`docs/art.md`).
- **No keys, addresses or names of real people** in the repository. Use `example.com`.
- **Never change a database migration that has been released.** Add another.
- **A change that needs a migration, a new setting or maps built again never goes into a revision**, such as 0.2.1.
  `docs/versions.md` says what goes into which version. A fix goes to the branch `fixes`, everything else to `main`.
- **The server decides.** A browser is asked, never trusted: what is behind a lock, or who may read a
  paper, isn't sent to somebody who may not have it.
- Words on screen are plain and short. Text can be read on what it is on (4.5 to 1), and everything
  works on a phone and from a keyboard.

## Before a pull request

```bash
pnpm format         # prettier
pnpm lint           # types, and the check above
pnpm --filter ./packages/api test      # the package you changed
(cd rpgjs && npx tsc --noEmit && npm test)
```

The database tests need Postgres 17 at `DATABASE_URL`. `docs/running.md` has the command. The check on
GitHub runs everything, on pull requests only.

A new package needs its license added to `THIRD-PARTY-NOTICES.txt` when it reaches the browser.
