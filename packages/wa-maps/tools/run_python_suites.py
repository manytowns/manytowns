#!/usr/bin/env python3
"""Discover and run every Python test suite under this tools directory.

Replaces the hand-enumerated suite lists that previously lived in three
places (package.json test scripts and the CI workflow) and twice shed
runnable test files without anyone noticing: membership is the filesystem,
so a new test_*.py is in the gate the moment it exists. Discovery is
RECURSIVE — tools/ already has subdirectories (validation/), and a suite
parked one level down would otherwise reproduce the exact orphaning this
script exists to prevent.

Every suite discovered here must stay asset-free-capable (green without
the licensed assets/ tree) no matter how deep it sits; asset-dependent
checks belong in vitest behind hydration guards.

Runs each suite with the invoking interpreter, streams output, and reports
every failing suite (not just the first) before exiting nonzero.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parent


def main() -> int:
    suites = sorted(path for path in TOOLS.rglob("test_*.py") if "__pycache__" not in path.parts)
    if not suites:
        print("no tools/**/test_*.py suites found", file=sys.stderr)
        return 1
    failures: list[str] = []
    for suite in suites:
        label = suite.relative_to(TOOLS).as_posix()
        print(f"=== {label} ===", flush=True)
        # cwd matches the historical `python3 tools/test_*.py` invocation from
        # the package root, which some suites assume for relative paths.
        result = subprocess.run([sys.executable, str(suite)], cwd=TOOLS.parent)
        if result.returncode != 0:
            failures.append(label)
    if failures:
        print(f"FAILED suites ({len(failures)}): {', '.join(failures)}", file=sys.stderr)
        return 1
    print(f"all {len(suites)} python suites passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
