# Campfire card browser evidence

Source: `3be946967fc2e43778ff2dbdccf50c2432a7deac` (`codex/campfire-card`, based on `next`).
Before images show the live page; after images show the real settings route in a local running preview
with the four supplied exports and the prepared card notice.

| Viewport | Card container | Result |
| --- | --- | --- |
| 1280 | 922 | Matching desktop pair, people fully visible |
| 390 | 352 | Matching phone pair, people fully visible |
| 677 | 639 | Phone pair below the container breakpoint |
| 678 | 640 | Desktop pair above the container breakpoint |

At each size, computed background sizing and positions match for both layers. One overlay is present,
transparent margins are retained, and no stretching, clipped people or horizontal overflow occurs.
Artwork is rendered as separate CSS background layers, below text, and cannot intercept pointer events.
The About link remains the hit target and opens successfully.

Both About and Campfire people credits are reachable by Tab. Credits have a visible 2px focus outline,
open successfully (200), and the complete text matches the supplied `people-credits.txt`, including
artists, sources, changes and CC BY-SA 4.0 terms. The existing environment credit remains verbatim.
Foreground and purchased background licenses remain separate.

No settings-page console errors, failed requests, failed image responses or page errors. The external
plain-text credit page requests its existing missing `/favicon.ico` (404); the credit text returns 200.
That independent live-site favicon failure is recorded explicitly in `browser-results.json`.

Panel contrast: body 11.48:1, links 5.45:1, Coming soon 4.83:1.

Only rendered review screenshots and browser results are on this evidence branch. There are no private
art source files, exported artwork, database writes or deployment changes here.
