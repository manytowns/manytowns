# Making a game

For optional room music and ambience, see [Room soundscapes](soundscapes.md).

A game is a repository of its own: settings, notices, a look, towns, and code only if it has rules. Start
by copying Anytown. As it comes, it is already a town to walk and talk in.

A file in it names the version of the engine it is made for. Its scripts fetch that version, and put the
game in the engine's `games` folder to build the two together. So your game never holds a copy of the
engine, and a new version changes nothing until you name it. [versions.md](versions.md) says what the numbers mean.

## The three rules

1. **The engine never names a game's things.** It shows what a game answers, or hands it back, as it
   came.
2. **The engine assumes nothing about how a game plays.** No dice, no turns, no health.
3. **What depends on what a player does or finds is the engine's. What reads a character sheet is the
   game's.** A door with a key is the engine's. A door for people with a certain skill asks the game.

`tools/engine-wall` checks that nothing in the engine points at a game.

## The look

A folder of files and no code: colors, fonts and pictures. What you leave out comes from Manytowns. See
[packages/theme/README.md](../packages/theme/README.md).

## The rules

The game's server hands the engine one `Game`. Anytown's is in its `src/game.ts`, and starts almost empty:

```ts
import type { Game } from "@manytowns/api/src/game/game.ts";

export const game: Game = {
  name: "mytown",
  open: (engine) => ({
    // The answers go here.
  }),
};
```

`open` is given what a game works with: the web server, the settings, the database, and who is asking.
It gives back answers. **Every answer may be left out**, and the comment on each says what the engine
does then.

| File in `packages/api/src/game` | What it asks about                                                   |
| ------------------------------- | -------------------------------------------------------------------- |
| `rooms.ts`                      | Where people arrive, who may talk, what happens as somebody comes in |
| `people.ts`                     | How people sign in, what a character is, disguises                   |
| `town.ts`                       | Who can open a door, who can read a paper, tables, what staff see    |
| `events.ts`                     | Events, the inbox, the news, house rules, credits                    |
| `maps.ts`                       | The towns it has, and what is in every room                          |
| `navigation.ts`                 | A public map and a known destination for the current player          |
| `game.ts`                       | All of it together, and its own pages, browser code and buttons      |

Give the engine the words, not only the facts: it doesn't know what your things are called. If your game
has contests, for example, `contests` in `town.ts` tells the engine who is in one, and `says` is what
others in the room read over their names. How a contest goes is up to your game.

### Maps and editor templates

The engine supplies map builders and empty ground. A game owns its playable plans, room names,
descriptions, placed objects, exits and first arrival address. Starting the API without a game does
not install a town or a greeter. Set `START_ROOM_URL` to the game's published arrival room; the neutral
API fallback `/~/built/town/town.wam` is an address only, not a map the engine creates.

`maps` can supply two separate lists:

- `offered: readonly OurMap[]` contains named maps that staff may open once under their fixed `slug`.
- `templates?: readonly MapTemplate[]` contains starting plans that staff may copy repeatedly under
  new names. Leaving it out, or giving `[]`, offers only empty ground. The first template is selected
  on a fresh form; empty ground is always available.

`TownMaps` and `MapTemplate` are exported from `@manytowns/api/src/game/maps.ts`. `OurMap` stays in
`@manytowns/wa-maps/src/game-maps.ts`. For example, inside `Game.open`:

```ts
maps: {
  offered: [],
  inEveryRoom,
  templates: [{
    id: "field",
    name: "A field",
    about: "Open ground to build on",
    plan: ({ name, road }) => {
      // Use blankPlan and the other typed builders from wa-maps/src/plan.
      // The game decides where an exit to road belongs, if it wants one.
      return blankPlan(name, 30, 20);
    },
  }],
},
```

A template has `id`, `name`, `about` and
`plan(from: { name: string; road?: string }): MapPlan | Promise<MapPlan>`. Its id is a stable lowercase
slug beginning with a letter, with letters, digits and dashes after it. Ids must be unique; `empty` is
reserved. The engine rejects invalid ids at startup. Labels and descriptions are plain text.

The factory returns a fresh plan on each call. The engine keeps the name staff entered and derives a
new slug from it. `road` is a way out to the game's town, and is absent until that town has a registered
room. A template decides whether and where to use it. The engine does not add exits, buildings or rooms
to a supplied template. An unknown or removed template id is rejected; it never creates a different
map by accident. An older form without a template choice still creates empty ground at the given size.

Existing saved maps keep their complete plans, built versions and previous versions. Removing a
template does not remove a saved map. Keep `maps.withRooms` when older saved plans need the game's
adapter for rooms that were not yet embedded. `maps.inEveryRoom` and `maps.placedProps` keep their
existing build contracts.

The optional `firstStart` helper in `packages/api/src/first-start/first-start.ts` accepts a game-owned
`FirstTown` (`slug`, `plan`, optional `greeter`). The game calls it explicitly; the API does not seed
one by itself. Anytown owns the starter town and street, their interiors, object placements,
descriptions and copy exits. [The content inventory](engine-content.md) records the extraction boundary.

Only a newly created first map gets a setup receipt, recorded atomically with that map in the existing
staff audit log. A pending fresh setup can retry after a failed build or confirmed sign-in rejection.
An ambiguous identity creation stays blocked by the existing account safeguards. A completed
setup, or an older saved map without a receipt, never adds a missing or retired greeter on restart.
Concurrent starts for the same map are serialized. Existing people and identity markers are unchanged.

