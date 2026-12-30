# When there is a new version

The number tells a game how much work an update is. A sub-version comes out once a week with everything that is
finished, and only fixes go out in between. The ones that have proven themselves are marked stable.

## What each number means

| Part        | Example | What is in it                                                                                | What a game does                                               |
| ----------- | ------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Version     | 1.0.0   | A promise about what stays the same                                                          | Reads how to update, and plans time for it                     |
| Sub-version | 0.2.0   | New features, database changes, new settings, maps to build again, things renamed or removed | Reads how to update in the changelog, backs up, updates, tests |
| Revision    | 0.2.1   | Fixes only                                                                                   | Changes the number, runs `setup.sh` and `start.sh`             |

A revision never has a database migration, a new setting that a game has to fill in, or maps to build again. A
fix that needs one of those makes a sub-version, even when it is small.

These rules start after 0.1.12. Before that, every version counted up the last number, whatever was in it.

## Stable, or the newest

| Which      | What it is                                                                  | For                                        |
| ---------- | --------------------------------------------------------------------------- | ------------------------------------------ |
| Stable     | A sub-version that a game has run for a week without needing an urgent fix  | New towns, and games that want few changes |
| The newest | This week's sub-version and its fixes. GitHub shows it as a **Pre-release** | Games that want what is new                |

The stable one is what GitHub calls [**Latest**](https://github.com/manytowns/manytowns/releases/latest). Anytown
names it in `engine.sh`, so a new town starts with it. A game takes either by writing its number there, and never
changes version by itself. To go back to an older version, restore the backup from before the update
([running.md](running.md#looking-after-it)).

An urgent fix starts the week again. The maintainer decides, and marks it on the version's page on GitHub: Edit,
take the tick off "Set as a pre-release", and put one at "Set as the latest release". Then Anytown is moved to it.

## When one goes out

- **A sub-version:** on Mondays. What is finished and tested by Saturday night goes in, and is tried together on
  Sunday. What isn't finished waits a week, and holds nothing up. When nothing is finished, none goes out.
- **A revision:** in batches: at most one a day, and no fix waits longer than three days. Three fixes are enough to go
  sooner. When nothing is fixed, none goes out. What still waits on Monday goes into the sub-version. These numbers are
  in `tools/versions/timing.json`.
- **An urgent fix** goes out alone, at once. It is urgent when people can't get in, something is lost,
  somebody can see what they shouldn't, or a game can't be updated or released. If it needs a migration, it
  goes out as a sub-version with only that fix in it.
- **None:** for changes to documents, tests or tools that no game uses.

Fixes are for the newest sub-version. When the stable one is older and needs an urgent fix too, that is made from its
own newest tag and published by hand.

## How one is published

GitHub publishes it, once it has been tried in a full town and every check has passed.

1. New work goes to `main`. A fix goes to the branch `fixes`, which starts at the newest sub-version. That way it brings
   no unfinished features along.
2. Raise `version` in `packages/api/package.json`, and close the newest part of `CHANGELOG.md` with the number and
   the date.
3. Try exactly that commit in a full town: update a running one that has people and maps in it, build the images, and use
   what is new. The checks on GitHub build no images, so they can't stand in for this.
4. Write the version and that commit in `.github/version.json`, and merge it into `main`, or into `fixes` for a
   revision:

   ```json
   { "version": "0.3.0", "tried": "the whole name of the commit, 40 letters and numbers" }
   ```

`.github/workflows/version.yml` then runs the checks again, makes the tag and writes the page from the changelog. It
stops when anything but the changelog and these documents changed after the trial, or when a revision changes the
database. After a revision, merge `fixes` into `main`.

For the timing of a revision, ask once a day:

```bash
git fetch --tags origin fixes && node tools/versions/due.mjs
```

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
