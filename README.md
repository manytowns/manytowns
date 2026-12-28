# Manytowns

Small pixel towns that people walk around in together, in a browser. They talk to whoever is near,
write on paper, lock their doors, meet characters played by staff, and come back next week. You run it
on your own computer or server, for your own players.

Manytowns is the engine. It has no setting and no rules. **A game** brings those: the look, the towns,
the character sheets, what a fight is. **Anytown** is a game with nothing decided yet, made to be copied.
It is a repository of its own.

## Start a town

**Copy Anytown, not this repository.** You fill in its settings, and its two scripts fetch the version of
the engine it names, build it and start it. Its README has the steps. [docs/running.md](docs/running.md)
says what is running then, and how to look after it.

Come here to change the engine itself, or to see how it works.

## What is where

| Folder                  | What it is                                                 |
| ----------------------- | ---------------------------------------------------------- |
| `rpgjs`                 | The town as players see it, and the server that moves them |
| `packages/api`          | Everything else a player or staff does, and the map store  |
| `packages/db`           | The database                                               |
| `packages/wa-maps`      | Builds maps from plans, and checks their art               |
| `packages/theme`        | What a game looks like                                     |
| `packages/spatial-bot`  | Runs the townspeople nobody is playing                     |
| `packages/avatar-media` | Makes the lists of hair, clothes and colors                |
| `services/avatar`       | Draws each character                                       |
| `infra/authentik`       | Accounts and signing in                                    |
| `games`                 | Empty. A game is put here while it is built                |

## Read next

- [Running it](docs/running.md)
- [Making a game](docs/a-game.md)
- [How a map is stored](docs/maps.md)
- [Rules for art](docs/art.md)
- [When there is a new version](docs/versions.md)

## License

You may run Manytowns for your own players, and charge them for tickets. You may not sell it, or sell
hosting of it to other organizers. Each version becomes MIT two years after it comes out.
[LICENSE](LICENSE) has the terms, and only those count.

Art, sounds, fonts and other people's code keep their own licenses:
[ART-CREDITS.md](ART-CREDITS.md) and [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