The API image statically resolves each game's production sources and its workspace packages during
the build. Missing imports, including removed engine-owned templates, fail there before database
startup. The check never runs the game's entrypoint. Copy those templates into the game and update
their imports before building an upgraded image.

For a whole compiler build, `GameMaps.rooms` receives the existing `entityCollections`, plus `viewerUrl`,
`roomBuildings` (saved constructor records keyed without `maps/` and `.wam`) and the caller's
`legacy` choice. A game that keeps optional legacy rooms consumes those records in its own builders
and retains the old paths and claim areas. The engine no longer creates the concrete sandbox,
settlement, outpost or authored Shelter rooms. It keeps historical recipes only as isolated test
oracles. Generic module/lobby/lounge facilities remain, and diagnostic maps require the explicit
development call `main(game, { diagnostics: true })`. A normal build emits no proof or gallery maps;
without a supplied town or rooms it emits no room maps at all.

### The navigation map

The Map button works without a game answer or a map rebuild. Its default is a schematic of the same
places the player can see in Travel. Hidden doors, locked destinations without permission and other
people's homes stay out of that list. It draws only the boxes of those places, not the room plan.
The position marker comes from the player's current room; the map never moves a player or changes progress.

For public geography of your own, answer `navigation.map`. The server calls it for the current signed
room session, never a room chosen by a query parameter:

```ts
navigation: {
  map: async (session, { room, places }) => ({
    title: places.town ?? "Map",
    regions: [{
      id: "town", name: "Town", room,
      bounds: { x: 0, y: 0, width: 2048, height: 1536 },
      paths: [{ points: [{ x: 100, y: 300 }, { x: 900, y: 300 }] }],
      // Include this only when this player may see the whole public outdoor room:
      background: "published",
    }],
    places: places.places,
    // Add an objective only after this player knows it, with an id in places above:
    // objective: { label: "Meet the cook", placeId: "mill" },
  }),
},
```

Returning `null` uses the default. The answer is private to the player and is not cached. All coordinates
are room pixels. Each region names a canonical `maps/*.wam` or `built/.../*.wam` path, resolved through
the same `rooms.mapOf` as Travel when visitor rooms have copies. A place uses Travel's `Place` shape:
its `spots` describe where the arrow points along the way, and boxed spots are drawn at their centers.
Places without boxes still appear in the list. `paths` are optional public lines, not walls or collision
data. The server drops malformed geometry, duplicate ids and objectives whose place is absent.

For a picture of the actual town, add `background: "published"` to an approved region. This is an
explicit decision that **this session may see the whole room's published geography**. The engine also
checks that the room is public and outdoors; it does not render private rooms, homes or interiors.
Leaving the field out keeps the schematic, even when a player may walk into that room. If part of a
room must remain secret, leave its picture off and return only the public places and lines.

The engine draws the published tiles, buildings and static props at runtime, including game-owned art.
Drafts stay out. It caches the bounded, downsampled picture by published map and art version, and
refreshes after publication. Opening the map reads the current version; live position updates reuse
the image. The image's room-pixel bounds include any origin offset, so entrance marks and the player
diamond stay aligned when the picture scales on a phone. The engine supplies image URLs, dimensions,
bounds and versions; the game does not supply its own renderer or image URL.

Every picture request checks the signed session and the game's current approval again. The staff
picture tool remains staff-only. A missing picture or missing art leaves the place list and simple
map available, with a message explaining why the picture is unavailable. No game artwork needs to be
copied into the engine repository.

**The game is responsible for visibility in its whole answer**, including region names, lines, place
names, spots and objectives. The provided `places` context has already been filtered by the engine;
keep that filtering when adding your own landmarks. Never return future story locations, hidden room
geometry or another player's home. Read state here; do not advance a quest or record a choice just
because somebody opened a map. No database migration, new setting or map build is needed for this hook.

### Playing at the tables for something of your game's own

The engine keeps the cards and works out who owes what. It never touches a coin or an item itself: it asks your
game. All of it is pretend, never for real money. In `tables` you can answer:

```ts
tables: {
  purse: {
    name: async () => "Mill pennies",
    of: async (playerId) => pennies.of(playerId),
    // After each round. All of it or nothing, and only once for each key.
    pay: async ({ key, from, to, amount, title }) => pennies.move({ key, from, to, amount, title }),
    // The most the house can lose now. Leave it out, and games against the house are only for fun.
    house: async () => pennies.inTheTill(),
  },
  // Who won a round, whatever it was for. Hand over an item here, or count wins.
  over: async (result) => { ... },
  // The same for a whole tournament.
  tournament: async (result) => { ... },
},
```

- `from` or `to` is `null` when it is the house that pays or is paid.
- The engine asks again with the same `key` when it couldn't tell whether something worked, for up to three days. Keep the
  keys, and do nothing the second time.
- Throw `Refusal` when somebody can't pay. They get up from the table, and the debt stays on its slip for staff.
- Without `pay`, nothing moves by itself. The slip says who owes what, and staff move it.

Staff set the rules of each table from the table itself: its name, the games, what can be played for, the highest bet, who
deals for the house and the color. Your game has to do nothing for that, nor for tournaments and for watching.

Towns start at the real time of day. `startHour: "22:00"` has them all start at that hour and stay there,
until staff pick another hour or the real time on the lights page. What they picked is kept, and a map that names an
hour of its own keeps that.

