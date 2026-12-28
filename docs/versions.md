# When there is a new version

The number tells a game how much work an update is. New features wait and go out together, and only fixes go
out in between.

## What each number means

| Part        | Example | What is in it                                                                                | What a game does                                               |
| ----------- | ------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Version     | 1.0.0   | A promise about what stays the same                                                          | Reads how to update, and plans time for it                     |
| Sub-version | 0.2.0   | New features, database changes, new settings, maps to build again, things renamed or removed | Reads how to update in the changelog, backs up, updates, tests |
| Revision    | 0.2.1   | Fixes only                                                                                   | Changes the number, runs `setup.sh` and `start.sh`             |

A revision never has a database migration, a new setting that a game has to fill in, or maps to build again. A
fix that needs one of those makes a sub-version, even when it is small.

These rules start after 0.1.12. Before that, every version counted up the last number, whatever was in it.

## When one goes out

- **A sub-version:** at most once a week, when something is finished that players or games will notice. What isn't
  finished waits for the next one. It can come early when a game is stuck without it.
- **A revision:** fixes are collected and go out together, or with the next sub-version when that is only days away.
- **An urgent fix** goes out alone, the same day. It is urgent when people can't get in, something is lost,
  somebody can see what they shouldn't, or a game can't be updated or released. If it needs a migration, it
  goes out as a sub-version with only that fix in it.
- **None:** for changes to documents, tests or tools that no game uses.

Make a fix from the newest version's tag, on a branch of its own, and publish the revision from that branch. Then
merge the branch into `main`. That way it brings no unfinished features along. Only the newest sub-version gets fixes.

## What the changelog says

Each version has a "To update" in `CHANGELOG.md`, as the first line under "Changed". It says what a game has to
change, whether the database changes, and whether maps have to be built again. When the answer is nothing, it
says that. It isn't a heading of its own, because the tool that reads the changelog knows only the usual ones.

A game may skip versions. It then follows every "To update" in between, oldest first.

## What 1.0 will mean

A game that works on one 1.x version works on every later 1.x without a change to its code. What games use is
marked as going away at least one sub-version before 2.0 removes it. Until 1.0, a sub-version may break something
in a game, and "To update" says how to fix it.

It becomes 1.0 when all of this is true:

1. At least two games have been live on the engine for a month.
2. The last three sub-versions needed no change to any game's code.
3. Somebody new has set up a town and updated it with only these documents.
