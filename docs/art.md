# Rules for art

The towns are built from Liberated Pixel Cup (LPC) art, by many people. Anything new has to look as if
it had always been there, and has to be free to pass on.

## What may go in

| License              | May it go in? | What it asks                                         |
| -------------------- | ------------- | ---------------------------------------------------- |
| CC0                  | Yes           | Nothing. We name the artist anyway                   |
| OGA-BY, CC BY        | Yes           | Name the artist, the license and the source          |
| CC BY-SA             | Yes           | The same, and what you make from it has that license |
| "Don't redistribute" | No            | Not even if you paid. Keep it in your own game       |
| No license stated    | No            | Ask the artist, and keep the answer                  |

Anybody who gets a copy of the engine gets its art, so being allowed to use a picture is not enough.

Add the picture and its credit in one change: a line in `ART-CREDITS.md`, and an entry in
`packages/wa-maps/packs/catalog`. The build stops at art without one. If you drew it with an image
generator, say so there.

## Pictures on a setting's card

Staff upload the finished exports in the directory's setting form. For each layout, the picture and
its transparent picture in front must have the same canvas and framing. Keep the transparent margins:
trimming them moves the foreground away from what it belongs beside. Upload both wide files together,
and both phone files together. The page scales and crops each matching pair together.

Keep art with different terms in separate files. Bought backgrounds and private source projects stay
out of the engine repository. Keep the existing environment credit in the setting's notice, and link
the foreground's complete credits separately, for example
`[People credits](https://art.example.com/people-credits.txt)`. The linked text must retain the artists,
sources, changes and license notice, including CC BY-SA 4.0 when that is the foreground's license. A
foreground's share-alike terms do not change the background's terms.

## How it is drawn

