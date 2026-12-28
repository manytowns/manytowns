#!/usr/bin/env python3
"""Runs the tests of a game's own character parts, which packages/avatar-media keeps."""

from pathlib import Path
import runpy


TARGET = Path(__file__).resolve().parents[2] / "avatar-media" / "tools" / "test_game_characters.py"

if __name__ == "__main__":
    runpy.run_path(str(TARGET), run_name="__main__")