### A skill that changes a card or a die

A character of your game may have a skill that swaps a card or throws a die again, for a price. Answer `bend` in
`tables`, and people who have it get a button for it:

```ts
tables: {
  bend: {
    skill: "Quick Fingers", cost: "1 Luck", of: "Luck",
    // Called out at the table each time, so nobody is cheated in secret.
    call: "Quick Fingers",
    // What they have left to pay with. Null for somebody who doesn't have the skill.
    left: async (playerId) => luck.of(playerId),
    // Take the price, once for each key. Throw `Refusal` when they can't pay.
    spend: async (playerId, { key, title }) => ({ left: await luck.take(playerId, key), undo: ... }),
  },
},
```

One answer is enough for every game that has a use for it:

- **Draw poker**: swaps a card after the draw. **Twenty-one**: swaps a card.
- **Farkle**: throws one die again after a throw.
- **Liar's dice**: throws one of their own dice again on their turn, before they bid or call, once a round. The others see
  that it was done, but not what came up.
- **Crown and anchor**: throws one of the three dice again before the bets are paid. The table waits up to 15 seconds for
  it, but only when somebody with chips on the cloth has the skill and something left to pay with. One die for each
  throw, whoever is first.

### Which games are at the tables

People can start any of the engine's games at a table, except roulette and the slot machines. To choose which, list
them by id in `town.ts`:

```ts
tables: { games: ["mancala", "liars-dice", "raffle"] },
```

The ids are `draw-poker`, `holdem`, `twenty-one`, `hearts-game`, `farkle`, `liars-dice`, `crown-and-anchor`,
`roulette`, `slots`, `raffle`, `chess`, `checkers`, `four-in-a-row`, `mancala`, `backgammon`, `dominoes`, `darts`, `arm-wrestling`, `werewolf` and `tarot`. With a list, games that come with a later version stay
off until you add them. A game that is being played when you take it off the list can be finished. The server doesn't
start with an id it doesn't know, or with an empty list.

Everything at the tables is pretend. Never sell chips, tickets or the currency they stand for, and never let
anybody turn a win into money or something worth money. With real money on either side it can be gambling by
law. Also without any money, a game where people can play at roulette or a slot machine is rated for adults in some
countries, such as Australia, and app stores ask about it. If children play your game, keep
these two off the list.

The odds are part of the house rules, and everybody reads them before they sit down: how many zeros the wheel
has, and how much a slot machine pays back in the long run.

## Characters

