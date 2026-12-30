# When there is a new version

The number tells a game how much work an update is. What a game can take without doing anything comes out as soon
as the next day. What asks something of a game is collected, and comes out once a week.

## What each number means

| Part        | Example       | What is in it                                                                 | What a game does                                               |
| ----------- | ------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Version     | 1.0.0         | A promise about what stays the same                                           | Reads how to update, and plans time for it                     |
| Sub-version | 0.3.0         | Something a game has to do, or a change to the database                       | Reads how to update in the changelog, backs up, updates, tests |
| Revision    | 0.3.1         | Fixes and new features that ask nothing of a game                             | Changes the number, runs `setup.sh` and `start.sh`             |
| Test build  | v0.3.1-dev.12 | One merge into `main`, not tried in a full town: here the twelfth after 0.3.0 | Nothing. It is for trying something early                      |

A game has to do something when a setting has to be filled in or changed, maps have to be built again, or something it
uses is renamed, removed or works differently. The database changes by itself, but can't go back without a backup.
So that makes a sub-version too, even when the change is small.

Up to 0.2.0 this was different: every version up to 0.1.16 counted up the last number, whatever was in it.

## Stable, or the newest

| Which      | What it is                                                             | For                                        |
| ---------- | ---------------------------------------------------------------------- | ------------------------------------------ |
| Stable     | A version that a game has run for a week without needing an urgent fix | New towns, and games that want few changes |
| The newest | The last sub-version or revision. GitHub shows it as a **Pre-release** | Games that want what is new                |

The stable one is what GitHub calls [**Latest**](https://github.com/manytowns/manytowns/releases/latest). Anytown
names it in `engine.sh`, so a new town starts with it. A game takes either by writing its number there, and never
changes version by itself. To go back to an older version, restore the backup from before the update
([running.md](running.md#looking-after-it)).

The maintainer decides, and marks it on the version's page on GitHub: Edit, take the tick off "Set as a pre-release",
and put one at "Set as the latest release". Then Anytown is moved to it.

## When one goes out

- **A test build:** at every merge into `main`, by itself. It is a tag without a page, and is taken away again after the
  next version.
- **A revision:** at most one a day, with everything on `main`.
- **A sub-version:** at most one a week, with everything on `next` and `main`.
- **An urgent fix** goes out alone, at once. It is urgent when people can't get in, something is lost,
  somebody can see what they shouldn't, or a game can't be updated or released. If it needs a migration, it
  goes out as a sub-version with only that fix in it.
- **None:** for changes to documents, tests or tools that no game uses, or when nothing is finished.

What isn't finished and tried waits for the next one, and holds nothing up. The number of days is in
`tools/versions/timing.json`.

Only the newest version gets fixes. When an older stable one needs an urgent fix too, that is made from its own tag and
published by hand.

## How one is published

GitHub publishes it, once it has been tried in a full town and every check has passed.

1. What asks nothing of a game goes to `main`. What does, or changes the database, goes to the branch `next`. Merge `main`
   into `next` now and then, and `next` into `main` when it is time for a sub-version.
2. Raise `version` in `packages/api/package.json`, and close the newest part of `CHANGELOG.md` with the number and
   the date.
3. Try exactly that commit in a full town: update a running one that has people and maps in it, build the images, and use
   what is new. The checks on GitHub build no images, so they can't stand in for this.
4. Write the version and that commit in `.github/version.json`, and merge it into `main`:

   ```json
   { "version": "0.3.0", "tried": "the whole name of the commit, 40 letters and numbers" }
   ```

`.github/workflows/version.yml` then runs the checks again, makes the tag and writes the page from the changelog. It
stops when anything but the changelog and these documents changed after the trial, or when a revision changes the
database or asks something of a game.

To hear what may go out today:

```bash
git fetch --tags origin main && git fetch origin next
node tools/versions/due.mjs
```

## What the changelog says

Each version has a "To update" in `CHANGELOG.md`, as the first line under "Changed". It says what a game has to
change, whether the database changes, and whether maps have to be built again. A revision always begins it with
"**To update:** a game has to change nothing.". It isn't a heading of its own, because the tool that reads the changelog knows only the usual ones.

A game may skip versions. It then follows every "To update" in between, oldest first.

## What 1.0 will mean

A game that works on one 1.x version works on every later 1.x without a change to its code. What games use is
marked as going away at least one sub-version before 2.0 removes it. Until 1.0, a sub-version may break something
in a game, and "To update" says how to fix it.

It becomes 1.0 when all of this is true:

1. At least two games have been live on the engine for a month.
2. The last three sub-versions needed no change to any game's code.
3. Somebody new has set up a town and updated it with only these documents.
