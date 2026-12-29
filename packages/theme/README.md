# What a game looks like

A game's look is a folder of files, not code. Manytowns' own look is in `manytowns/`. A game puts its
look in `games/<name>/theme/`, with only what it wants to be different. **Whatever it leaves out comes
from Manytowns, never from another game.**

| File                | What it is                                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `theme.json`        | Colors, fonts, and sizes and corners. Needed, but it may be `{}`.                                                           |
| `icon.png`          | The browser tab, and the bar at the top of the character pages.                                                             |
| `logo.webp`         | The game's own logo, where people log in. Without one they see Manytowns'.                                                  |
| `sign-in.webp`      | The picture beside it.                                                                                                      |
| `try.css`           | A style for the page visitors start from: [docs/a-game.md](../../docs/a-game.md#the-page-visitors-start-from).              |
| `fonts/`            | The fonts `theme.json` names, each with its license.                                                                        |
| `former-names.json` | Only for a game that is older than the engine: [docs/a-game.md](../../docs/a-game.md#a-game-that-is-older-than-the-engine). |
| `tarot/`            | The deck for tarot readings: [below](#a-tarot-deck).                                                                        |
| `table/`            | Cards, boards, pieces and dice for the game tables: [below](#the-game-tables).                                              |
| `letters/`          | The desk, papers, envelopes, seals and keys: [below](#letters-papers-and-keys).                                             |
| `art/`              | Pictures for the screens. Nothing shows Manytowns' yet: the screens will.                                                   |

A picture is replaced by one with the same name.

A game may show a small "Powered by Manytowns" under its logo: `SHOW_POWERED_BY=true` in its `.env`. Left
empty, there is none.

## theme.json

```json
{
  "colors": { "ground": "#141210", "ink": "#d8cfc0" },
  "fonts": {
    "heading": {
      "family": "Special Elite",
      "fallback": "monospace",
      "weight": 400,
      "faces": [{ "file": "fonts/SpecialElite-Regular.ttf", "weight": "400" }]
    }
  },
  "shape": { "radius": "6px" },
  "map": { "colors": { "ink": "#e6ddcd" } }
}
```

`map`, `pages`, `screens` and `chat` hold what is different in one place: over the map, on the character
and staff pages, in the screens that open over the map, and in the chat beside it. For each value the last of these wins:
Manytowns, Manytowns for that place, the game, the game for that place.

`manytowns/theme.json` has every name there is. In CSS a color `onAction` is `--on-action`, a font
`heading` is `--font-heading` and `--weight-heading`, and a shape `radius` is `--radius`. The
character and staff pages keep their older names (`--do-ink`), set from the same values in
`packages/api/src/routes/_layout.ts`.

| Color                   | For                                                         |
| ----------------------- | ----------------------------------------------------------- |
| `ground` `panel`        | The page, and what lies on it. `raised` is a step up.       |
| `well` `strip`          | A sunken field, and a quiet band.                           |
| `line` `edge`           | A line between things, and the edge of something to press.  |
| `ink` `quiet`           | Text, and text that matters less.                           |
| `accent`                | Headings and links.                                         |
| `action` `picked`       | The main button, and what is chosen. Text on them: `on...`. |
| `good` `bad` `danger`   | It went well, it went wrong, and it can't be undone.        |
| `gate` `locked` `focus` | A way through, no way through, and where the keyboard is.   |
| `note` `leading`        | A note to read first, and the way somebody is being led.    |
| `alarm`                 | Somebody stopped the scene.                                 |
| `label` `bubble`        | Behind a name over the map, and behind what somebody says.  |

## The game tables

The engine draws the cards, boards, pieces and dice itself. A game can bring any of them as a picture in
`table/`, a `.png` or `.webp` with one of these names. Whatever is missing stays as it is, so one card back is
enough to begin with.

| Name                                                | What it is                                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `card-back`                                         | The back of every card, 5 wide by 7 high.                                                         |
| `suit-spades` and so on                             | The sign of a suit: `spades`, `hearts`, `diamonds`, `clubs`.                                      |
| `card-king-hearts`, `card-king`                     | The face of one card, or of that rank in every suit: `2` to `10`, `jack`, `queen`, `king`, `ace`. |
| `die-1` to `die-6`                                  | A side of a die.                                                                                  |
| `symbol-crown` and so on                            | The dice of crown and anchor: `crown`, `anchor`, `heart`, `diamond`, `spade`, `club`.             |
| `reel-cherry` and so on                             | The reels of the slot machines: `cherry`, `lemon`, `clover`, `bell`, `star`, `seven`.             |
| `board-chess`, `board-checkers`                     | The board, 8 squares by 8, with the light square at the top left.                                 |
| `board-four-in-a-row`                               | 7 holes wide by 6 high.                                                                           |
| `board-mancala`                                     | 8 wide by 3 high: a store at each end, and two rows of six pits between them.                     |
| `board-darts`                                       | As wide as high, with the 20 at the top. See below.                                               |
| `board-backgammon`                                  | 14 wide by 12 high: six points, the bar, six points, and the place for pieces that are off.       |
| `piece-chess-white-king` and so on                  | `white` or `black`, and `pawn`, `knight`, `bishop`, `rook`, `queen` or `king`.                    |
| `piece-checkers-white`, `piece-checkers-white-king` | `white` or `red`.                                                                                 |
| `piece-four-in-a-row-white`                         | `white` or `red`.                                                                                 |
| `piece-backgammon-white`                            | `white` or `red`.                                                                                 |
| `domino-0` to `domino-6`                            | Half of a domino, square.                                                                         |
| `domino-back`                                       | The back of a domino, 1 wide by 2 high.                                                           |
| `stone`                                             | A stone in mancala.                                                                               |
| `role-wolf` and so on                               | What somebody is in werewolf, 5 wide by 7 high: `wolf`, `seer`, `healer`, `villager`.             |

The rank and the suit stay in the top left corner of every card, side by side, so that any deck can be read. Leave the
top 30% of a card's face quiet. The two sides of a board game have to be told apart without their color.
The backgammon board is turned a quarter on a phone held upright, so writing on it would lie on its side.

### Decks to pick from

What is in `table/` is on every table. A game can also bring decks to pick from, each in a folder of its own in
`decks/`. Whoever starts a game of cards then picks one, and everybody at that table plays with it.

```
decks/
  old-ship/
    card-back.webp
    card-king-hearts.webp
    suit-hearts.webp
  roses/
    card-back.webp
```

The pictures have the same names as above: `card-...`, `card-back` and `suit-...`. The folder's name is letters without
capitals, numbers and `-`. It gives the deck its title, "Old ship", unless `theme.json` has another:

```json
{
  "table": {
    "decks": {
      "roses": { "title": "The rose deck", "names": { "hearts": "roses" }, "isPixelArt": true },
      "old-ship": {}
    }
  }
}
```

- Decks come in the order they have there, and those it doesn't name after them.
- A deck takes nothing from `table/`, neither pictures nor names. What it leaves out is as the engine has it.
- The usual cards come first, and are what a table has when nobody picks. With cards or suits of your own in `table/`,
  "Plain", the engine's cards, can be picked too. `usual-deck` and `plain-deck` in `names` call those two something else.
- Matches in a tournament are played with the usual cards.
- Take a deck away, and tables that still have it go on with the usual cards.

On a dartboard 242 wide, the rings end 5.5, 13, 54, 64, 90 and 100 from the middle, and the numbers go around them.

`theme.json` can give the suits, the symbols and the games other names, and say that the pictures are pixel art:

```json
{
  "table": {
    "names": { "hearts": "roses", "crown": "dragon", "crown-and-anchor": "Dragon's dice" },
    "isPixelArt": true
  }
}
```

The games are `draw-poker`, `holdem`, `twenty-one`, `hearts-game`, `farkle`, `liars-dice`, `crown-and-anchor`,
`roulette`, `slots`, `raffle`, `chess`, `checkers`, `four-in-a-row`, `mancala`, `backgammon`, `dominoes`, `darts`, `arm-wrestling`, `werewolf` and
`tarot`. `hearts`
alone is the suit. Suits and symbols are written small, as in "king of roses".

Werewolf can become another story with the same rules: a traitor on a ship, or a murderer at a dinner. Name the
roles `wolf`, `seer`, `healer` and `villager`, the two sides `wolves` and `village`, and the game itself. What is
said uses the new names by itself, by computer players too. `lines` puts it in other words, up to 160 letters each:

```json
{
  "table": {
    "names": { "werewolf": "Mutiny", "wolf": "traitor", "wolves": "traitors", "village": "crew" },
    "lines": { "dawn-out": "At first light, {name} is nowhere on board." }
  }
}
```

| Line                                 | When it is said                                                       |
| ------------------------------------ | --------------------------------------------------------------------- |
| `about-wolf` and so on               | On the card of each role: what it can do. The rules stay the same.    |
| `night-first` `night`                | Night falls. In the first one nobody goes.                            |
| `dawn-first` `dawn-quiet` `dawn-out` | The first morning, one when nobody is gone, and one when `{name}` is. |
| `vote` `vote-out` `vote-none`        | It is time to vote, `{name}` is sent away, and nobody is.             |
| `was-role`                           | What somebody who is out was: needs `{name}` and `{role}`.            |
| `village-wins` `wolves-win`          | The end.                                                              |

`dawn-out` and `vote-out` need `{name}`. In every line `{wolf}`, `{wolves}`, `{seer}`, `{healer}`, `{villager}` and
`{village}` stand for what those are called.

The colors of the tables belong to `screens`. A cloth, night or band that `ink`, `quiet` or `accent` can't be read on is
made lighter or darker until they can. So a light look gets light cloths, also where staff choose the color.

| Color                                          | For                                                                        |
| ---------------------------------------------- | -------------------------------------------------------------------------- |
| `felt` `feltEdge`                              | The cloth, and its edge. Staff can choose another cloth for a table.       |
| `tableShade`                                   | The band behind your own cards and words. On a light cloth, make it light. |
| `night` `nightEdge`                            | The cloth at night, in werewolf.                                           |
| `card` `cardInk` `cardRed` `cardEdge`          | The face of a card, and slips and tickets of paper.                        |
| `cardBack` `cardBackEdge` `tarotBack`          | The backs of cards.                                                        |
| `die` `dieShade` `dieEdge` `dieInk`            | Dice and dominoes: two shades, their side, and their dots.                 |
| `boardLight` `boardDark` `boardEdge`           | Boards.                                                                    |
| `dropBoard` `dropBoardEdge`                    | The board of four in a row.                                                |
| `pieceLight` `pieceDark` `pieceRed`            | Pieces, and the lines on them: `onPieceLight` and so on.                   |
| `wheelRed` `wheelBlack` `wheelGreen` `onWheel` | Roulette, and its numbers.                                                 |
| `tableWood` `tableTrim`                        | The wheel, the slot machines, and the edge of the arm wrestling table.     |
| `sleeveOne` `sleeveTwo` `dart`                 | The two arm wrestlers, and the darts.                                      |
| `tablePicked` `tableFocus`                     | What is chosen or has won, and where the keyboard is or a move can go.     |
| `tableAim` `tableGood` `tableBad`              | The aim at darts, the right moment, and a king in check.                   |
| `tableMark`                                    | The dots where a piece can go, and holes.                                  |

## Letters, papers and keys

Letters, papers, keys, and the staff's handouts and mail all lie on one desk. Its colors belong to `screens`, and have
names of their own, so that a new `ink` for the other screens doesn't end up on dark wood.

| Color                                        | For                                                                                            |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `desk`                                       | The desk. With this and no picture of its own, a game has a plain desk in this color.          |
| `deskInk` `deskQuiet` `deskHeading`          | Text on the desk, text that matters less, and headings.                                        |
| `deskAccent` `onDeskAccent`                  | The main button and the text on it, and what is chosen.                                        |
| `deskBad`                                    | Something went wrong, and "New".                                                               |
| `deskButton` `deskWell` `deskLine`           | Other buttons and tabs, fields to write in, and the lines around both.                         |
| `deskPicked` `onDeskPicked` `deskPickedEdge` | The tab that is open.                                                                          |
| `deskEdge` `deskShadow`                      | The heavy lines, and the shadow behind text and boxes. On a light desk, make the shadow light. |
| `deskTag` `onDeskTag` `deskTagEdge`          | The label on a key and on the mailboxes.                                                       |
| `paper`                                      | Plain paper, where a hosted game hands out something to read.                                  |
| `paperInk` `paperQuiet`                      | What is written, and the smaller words on paper.                                               |
| `paperAccent` `onPaperAccent`                | What only some can read on a paper, and its button.                                            |

The fonts are `desk`, and `deskHeading`, which is `heading` when a game doesn't name it. `deskSize` in `shape` says how
large the desk's picture is drawn: `288px 192px`, repeated, unless it says something else, such as `cover`.

The pictures go in `letters/`, a `.png` or `.webp` each. Whatever is missing stays as it is.

| Name                                             | What it is                                                                                            |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `desk`                                           | The desk, 3 wide by 2 high unless you set `deskSize`. Its edges have to meet.                         |
| `paper-plain` `-lined` `-kraft` `-torn` `-burnt` | A sheet, square. Its border, a tenth of the way in, stays; the middle is stretched.                   |
| `envelope-plain` `envelope-kraft`                | The front of a shut letter, 64 wide by 42 high. With `-back`, where the seal goes.                    |
| `seals`                                          | 16 marks across and 8 waxes down, each square.                                                        |
| `marks`                                          | The 16 marks by themselves, side by side, each square. Only their shape: they are drawn in `deskInk`. |
| `mailboxes`                                      | Behind the heading at the Post Office, 6 wide by 5 high, repeated.                                    |
| `key-brass` `key-iron` `key-rust`                | Keys, 14 wide by 30 high.                                                                             |
| `mail` `mail-new`                                | The button for handouts and mail over the map, 48 by 48. The second says that letters to NPCs wait.   |

`letters` in `theme.json` gives papers, handwritings, waxes and marks other names, and brings other handwritings:

```json
{
  "letters": {
    "names": { "kraft": "Bark", "elite": "Runes", "crow": "Raven" },
    "hands": { "elite": { "file": "fonts/runes.woff2", "sizeAdjust": "120%" } },
    "isPixelArt": false
  }
}
```

- The papers are `plain`, `lined`, `kraft`, `torn` and `burnt`.
- The handwritings are `kalam`, `caveat`, `shadows`, `cedar`, `aurore`, `apple`, `reenie`, `salt`, `gochi`, `grace`,
  `marker` and `elite`. One that is replaced is replaced in letters written before, too.
- The waxes and marks have the names players see, in small letters: `red`, `crow`.
- `isPixelArt` is `true` unless you say otherwise: the pictures keep their hard edges when they are drawn larger.
- Anybody can still press "Easier to read" on a paper and get plain letters.

## A tarot deck

At a table one player can read tarot for another. The deck is in `tarot/`: `deck.json`, and a `.png` or `.webp` for
each card, 7 wide by 12 high, named for the card's id. `card-back` is the back of all of them. With the color `tarotBack`
and no `card-back`, the backs are plain in that color. Everything is optional.

To keep our 78 cards and call some of them something else, write `changes`:

```json
{
  "changes": {
    "tower": { "name": "The Signal Mast", "hint": "a sudden fall", "reversed": "a fall put off" }
  }
}
```

Our pictures have the name of the card printed on them. So a card with another `name` or `number` loses our picture and
shows its name, until you bring one for it. The ids are in `manytowns/tarot/deck.json`: `fool`, `magician`, `wands-ace`,
`cups-2`, `swords-queen` and so on.

For a whole deck of your own, write `cards`, 10 to 100 of them. None of our pictures are used then:

```json
{
  "cards": [
    {
      "id": "lantern",
      "name": "The Lantern",
      "number": "I",
      "hint": "a way out",
      "reversed": "a false light"
    }
  ]
}
```

`spreads` replaces the ways to lay the cards. `at` is a place in cards from the left (0 to 6) and from the top (0 to 4),
and can have halves. A card with `across` lies over another one. A spread without places lets the reader lay down one
card at a time:

```json
{
  "spreads": [
    {
      "id": "two-roads",
      "name": "Two roads",
      "places": [
        { "name": "Left", "at": [0, 0] },
        { "name": "Right", "at": [1, 0] }
      ]
    },
    { "id": "free", "name": "Card by card", "places": [] }
  ]
}
```

`"isPixelArt": true` keeps the pixels sharp. The hints are only shown to the reader.

## Using one

A server reads `THEME_DIR`, the folder of its game. Without it the look is Manytowns' own. The images
take the folder as a build argument, `THEME`, which `docker-compose.yml` sets.

`pnpm --filter @manytowns/theme test` checks every pack: text can be read on what it is on (4.5
to 1), edges can be seen (3 to 1), and no file is missing. A mistake in `theme.json` stops the server
as it starts, and says what is wrong.

The names of the game and its notices are not part of a look.