People choose a look from the library's parts. A game can add heads, skins, builds and more of its own, and say
which fit whom: [art.md](art.md#character-parts-of-a-games-own).

### When somebody deletes their account

With the engine's email accounts, players can delete theirs, and staff can do it for them. The engine empties what
it keeps. If your game keeps something about people too, `accountDeleted` is where you delete it:

```ts
accountDeleted: async (tx, { playerId, characterIds }) => {
  await tx.delete(recipes).where(eq(recipes.playerId, playerId));
},
```

Use `tx` for it: then both parts are done, or neither. If it throws, the account stays as it was and the player is
asked to try again. The rows of the player and their characters stay, without a name, so what points at them still
holds.

## The setting

Several worlds can be played in one setting, each run by somebody else. `site` in your `Game` can say which
one yours is in, such as `setting: "old-mill"`: small letters, digits and dashes, 40 at most. Agree on it with
the others, since it has to be the same letter for letter. Without it, yours is a world by itself, and
`setting` below is `null`.

Every world answers at `/world.json` on its `play.` address, to anybody who asks:

```json
{
  "format": 1,
  "name": "The Mill at Night",
  "setting": "old-mill",
  "address": "https://play.mill.example",
  "engine": "1.2.3",
  "key": "MCowBQYDK2VwAyEA...",
  "runBy": "The mill crew",
  "isListed": false,
  "lock": "open",
  "welcomesOfficial": false,
  "people": 3
}
```

`isListed` is true once whoever runs it made it public, on a staff page. All of that is the world's own word. It can't say there that it is an official one. `key` is what the passes it
gives its players are checked with. The other half is in its database, so keep that when you move the world.

`worldLists` in `site` says how your world is found, and all of it may be left out:

| Name          | What it says                                                             |
| ------------- | ------------------------------------------------------------------------ |
| `runBy`       | Who runs this world, as players of other worlds read it                  |
| `keepsList`   | `true` in the one world that keeps the list for its setting              |
| `settingHome` | The address of that world, for a setting that isn't in the directory     |
| `directory`   | Whose directory of settings to ask. Without it, the one at manytowns.com |

[running.md](running.md#being-found) says what is sent, and how staff mark official worlds.

A town without a setting can show newcomers what Manytowns is: `hasAboutPage: true` in `site` puts a page at
`/about` on your `play.` address, for anybody to read. Whoever opens that address and isn't logged in sees it first,
with a button to log in. A link to a room still leads to the log-in at once. The page shows the same square in play
and in the builder, then explains what a setting's authors can add: their own look, character sheets and coded rules,
with worlds run by different people. "Create a setting" leads to the starter project and guides. On the directory
site, "Explore settings" is the path for chapter and troupe organizers choosing a setting. That site's page shows
up to three published settings, with their notices. A slow or unavailable directory does not hold up the page.

The campfire and social details show what play feels like. First steps for players sit under a heading they can
open; links from Help open those instructions directly.
Where `visitors` is on (below), people can try the town without an account. With `isFree: true` beside
`hasAboutPage`, it also says that playing is free. Help in the town and the page for a new character link to it. A game with rules
of its own is better served by a page of its own.

Each published setting in the directory also has a page at `/settings/its-name`. The home page's previews and
directory cards lead there. It is for people who want to run a chapter, troupe or campaign in an existing setting:
what their team runs, how visitors arrive, and what to arrange with the setting's makers before hosting. The
setting keeps its own artwork, description, website label, notices and font license. Player links are separate.
Without a setting home, the page says its world list is coming soon; an external demo or website can still be
linked. These pages do not supply a game's setup package or grant official recognition. Hidden settings and their
files stay private.

A setting's makers can also supply a richer organizer profile: intended audience, a concrete offer, actual
product screenshots, implemented workflows, adoption facts and questions. The directory's staff paste the
version-1 JSON into the setting editor. The exact type is `SettingPageProfile` in
`packages/api/src/setting-page-profile.ts`; content and image files stay in the game's repository. Explicit
HTTPS or local-root image paths are accepted, not HTML or CSS. Use public, content-versioned proof images,
with useful alt text, captions and paired width/height. Do not point public images at a gated demo's private files.

An enabled profile offers `/settings/its-name/contact` for demo or pilot requests, and can separately enable
`/settings/its-name/network` for organization evaluation. Requests go to the directory's private staff inbox;
there is no public recipient address and no automatic email notification. See `docs/running.md` for operations.
A profile import does not publish game assets, configure hosting or establish permission to use a setting's
materials or external records. Without a valid profile, the ordinary organizer page remains useful.

## A site anybody can try

### Without an account

`visitors` lets people try your game without an account, such as in a demo. Whoever isn't logged in can choose "Try it
without an account" beside the log-in, and you can link to the page they start from: `/try` on your `play.` address.

```ts
visitors: {
  welcome: "Ten minutes in a small town by a mill.",
  pick: {
    question: "Who are your people?",
    choices: [
      { id: "millers", name: "Millers", about: "They grind the grain." },
      { id: "cooks", name: "Cooks" },
    ],
  },
  names: ["Ash", "Wren", "Robin"],
  haveTownAlone: true,
  made: async (tx, { characterId, choice }) => {
    await tx.insert(sheets).values({ characterId, people: choice });
  },
},
accountDeleted: async (tx, { characterIds }) => {
  await tx.delete(sheets).where(inArray(sheets.characterId, characterIds));
},
```

Everything in it is optional: `visitors: {}` is enough to turn it on. One press on the page lets somebody in, with a
name from your list, the first choice and a figure made for them.

- **They are deleted a day after they were last here**, with their character and what they made. Until then, the same
  browser finds the same character. `accountDeleted` is called for each, as when somebody deletes an account. If it
  throws, the engine tries again an hour later. A visitor who is in a report or a whisper, or has a
  ban, is emptied and not deleted. What they said aloud goes either way. Whispers and private messages stay
  locked for 30 days, like everybody's.
- **`pick`** is up to you: a people, a trade, a team. What they picked reaches `made`, in the same transaction as their
  character. Their look is made after it, so it fits what `characters.lookGuide` says of them by then.
- **A picture beside a choice**: put it in your look and name it, such as `picture: "try/millers.png"` for
  `theme/try/millers.png`. It is shown at its own size, 64 pixels at most. A name that isn't there stops the start.
- **A look of its own**: see [The page visitors start from](#the-page-visitors-start-from).
- **`limits`** says how many new visitors may come in: `anHour`, 100 unless you change it, and `anHourFromOneAddress`, 10. After that the page says `whenFull`. Whoever has a character already still gets in. Internet addresses are kept
  in memory for a day and written down nowhere, so a restart starts the count again. The count by address needs
  `TRUSTED_PROXIES`: see [A real address](running.md#a-real-address).
- **A visitor is a player without an account.** Their `authentikSub` starts with `visitor:`. They can't have a home,
  walk to another world, or open the pages on your `app.` address, so they can't change their look. On the Players page
  they are marked "visitor", and staff can ban them. A banned visitor's address gets no new visitor for a day.
- They can talk, and be seen and heard. To turn voice off for the whole site, see [Voice](running.md#voice).

**`haveTownAlone`** gives each visitor the town and the rooms behind its doors to themselves, from the same maps.
Nobody else can come in, staff neither. Doors, papers and what is remembered in a room are each visitor's own. Without
it, visitors share the town with everybody. With it:

- A room's address is different for each visitor. `made` gets `roomOf(path)`, which says where a room is for this one,
  such as to leave a paper there. Papers that staff left in the shared rooms aren't in the copies.
- In your own code, compare rooms by their end, not by the whole path: `maps/visits/<player>/maps/mill.wam` is a copy
  of `maps/mill.wam`.
- NPCs that the engine plays stay in the shared rooms. People your server sends in come where you send them:
  [People your server sends in](#people-your-server-sends-in).
- A town that nobody is in stops, and leaves the memory after five minutes. Each visitor who is here takes 2 to 3 MB
  in a small town.

#### The page visitors start from

`/try` has the colors and fonts of your look. For more, put a `try.css` beside your `theme.json`. It comes after the page's
own style, and it is also on "Welcome back" and on the page that says it is full. This one gives it a picture
and a panel:

```css
.try {
  background: #141210 url("try/mill.webp") center / cover;
}
.try main {
  padding: 32px;
  background: #211c2b;
}
```

- Addresses in it start from your `theme` folder. Pictures (`.png`, `.webp`) and fonts (`.ttf`, `.woff2`) come from there
  only: browsers are told to load nothing from another site. Name each one's artist in `credits`.
- A panel drawn for a setting's card on Supported settings works here too:
  `border: 32px solid transparent; border-image: url("try/panel.png") 33.3334% fill`, with `background: none`.
- What you can hold on to: `.try` is the page and `main` what stands on it. `.choice` is one thing to pick, and
  `[data-choice="millers"]` the one with that id. `.ways` holds the buttons, and `.main` is the one that lets them in.
- Keep text easy to read on what is behind it, and look at the page on a phone.

### Players from a log-in of your own

`openSite` is for a demo that brings its own way in, or lets visitors try the staff's screens:

```ts
openSite: {
  // The page where somebody picks who to play.
  home: "https://play.mill.example/demo",
  // Visitors may try the staff's screens.
  asStaff: (player) => ({ ...player, isStaff: true }),
},
```

**It lets nobody in by itself.** It only tells the engine that all its players are visitors. Your game brings the rest:

- **A session.** The town still sends whoever it doesn't know to its log-in, which speaks OpenID Connect. So a
  visitor needs an account there, or your game answers as the log-in itself, with `OPENID_CLIENT_ISSUER` and the
  settings beside it on the `game` service.
- **A player and a character with a look**, chosen as the one they play, in the engine's tables. The player's
  `authentikSub` or `email` is what the log-in says of them. Somebody without a character is sent to `home`. With a
  character but no look they are sent to the look editor, which a visitor can't open.
- **The end of a visit.** The engine doesn't clean up after visitors.

What the engine does differently:

- Somebody without a character goes to `home`, not to `/characters`.
- The staff's screens in the town see a visitor as `asStaff` returns them: papers, events, who is here, the inbox,
  homes and the reports on a game. Return the player unchanged if visitors shouldn't try those. It doesn't make them
  staff anywhere else: not for NPCs, doors or the manager.
- Papers take no pictures, and the prop editor has no link to send art in.
- The chat panel has no list of homes, and the form about a game has no link to a page outside the town.
- A game table is free again two minutes after its players left, not after an hour.
- Staff hear of each call for a Guide, and whoever sends a message to players gets it too.

**Visitors in one room still see and hear each other**, and what one changes there, others find. If each should have
the place to themselves, give each a room of their own. If they may try the staff's screens, answer
`whosHere.insteadOfVisitors` too: it says who those screens list, and so who gets the messages visitors send as staff.
`reportsOn` says whom the report on a game counts.

## Doors to other worlds

Staff can open a way to a world that somebody else hosts: [running.md](running.md#other-worlds). A player takes
their character's name and look there, and nothing else: no sheet, no things, no email address.

Your game can hold somebody back, such as in a fight. `rooms.whyNotLeave` in your `Game` gets the player and
the other world's address and name. It answers with why not, in words for the player, or with `null`. It is asked at
the door, and once more on the way.

A guest from another world is a player without a sheet. Your game can tell them by `authentikSub`, which starts
with `guest:`. Don't count what they do or give them what is meant for your own players.

## Several packages

A game's folder can hold packages of its own, one level down, such as `games/mytown/db`. Name each
`package.json` for itself, and list it in the game's own with `"workspace:*"`. The engine installs them and
its Docker build copies them.

## The database

`@manytowns/db` has the tables every game needs. Put your own tables in your game, with
migrations of their own. If a game needs one more fact on a table of the engine's, it can add a column
with `widen` (`@manytowns/db/widen`). The column has to be empty or have a default, since the engine doesn't know it is there.

The simplest way to make your own tables is a `migrations` folder in your game, with SQL files that run in
the order of their names: `0001_races.sql`, `0002_prizes.sql`. A script of your game's runs the ones that
haven't run yet:

```ts
// src/database.ts, and in package.json: "database": "tsx src/database.ts"
import { fileURLToPath } from "node:url";
import { startGameDatabase } from "@manytowns/api/src/first-start/game-database.ts";

await startGameDatabase({
  migrations: fileURLToPath(new URL("../migrations", import.meta.url)),
});
```

`start.sh` runs it after the engine's own tables are in place and before the server starts, signed in as
the database's owner. The server can't make a table itself.

- Start the names of your tables with your game's name, such as `mytown_races`. A later version of the
  engine may add a table called `races`.
- Never change or remove a file that has run. Put the next change in a new file. The script stops if an
  old one is different.
- The files run all together or not at all, so one that fails leaves the database as it was.
- The server may read and write a new table unless the file gives it rights itself.
- The folder has to be there, even with no SQL in it yet. Keep a README in it, since git drops an empty one.
- If your game makes its tables with Drizzle, keep doing that. The script refuses to mix the two.

## Things on the map

A game can bring props of its own, with its own art: [art.md](art.md#props-of-a-games-own).
A setting can bring some for all its worlds: [art.md](art.md#props-that-a-whole-setting-shares).

When your game's own server changes the props of a room, the game server sees it within 20 seconds. To show it
to the people there at once, ask for a look after the room's file is saved:

```ts
await fetch(new URL("/look-again", config.gameAdmin?.httpUrl), {
  method: "POST",
  headers: { Authorization: config.adminApiToken, "Content-Type": "application/json" },
  body: JSON.stringify({ room: "https://play.example.com/~/maps/mill.wam" }),
  signal: AbortSignal.timeout(5_000),
});
```

`room` is the room's address, as players have it. The answer is 202, and it comes before the room is read. A
room nobody has been in is left alone. If this fails, the change still shows within 20 seconds.

### What Space does

On phones, the interaction prompt sits at the bottom of the screen, clear of the movement stick. A
game can suggest the other layout, a thumb button opposite the stick, in what `open` returns:

```ts
ui: { interactionPrompt: { touchLayout: "thumb" } },
```

The choices are `"bottom"` and `"thumb"`. Leave it out for the bottom prompt. Whoever runs a world can
override this with `MOBILE_INTERACTION_LAYOUT` ([running.md](running.md#mobile-controls)). Players can
choose either in Settings, or follow the world default. Their choice is kept in that browser for that
world, also when they leave a room or come back later. These choices affect touch controls; the
keyboard and Space keep working as before.

Several things can be in reach at once. One button shows, and Space does what it says: the nearest of them, or
the newest where a script doesn't say where it is. A page or script that offers something with
`WA.ui.displayActionMessage` can say, beside `message` and `callback`:

- `at`: where it is, such as `{ x: 320, y: 96 }`. Or `area`: the name of the area it is in.
- `turn`: `"first"` for what can't wait, `"last"` for what only shows when nothing else does, and `"everywhere"`
  for what can be done all over a room. Without one it is `"usual"`.
- `isNote: true`: it only tells something. It shows as text, not as a button.
- `label`: short words for the thumb button, such as `"Open door"`. Its full `message` stays beside it.
  Without a label, the thumb button says "Interact".

None is needed. Without them the newest shows, as before.

A page that keeps the player busy, such as a fight, can hold all the others back:

```js
const hold = WA.ui.holdActionMessages();
// ... and when it is over:
hold.remove();
```

Until then only that page's own messages show, and Space does nothing else, whatever their `turn` is. It also ends
when the page closes or the player leaves the room. Nobody else can end it. A player somebody is dragging, or your
game holds, can still get loose.

### Looking around

A script decides what the view shows, and players can look further by themselves:

- `WA.camera.set(x, y, width, height, lock, smooth)` shows that part of the map whole. It glides there, unless
  `smooth` is `false`. Without a size it goes to the spot at once, unless `smooth` is `true` or a part was shown before.
- `WA.camera.panBy(dx, dy)` moves the view at once by that many pixels of the map, as near as it is. To keep the map
  under a finger, divide how far the finger went by how large the map is drawn, and turn the sign around. It stops
  where the map's edge comes out from under the pages that lie over the game.
- `WA.camera.followPlayer(smooth)` goes back to the player.

What `panBy` shows stays until one of the other two is called.

While `WA.controls.disablePlayerControls()` holds a player still, the arrow keys and WASD move the view the same way.
If the view was following the player, it goes back to them when they may walk again. These keys reach the game only when
no page of yours has the keyboard.

While somebody has Props open on a small screen, the small pages you opened with `WA.ui.website.open` are out of sight
until they are done. One that is more than half as high as the screen stays, so a page that can't wait can grow.

A page that lies over the whole map needs `:root { color-scheme: dark }` in its styles. Without it, browsers put white
behind the page and hide the map.

### People your server sends in

Whoever comes in through `POST /walk-ons` can be pressed, and has the rows your pages add, but not Follow
and Block voice. Your pages get the `uuid` your server sent. `figures.in()` gives walk-ons a stable `id` too.
Their walking uses the same routes as the townsfolk: walls, furniture and shut doors stay in the way.

### Where people stand

Your server can ask who is in a room, and where. `engine.figures`, which `open` gets, has the answers from the
game server at that moment, so ask when you need them and keep nothing:

```ts
open({ figures, sessionOf, app }) {
  app.get("/chat/bell", async (request, reply) => {
    const session = await sessionOf(request);
    if (!session) return reply.code(401).send();
    const people = await figures.in(session.roomUrl);
    const me = people.find(({ playerId }) => playerId === session.player.id);
    // ...
  });
}
```

- `figures.in(roomUrl)` lists everybody, NPCs too: `id`, `placedBy`, `playerId`, `characterId`, `name`, `x` and `y`, which way each
  one `faces`, `isSitting`, `heldUntil` and `isUnseen`. A place is the middle of a figure, as
  `WA.player.getPosition()` counts it. Somebody on a chair faces the way the chair does. Whoever is on a roof is where
  they are drawn, and has a `z` above 0. Two people with a different `z` aren't next to each other.
- `figures.canSee(roomUrl, one, other)` says whether two people standing there could see each other: no wall and no
  shut door between them, with the room as it is now. Tables, fences and trees don't count. How far it is, how dark,
  and who looks which way is up to your game. Instead of a place, either one may be an `id` from `figures.in()` or a
  `playerId`: then it counts from where they stand at that moment.

To find one figure again, keep its `id`, not its place:

```ts
const cook = (await figures.in(roomUrl)).find(({ id }) => id === cookId);
const isSeen = await figures.canSee(roomUrl, cookId, session.player.id);
```

An `id` is never given to somebody else. Once its figure has left the room, or was never there, `figures.in()` no
longer lists it and `canSee` answers `false`. So `canSee` alone doesn't tell a wall from somebody who is gone.

All of these throw when the game server doesn't answer. This is a server-only list: filter it for the player
before returning any part of it from a page of your own.

### Placing figures for a scene

Staff can place an NPC, or several of a ready-made kind, from **Play an NPC**. They choose a spot in the
room they are in, then pick one, some or all of their figures to walk, stop, turn, speak or take out.
Any staff member may take over another's figures or take them out. An assigned player still plays only
their assigned NPC; these controls are for staff.

**Direct figures** puts selection and movement on the map. Staff can select figures together, send them
to a spot, stop them or have them face a speaker. They can move the view around the room without moving
their own character. The list and spot picker remain available for keyboard and phone use. Dialogue
names its speaker; speaking as the whole selection is an explicit choice. Taking over another staff
member's figures still needs a separate action.

A game's server has the same placement and movement calls beside the existing figure calls:

```ts
const placed = await figures.place(roomUrl, {
  name: "Cook",
  picture: "https://play.example.com/cook.png",
  at: { x: 144, y: 128 },
  count: 4,
});
if (placed.ok && placed.createdIds) {
  const ids = placed.createdIds;
  const walking = await figures.walk(roomUrl, ids, { x: 304, y: 128 });
  if (!walking.ok) console.log(walking.why);
  await figures.stop(roomUrl, ids);
  await figures.turn(roomUrl, ids[0]!, "left");
  await figures.face(roomUrl, ids, { x: 144, y: 128 });
  await figures.say(roomUrl, ids, "The meal is ready.");
  await figures.remove(roomUrl, ids);
}
```

- `picture` is a full walking sprite sheet, as for `/walk-ons`. Coordinates are the middle of the figure,
  as for the other figure calls. `count` defaults to one. Optional `npcId` and `characterId` identify an
  existing NPC and its look when staff should be able to step in.
- `place`, `walk`, `face`, `stop`, `say` and `remove` return `{ ok, why?, figures }`. The list holds the room's
  placed figures. A successful `place` also gives `createdIds`, exactly the ids this call added. Each figure has its stable `id`, `at`, `faces`, `placedBy`, current `ownerId`, last `movedBy`,
  `revision`, `steppedInBy`, `isWalking` and `why`. `turn` also accepts a placed id and keeps its existing
  boolean answer. A failed order says why in short words and leaves the figures where they stand.
- A placed figure keeps its `id` for as long as it is there, also when other staff take it over: `ownerId` changes, and
  `id`, `placedBy` and `characterId` don't. While somebody plays it, `figures.in()` lists that person under the same
  `id`, with their `playerId` and `isNpc` false, in whichever room they are. Taken out, by staff, by your
  game or because its owner went, its `id` is gone for good: lookups no longer find it, and orders for it answer
  `ok: false`. So does every order after a restart. The same NPC placed again gets a new `id`.
- Taking over several figures works for all of them or for none.
- `face` turns each selected figure towards a spot in the room, using its current server position.
  Like `turn`, it stops their walking. A figure already at that spot keeps its direction.
- Walking uses the townsfolk's route finder. A group spreads into separate nearby tiles. Each step
  checks the room again, so a door shut along the way stops a figure when no clear route remains.
  Figures in each other's way queue or walk around. One that can't get past the others for ten seconds stops.
  The answer to a walking order comes as it sets off. Ask `figures.in()` where it got to. Whether it still walks, and
  `why` it stopped short, is in the answer to any later order in that room, until that figure gets an order itself.
- The limits are eight figures per staff member and sixteen per room, including figures somebody stepped into.
  Staff placements stay while their owner is signed on. They leave fifteen minutes after the owner
  goes, unless another staff member takes over. Server placements stay until removed.
- A staff member can step into a placed NPC where it stands. Its idle figure goes away while they play
  it. On stepping out they choose **Leave figure here** or **Take figure out**. Their position comes
  from the game server. Pressing a placed figure offers a report; staff receive who placed and last
  moved it. A figure hidden from a player stays out of that player's view and lists.
- Placing an existing NPC pauses its usual rounds and speech. Only its placed or played body appears,
  with the same hiding. Taking the figure out lets its usual rounds resume. A fixed NPC can be placed
  or played only once, even across rooms.
- Placement, routes and ownership live in game-server memory, like holds and hiding. A restart takes
  every placed figure out. No database migration, setting or map rebuild is needed.

A page can pick a map spot with `const pick = WA.room.mark.choose({ look: "paper", within: "room" })`,
then `const at = await pick`. The answer is feet coordinates; subtract 16 from `y` for a figure's middle.
Without `within`, picking stays within the player's reach. `pick.cancel()` cancels only that request.
Closing its page, replacing it with another choice or leaving the room settles it with `null`; a late
cancel from an old choice cannot cancel a new one. The map has the keyboard while picking, and the page
returns when it ends. A picked spot grants no permission: check the room, staff role and clear space on
the server before doing anything there.

A game's rules may refuse somebody stepping into any NPC, including ready-made kinds and cast members:

```ts
npcs: {
  whyNotPlay: async (npc, game, playerId) => null,
  played: async ({ playerId, npc, action, why }) => {
    // action is "in" or "out"; record a change in the game's own state here.
  },
},
```

`whyNotPlay` receives the player's id as its third argument. Existing two-argument answers keep working.
`played` is optional. Its `why` is `player`, `staff`, `game-over`, `gone` or `died`, including when a game
ends or a lost connection ends play. Without either answer the engine works as before.

### Turning, seating and holding somebody

```ts
await figures.turn(roomUrl, playerId, "left");
await figures.sit(roomUrl, playerId); // and stand
await figures.hold(roomUrl, playerId, { forMs: 10_000, says: "The rope holds you." }); // and letGo
```

Each answers `false` when that player isn't in the room, or can't: somebody on a chair can't be turned, and a figure
without a picture of it can't sit. `sit` takes the nearest free chair within reach, or else the ground.

A player can always undo it. They turn and get up by walking. While you hold them, a button says "Press SPACE or touch
here to break free" under your words, and after they do, `hold` answers `false` for five seconds. To see whether they
are still held, look at `heldUntil`. A hold lasts a minute at most and ends by itself, or when they leave by a door.
Until then no step, no script and no fresh page moves them, though they can look around with the arrow keys. Only
somebody who drags them, once they are down, does.

`WA.controls.disablePlayerControls()` is still there for a page that needs the keys. It asks the browser, so don't
rely on it for what your rules decide.

### Ladders, ropes and other crossings

Staff place ladders, ziplines, ropes and rubble in the map maker, and people cross them without your game. When your
rules have a say, answer `rooms.crossings` in your `Game`:

```ts
rooms: {
  crossings: {
    whyNotCross: async ({ playerId }, { kind }) =>
      kind === "rope" && (await isHurt(playerId)) ? "Your arm won't hold you." : null,
    crossed: async ({ playerId, roomUrl }, { id, name }) => {
      // They came out at the other end.
    },
  },
}
```

- `whyNotCross` is asked each time somebody sets out, so be quick. The words are shown to that player, and nobody moves.
- `figures.crossings(roomUrl)` lists what can be crossed in a room, ladders on buildings too: `id`, `kind`, `name`,
  `from`, `to` and `oneWay`. An end has the tile it is on, and its `height` is above 0 on a roof.
- `figures.cross(roomUrl, playerId, crossingId)` sends somebody over one, also while you hold them. It answers `false`
  when they aren't beside an end or can't go. Your game isn't asked about that one, nor told of it.

Dice, falls and damage are yours: roll first, then send them over, or don't. While you hold somebody, the marks
where crossings start are hidden from them.

### Hiding somebody

```ts
await figures.hide(roomUrl, playerId, { from: [another], forMs: 60_000 });
await figures.hide(roomUrl, playerId, { seenBy: friends, forMs: 60_000 }); // from everybody else
await figures.show(roomUrl, playerId);
```

Whoever can't see them isn't sent anything about them: no figure, no footsteps, no name, no word that they came or
left. They are left out of the lists of who is here, and can't be whispered to or handed anything. With `seenBy`,
that goes for people who come in later too. NPCs don't notice somebody hidden from anyone.

- The hidden player sees themself half through, with "Unseen" over their name, and is told that not everybody sees
  them. So do the people who may still see them.
- **Staff always see everybody**, and somebody hidden can be reported and muted by name.
- **Their voice is hidden with them.** Whoever can't see them can't hear them, because a voice comes from a place and has
  a name on it. Without a voice server, a call goes both ways, so the hidden player doesn't hear those people either.
- What they write in the chat has their name on it. End the hiding there if your rules say so.
- It lasts an hour at most, and ends when they leave the room by a door. After a lost connection they have 15 seconds
  to come back unseen.
- It is kept in the game server's memory: a restart ends it, and so does it end a hold.

Things that are not hidden: a chair they sit on is taken, a door they open opens, and whatever your own pages and
events say about them. With a voice server, a browser somebody has tampered with could still listen to everybody who
is connected to the room's voice, as before, without a name or a place.

## Services, settings and sign-in of its own

Never change the engine's Compose file or its sign-in. Add to them from the game's folder:
[running.md](running.md#adding-to-what-runs).

## A game that is older than the engine

Two things help a game that ran on an engine of its own before.

- **What browsers keep.** Put the old names and the new ones in `theme/former-names.json`:
  `{ "mytown-blocked": "manytowns-blocked", "mytown-mine:": "manytowns-mine:" }`. A name that ends in `:`
  stands for all that start with it. Each is copied once, as a player opens the game. What is there
  already stays, and two lists become one, so nobody loses the people they blocked.
- **What its list of props was called.** `formerPropCollection` in `maps.ts` names it. Without that, props
  from the last world release are refused. The list is looked for at
  `/maps/collections/props/PropCollection.json`. If yours was elsewhere, it shows as missing until the world is
  released again.

The names the engine keeps in browsers:

| Name                                                                                     | What it is                                 |
| ---------------------------------------------------------------------------------------- | ------------------------------------------ |
| `manytowns-blocked` `mt_rp_blocked`                                                      | People who can't be heard, and in chat     |
| `manytownsMicrophone` `manytownsCamera` `manytownsSpeaker`                               | Which ones to use                          |
| `manytownsWorldSounds` `manytownsRadio` `manytownsWeather`                               | What they turned off                       |
| `manytownsInteractionLayout`                                                             | Their choice of touch interaction controls |
| `manytowns-mine:`                                                                        | What scripts in a room remember            |
| `mt_ooc_read` `mt_announcement_seen` `mt_inbox_told` `manytowns.rp.news.lastSeenVersion` | What they have read                        |
| `mt.travel.recents.v1`                                                                   | Where they went last                       |
| `manytowns-letter` `manytowns-easy-reading`                                              | A letter not sent yet, and plain writing   |

## The towns

Draw them in the map maker, on the staff pages, or write them as plans: [maps.md](maps.md).
Anytown's `src/towns.ts` lists the ones a game starts with.
