#!/usr/bin/env python3
"""Read-only validator for world-prop curator handoff downloads.

The strict parser lives with the shared asset boundary in ``avatar-media``. This
compatibility entrypoint fixes that parser to the world-prop lane. It only reads
local JSON (or standard input), never follows URLs, and never writes or publishes
asset or world data.
"""

from __future__ import annotations

import runpy
from pathlib import Path
from typing import Any, Callable, Sequence, cast


EXPECTED_ROUTE = "world_prop"
_SHARED_PATH = (
    Path(__file__).resolve().parents[2]
    / "avatar-media"
    / "tools"
    / "validate_asset_request_handoff.py"
)
_SHARED = runpy.run_path(str(_SHARED_PATH), run_name="avatar_asset_handoff_validator")
SCHEMA_VERSION = cast(str, _SHARED["SCHEMA_VERSION"])
canonical_json = cast(Callable[[Any], str], _SHARED["canonical_json"])
_validate_document = cast(Callable[..., list[tuple[str, str]]], _SHARED["validate_document"])
_main = cast(Callable[..., int], _SHARED["main"])


def validate_document(document: Any) -> list[tuple[str, str]]:
    """Return safe field-level errors for one world-prop wrapper."""

    return _validate_document(document, expected_route=EXPECTED_ROUTE)


def main(argv: Sequence[str] | None = None) -> int:
    return _main(argv, expected_route=EXPECTED_ROUTE)


if __name__ == "__main__":
    raise SystemExit(main())
