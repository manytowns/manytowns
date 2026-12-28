# Avatar Media

This is the cross-language ownership boundary for LPC avatar composition and
creator metadata. The avatar service, API, and map/WOKA pipeline consume these
artifacts; none of those consumers owns a private copy.

## Layout

- `tools/lpc2woka.py` is the shared compositor and roster CLI.
- `tools/game_characters.py` checks a game's own parts, skins and builds and writes the list that
  the API and the avatar service read. `tools/game_parts.py` reads it while drawing, from the folder in
  `GAME_CHARACTERS_ROOT`. How a game uses them: [docs/art.md](../../docs/art.md#character-parts-of-a-games-own).
- `tools/process-undead-pack.py` is the byte-bound marker preprocessing tool.
- `tools/build-catalog.py` and `tools/sample-swatches.py` produce the
  allow-list and swatch sidecar under `generated/`.
- `tools/test_lpc2woka.py` owns compositor, preprocessing, and provenance tests.
- `generated/lpc-catalog.json` and `generated/lpc-swatches.json` are
  producer outputs and security-sensitive runtime inputs. They derive from GPL 3
  definitions, so Git ignores them and each site makes its own.
- `scripts/get-character-parts.sh` (repository root) fetches the pinned source art
  into `assets/universal-lpc-generator` and runs both producers. At that version
  they give the same files each time, byte for byte.

This directory deliberately has no `package.json`: it is a Python/data boundary,
not a JavaScript workspace package. The API currently executes TypeScript source
through `tsx`/Vitest with `tsc --noEmit`, so its fixed source-relative URLs resolve
to `generated/` in both a checkout and the API image. A future emitted or bundled
API must explicitly stage these files or introduce a package export before
changing that execution model.

The licensed Universal LPC source library remains under ignored `assets/` and is
not part of this package or any Docker build context. The roster CLI keeps its
historical default output at `packages/wa-maps/.lpc-wokas`; that ignored handoff is
still consumed by the map/world-release pipeline.

Compatibility entrypoints remain in `packages/wa-maps/tools/` so existing operator
commands and the compiler-owned diagnostic stay valid. New code and documentation
should name this package's canonical paths.
