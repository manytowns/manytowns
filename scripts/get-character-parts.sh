#!/usr/bin/env bash
# Fetch the art player characters are drawn from, and make the two lists the game reads
# (which parts exist, and their colors) from that copy.
#
# The art is the Universal LPC Spritesheet Character Generator: the pictures of walking, and of
# everything else figures do here (MOVES and HELD in packages/avatar-media/tools/lpc2woka.py). Its parts have their own licenses, listed in the CREDITS.csv that comes with it.
# Art that is already in assets/ is used as it is, never replaced.
#
# Usage: scripts/get-character-parts.sh
set -euo pipefail
cd "$(dirname "$0")/.."

SOURCE="${LPC_SOURCE:-https://github.com/LiberatedPixelCup/Universal-LPC-Spritesheet-Character-Generator}"
# Later versions keep their definitions in another layout, which our tools don't read.
VERSION=f59ae6f9c293bec9d8653837ef2c551a6001c62c
ART=assets/universal-lpc-generator

work="$(mktemp -d "$PWD/assets/.character-parts.XXXXXX")"
trap 'rm -rf "$work"' EXIT

if compgen -G "$ART/sheet_definitions/*.json" >/dev/null && [[ -d "$ART/spritesheets" ]]; then
  echo "Using the art already in $ART."
elif [[ -e "$ART" ]]; then
  echo "ERROR: $ART is incomplete or a later version. Move it away, then run this again." >&2
  exit 1
else
  echo "Fetching the art (about 390 MB of pictures, which take about 920 MB of disk)..."
  git init -q "$work/art"
  git -C "$work/art" remote add origin "$SOURCE"
  wanted=(/CREDITS.csv /LICENSE /sheet_definitions/)
  for move in walk run slash thrust shoot spellcast hurt sit emote; do
    wanted+=("/spritesheets/**/$move/" "/spritesheets/**/$move.png")
  done
  # What they hold, where it isn't in one of those folders.
  wanted+=(
    /spritesheets/weapon/blunt/club/club.png
    /spritesheets/weapon/blunt/club/background/club.png
    /spritesheets/weapon/blunt/waraxe/attack_slash/
    # It has an animation of its own.
    /spritesheets/body/wheelchair/
  )
  git -C "$work/art" sparse-checkout set --no-cone "${wanted[@]}"
  git -C "$work/art" fetch -q --depth 1 --filter=blob:none origin "$VERSION"
  git -C "$work/art" checkout -q FETCH_HEAD
  rm -rf "$work/art/.git"
  mv "$work/art" "$ART"
fi

python=python3
if ! python3 -c 'import numpy, PIL' 2>/dev/null; then
  python3 -m venv "$work/venv"
  python="$work/venv/bin/python"
  "$python" -m pip install -q numpy Pillow
fi

export LPC_ASSETS_ROOT="$PWD/$ART"
"$python" packages/avatar-media/tools/build-catalog.py
"$python" packages/avatar-media/tools/sample-swatches.py
