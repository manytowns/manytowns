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

## Using one

A server reads `THEME_DIR`, the folder of its game. Without it the look is Manytowns' own. The images
take the folder as a build argument, `THEME`, which `docker-compose.yml` sets.

`pnpm --filter @manytowns/theme test` checks every pack: text can be read on what it is on (4.5
to 1), edges can be seen (3 to 1), and no file is missing. A mistake in `theme.json` stops the server
as it starts, and says what is wrong.

The names of the game and its notices are not part of a look.
