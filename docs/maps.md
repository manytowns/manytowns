# How a map is stored

There are two forms. **A plan** is what the map maker saves: small, and made to be changed. **A built
room** is what the game reads: pictures and layers, made from a plan.

## A plan

`MapPlan` in `packages/wa-maps/src/plan/map-plan.ts` is the whole of it, with a comment on each part.
Everything is in tiles, x to the right and y down.

- `ground`, `tracks` and `paving` are painted on the corners of tiles, so they have one more row and
  column than the map does. Each is rows of letters, and a `legend` that says what a letter is.
- `pictures` are pictures of ground that a game brings, laid over the painted ground and under all else.
  They only show: the ground painted under one says where the water is, and `closed` where nobody walks.
- A modern street is made of the same two: `Asphalt_Dark` and `Asphalt_Light` are names in `tracks`, and
  `Sidewalk` is one in `paving`. The curb draws itself. `markings` are the lines and crosswalks painted on it.
- `decks`, `rocks`, `wall`, `fences`, `buildings` and `pieces` are what stands on it. `closed` is ground
  nobody walks on.
- A brick building can say `shopLit` for a shop with its lights on, `balconies` for iron balconies and galleries,
  and `fireEscape`. With the `roofRecipe` "flat" its roof is flat, and `flat-tar`, `flat-gravel` or `flat-clay`.
  People walk under a balcony. Only the posts of a gallery are in their way.
  A flat block (`kind` "block") can have `balconies` and `fireEscape` too, with `wallRows` of 8 or more.
- A piece on a building has `anchor`, the front row of the part of the building it is on, and it moves with that. With
  `over` as well it is on the roof, or on a wall that stands on a lower roof. The map maker writes both.
- Any building can say `pad`, a name that `paving` can have. It then stands on a base of that paving, which goes
  where the building goes.
- `spawn` is where people arrive. `areas` are the places where something happens.
- `rooms` are the insides, each with its own walls, floor, door, tables and pieces.

Anytown owns the starter plans. A game can offer its plans and repeatable editor templates through
the [typed map contract](a-game.md#maps-and-editor-templates).

### Homes and shops

An area with `claim` is one that a player can have as their own. `letsIn` says who may come in until they decide:
`"keys"` for people with a key, `"owner"` for nobody else, and anybody when it is left out. It only counts where
a door can keep people out. There are two kinds of door:

- **Inside a building**, the area that fills the doorway, named after the place: `room-1` and `room-1-door`.
- **For a room of its own**, the way in from outside, when it has a `lock`. The room has one spot to claim, and
  this is the only locked way there. A hidden door, or one with something in `opensFor`, stays with staff.

Such a front door stands open until somebody claims the room.

**A built room never says who may open a door.** Locks are kept on the server, because everybody who walks
into a room gets its files.

## A built room

Two files with one name:

- `town.tmj`, a [Tiled](https://www.mapeditor.org) map: 32 pixel tiles, a fixed size, JSON.
- `town.wam`, what lies over it: the address of the `.tmj`, the things placed on it, and its areas.

The layers, from the bottom up:

| Layers                                                                               | What they are                                  |
| ------------------------------------------------------------------------------------ | ---------------------------------------------- |
| `ground` `ground-pictures-1` `water` `roads` `paths` `sidewalks` `markings` `decals` | What people walk on                            |
| `structures` `flora` `props` `deco`                                                  | What stands on it                              |
| `collisions`                                                                         | Where nobody can go. Not drawn                 |
| `start`                                                                              | Where people arrive. Not drawn                 |
| `floorLayer`                                                                         | Where people are drawn. **A map must have it** |
| `above`, with `above-props`, `above-flora` and `above-roof` in it                    | What hides them: treetops and roofs            |

- **Solid** is any tile on `collisions`, any layer or tile with `collides`, and the tiles of a placed
  thing's `collisionGrid`.
- **Sound** stops at layers whose names begin with `structures` or `walls`.
- **A front door** is an area named `door-` and something, one tile tall, set in a wall.
- **A way out** is an area with an `exit`: the address of another map, and the area there to arrive in.

## Where they are kept

The map store (`packages/api/src/map-store`) is a folder of files with a web address:

| Folder         | What is in it                                           |
| -------------- | ------------------------------------------------------- |
| `maps/`        | The game's own towns. Replaced together, never one file |
| `built/<map>/` | What staff made in the map maker                        |
| `maps/test/`   | Maps to try something on                                |

Names have letters, digits, dots, dashes and underscores. Only the server can write, with
`MAP_STORAGE_AUTHENTICATION_TOKEN`. Anybody with a room's address can read its files, so keep secrets out
of names, text and pictures.
