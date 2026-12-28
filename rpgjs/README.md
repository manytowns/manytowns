# The town

The part players look at, and the server that knows who stands where, on RPG-JS 5. Everything else is
in `packages/api`: who may enter, what is behind a door, papers, chat and the map files.

`npm test` checks how a room is read from its map files, its doors, and what is heard through them.

## Where things are

| Folder       | What it does                                                              |
| ------------ | ------------------------------------------------------------------------- |
| `src/world`  | Reads a room from its map files: walls, doors, places to arrive           |
| `src/server` | Sign-in, who may enter which room, and what is passed between players     |
| `src/client` | Draws the room, names and speech, and answers the calls room scripts make |
| `public`     | `iframe_api.js`: the `WA` object the room scripts and panels call         |

## NPCs

`packages/spatial-bot` runs them. Give it
`NPC_SUPERVISOR_GAME_ADDRESS=127.0.0.1:50051` and the game's `NPC_SUPERVISOR_TOKEN`. The game
listens there, or at `NPC_ADDRESS`. Keep that port off the internet all the same.

What rooms remember is kept in `rooms.state.json`, or the file `STATE_FILE` names.

## Good to know about RPG-JS 5

- A room's id may hold only letters, digits, `-` and `_`. Anything else fails with "Not found".
- A player's id must not be a bare number: with several people in a room, the browser crashes.
- Somebody who leaves stays standing there for minutes unless `onLeave` removes them.
- It never notices a line that broke without a word. `src/server/lines.ts` asks every ten seconds and ends those.
- Its lobby tells everybody who else came through. `src/server/lobby.ts` keeps it to themselves, and lets go of them.
- `auth()` runs for every room, not once, so every door needs its own ticket.
- Pixi lays out all it draws together again whenever one thing changes depth, and somebody who walks
  does so all the time. What many tiles are drawn in needs `isRenderGroup`, away from the people.
- The engine's own clock counts whole milliseconds, so people walk unevenly by it: `src/client/steady.ts`.
