#!/usr/bin/env python3
"""Regenerate or verify every composed prop artifact.

Run from any directory in a hydrated checkout. A fresh one needs these first:

    pnpm install --frozen-lockfile
    python3 packages/wa-maps/tools/parse-prop-markup.py

Then:

    python3 packages/wa-maps/tools/regen-assets.py
    python3 packages/wa-maps/tools/regen-assets.py --check

The default mode rebuilds ignored pixels but refuses to leave a tracked pack or
manifest change behind. Check mode renders every compositor through a write-blocking
shim, then compares the captured bytes with the hydrated checkout.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import io
import json
import os
import runpy
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from collections.abc import Sequence
from pathlib import Path
from unittest.mock import patch


REPO_ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = REPO_ROOT / "packages" / "wa-maps"
TOOLS_ROOT = PACKAGE_ROOT / "tools"
ASSETS_ROOT = REPO_ROOT / "assets"
MT_COLLECTION = ASSETS_ROOT / "lpc-composed" / "props"
PROMOTED_CATALOG = PACKAGE_ROOT / "packs" / "prop-prefabs.promoted.generated.ts"
GENERATED_ROOT = PACKAGE_ROOT / "generated"
AUTHORED_SOURCE_CONFIG = PACKAGE_ROOT / "markup" / "authored-prop-regions.json"
COMMITTED_OUTPUTS = (
    "packages/wa-maps/packs/prop-prefabs.promoted.generated.ts",
    "packages/wa-maps/generated",
)
ONBOARDING_MESSAGE = (
    "pack definitions changed — this is pack onboarding, not regeneration; "
    "run the onboarding flow and commit"
)


class AssetPipelineError(RuntimeError):
    """A named asset stage failed closed."""


def sha256_bytes(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def stage_environment() -> dict[str, str]:
    environment = os.environ.copy()
    environment["PYTHONDONTWRITEBYTECODE"] = "1"
    return environment


def run_stage(
    name: str,
    command: Sequence[str | os.PathLike[str]],
    *,
    cwd: Path = REPO_ROOT,
) -> None:
    print(f"==> {name}", flush=True)
    result = subprocess.run(
        [os.fspath(part) for part in command],
        cwd=cwd,
        env=stage_environment(),
        check=False,
    )
    if result.returncode != 0:
        raise AssetPipelineError(f"{name} stage failed with exit code {result.returncode}")


def command_output(
    command: Sequence[str], *, cwd: Path = REPO_ROOT
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        list(command),
        cwd=cwd,
        env=stage_environment(),
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )


def compose_scripts() -> list[Path]:
    scripts = sorted(TOOLS_ROOT.glob("compose-*.py"), key=lambda path: path.name)
    if not scripts:
        raise AssetPipelineError(f"compose stage found no tools matching {TOOLS_ROOT}/compose-*.py")
    return scripts


def marked_up_atlases() -> list[Path]:
    """The sheets that parse-prop-markup.py makes, one for each file of extents."""
    extents = PACKAGE_ROOT / "markup" / "prop-extents"
    return [
        ASSETS_ROOT / "lpc-composed" / f"prefabs-{markup.stem}.png"
        for markup in sorted(extents.glob("*.tmx"))
    ]


def require_preconditions(*, regeneration: bool) -> None:
    missing_modules = [
        module for module in ("PIL", "numpy") if importlib.util.find_spec(module) is None
    ]
    if missing_modules:
        raise AssetPipelineError(
            "missing Python image dependencies: "
            f"{', '.join(missing_modules)}; install services/avatar/requirements.txt and "
            "packages/wa-maps/tools/requirements.txt"
        )

    required_paths = (
        ASSETS_ROOT,
        ASSETS_ROOT / "lpc-revised-upstream",
        AUTHORED_SOURCE_CONFIG,
        PACKAGE_ROOT / "markup" / "prop-candidate-decisions.json",
        PACKAGE_ROOT / "generated" / "prop-asset-manifest.json",
    )
    missing_paths = [path for path in required_paths if not path.exists()]
    if missing_paths:
        rendered = ", ".join(str(path) for path in missing_paths)
        raise AssetPipelineError(f"missing hydrated asset input: {rendered}")

    # The other sheets are made here. These come from a tool that also writes a tracked file.
    missing_atlases = [path for path in marked_up_atlases() if not path.is_file()]
    if missing_atlases:
        rendered = ", ".join(path.relative_to(REPO_ROOT).as_posix() for path in missing_atlases)
        raise AssetPipelineError(
            f"missing prop sheets: {rendered}; "
            "run python3 packages/wa-maps/tools/parse-prop-markup.py first"
        )

    for executable in ("git", "node", "pnpm"):
        if shutil.which(executable) is None:
            raise AssetPipelineError(f"required executable is missing from PATH: {executable}")

    if not (PACKAGE_ROOT / "node_modules" / ".bin" / "vitest").exists():
        raise AssetPipelineError(
            "the packages are not installed; run pnpm install --frozen-lockfile first"
        )

    node = command_output(("node", "--version"))
    if node.returncode != 0 or not node.stdout.strip().startswith("v24."):
        version = node.stdout.strip() or node.stderr.strip() or "unavailable"
        raise AssetPipelineError(f"Node v24.x is required; found {version}")

    git_root = command_output(("git", "rev-parse", "--show-toplevel"))
    if git_root.returncode != 0 or Path(git_root.stdout.strip()).resolve() != REPO_ROOT:
        raise AssetPipelineError(f"{REPO_ROOT} is not the active Git worktree root")

    compose_scripts()
    if regeneration:
        dirty = committed_output_status()
        if dirty:
            raise AssetPipelineError(
                "committed asset outputs are already dirty; preserve or finish pack onboarding first:\n"
                f"{dirty}"
            )


def git_path_status(repository: Path, pathspecs: Sequence[str]) -> str:
    result = command_output(
        (
            "git",
            "status",
            "--porcelain=v1",
            "--untracked-files=all",
            "--",
            *pathspecs,
        ),
        cwd=repository,
    )
    if result.returncode != 0:
        raise AssetPipelineError(
            "could not inspect committed asset outputs: "
            f"{result.stderr.strip() or f'exit code {result.returncode}'}"
        )
    return result.stdout.strip()


def committed_output_status() -> str:
    return git_path_status(REPO_ROOT, COMMITTED_OUTPUTS)


def require_promotion_inputs() -> None:
    try:
        document = json.loads(AUTHORED_SOURCE_CONFIG.read_text(encoding="utf8"))
    except (OSError, ValueError) as error:
        raise AssetPipelineError(
            f"authored promotion source config is unreadable: {AUTHORED_SOURCE_CONFIG}"
        ) from error
    sources = document.get("sources") if isinstance(document, dict) else None
    if not isinstance(sources, list):
        raise AssetPipelineError(
            f"authored promotion source config has an invalid schema: {AUTHORED_SOURCE_CONFIG}"
        )
    declared_paths: list[tuple[str, str]] = []
    for index, source in enumerate(sources):
        if not isinstance(source, dict):
            raise AssetPipelineError(
                f"authored promotion source {index} is not an object: {AUTHORED_SOURCE_CONFIG}"
            )
        relative = source.get("path")
        if relative is not None:
            if not isinstance(relative, str) or not relative:
                raise AssetPipelineError(
                    f"authored promotion source {index} has an invalid path: "
                    f"{AUTHORED_SOURCE_CONFIG}"
                )
            declared_paths.append((f"source {index}", relative))
            continue
        prefabs = source.get("prefabs")
        if not isinstance(prefabs, dict) or not prefabs:
            raise AssetPipelineError(
                f"authored promotion source {index} has neither a sheet path nor direct regions: "
                f"{AUTHORED_SOURCE_CONFIG}"
            )
        for name, prefab in prefabs.items():
            source_image = prefab.get("sourceImage") if isinstance(prefab, dict) else None
            if not isinstance(source_image, str) or not source_image:
                raise AssetPipelineError(
                    f"authored promotion source {index}:{name} has no sourceImage: "
                    f"{AUTHORED_SOURCE_CONFIG}"
                )
            declared_paths.append((f"source {index}:{name}", source_image))

    missing: list[Path] = []
    for label, relative in declared_paths:
        candidate = lexical_path(REPO_ROOT / relative)
        if not is_within(candidate, ASSETS_ROOT) or candidate.suffix.lower() != ".png":
            raise AssetPipelineError(
                f"authored promotion {label} must name a PNG under assets/: {relative}"
            )
        if not candidate.is_file():
            missing.append(candidate)
    if missing:
        rendered = ", ".join(str(path) for path in missing)
        raise AssetPipelineError(f"missing hydrated promotion input: {rendered}")


def lexical_path(path: str | os.PathLike[str]) -> Path:
    return Path(os.path.abspath(os.fspath(path)))


def is_within(path: str | os.PathLike[str], root: Path) -> bool:
    try:
        lexical_path(path).relative_to(lexical_path(root))
        return True
    except ValueError:
        return False


def require_asset_path(path: str | os.PathLike[str]) -> Path:
    target = lexical_path(path)
    if not is_within(target, ASSETS_ROOT):
        raise AssetPipelineError(f"compose tool attempted a non-asset output: {target}")
    cursor = target
    while is_within(cursor, ASSETS_ROOT):
        if cursor.is_symlink():
            raise AssetPipelineError(f"compose output uses a symlinked path: {target}")
        if cursor == ASSETS_ROOT:
            break
        cursor = cursor.parent
    return target


def require_asset_output(path: str | os.PathLike[str]) -> Path:
    target = require_asset_path(path)
    if target.suffix.lower() != ".png":
        raise AssetPipelineError(f"compose tool attempted a non-PNG output: {target}")
    return target


def require_ignored_asset_output(path: str | os.PathLike[str]) -> Path:
    target = require_asset_output(path)
    if target.exists() and not target.is_file():
        raise AssetPipelineError(f"asset output is not a regular file: {target}")
    relative = target.relative_to(REPO_ROOT).as_posix()
    ignored = command_output(("git", "check-ignore", "--quiet", "--no-index", "--", relative))
    if ignored.returncode != 0:
        detail = ignored.stderr.strip() or f"exit code {ignored.returncode}"
        raise AssetPipelineError(f"compose output is not Git-ignored: {relative} ({detail})")
    tracked = command_output(("git", "ls-files", "--error-unmatch", "--", relative))
    if tracked.returncode == 0:
        raise AssetPipelineError(f"compose output is tracked committed truth: {relative}")
    if tracked.returncode != 1:
        detail = tracked.stderr.strip() or f"exit code {tracked.returncode}"
        raise AssetPipelineError(
            f"could not inspect compose output tracking: {relative} ({detail})"
        )
    return target


def write_intent(mode: object, flags: object) -> bool:
    if isinstance(mode, str) and any(character in mode for character in "wax+"):
        return True
    write_flags = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND
    return isinstance(flags, int) and bool(flags & write_flags)


def install_write_audit(temp_root: Path) -> None:
    """Block an unshimmed composer write anywhere outside its temporary root."""

    one_path_events = {
        "os.remove",
        "os.rmdir",
        "os.mkdir",
        "os.chmod",
        "os.chown",
        "os.truncate",
        "os.utime",
    }
    two_path_events = {"os.rename", "os.replace"}

    def audit(event: str, args: tuple[object, ...]) -> None:
        if event == "subprocess.Popen":
            argv = args[1] if len(args) > 1 else None
            argv_tuple = tuple(argv) if isinstance(argv, (list, tuple)) else ()
            allowed = (
                len(argv_tuple) == 6
                and argv_tuple[:5] == ("git", "check-ignore", "--quiet", "--no-index", "--")
            ) or (
                len(argv_tuple) == 5
                and argv_tuple[:4] == ("git", "ls-files", "--error-unmatch", "--")
            )
            if not allowed:
                raise PermissionError("assets compose capture blocked a child process")
        elif event in {"os.link", "os.symlink", "os.system", "os.posix_spawn", "os.posix_spawnp"}:
            raise PermissionError(f"assets compose capture blocked {event}")
        elif event == "open" and args:
            mode = args[1] if len(args) > 1 else None
            flags = args[2] if len(args) > 2 else None
            if write_intent(mode, flags):
                try:
                    within_temp = is_within(os.fspath(args[0]), temp_root)
                except TypeError as error:
                    raise PermissionError(
                        "assets --check blocked a write through an unsupported file descriptor"
                    ) from error
                if not within_temp:
                    raise PermissionError(
                        f"assets --check blocked a write outside {temp_root}: {args[0]}"
                    )
        elif event in one_path_events and args and not is_within(os.fspath(args[0]), temp_root):
            raise PermissionError(f"assets --check blocked {event} outside {temp_root}: {args[0]}")
        elif event in two_path_events and len(args) >= 2:
            if not is_within(os.fspath(args[0]), temp_root) or not is_within(
                os.fspath(args[1]), temp_root
            ):
                raise PermissionError(f"assets --check blocked {event} outside {temp_root}")

    sys.addaudithook(audit)


def capture_compose_outputs(script: Path, temp_root: Path, *, compare: bool) -> None:
    """Run one compositor once, redirecting every supported output into ``temp_root``."""

    from PIL import Image

    sys.dont_write_bytecode = True
    temp_root.mkdir(parents=True, exist_ok=True)
    captures: dict[Path, Path] = {}
    original_save = Image.Image.save
    original_mkdir = Path.mkdir
    original_write_bytes = Path.write_bytes
    original_write_text = Path.write_text

    def next_temp_path(target: Path) -> Path:
        suffix = target.suffix or ".bin"
        return temp_root / f"{len(captures):04d}-{target.name}{suffix if not target.suffix else ''}"

    def capture_save(
        image: Image.Image,
        fp: str | os.PathLike[str] | io.IOBase,
        format: str | None = None,
        **params: object,
    ) -> None:
        if not isinstance(fp, (str, os.PathLike)):
            # In-memory encoder passes (for example BytesIO -> Path.write_bytes)
            # are not artifacts. The audit hook already prevents a writable
            # repository file from being opened and passed here.
            original_save(image, fp, format=format, **params)
            return
        target = require_asset_output(fp)
        temp_path = next_temp_path(target)
        image_format = format or Image.registered_extensions().get(target.suffix.lower())
        if image_format is None:
            raise AssetPipelineError(f"{script.name}: cannot infer image format for {target}")
        original_save(image, temp_path, format=image_format, **params)
        captures[target] = temp_path

    def capture_write_bytes(path: Path, data: bytes) -> int:
        target = require_asset_output(path)
        temp_path = next_temp_path(target)
        written = original_write_bytes(temp_path, data)
        captures[target] = temp_path
        return written

    def capture_write_text(
        path: Path,
        data: str,
        encoding: str | None = None,
        errors: str | None = None,
        newline: str | None = None,
    ) -> int:
        target = require_asset_output(path)
        temp_path = next_temp_path(target)
        written = original_write_text(
            temp_path,
            data,
            encoding=encoding,
            errors=errors,
            newline=newline,
        )
        captures[target] = temp_path
        return written

    def guarded_mkdir(
        path: Path,
        mode: int = 0o777,
        parents: bool = False,
        exist_ok: bool = False,
    ) -> None:
        if is_within(path, temp_root):
            original_mkdir(path, mode=mode, parents=parents, exist_ok=exist_ok)
            return
        require_asset_path(path)
        if path.exists() and not path.is_dir():
            raise AssetPipelineError(f"{script.name}: output parent is not a directory: {path}")
        # The captured output never needs its in-tree parent to be created.

    install_write_audit(temp_root)
    prior_argv = sys.argv
    sys.argv = [str(script)]
    try:
        with (
            patch.object(Image.Image, "save", capture_save),
            patch.object(Path, "mkdir", guarded_mkdir),
            patch.object(Path, "write_bytes", capture_write_bytes),
            patch.object(Path, "write_text", capture_write_text),
        ):
            runpy.run_path(str(script), run_name="__main__")
    finally:
        sys.argv = prior_argv

    if not captures:
        raise AssetPipelineError(f"{script.name}: compositor produced no captured outputs")
    for target in captures:
        require_ignored_asset_output(target)
    if not compare:
        manifest = {
            "version": 1,
            "outputs": [
                {
                    "target": target.relative_to(REPO_ROOT).as_posix(),
                    "rendered": rendered.name,
                }
                for target, rendered in sorted(captures.items(), key=lambda item: str(item[0]))
            ],
        }
        (temp_root / "capture.json").write_text(
            json.dumps(manifest, indent=2, sort_keys=True) + "\n",
            encoding="utf8",
        )
        print(f"captured {script.name} ({len(captures)} artifact(s))")
        return

    for target, rendered in sorted(captures.items(), key=lambda item: str(item[0])):
        relative = target.relative_to(REPO_ROOT)
        if not target.is_file():
            raise AssetPipelineError(f"compose output is missing: {relative}")
        expected = rendered.read_bytes()
        actual = target.read_bytes()
        if actual != expected:
            raise AssetPipelineError(
                f"compose output drift at {relative}: expected sha256={sha256_bytes(expected)}, "
                f"found sha256={sha256_bytes(actual)}"
            )
        print(f"verified compose output {relative}")


def run_compose_capture(script: Path, temp_root: Path, *, compare: bool) -> None:
    run_stage(
        f"compose:{script.name}",
        (
            sys.executable,
            Path(__file__).resolve(),
            "_capture-compose",
            script,
            temp_root,
            "--compare" if compare else "--capture",
        ),
    )


def load_compose_capture(temp_root: Path) -> list[tuple[Path, Path]]:
    manifest_path = temp_root / "capture.json"
    if manifest_path.is_symlink() or not manifest_path.is_file():
        raise AssetPipelineError(f"compose capture manifest is missing: {manifest_path}")
    try:
        document = json.loads(manifest_path.read_text(encoding="utf8"))
    except (OSError, ValueError) as error:
        raise AssetPipelineError(
            f"compose capture manifest is unreadable: {manifest_path}"
        ) from error
    if not isinstance(document, dict) or document.get("version") != 1:
        raise AssetPipelineError(f"compose capture manifest has an invalid schema: {manifest_path}")
    outputs = document.get("outputs")
    if not isinstance(outputs, list) or not outputs:
        raise AssetPipelineError(f"compose capture manifest has no outputs: {manifest_path}")

    captured: list[tuple[Path, Path]] = []
    seen: set[Path] = set()
    for entry in outputs:
        if not isinstance(entry, dict) or set(entry) != {"target", "rendered"}:
            raise AssetPipelineError(
                f"compose capture manifest has an invalid output: {manifest_path}"
            )
        target_text = entry["target"]
        rendered_name = entry["rendered"]
        if not isinstance(target_text, str) or not isinstance(rendered_name, str):
            raise AssetPipelineError(
                f"compose capture manifest has a non-string path: {manifest_path}"
            )
        target = require_ignored_asset_output(REPO_ROOT / target_text)
        rendered = temp_root / rendered_name
        if rendered_name != Path(rendered_name).name:
            raise AssetPipelineError(
                f"compose capture escaped its temporary directory: {rendered_name}"
            )
        if rendered.is_symlink() or not rendered.is_file():
            raise AssetPipelineError(f"compose capture artifact is missing or unsafe: {rendered}")
        if target in seen:
            raise AssetPipelineError(f"compose capture repeated an output: {target}")
        seen.add(target)
        captured.append((target, rendered))
    return captured


def install_ignored_png(rendered: Path, target: Path) -> None:
    target = require_ignored_asset_output(target)
    if rendered.is_symlink() or not rendered.is_file() or rendered.suffix.lower() != ".png":
        raise AssetPipelineError(f"staged PNG is missing or unsafe: {rendered}")
    target.parent.mkdir(parents=True, exist_ok=True)
    require_ignored_asset_output(target)
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=f".{target.name}.regen-",
        dir=target.parent,
    )
    os.close(descriptor)
    temporary = Path(temporary_name)
    try:
        temporary.write_bytes(rendered.read_bytes())
        temporary.chmod(stat.S_IMODE(target.stat().st_mode) if target.exists() else 0o644)
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)


def install_compose_capture(temp_root: Path) -> list[Path]:
    installed: list[Path] = []
    for target, rendered in load_compose_capture(temp_root):
        install_ignored_png(rendered, target)
        print(f"installed compose output {target.relative_to(REPO_ROOT)}")
        installed.append(target)
    return installed


def check_composed_assets(scripts: Sequence[Path]) -> None:
    with tempfile.TemporaryDirectory(prefix="wa-assets-compose-check-") as directory:
        root = Path(directory)
        for index, script in enumerate(scripts):
            run_compose_capture(script, root / f"{index:04d}-{script.stem}", compare=True)


def regenerate_composed_assets(scripts: Sequence[Path]) -> list[Path]:
    with tempfile.TemporaryDirectory(prefix="wa-assets-compose-regen-") as directory:
        root = Path(directory)
        installed: list[Path] = []
        for index, script in enumerate(scripts):
            capture = root / f"{index:04d}-{script.stem}"
            run_compose_capture(script, capture, compare=False)
            installed.extend(install_compose_capture(capture))
        return installed


def manual_sync_command(compose_outputs: Sequence[Path]) -> str:
    atlas_directories = {ASSETS_ROOT / "lpc-composed"}
    atlas_directories.update(path.parent for path in compose_outputs)
    commands = ["rsync -a --delete assets/lpc-composed/props/ " "<host>:.../assets/lpc-composed/props/"]
    for directory in sorted(atlas_directories, key=lambda path: str(path)):
        relative = directory.relative_to(REPO_ROOT).as_posix()
        commands.append(f"rsync -a {relative}/*.png <host>:.../{relative}/")
    return " && ".join(commands)


def git_paths_changed(
    repository: Path,
    pathspecs: Sequence[str],
    *,
    print_diff: bool,
) -> bool:
    output = None if print_diff else subprocess.DEVNULL
    result = subprocess.run(
        ("git", "diff", "--exit-code", "HEAD", "--", *pathspecs),
        cwd=repository,
        env=stage_environment(),
        stdout=output,
        stderr=None if print_diff else subprocess.DEVNULL,
        check=False,
    )
    if result.returncode not in (0, 1):
        raise AssetPipelineError(f"git diff guard failed with exit code {result.returncode}")
    return result.returncode == 1 or bool(git_path_status(repository, pathspecs))


def enforce_committed_truth(
    staged_catalog: Path,
    *,
    repository: Path = REPO_ROOT,
    committed_catalog: Path = PROMOTED_CATALOG,
    pathspecs: Sequence[str] = COMMITTED_OUTPUTS,
    print_diff: bool = True,
) -> None:
    catalog_drift = (
        not staged_catalog.is_file()
        or not committed_catalog.is_file()
        or staged_catalog.read_bytes() != committed_catalog.read_bytes()
    )
    tracked_drift = git_paths_changed(repository, pathspecs, print_diff=print_diff)
    if catalog_drift or tracked_drift:
        raise AssetPipelineError(ONBOARDING_MESSAGE)


def install_promoted_atlases(staged_directory: Path) -> None:
    if staged_directory.is_symlink() or not staged_directory.is_dir():
        raise AssetPipelineError(
            f"promote stage did not create its atlas directory: {staged_directory}"
        )
    staged_atlases: dict[str, Path] = {}
    for path in staged_directory.rglob("*"):
        if (
            path.parent != staged_directory
            or path.is_symlink()
            or not path.is_file()
            or not path.name.startswith("prefabs-reviewed-")
            or path.suffix.lower() != ".png"
        ):
            raise AssetPipelineError(f"promote stage produced an unexpected atlas path: {path}")
        staged_atlases[path.name] = path
    if not staged_atlases:
        raise AssetPipelineError("promote stage produced no reviewed atlas PNGs")

    output_directory = ASSETS_ROOT / "lpc-composed"
    targets = {
        name: require_ignored_asset_output(output_directory / name) for name in staged_atlases
    }
    existing = {
        path.name: require_ignored_asset_output(path)
        for path in output_directory.glob("prefabs-reviewed-*.png")
    }
    for name in sorted(staged_atlases):
        install_ignored_png(staged_atlases[name], targets[name])
    for name in sorted(set(existing) - set(staged_atlases)):
        existing[name].unlink()
        print(f"removed stale promoted atlas {existing[name].relative_to(REPO_ROOT)}")
    print(f"installed {len(staged_atlases)} promoted atlas PNGs")


def run_promotion_with_guard() -> None:
    with tempfile.TemporaryDirectory(prefix="wa-assets-promote-") as directory:
        staging = Path(directory)
        staged_catalog = staging / PROMOTED_CATALOG.name
        staged_atlases = staging / "atlases"
        run_stage(
            "promote",
            (
                sys.executable,
                TOOLS_ROOT / "promote_prop_candidates.py",
                "--output-ts",
                staged_catalog,
                "--output-dir",
                staged_atlases,
            ),
            cwd=PACKAGE_ROOT,
        )
        enforce_committed_truth(staged_catalog)
        install_promoted_atlases(staged_atlases)
        print("verified committed pack definitions stayed byte-identical")


def tree_inventory(root: Path, stage: str) -> tuple[set[str], set[str]]:
    if root.is_symlink() or not root.is_dir():
        raise AssetPipelineError(f"{stage} output directory is missing or unsafe: {root}")
    files: set[str] = set()
    directories: set[str] = set()
    for path in root.rglob("*"):
        relative = path.relative_to(root).as_posix()
        metadata = path.lstat()
        if stat.S_ISLNK(metadata.st_mode):
            raise AssetPipelineError(f"{stage} output contains a symlink: {relative}")
        if stat.S_ISREG(metadata.st_mode):
            files.add(relative)
        elif stat.S_ISDIR(metadata.st_mode):
            directories.add(relative)
        else:
            raise AssetPipelineError(f"{stage} output contains a special file: {relative}")
    return files, directories


def compare_trees(expected: Path, actual: Path, *, stage: str) -> None:
    expected_files, expected_directories = tree_inventory(expected, stage)
    actual_files, actual_directories = tree_inventory(actual, stage)
    missing_files = sorted(expected_files - actual_files)
    unexpected_files = sorted(actual_files - expected_files)
    missing_directories = sorted(expected_directories - actual_directories)
    unexpected_directories = sorted(actual_directories - expected_directories)
    if missing_files or unexpected_files or missing_directories or unexpected_directories:
        raise AssetPipelineError(
            f"{stage} output tree drift: missing files={missing_files[:5]}, "
            f"unexpected files={unexpected_files[:5]}, "
            f"missing directories={missing_directories[:5]}, "
            f"unexpected directories={unexpected_directories[:5]}"
        )
    for relative in sorted(expected_files):
        expected_bytes = (expected / relative).read_bytes()
        actual_bytes = (actual / relative).read_bytes()
        if expected_bytes != actual_bytes:
            raise AssetPipelineError(
                f"{stage} output drift at {relative}: "
                f"expected sha256={sha256_bytes(expected_bytes)}, "
                f"found sha256={sha256_bytes(actual_bytes)}"
            )
    print(f"verified {stage} output ({len(expected_files)} files)")


def emit_to(output: Path, *, name: str) -> None:
    run_stage(
        name,
        (sys.executable, TOOLS_ROOT / "emit-entity-collection.py", output),
        cwd=PACKAGE_ROOT,
    )


def check_emitted_collection() -> None:
    with tempfile.TemporaryDirectory(prefix="wa-assets-emit-check-") as directory:
        candidate = Path(directory) / "props"
        emit_to(candidate, name="emit:render-check")
        compare_trees(candidate, MT_COLLECTION, stage="emit")


def regenerate_emitted_collection() -> None:
    emit_to(MT_COLLECTION, name="emit")


def run_hydrated_test() -> None:
    run_stage(
        "hydrated-test",
        ("pnpm", "--filter", "@manytowns/wa-maps", "test:prop-manifest"),
    )


def check_assets() -> None:
    require_preconditions(regeneration=False)
    check_composed_assets(compose_scripts())
    require_promotion_inputs()
    run_stage(
        "promote",
        (sys.executable, TOOLS_ROOT / "promote_prop_candidates.py", "--check"),
        cwd=PACKAGE_ROOT,
    )
    run_stage(
        "prop-manifest",
        ("pnpm", "--filter", "@manytowns/wa-maps", "check:prop-manifest"),
    )
    check_emitted_collection()
    run_hydrated_test()
    print("asset artifacts are current")


def regenerate_assets() -> None:
    require_preconditions(regeneration=True)
    scripts = compose_scripts()
    compose_outputs = regenerate_composed_assets(scripts)
    require_promotion_inputs()
    run_promotion_with_guard()
    regenerate_emitted_collection()
    run_hydrated_test()
    print(manual_sync_command(compose_outputs), flush=True)


class GuardUnitTests(unittest.TestCase):
    def git(self, repository: Path, *args: str) -> None:
        result = subprocess.run(
            ("git", *args),
            cwd=repository,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_committed_truth_guard_rejects_a_doctored_staged_catalog(self) -> None:
        with tempfile.TemporaryDirectory(prefix="wa-assets-guard-test-") as directory:
            repository = Path(directory)
            self.git(repository, "init", "--quiet")
            self.git(repository, "config", "user.email", "assets-test@example.invalid")
            self.git(repository, "config", "user.name", "Asset Guard Test")
            catalog = repository / "packs" / "prop-prefabs.promoted.generated.ts"
            generated = repository / "generated" / "manifest.json"
            catalog.parent.mkdir(parents=True)
            generated.parent.mkdir(parents=True)
            catalog.write_text("export const current = true;\n", encoding="utf8")
            generated.write_text("{}\n", encoding="utf8")
            self.git(repository, "add", "packs", "generated")
            self.git(repository, "commit", "--quiet", "-m", "fixture")
            staged = repository / ".staging" / "doctored-promoted.ts"
            staged.parent.mkdir()
            staged.write_text("export const current = false;\n", encoding="utf8")
            with self.assertRaisesRegex(AssetPipelineError, "pack definitions changed"):
                enforce_committed_truth(
                    staged,
                    repository=repository,
                    committed_catalog=catalog,
                    pathspecs=("packs/prop-prefabs.promoted.generated.ts", "generated"),
                    print_diff=False,
                )

    def test_committed_truth_guard_rejects_generated_drift(self) -> None:
        with tempfile.TemporaryDirectory(prefix="wa-assets-guard-test-") as directory:
            repository = Path(directory)
            self.git(repository, "init", "--quiet")
            self.git(repository, "config", "user.email", "assets-test@example.invalid")
            self.git(repository, "config", "user.name", "Asset Guard Test")
            catalog = repository / "packs" / "prop-prefabs.promoted.generated.ts"
            generated = repository / "generated" / "manifest.json"
            catalog.parent.mkdir(parents=True)
            generated.parent.mkdir(parents=True)
            catalog.write_text("export const current = true;\n", encoding="utf8")
            generated.write_text("{}\n", encoding="utf8")
            self.git(repository, "add", "packs", "generated")
            self.git(repository, "commit", "--quiet", "-m", "fixture")
            staged = repository / ".staging" / "staged-promoted.ts"
            staged.parent.mkdir()
            staged.write_bytes(catalog.read_bytes())
            generated.write_text('{"drift": true}\n', encoding="utf8")
            with self.assertRaisesRegex(AssetPipelineError, "pack definitions changed"):
                enforce_committed_truth(
                    staged,
                    repository=repository,
                    committed_catalog=catalog,
                    pathspecs=("packs/prop-prefabs.promoted.generated.ts", "generated"),
                    print_diff=False,
                )


def run_self_tests() -> None:
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(GuardUnitTests)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    if not result.wasSuccessful():
        raise AssetPipelineError("regen-assets self-tests failed")


def public_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check",
        action="store_true",
        help="verify every ignored pixel artifact without changing the checkout",
    )
    parser.add_argument("--self-test", action="store_true", help=argparse.SUPPRESS)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    arguments = list(sys.argv[1:] if argv is None else argv)
    if arguments and arguments[0] == "_capture-compose":
        if len(arguments) != 4 or arguments[3] not in {"--compare", "--capture"}:
            raise AssetPipelineError("invalid internal compose-capture invocation")
        capture_compose_outputs(
            Path(arguments[1]),
            Path(arguments[2]),
            compare=arguments[3] == "--compare",
        )
        return 0

    parsed = public_parser().parse_args(arguments)
    if parsed.self_test:
        run_self_tests()
    elif parsed.check:
        check_assets()
    else:
        regenerate_assets()
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except AssetPipelineError as error:
        print(f"asset pipeline failed: {error}", file=sys.stderr)
        raise SystemExit(1) from error