Two guides set the style: [the first](https://lpc.opengameart.org/static/LPC-Style-Guide/build/styleguide.html)
and [LPC Revised](https://github.com/ElizaWy/LPC/wiki/Style-Guide). Where they differ, Revised wins.

1. **Tiles** are 32 pixels. Draw on whole tiles.
2. **The view** is from above and in front, at about 60 degrees, with no perspective. What stands on the
   ground shows its top and, under that, its front.
3. **Size**: 32 pixels across are 3 feet. Up the screen, 24 pixels are 3 feet, for height and for depth.
   A person is about 24 wide and 45 tall.
4. **Slanted lines** go up one pixel for every two across.
5. **Light** comes from above, a little to the front and left. Tops are lightest, then fronts, then right
   sides and undersides.
6. **Shadow** is one flat color, `#2a1722` at 120 of 255, below and to the right. No dots or checks.
   What lies flat has none.
7. **Color** comes from the Liberated Palette (`packages/wa-maps/palette/liberated-lut.json`). No pure
   black.
8. **The outline** is one pixel, in a dark shade of the color inside it.
9. **Shade with blocks of color**, not lines or texture.
10. **Glass** is `#818e97` at 120 of 255. Nothing else can be seen through.
11. **It stands out** from grass and from dirt.
12. **It is placed the way it is drawn.** A ladder that leans needs something to lean on.
13. **Its sides agree.** From the front, the back or the end, it is the same thing at the same size.
14. **Against a wall, it touches the wall.** It doesn't float in the middle of its tile.

## Drawing and checking

`packages/wa-maps/tools/drawn_art_kit.py` has the palette, the shadow and the outline built in. Its
`example_crate()` is a piece to start from. Then, in `packages/wa-maps`:

```bash
python3 tools/check_drawn_art.py NEW.png    # colors, shadow, outline
python3 tools/check_prop_shapes.py FOLDER   # sizes, and sides that agree
```

A program can't see rules 2, 4, 5, 9, 11 and 12. Look at the piece on a map, at its real size, beside
something of the same kind.

## Props of a game's own

A game can bring things to put on its maps, from pictures in its own folder. Bought art may be among
them: it stays in the game. The engine's own props and maps don't change.

You write three files in the game's `props` folder:

| File             | What it says                                                                            |
| ---------------- | --------------------------------------------------------------------------------------- |
| `catalog.json`   | For each folder in the game's `assets`: who made the art, where it is from, the license |
| `regions.json`   | Where each thing is on its picture, and what it is                                      |
| `approvals.json` | That somebody looked at each thing, and when                                            |

A thing in `regions.json`:

```json
{
  "schemaVersion": "authored-prop-regions@1",
  "categories": [
    { "id": "mt-millworks", "label": "The mill", "description": "What a mill is made of." }
  ],
  "sources": [
    {
      "key": "mill",
      "title": "Things of the mill",
      "path": "games/mytown/assets/mill-art/raw/mill.png",
      "promotion": {
        "folder": "mill-art",
        "packName": "props-mill",
        "retone": "oklab",
        "copyright": "The mill, by A. Painter (CC BY 4.0)"
      },
      "prefabs": {
        "MILL_WHEEL": {
          "rect": [0, 0, 64, 64],
          "class": "prop",
          "category": "mt-millworks",
          "tags": ["wheel"],
          "semanticRoles": ["settlement-decor"],
          "zoneTags": ["exterior", "settlement"],
          "terrainTags": ["floor", "soil"],
          "placementAnchors": ["freestanding"]
        }
      }
    }
  ]
}
```

- `rect` is left, top, width and height in pixels, on whole tiles of 32.
- `category` is the shelf it is on in the map maker: one of the engine's
  (`packages/wa-maps/generated/prop-presentation-taxonomy.json`) or one from `categories`. Its id starts with `mt-`.
- `solid` is for a thing that stands at an angle. It has a row for each row of tiles the thing stands on,
  with `#` where nobody can walk and `.` where they can: `["..#", ".#."]`.
- `surfaceHeight` is an optional supporting surface on a prop or structure: a positive whole number
  of world pixels above the bottom edge of its image frame, no higher than that frame. For example,
  `24` puts a small radio's base 24 pixels above the table's base. It does not add collision. Say which
  tiles the carrier blocks with `solid` or `collision` separately. Leave it out when no usable surface
  has been measured. Without it, placement keeps its existing behavior.
- `seat` is for a thing people can sit on, and says which way they look: `"up"`, `"down"`, `"left"`,
  `"right"`, or `"any"` for a stool, where they look the way they came. Every tile of it that nobody
  can walk on seats one person. The engine's own chairs, sofas, benches and stools have it already.
- `stretch` is for a thing that is [dragged to size](#things-that-are-dragged-to-size) on a map, such as a rug or a counter.
- `group` is for a thing that comes in several [looks or facings](#looks-and-facings), so that the map maker shows them as
  one: `{ "name": "Sack", "kind": "Storage/Sack", "look": "Torn", "facing": "left" }`.
- `packages/wa-maps/test/support/prop-game.ts` is a whole example, `catalog.json` included.

Then, in the engine's folder:

```bash
pnpm --filter @manytowns/wa-maps game:props mytown --pending   # what somebody has to look at
pnpm --filter @manytowns/wa-maps game:props mytown             # make the rest
pnpm --filter @manytowns/wa-maps game:props mytown --check     # is it up to date?
```

It needs Python with Pillow. It writes four more files in `props`, the game's `map-sheets` folder, and the
finished pictures in `assets`. Keep them all in the game's repository, and never change them by hand.

`--pending` prints the approvals to add to `approvals.json`, once you have looked at the things. A thing
whose picture changes has to be approved again.

The game then says that it has them, in its `Game` and in what is in every room. Both have to be the same:

```ts
import { readGameProps } from "@manytowns/wa-maps/src/read-game-props.ts";

const props = readGameProps("mytown");
export const inEveryRoom: GameRooms = { ...NO_GAME_ROOMS, props };
export const game: Game = {
  name: "mytown",
  props,
  open: () => ({ maps: { offered: [], inEveryRoom } }),
};
```

- What moves or gives light is named in `pieces`, beside `props`. For what moves, draw the same thing a few
  times, at one size and on one picture, each a thing of its own in `regions.json`. Name them in the order they
  take turns, with the milliseconds for each. It works on maps as they are, wherever staff put one down:

  ```ts
  import { NO_PIECES } from "@manytowns/wa-maps/src/game-pieces.ts";

  const pieces = {
    ...NO_PIECES,
    flicker: [{ frames: ["MILL_PUMP_A", "MILL_PUMP_B", "MILL_PUMP_C"], duration: 200 }],
  };
  export const inEveryRoom: GameRooms = { ...NO_GAME_ROOMS, props, pieces };
  ```

- A balcony's iron railing can be another picture, such as wood or ropes. It is a thing three tiles wide: a left
  end, a middle that repeats and a right end. Name it in `railings`, and the Maps page offers it for each balcony.
  `sides` can name a second one for the ends, seen from the front: three tiles wide, one high, with nothing in the
  middle.

  ```ts
  const pieces = { ...NO_PIECES, railings: { MILL_RAIL: { sides: "MILL_RAIL_SIDES" } } };
  ```

- A door stands apart from the way it goes in, such as an opening in a cell's bars. Give the bars `"solid": ["#.#"]`,
  so that people walk through the middle, and draw the door with nothing round it, a `wall-mount` two tiles tall. On a
  map, a door put in that opening shuts it. Draw a way there, with a lock or without, and the way says who gets through.

- Hand `inEveryRoom` to `firstStart` too. It puts the pictures where the maps are. Run `first-start` again
  after you change a thing.
- The credits page names the art. It says of bought art that it isn't free to copy, and that pictures of the
  map are shared except for that art. For this, the catalog has to say `custom-no-redistribution` for it.
- If the game releases a world with a script of its own, that script calls `useGameRooms(inEveryRoom)`
  first, and `emit-entity-collection.py` and both `evidence:v5b-h prepare` and `evidence:v5b-h check` are
  run with `--game mytown`.
- On a site that is running, new props wait on the staff page for props until somebody lets them in. One button there
  publishes all the new ones at once. Those that staff took back stay as they are.
- The list that people choose from in their homes, and its pictures, are put in place each time the game starts, from
  the finished `map-sheets`. That covers the engine's props and its packs, a setting's and the game's own.

[Finding and managing props](prop-library.md) explains the staff browser, collection preparation,
runtime audiences and the separate scope of personal uploads.

## Things that are dragged to size

A rug, a couch, a pew or a counter can be one thing that map makers drag out as long as they need it. Draw it once, with
its two ends and one piece of what is between them, and say in `regions.json` which ways it stretches:

```json
"MILL_COUCH": {
  "rect": [0, 0, 96, 64],
  "class": "prop",
  "collision": { "x": 0, "width": 3, "rows": 1 },
  "seat": "down",
  "stretch": { "across": { "ends": [1, 1], "min": 2, "max": 8 } }
},
"MILL_CARPET": {
  "rect": [0, 64, 96, 96],
  "class": "ground-decal",
  "collision": "none",
  "stretch": { "across": {}, "down": {} }
}
```

The other fields are the same as for any thing, and are left out here.

- `across` and `down` say which ways it stretches. Leave one out, and it keeps its size that way.
- `ends` is how many tiles stay as they are at the left and the right, or at the top and the bottom: `[1, 1]` if you
  don't say. **All that is between them repeats**, always whole. With a cushion two tiles wide, a couch grows by two
  tiles at a time.
- `min` and `max` are the smallest and the largest size in tiles, with the ends. The size you drew is between them.
  Without them it goes from its ends alone to 60.
- Its `rect` is whole tiles, and its picture has `"keepFrame": true`. Else its clear edges are cut off, and what repeats
  doesn't join up.
- What it stands on and its seats are said for the picture as you drew it, and repeat with it. So a longer couch is in the
  way all along, and has a seat on every cushion. A `ground-decal` lies flat under everything, and people walk on it.
- The rows that repeat are either all rows it stands on, or none of them. The same goes for the columns.

On the Maps page such a thing has a small arrow in the list. Dragging puts it down at a size, and a click as it was
drawn. Once it is picked, sliders change its size. It works outdoors and in rooms. In their homes, players put it down
as it was drawn.

You can add `stretch` to a thing that has been approved: nobody has to look at it again, and maps that have it stay as they
are. If you change it later, a thing on a map gets the nearest size it can have when somebody builds that map again.

## Packs of props a game can turn on

Every town gets the engine's everyday things, with a few fruit trees, garden crops, chickens and a rowing boat among
them. Things for one kind of place are in packs, in `themes` at the top of the repository, and a game has only those it
asks for:

| Pack              | What is in it                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| `castles`         | Thrones, pillars, banners, a suit of armor, banquet tables, fireplaces, stairs, a dungeon and looms   |
| `coast`           | Rowing boats on land, nets, lobster traps, piles of fish, palms, beach things, gulls and a lighthouse |
| `farms`           | Barns, silos, a windmill, coops, beehives, fences, more crops and fruit trees, and animals that graze |
| `holidays`        | A lit tree, garlands, presents, pumpkins, balloons, cakes, bunting, a menorah and Pride flags         |
| `modern-kitchens` | Counters with doors, drawers, dishes or a sink, an island, wall cabinets, a fridge and a stove        |
| `offices`         | Desks, office chairs, a reception desk, bookcases, filing cabinets, computers, phones and paper       |
| `shops`           | Shelves with goods, vending machines, a cash register, shopping carts, and what a tailor works with   |

Name them where the game reads its props. It needs none of its own for that, and it can have a setting's too:

```ts
const props = readGameProps("mytown", { themes: ["offices", "shops"] });
const all = readGameProps("mytown", { setting: "old-mill", themes: ["offices"] });
```

- Each pack has a shelf in the map maker. On a site that is running, its props wait on the staff page for props like
  other new ones. Run `first-start` again after you turn on a pack, so that its pictures are where the maps are.
- Leave a pack on once something from it stands on a map. A map can't be built again without it.
- A game or a setting can't use the names of a pack it turned on. The build says which name it is.
- For a world release, `emit-entity-collection.py` and `evidence:v5b-h` take `--themes offices,shops` after
  `--game mytown`.

**To change a pack or add one**, work in `themes/<name>` as in a game's folder and run `game:props themes/<name>`. A new
one goes into `THEMES` in `packages/wa-maps/src/game-props.ts` too. Only art that may be passed on can be in it.

## Props that a whole setting shares

A setting can have props too, for every world that is played in it, official or not. They come between
the engine's and the game's own: a world has all three. Nothing on a map that is already drawn changes when a setting's props
are added.

**If you run the setting**, keep them in a repository of their own. It is made like a game's: `props` and
`assets` as above, in a folder with the setting's name, such as `old-mill`. To make the rest, put that folder in
the engine's `games` and run `game:props old-mill`. Commit everything it writes, and give each version a git
tag. That is all a world needs to fetch it.

- **Only art that may be passed on.** Every world gets a copy. A world won't start with a setting that has a
  folder with `"committable": false` in its catalog. Bought art stays in the game that bought it.
- What gives light, moves or is a door is said in `props/pieces.json`, since a setting has no code. It has the
  parts that `GamePieces` has (`packages/wa-maps/src/game-pieces.ts`), and you leave out those you don't need:

  ```json
  {
    "schemaVersion": "game-prop-pieces@1",
    "lights": { "MILL_LAMP": { "radius": 4, "drop": 1, "kind": "lamp" } },
    "flicker": [{ "frames": ["MILL_PUMP_A", "MILL_PUMP_B"], "duration": 200 }]
  }
  ```

  A light hangs on the leftmost tile of its prop. `drop` moves it down and `across` to the right, both in tiles:
  a lit window in the middle of a wall three tiles wide has `"across": 1`.

  A game can have this file for its own props too, instead of `pieces` in its code.

- Start the names of props, sheets, art folders and categories with something of your own. A world where the setting and the
  game use one name twice doesn't start, and says which name it is.
- Don't rename or take out a prop once worlds use it: it would be missing from their maps.

**If you host a world**, a copy of Anytown needs two lines in `settings.json`, `setting` and `settingProps`. Its
README has them. Any other game puts the repository's `props` and `map-sheets` in `games/old-mill`, beside its own folder,
sets `SETTING_PROPS=old-mill` in `.env`, and says so where it reads its props. It needs none of its own for that:

```ts
const props = readGameProps("mytown", "old-mill");
```

A game with a Compose file of its own hands `SETTING_PROPS` to its image as `docker-compose.blank.yml` does. For a
world release, `emit-entity-collection.py` and `evidence:v5b-h` take `--setting old-mill` after `--game mytown`.

**To move a prop from a game to its setting**, move its whole sheet: its entries in `regions.json`, `approvals.json`
and `catalog.json`, and its folder in `assets`. Keep the names of the sheet and its props, and change only `games/mytown` to `games/old-mill` in the paths.
Nobody has to look at the things again for `approvals.json`, and the game's maps stay as they are. Take the sheet out
of the game in the same step as you take the setting's new version. Then tick the props on the staff page for props and choose
"approve the changed picture", because they come from another folder now.

## Finished sheets

The build fits the colors of most sheets to the engine's. A game that has redrawn some of the pictures on a sheet, the
engine's or its own, can give the whole sheet as it should look. The build then changes no color on it. The file
`props/finished.json` in the game's folder says which:

```json
{
  "schemaVersion": "game-finished-sheets@1",
  "sheets": { "props-doors": "mill-art/finished-doors.png" }
}
```

- The name is the sheet's `packName`. The path is from the game's `assets`, and that folder needs an entry in the
  game's catalog, as all art does. The artists of the sheet it replaces stay on the credits page too.
- The picture has everything in the same places and is as large as the original. A picture you didn't redraw should look as it
  does in your last release: take it from `lobby/tilesets` there, without the border of a pixel round each tile.
- The doors and windows that buildings have (`props-cabin-doors`, `props-cabin-windows` and `props-step-doors`) are cut from
  `props-doors` and `props-windows`. They follow by themselves, but until now their colors were fitted in another way,
  so they may look a little different. To keep one as it is in your last release, take that sheet from there and name it too.
- It counts for a world release: `emit-entity-collection.py`, `evidence:v5b-h` and the build read it, so the pictures in
  homes match the maps. A site without a release uses it only for the game's own sheets.
- When an update of the engine adds something to such a sheet, the build stops if its size changed. If the size is the same,
  what is new is missing from your picture, so look at the sheet after an update.

## Ground of a game's own

A game's pictures of ground are listed in `props/grounds.json` in its folder. The pictures are in its
`assets`, and each folder there needs an entry in its catalog, with who made it and the license. The
credits page shows that. After any change, run `pnpm --filter @manytowns/wa-maps game:props <game>`.

```json
{
  "schemaVersion": "game-ground-sheets@1",
  "sheets": [
    {
      "image": "yard/yard.png",
      "packName": "props-yard-ground",
      "retone": "none",
      "copyright": "Yard, by A. Painter (CC BY 4.0)",
      "columns": 16,
      "rows": 8,
      "grounds": { "YARD": { "x": 0, "y": 0, "w": 4, "h": 3 } }
    }
  ]
}
```

- Sizes and places are in tiles of 32 pixels. A sheet has at most 120 each way, so cut a larger picture
  in two.
- `retone` fits the colors to the engine's: `lut` for art in the colors of LPC Revised, `oklab` for
  other art, `none` to leave them as they are.
- In a plan, `pictures` lays one down: `{ "picture": "YARD", "x": 8, "y": 8, "w": 20, "h": 12 }`. It
  repeats until that is full. On the Maps page it is under Ground, Picture.

### Room finishes

To offer some of these materials in the room builder, add `roomMaterials` beside `sheets` in the same
`grounds.json`. A floor names a plain picture or a joining ground. A wall finish pairs a ceiling with
its wall face:

```json
{
  "roomMaterials": {
    "floors": [{ "id": "yard-tile", "name": "Tile", "ground": "YARD" }],
    "walls": [
      { "id": "panels", "name": "Panels", "ceiling": "CEILING_PANELS", "face": "WALL_PANELS" }
    ]
  }
}
```

References must exist in the configured art layers. Joining floors and both wall parts need all 47
whole-tile neighbor combinations; corner-only grounds cannot be used here. Plain floors repeat from
one origin across the room. The wall's ceiling and face appear as one choice, with both in its swatch.
Unlisted ground stays out of this picker. Built-in finishes remain available.

Keep each choice's `id` stable: saved rooms use it for their main floor, painted floors and walls.
Missing, duplicate or invalid references stop the catalog from loading. Save requests reject unknown
choices. If a pack is later removed, the editor warns and uses built-in finishes while keeping the
room's shape. These choices come from the configured game and host art; the world's exterior material
switches do not govern interiors.

Keep this block in the code that produces `grounds.json`, so generating the sheets again retains the
choices. Preparation, configuring a game and putting a saved map in the game are separate steps.

## Your own sheets

Most art is sold and shared as sheets: one picture with many things on it, or the tiles of a ground that joins up at its
edges. Put such pictures in `dropped-art`, and props and ground are made of them.

- **In a copy of Anytown**, that is the folder `dropped-art` of your game. `start.sh` does the rest and needs only Docker.
- **In this repository**, it is `dropped-art` at the top. Run this after a change, with Python and Pillow:

  ```bash
  pnpm --filter @manytowns/wa-maps dropped-art
  ```

  The result is in `games/dropped-art`. A game takes it in with
  `readGameProps("mytown", { droppedArt: true })`, beside its `setting` and `themes`.

**Folders are shelves.** What is in `dropped-art/Bunker` is on the shelf "Bunker" of the map maker. A folder called as one
of the engine's shelves, such as "Fire & Light", adds to that one. Folders further in are only for order. The same picture
twice, also at another size, is used once.

**Beside each picture a file is written** with what was found on it, `Shelves.sheet.json` for `Shelves.png`. That happens once.
After that the file decides, and you can change it: open `dropped-art/look.html` in Chrome or Edge, or edit it by hand.
Maps know each thing by its `id`, so keep these files, and never change an `id`. Names, places and folders can change as
you like. To have a picture looked at afresh, delete its file: things then may get other ids, and maps may lose them.

```json
{
  "schemaVersion": "art-sheet@1",
  "id": "SHELVES",
  "picture": "...",
  "tile": 48,
  "things": [
    { "id": "SHELVES_1", "name": "Empty shelf", "at": [0, 0, 96, 94], "stands": "floor" },
    { "id": "SHELVES_2", "name": "Crack", "at": [96, 0, 48, 48], "stands": "flat" }
  ],
  "grounds": [{ "id": "SHELVES_GROUND_1", "name": "Planks", "at": [0, 96, 96, 96] }],
  "joining": [{ "id": "SHELVES_JOINING_1", "name": "Mud", "block": [192, 0] }]
}
```

| Field           | What it is                                                                                                        |
| --------------- | ----------------------------------------------------------------------------------------------------------------- |
| `tile`          | How many pixels of the picture one tile of a map is: 16, 24, 32, 48 or 64. Everything is made to fit 32.          |
| `at`            | Left, top, width and height on the picture, in pixels.                                                            |
| `stands`        | `floor`: people walk round its foot. `small`: they walk over it. `flat`: it lies on the ground. `wall`: it hangs. |
| `solid`         | May be left out. Which tiles are solid, as in "Props of a game's own".                                            |
| `tile`          | May be left out. The same for one thing, from 8 to 256: at 16 on a sheet of 48 it is three times as large.        |
| `surfaceHeight` | May be left out. A measured supporting surface in world pixels above the base of a floor-standing thing.          |
| `stretch`       | May be left out. Which ways it is [dragged to size](#things-that-are-dragged-to-size). `at` is whole tiles then.  |
| `maybe`         | What was suggested for it, until you say yes or no. `false`: you said no.                                         |
| `group`         | May be left out. What the thing is, where there are several [looks or facings](#looks-and-facings) of it.         |
| `hangs`         | May be left out. `door` or `window`, for a thing with `"stands": "wall"`: buildings can have it then.             |
| `skip`          | `true` leaves one thing out, or the whole sheet when it is at the top.                                            |
| `grounds`       | Pictures of ground, whole tiles each. The map maker has them under Ground, "Picture".                             |
| `joining`       | Ground that joins up at its edges, under Ground, "Your own".                                                      |
| `roofs`         | Roofs for buildings. Nothing is found by itself here: you write them.                                             |

An explicit item `tile` scales both drawing dimensions by `32 / tile`, rounds them once to whole
pixels, then pads upward to whole 32-pixel tiles. A 97×94 crop with `tile: 16` draws at 194×188 in a
224×192 frame; it is never squeezed to 192 pixels wide. The drawing is centered and bottom aligned
(flat things and wall pieces keep their existing vertical alignment). The sheet's `tile` stays the
source grid. Untouched items keep the legacy frame calculation. Import adapters use
`dropped_art.fit_geometry(thing, source_tile)` for `draw`, `frame` and `offset`; `in_tiles` is the legacy
source-discovery helper.

The editor reuses `on` and `anchor` for small things on a measured surface, including a one-row table.
Their drawings use the carrier's depth row and a pixel offset; they add no ground blocking, follow
the carrier when it moves, and keep their tile coordinates when saved. An outdoor plan's x/y still
means the left column and bottom image row. Larger fitted frames grow up and right from that origin.
Changing a drawing or its surface height needs a fresh owner review; the field is part of the approval
hash. Preparation and renderer tests do not grant that approval.

**What could be made larger** is found too. Where the middle of a table, a pillar or a fence comes again and again, its file
gets a `maybe` with the [`stretch`](#things-that-are-dragged-to-size) it could have, and a picture that goes on past its own
edges on all sides may be ground. These are only suggestions, and nothing uses them. `look.html` shows each one larger and
asks: "Yes" makes it so, and "No" writes `"maybe": false`, so that it isn't asked again. Say no where it looks wrong, such
as a car with three doors. A thing whose ends touch, with no middle between them, is not found. For sheets that have
their files already, run this:

```bash
python3 packages/wa-maps/tools/dropped_art.py --suggest dropped-art
```

**Ground that joins up** is found by itself in two forms. One is the ground (`A2`) and wall (`A4`) sheets of RPG Maker, by
their names and shapes: `block` is the top left of the two by three tiles that belong together. On a sheet of walls,
`face` is the top left of the two by two tiles of a wall seen from the front, which can be as wide and as high as you lay
it. All these fill just the tiles you lay them on, and two kinds can lie side by side.

The other is the way Liberated Pixel Cup and most other sheets lay out a full set. Any other can be written by hand, with
`tiles` instead of `block`. It says for each set of corners which tiles have the ground there, clockwise from the top left:
`{ "0010": [[64, 0]], "0011": [[96, 0]] }`. `1111` is the middle. All but `0000`, `0101` and `1010` are needed. Such ground
ends in the middle of a tile, so it reaches half a tile further than you drag, and two kinds have bare ground between
them.

**Walls for buildings.** Every wall with a `face` is also in the map maker under Building, "Brick or your own": pick it for
each floor, under any roof and with any door and windows. `"builds": false` leaves one out. Its picture is two tiles high,
and a floor is four, so what is in the middle repeats. Where that is a line that should be there once, write
`"repeat": "upper"`, which repeats only what is above the line, or `"lower"`.

**Doors and windows for buildings.** Write `"stands": "wall", "hangs": "door"`, or `"window"`, or say so in `look.html`. The
map maker then has it for every building it fits on, under "Your own doors" and "Your own windows". A door's picture goes
down to the ground, so leave out what is under it.

**Blocks and bunkers.** Under Building, "Block or bunker" is a plain box: one wall, 2 to 12 tiles high, and
over it all of its roof, as deep as the building is. The roof is flat unless you give it another shape, see below. Take slits for its windows and they are in one row, and with a
higher wall there are more rows. Its roof can be any ground with a `block` that has nothing clear in it, such as planks,
concrete slabs or the top of a wall.

**Buildings of several parts.** "Add a part" sets one more part against a building, of any kind, and "Add a floor on top"
puts a higher block on a flat roof. Flat blocks of one height share a roof, also around corners, so your own roof should be
ground that joins up at its edges. In a map file these are the `parts` of a building: each is written like a building, but
with `dx` and `dy` in place of `x` and `y`, how far its left end is east, and its front south, of the first part's.

**Shapes to start from.** Buildings begins with pictures of whole buildings, such as a round tower or a keep with four
towers, in the walls and roof that are chosen. "Save as a shape" on a building of your own puts it there too, for every map.

**More than one wall.** "Another wall higher up" gives a flat block up to three kinds of wall, one over the other, such as
stone below and brick above. Each has a height of its own, and a line of stone can go between them. Windows get a row in
each. In a map file all but the topmost say how many rows they take, and `ledges` is the stone:
`"floors": [{ "family": "brick-slate", "rows": 3 }, { "family": "brick-red" }], "ledges": true`.

**Corners that aren't square.** "Corners" makes those of a flat block cut off or round, up to a round tower. The pieces are
made of your own wall and roof when the sheet is, so there is nothing to draw. A corner where another part goes on stays
square. In a map file it is `"corners": { "shape": "round", "size": 2 }`, with `cut` up to 3 tiles and `round` up to 4.

**Sloped roofs that turn corners.** "Roof shape" makes the roof of a block slope, with gables or on every side. Blocks of
one height that touch share it, so set parts against each other for an L, a T, a U or a house round a yard, and ridges,
hips and valleys join by themselves. A higher block set into one rises out of it as a tower. Gables stand over the walls
by half the width of their wing, so leave room behind. These roofs come in the engine's ten shingles, not in your own art
yet. In a map file it is `"roofRecipe": "gabled"` or `"hipped"`, with one of the shingles as its `roofFamily`.

**Damaged buildings.** "Fallen down" brings down a corner of a flat block, both, or the middle of its front, and says how
wide, how far back and how far down. The torn wall, the rubble and the dark rooms behind it are made of your own wall when
the sheet is. "Holes in the roof" and "Cracks in the walls" go with any. The ground stays closed to people. Where another
part stands on what should come down, or right before it, it holds, and so does one that stands on a sloped roof. A block
with a sloped roof can only have cracks. In a map file:

```json
"damage": {
  "falls": [{ "col": 5, "w": 3, "depth": 3, "rows": 0 }],
  "holes": [{ "col": 1, "row": 1, "w": 2, "d": 2 }],
  "cracked": true
}
```

`col` counts from the left end. A fallen part goes `depth` tiles back from the front, and `rows` of its wall still stand. The
last row of the block at the back always does. `row` of a hole counts from the back, and holes are 2 by 1, 2 by 2, 3 by 2 or
4 by 3 tiles.

**Roofs people walk on.** "People can walk on the roof" makes a terrace, a rooftop bar or a lookout of a flat block's roof.
"A ladder goes up to it" puts a ladder on the front, and a door of a floor on top leads out onto the roof below. The edge
keeps people from falling. Whatever you place where the roof is drawn stands on the roof, also chairs to sit on, ways out
and arrivals. "to look at" says when nobody can get up. In a map file it is `"terrace": {}`, or
`"terrace": { "ladder": 4 }` for one 4 tiles from the left end.

**Ladders, ziplines, ropes and rubble.** "Ladders and ropes" in the map maker puts down a way over what stops people, on
any outdoor map. Drag from one end to the other, or click both. An end on a roof people walk on is up on that roof, so a
zipline can go from a roof to the street. A ladder stays in one column of tiles, and a rope in one column hangs straight
down. Drag an end to move it, or click it to give the crossing a name, or to let people over one way only. "to look at"
says when nobody can stand at an end. In a map file:

```json
"crossings": [
  { "id": "zip-1", "kind": "zipline", "name": "Zipline", "from": { "x": 26, "y": 8 }, "to": { "x": 44, "y": 24 }, "oneWay": true }
]
```

`kind` is `ladder`, `zipline`, `rope` or `rubble`. The ends are at least 2 tiles apart and at most 40.

**Roofs for buildings** are cut from a picture of a house whose ridge runs along the front:

```json
"roofs": [{ "id": "CAMP_ROOF_1", "name": "Iron roof", "at": [578, 105, 92, 53], "tile": 16, "middle": [611, 627] }]
```

`at` is the roof without the wall under it. Its first tile is the left end, its last tile the right end, and those between
repeat for as long as the building is. `middle` may be left out: it says where on the picture each of the middle tiles
starts, to keep a hole or a chimney from coming again and again. They are under "Shape", "Your own roof".

**Who made it** goes in an `about.json` in the folder, for everything in it. All of it may be left out:

```json
{
  "label": "Bunker",
  "by": "The artist's name",
  "from": "https://example.com/the-pack",
  "license": "CC-BY-4.0",
  "tile": 48,
  "colors": "fit"
}
```

`label` is what the shelf is called. The credits page of your site shows the maker and the license. `colors` says how the
colors are fitted to a town's: `fit` moves them a little, `keep` leaves them, and `lpc` is for art in the style of the
engine's own. `mayPassOn`, `true` or `false`, is a note for yourself.

A game that makes its own world releases can't have these in them yet.

**Read what the artist allows.** Most people who sell art let you use it in a game, and don't let you pass the files on.
Then keep the pictures out of any repository that others can read, and out of a setting's shared props.

### Looks and facings

A mill has torn sacks, tied sacks and sacks seen from the side. On a map each is a prop of its own, but whoever looks for a
sack wants to find one. Give them the same `group`, and the map maker lists them once and then asks for the look and the
facing. A sack that is on the map already can change both. In a sheet file these stand beside `name`:

| Field    | What it is                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------- |
| `group`  | What people call it: `"Sack"`. The map maker shows this in place of `name`.                                               |
| `kind`   | Its shelf in the map maker, and a heading there: `"Storage/Sack"`. Without it, it stays on the shelf of its folder.       |
| `look`   | What tells it from the others: `"Torn"`. The plain one has none.                                                          |
| `facing` | `front`, `back`, `left`, `right`, `front-left`, `front-right`, `back-left`, `back-right`, `angle`, `turned` or `upright`. |
| `like`   | The `id` of a thing that looks the same. The list leaves this one out, and maps that have it keep it.                     |
| `mirror` | `true` makes the other side too, for a thing that faces to one. Not for one with letters on it.                           |

The map maker shows the facings as arrows, gray where there is no picture. Say `turned` for the side view of a thing that
looks the same from the left and the right. A desk with a front and a back then lights both of those arrows. A fence or a
trough has only the plain one and `turned`: it lies across, or up and down.

For [props of a game's own](#props-of-a-games-own) the first five go in `group`, with `name` for what it is called.

The engine's own props are grouped too, in `packages/wa-maps/packs/prop-looks.ts`. A sack of yours is not mixed with the
engine's, also when both are called "Sack". A prop that staff rename on the Props page is listed by itself again.

## Character parts of a game's own

A game can bring heads, crests, tails, clothes and anything else people wear, with skin colors and builds of
its own. They stand in the look editor beside the library's. Everything is in the game's `characters` folder:

| File             | What it says                                            |
| ---------------- | ------------------------------------------------------- |
| `parts.json`     | What there is, and who made it                          |
| `approvals.json` | That somebody looked at each part, skin and build       |
| `sheets/`        | The pictures: `sheets/<folder>/<animation>/<color>.png` |
| `catalog.json`   | What the engine reads. The command below makes it       |

```json
{
  "schemaVersion": "game-character-parts@1",
  "credits": {
    "painter": {
      "authors": ["A. Painter"],
      "licenses": ["CC-BY-SA 4.0"],
      "urls": ["https://example.com/painter"]
    }
  },
  "kinds": {
    "mytown_crest": { "label": "Crest", "region": "hair", "z": 121, "moves": "head" }
  },
  "skins": {
    "mytown_moss": {
      "label": "Moss",
      "shades": ["#10201a", "#2c5a3a", "#4f8a52", "#78b06c", "#a4d08e", "#d4f0c0"]
    }
  },
  "builds": {
    "mytown_small": { "name": "Small", "legs": -6, "trunk": -2, "arms": 1 }
  },
  "parts": {
    "mytown_head_long": {
      "name": "Long head",
      "kind": "head",
      "credit": "painter",
      "colors": "skin",
      "layers": [{ "folder": "head-long", "z": 100 }],
      "tags": ["long-head"],
      "onlyIfFits": true
    },
    "mytown_crest_low": {
      "name": "Low crest",
      "kind": "mytown_crest",
      "credit": "painter",
      "colors": ["ash", "red clay"],
      "layers": [{ "folder": "crest-low" }],
      "needs": ["long-head"],
      "onlyIfFits": true
    }
  }
}
```

- **Names** start with the name of the game's folder and `_`. Characters are saved with them, so never change one.
- **Sheets** are laid out as the library's: frames of 64 pixels, a row for each way they look (up, left, down,
  right). `walk` is the only one a part needs: 9 frames by 4 rows. For every other move it has no sheet for, the
  part is taken from its walking sheet and follows the body as `moves` of its kind says: `head` and `trunk` go up,
  down and sideways with it. `limbs` can't follow an arm or a leg: it goes along only when they sit or wave, and
  stays where it was in the rest.
- **Draw more moves for what is on arms, hands or legs**, or it hangs beside them: `sit`, `spellcast`, `shoot`, `slash`
  and `thrust`. The library's kinds for tails and capes count as `limbs` too. Each move is a folder beside `walk`, with
  a sheet for each color and the same four rows: `sit` has 3 frames in each, `spellcast` 7, `shoot` 13, `slash` 6 and
  `thrust` 8. What is on the head or trunk, such as wings or a pack, looks right without them.
- **`colors`** is a list with one sheet each (`red clay` is `red_clay.png`), or `"skin"` for a part in the
  color of the body. That has one sheet called `light.png`, in the six shades of the library's light body, and the
  engine colors it. A sheet named after a skin is used as it is.
- **`shades`** of a skin go from the outline to the brightest light. They take the places of `#271920`,
  `#99423c`, `#cc8665`, `#e4a47c`, `#f9d5ba` and `#faece7`.
- **`bodies`** lists who a part is drawn for, such as `["male", "female"]`. Without it, all grown-ups. A muscular body wears the
  library's clothes for the male one where it has none of its own, but of your own parts only those that list it. `folder` can
  differ by body, with one for each of them: `{ "male": "coat-wide", "female": "coat-slim" }`.
- **`z`** is the order: what has more is drawn over what has less. A part in front of the body and behind it has two layers.
- **A build** makes everybody taller or shorter: `legs` from -7 to 4 rows of pixels, `trunk` from -4 to 4, and
  `arms` from 0 to 5 columns broader, seen from the front and the back. Clothes are fitted to it by themselves.
- **A build has a size too**, in percent of anybody's: `width` and `height` from 60 to 150, and `head` from 75 to 120.
  They go with `legs`, `trunk` and `arms`. See "People of other sizes" below.
- **`needs`** names a tag that another part they wear has to have.
- **`onlyIfFits`** keeps a part, or a build, from everybody the game doesn't name it for.
- **Licenses** are the ones in the table at the top. GPL alone isn't enough. A figure with both CC BY-SA 3.0
  and 4.0 on it has the license 4.0, and each part keeps its own in the credits.

Then, in the engine's folder, after `scripts/get-character-parts.sh`:

```bash
python3 packages/avatar-media/tools/game_characters.py mytown --picture seen.png   # look at them
python3 packages/avatar-media/tools/game_characters.py mytown --pending            # approvals to add
python3 packages/avatar-media/tools/game_characters.py mytown                      # make catalog.json
python3 packages/avatar-media/tools/game_characters.py mytown --check              # is it up to date?
```

Say in `reviewReference` of each approval who looked and when. What nobody approved stays out, and a changed
picture has to be approved again. A part is there for players as soon as the game starts with it. Staff can take
one down or give it another name under Manage, Avatars.

The game says that it has them, and what fits whom:

```ts
import { readGameCharacterParts } from "@manytowns/api/src/game/characters.ts";

export const game: Game = {
  name: "mytown",
  characterParts: readGameCharacterParts("mytown"),
  open: () => ({
    characters: {
      lookGuide: async (characterId, db) =>
        (await isOfTheMoss(characterId, db))
          ? {
              allowedTints: ["mytown_moss"],
              onlyAllowedTints: true,
              fits: {
                head: { parts: ["mytown_head_long"], isNeeded: true },
                mytown_crest: { parts: ["mytown_crest_low"] },
                hair: { parts: [] },
              },
            }
          : null,
    },
  }),
};
```

- `fits` goes by kind: `head`, `hair`, `build` and so on, or one of the game's own. They are shown only what is
  listed, and the server takes nothing else. A kind that isn't named is as for anybody.
- With `isNeeded` they start with the first one, and can't go without.
- Somebody whose saved look doesn't fit any more keeps it until they save another. The look editor tells them.
- In another world that somebody walks to, parts that world doesn't have are left out, and so are those with
  `onlyIfFits`. A skin it doesn't have becomes an ordinary one.
- A head of a game's own has no faces for emotes.

### People of other sizes

```json
"builds": {
  "mytown_little": { "name": "Little", "width": 80, "height": 80, "head": 110, "legs": -2 },
  "mytown_stocky": { "name": "Stocky", "legs": -4, "trunk": -1, "arms": 3 },
  "mytown_giant": { "name": "Giant", "width": 130, "height": 130, "head": 90, "trunk": 2, "arms": 5 }
}
```

- **Keep `width` and `height` within about 15 of each other**, or faces look squashed. Change `legs`, `trunk` and
  `arms` for another figure: they leave the face as it is.
- From about 75 to 130, people look as if they belong. Larger ones have pixels that are plainly larger than the room's.
- **Doors** are two tiles high, which is the height of somebody of 130. Everybody takes as much room on the ground,
  whatever their size, so nobody gets stuck. Somebody wide lies over the edges of a narrow way.
- Names, speech bubbles, faces and seats go by the size. On a chair, people grow from the seat.
- **A page of the game's own that draws figures**, such as a fight, asks `sizeOf(picture)` in
  `packages/api/src/chat/rp-moves.ts`, and draws the figure and what it holds that much wider and taller, from the feet.
- Changing the numbers of a build changes everybody who has it. It has to be approved again then.

`docker-compose.blank.yml` hands the folder to the drawing service. A game with a compose file of its own
instead adds this to `avatar`: the setting `GAME_CHARACTERS_ROOT: /game/characters`, and the game's folder at `/game`,
to read only.

### People without a look of their own

New NPCs, visitors, and a new character in the look editor get a look by chance. It always comes out the same for the same
person. `packages/api/src/appearance-wardrobe.ts` has what they are dressed from: who lives in a town, outfits, and which
colors go together. An NPC is dressed for a trade, a player in everyday clothes.

- **An outfit has one strong color**, on top or on the head. Trousers and skirts are quiet, and lighter or darker than
  the top.
- **To add an outfit**, add an entry to `OUTFITS`. `often` says how often it comes up beside the others. Draw a crowd
  before and after, and look at it from a distance.
- A game's own clothes, trousers, shoes and hair are as likely as those of the engine, unless they have `onlyIfFits`. Who
  has a head of the game's own gets no beard, hat, glasses or other head.
- The skin is the look guide's `defaultTint`, or else the first of `allowedTints`. Without either it is any people have.

People will meet your greeter first, so plan them. `look` in `firstStart` takes what the look editor saves:

```ts
greeter: {
  name: "Robin",
  // ...where they stand and what they say
  look: {
    bodyType: "female",
    skinTint: "bronze",
    layers: {
      hair: { stem: "hair_curly_short", color: "dark brown" },
      clothes: { stem: "torso_clothes_longsleeve", color: "red" },
      neck: { stem: "neck_scarf", color: "white" },
      legs: { stem: "legs_pants", color: "gray" },
      shoes: { stem: "feet_boots_basic", color: "charcoal" },
    },
  },
},
```

## Walls at an angle

A wall that isn't square to the map is made of a game's own pieces, one for each step it takes up or
down. In `props/regions.json`, `solid` says which of a piece's lowest tiles are wall (`#`), and which can
be walked on (`.`). For a wall that goes down one tile in every two:

```json
"WALL_DOWN": { "rect": [0, 0, 64, 128], "class": "structure", "solid": ["##", ".#"] }
```

The next piece stands two tiles east and one south.

- **Set `"keepFrame": true` on the picture** they are cut from. Without it the clear edge round each is
  cut off, and the steps don't meet.
- **Draw one step a piece**, not the whole wall. A piece stands on one row, and that decides who is in
  front of it and who is behind.
- **Solid tiles of two pieces touch side by side**, not only at a corner, and never lie on each other.
  Somebody could slip through a corner, and the build stops at two on one tile.
- A wall of one step in every tile is one tile wide, with `"solid": ["#", "#"]`.

## Screens

Buttons, frames and icons belong to a look, not to the map: [packages/theme](../packages/theme/README.md).
