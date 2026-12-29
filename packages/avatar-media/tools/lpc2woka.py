#!/usr/bin/env python3
"""LPC -> WOKA pipeline: composites Universal-LPC-generator
walk layers into WOKA sheets (64px, 3 cols x 4 rows,
down/left/right/up) with adult proportions.

Whoever has a wheelchair gets the same two sheets, sitting in it.

Two modes:
  lpc2woka.py [out-dir=.lpc-wokas]        roster + proof variants (default)
  lpc2woka.py --appearance app.json out.png   one sheet from an appearance JSON

The `--appearance` mode is the contract the character creator calls:
one appearance record in, one WOKA sheet plus a digest-bound
`.provenance.json` sidecar out. The roster mode drives that same compositor
over a fixed combo list for the shipping set.

Recipe (fitment-verified, preview/lpc-woka-face-test.png):
  composite layers at 64px (z-sorted; the HEAD is a separate layer!) ->
  pick 3-frame cycle from the 9-col walk (stride/stand/opposite-stride) ->
  reorder rows LPC(up/left/down/right) -> the game (down/left/right/up) ->
  copy the native 64px source frames without resampling -> 192x256 sheet.

Licensing (gore accepted, segregated): a sheet inherits ShareAlike ONLY
if an ACTUALLY SELECTED layer has no attribution-only option (wound overlays,
muscular bodies, hook/peg prostheses, heads_zombie are examples). Resolution is
path-specific: the selected walk file is bound to the most-specific matching
credit record in its sheet definition. Missing, malformed, or ambiguous credit
provenance fails the build closed. `build_sheet_with_provenance()` retains that
lineage for artifact sidecars; `build_sheet()` keeps the historical four-value
API for callers that only need the sheet, paths, SA bit, and problems.
"""

import functools
import hashlib
import json
import os
import re
import sys
import urllib.parse
from copy import deepcopy
from io import BytesIO
from pathlib import Path
from typing import NamedTuple

from PIL import Image, ImageChops

# Beside this file, wherever it was loaded from.
if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.append(str(Path(__file__).resolve().parent))

import game_parts

PKG = Path(__file__).resolve().parent.parent
DEFAULT_ROSTER_OUT = PKG.parent / "wa-maps" / ".lpc-wokas"
# Asset root is overridable (LPC_ASSETS_ROOT) so the avatar derive service can
# point at a mounted assets dir; defaults to the in-repo vendored location.
ULPC = Path(
    os.environ.get(
        "LPC_ASSETS_ROOT",
        PKG.parent.parent / "assets" / "universal-lpc-generator",
    )
)
SHEETS = ULPC / "spritesheets"
DEFS = ULPC / "sheet_definitions"

FRAME = 64  # LPC source and platform WOKA frame size
OUT_FRAME = FRAME
WA_ROWS = [2, 1, 3, 0]  # LPC row for each WA row (down/left/right/up)
FRAME_COLS = [2, 0, 6]  # stride / stand / opposite stride

# Licenses that impose NO copyleft (attribution-only). A selected credit record
# that offers any of these can be used without ShareAlike. The order is also
# the deterministic grant election order recorded in provenance.
ATTRIB_ONLY_ORDER = (
    "CC0",
    "CC-BY 4.0",
    "CC-BY 3.0+",
    "CC-BY 3.0",
    "CC-BY",
    "OGA-BY 4.0",
    "OGA-BY 3.0+",
    "OGA-BY 3.0",
)
ATTRIB_ONLY = set(ATTRIB_ONLY_ORDER)
SHARE_ALIKE_ORDER = (
    "CC-BY-SA 4.0",
    "CC-BY-SA 3.0",
    "OGA-SA 3.0",
    "GPL 3.0+",
    "GPL 3.0",
    "GPL 2.0",
)
KNOWN_LICENSES = ATTRIB_ONLY | set(SHARE_ALIKE_ORDER)

MARKER_BODY_URL = "https://sorthen.itch.io/undead-lpc-pack"
ULPC_REPOSITORY_URL = (
    "https://github.com/sanderfrenken/Universal-LPC-Spritesheet-Character-Generator"
)
MARKER_PROCESSOR_VERSION = 1
MARKER_PROCESSOR = Path(__file__).with_name("process-undead-pack.py")
MARKER_CROP = [0, 512, 576, 768]
MARKER_RAW_IDENTITIES = {
    "undead": "zombie.png",
    "undead_ribs": "zombie ribs.png",
    "undead_brain": "zombie Brain.png",
    "undead_mouth": "zombie mouth.png",
    "undead_arm_eye": "zombie arm and eye.png",
    "undead_all": "zombie all.png",
    "skeleton": "undead.png",
    "skeleton_knight": "Knight undead.png",
    "undead_popstar": "popstar undead.png",
    "undead_viking": "viking undead.png",
}
MARKER_NOTICE_PATHS = ("CREDITS.csv", "LICENSE")

# What is made of CC-BY-SA 3.0 art may go out under a later version of it (its section 4b), so a
# figure with both versions goes out under the later one.
BY_SA_VERSIONS = {"CC-BY-SA 3.0", "CC-BY-SA 4.0"}

PROVENANCE_SCHEMA_VERSION = 2
CHANGE_STATEMENT = (
    "Modified from the credited LPC sources: selected walk layers were "
    "z-ordered and composited, three frames per direction were selected and "
    "reordered into the game's 3-by-4 layout at their native 64-pixel "
    "frame resolution without resampling."
)

# The second sheet of a figure: everything it can do besides walk. The board of a fight
# (packages/api/src/chat/rp-moves.ts) and the game (rpgjs/src/client/moves.ts) count on this
# layout: (upstream animation, frames, faces every way). One row of 64px frames for each of
# down, left, right and up, or a single row.
MOVES = (
    ("slash", 6, True),
    ("thrust", 8, True),
    ("shoot", 13, True),
    ("spellcast", 7, True),
    ("hurt", 6, False),
    ("sit", 3, True),
    ("emote", 3, True),
    ("run", 8, True),
)
# Under the moves: only the face, one column for each, to lay over whatever they do. A row for
# down, left and right, then left and right once more for somebody who stands still, because
# some heads sit a pixel lower then. (definition, how the eyes are named for it)
FACES = (
    ("face_blush", "Blush"),
    ("face_closed", "Closed_Eyes"),
    ("face_happy", "Happy"),
    ("face_sad", "Sad"),
    ("face_angry", "Angry"),
    ("face_shock", "Shock"),
    ("face_shame", "Shame"),
    ("face_eyeroll", "Rolling_Eyes"),
)
# (LPC row, column of the walk) of each of those rows.
FACE_ROWS = ((2, 2), (1, 2), (3, 2), (1, 0), (3, 0))
MOVES_COLS = max(frames for _, frames, _ in MOVES)
MOVES_ROWS = sum(4 if turns else 1 for _, _, turns in MOVES) + len(FACE_ROWS)
# Raise it when the same appearance comes out as another second sheet: kept ones are drawn again.
MOVES_VERSION = 4
# How much lower the shoulders are in each frame of "sit", for what has no sitting art.
SIT_DROP = (2, 7, 0)
# What many clothes were never drawn for. There they go along with the head, or somebody would sit
# down out of them.
SELDOM_DRAWN = {"sit", "emote"}
# A scrap is what a cuff or the end of a sash leaves in the air there: at most this many pixels, and
# less than a quarter of them on the body. These kinds stand out from it, or are many small pieces.
SCRAP = 100
STANDS_OUT = {
    *("backpack", "bauldron", "cape", "cargo", "charm", "dress", "legs", "prosthesis", "quiver"),
    *("shadow", "shield", "shoulders", "tail", "weapon", "wings"),
}
# Upstream's name for how a wheelchair is drawn: whoever has one sits in it as on a chair, the
# last frame of "sit", and the wheels turn between two pictures.
WHEELCHAIR = "wheelchair"
ON_CHAIR = 2
WHEEL_FRAMES = 2
# Where the upper half ends, and how far sitting on a chair moves it, for each LPC row.
WAIST = 44
# From the front their hands lie in their lap, which is lower: arms that do something else
# come with the hips, or there would be four.
LAP = 49
SEAT_SHIFTS = ((0, -2), (-3, 0), (0, -2), (3, 0))
# What is worn round the head and trunk, so that it can follow them while they run. A sleeve or
# a skirt that stands still in front of moving limbs can't.
RIDES_ALONG = {
    *("neck", "necklace", "charm", "earrings", "earring_left", "earring_right", "accessory"),
    *("shoulders", "bauldron", "belt", "sash", "sash_tie", "buckles", "bandages", "quiver"),
    *("backpack", "backpack_straps", "cargo", "wound_ribs", "wings", "wings_dots", "wings_edge"),
    *("cape_trim", "shadow", "ring", "eyes", "expression_crying"),
}
# How far the head moves in each frame of "run", for the LPC rows: the same for all of them.
RUN_BOB = (1, 2, 1, -1, 1, 2, 1, -1)
RUN_LEAN = (0, -2, 0, 2)
MOVES_CHANGE_STATEMENT = (
    "Modified from the credited LPC sources: selected animation layers were z-ordered, "
    "composited and reordered into one sheet at their native 64-pixel frame resolution; "
    "a layer without an animation is shown by its standing frame, or left out."
)
# Added to either statement for who has a skin color or a build of the game's own.
OWN_LOOK_STATEMENT = (
    " The colors of the skin were replaced, or rows and columns of pixels taken out or repeated, "
    "to make a skin or a build of the game's own."
)
# What somebody is seen to hold while they attack: definition, then the sheets in front of
# and behind them, which may have frames larger than 64px round the same middle.
HELD = {
    "dagger": (
        "weapon_sword_dagger",
        "weapon/sword/dagger/slash/dagger.png",
        "weapon/sword/dagger/behind/slash/dagger.png",
    ),
    "club": (
        "weapon_blunt_club",
        "weapon/blunt/club/club.png",
        "weapon/blunt/club/background/club.png",
    ),
    "axe": (
        "weapon_blunt_waraxe",
        "weapon/blunt/waraxe/attack_slash/waraxe.png",
        "weapon/blunt/waraxe/attack_slash/behind/waraxe.png",
    ),
    "longsword": (
        "weapon_sword_longsword",
        "weapon/sword/longsword/attack_slash/longsword.png",
        "weapon/sword/longsword/attack_slash/behind/longsword.png",
    ),
    "rapier": (
        "weapon_sword_rapier",
        "weapon/sword/rapier/attack_slash/rapier.png",
        "weapon/sword/rapier/attack_slash/behind/rapier.png",
    ),
    "saber": (
        "weapon_sword_saber",
        "weapon/sword/saber/attack_slash/saber.png",
        "weapon/sword/saber/attack_slash/behind/saber.png",
    ),
    "glowsword": (
        "weapon_sword_glowsword",
        "weapon/sword/glowsword/attack_slash/blue.png",
        "weapon/sword/glowsword/attack_slash/behind/blue.png",
    ),
    "mace": (
        "weapon_blunt_mace",
        "weapon/blunt/mace/attack_slash/mace.png",
        "weapon/blunt/mace/attack_slash/behind/mace.png",
    ),
    "flail": (
        "weapon_blunt_flail",
        "weapon/blunt/flail/attack_slash/flail.png",
        "weapon/blunt/flail/attack_slash/behind/flail.png",
    ),
    "halberd": (
        "weapon_polearm_halberd",
        "weapon/polearm/halberd/attack_slash/halberd.png",
        "weapon/polearm/halberd/attack_slash/behind/halberd.png",
    ),
    "scythe": (
        "weapon_polearm_scythe",
        "weapon/polearm/scythe/attack_slash/scythe.png",
        "weapon/polearm/scythe/attack_slash/behind/scythe.png",
    ),
    "bow": (
        "weapon_ranged_bow_normal",
        "weapon/ranged/bow/normal/universal/foreground/shoot/dark.png",
        "weapon/ranged/bow/normal/universal/background/shoot/dark.png",
    ),
}

# body_type -> closest upstream human head definition. The body sheets have
# muscular/teen frames, but ULPC head definitions model those as adult variants.
HUMAN_HEADS = {
    "male": "heads_human_male",
    "female": "heads_human_female",
    "muscular": "heads_human_male",
    "teen": "heads_human_male_small",
    "pregnant": "heads_human_female",
    "child": "heads_human_child",
}

# Body/frame -> source head token used by sheet_definitions replace_in_path.
HEAD_REPLACE_KEYS = {
    "male": "Human_male",
    "female": "Human_female",
    "muscular": "Human_male",
    "teen": "Human_male_small",
    "pregnant": "Human_female",
    "child": "Human_child",
}

# Fallback for defs that contain ${head} but omit replace_in_path.
HEAD_TEMPLATE_DEFAULTS = {
    "male": "male",
    "female": "female",
    "muscular": "male",
    "teen": "male",
    "pregnant": "female",
    "child": "child",
}

# body_base -> (body sheet stem, head sheet stem) given a body type.
BODY_BASES = {
    "human": lambda bt: ("body", HUMAN_HEADS.get(bt, "heads_human_male")),
    "zombie": lambda bt: ("body_zombie", "heads_zombie"),
    "skeleton": lambda bt: ("body_skeleton", "heads_skeleton"),
}

# Undead marker bodies (undead pack, cropped to walk sheets under ULPC/undead/):
# full body+FACE sprites that REPLACE body+head when a marker is on;
# wardrobe still composites over. Gore/undead -> the sheet is CC-BY-SA.
MARKER_BODIES = ULPC / "undead"

# Whole figures a game draws of its own: complete
# walk sheets that stand in for body, head and wardrobe. They are tracked in the
# repository under assets/generated/characters beside a manifest that binds each
# sheet's bytes to its credits. A marker body whose name starts with
# DRAWN_PREFIX is read from here; the service can point elsewhere with
# LPC_DRAWN_FIGURES_ROOT.
DRAWN_FIGURES = Path(
    os.environ.get(
        "LPC_DRAWN_FIGURES_ROOT",
        PKG.parent.parent / "assets" / "generated" / "characters",
    )
)
DRAWN_PREFIX = "drawn_"
DRAWN_MANIFEST_NAME = "manifest.json"

# Optional wardrobe/marker slots, in no particular order (z-sort handles layering)
SLOTS = ["feet", "legs", "torso", "hair", "headwear"]

_DEF_CACHE: dict[str, tuple[bytes, dict]] = {}
STEM_RE = re.compile(r"^[A-Za-z0-9_]+$")
VARIANT_RE = re.compile(r"^[A-Za-z0-9 _-]*$")

ALLOWED_ROSTER_SKIPS = {
    "survivor-male-light-runner",
    "survivor-male-amber-runner",
    "survivor-male-brown-runner",
    "survivor-male-black-runner",
}


def _load_def_snapshot(stem: str) -> tuple[bytes, dict]:
    if not isinstance(stem, str) or STEM_RE.fullmatch(stem) is None:
        raise ProvenanceError("invalid sheet-definition stem")
    own = game_parts.definition(stem)
    if own is not None:
        return json.dumps(own, sort_keys=True).encode(), own
    content = (DEFS / f"{stem}.json").read_bytes()
    cached = _DEF_CACHE.get(stem)
    if cached is None or cached[0] != content:
        parsed = json.loads(content)
        if not isinstance(parsed, dict):
            raise ProvenanceError(f"{stem} sheet definition is not an object")
        cached = (content, parsed)
        _DEF_CACHE[stem] = cached
    return cached


def load_def(stem: str) -> dict:
    """Return a caller-safe definition copy backed by the exact cached bytes."""
    return deepcopy(_load_def_snapshot(stem)[1])


def template_value(
    defn: dict, name: str, body: str, *, head: str | None = None, expression: str | None = None
) -> str:
    replacements = defn.get("replace_in_path", {}).get(name, {})
    if name == "head":
        key = head or HEAD_REPLACE_KEYS.get(body, "Human_male")
        return replacements.get(key, HEAD_TEMPLATE_DEFAULTS.get(body, "male"))
    if name == "expression":
        return replacements.get(expression or "none", "default")
    return replacements.get("none", "")


def resolve_prefix_template(defn: dict, prefix: str, body: str, **chosen: str | None) -> str:
    for name in ("head", "expression"):
        prefix = prefix.replace("${" + name + "}", template_value(defn, name, body, **chosen))
    return prefix


class ProvenanceError(ValueError):
    """A selected source cannot be distributed with closed provenance."""


def _safe_relative_path(value: str, *, label: str) -> str:
    """Return a canonical POSIX relative path or fail closed.

    Credit selectors are data, not filesystem access, but canonicalizing them
    prevents two spellings from creating an ambiguous longest-prefix match.
    """
    if not isinstance(value, str) or not value or "\\" in value:
        raise ProvenanceError(f"{label} is not a non-empty POSIX path")
    parts = value.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise ProvenanceError(f"{label} is not a canonical relative path: {value!r}")
    return "/".join(parts)


def _credit_match_path(layer_path: str) -> str:
    """Map a sheet path to the path vocabulary used by credits[].

    ULPC stores rendered animation files under an inserted `walk/` directory,
    while credit selectors name the underlying source path. For example,
    `body/wound/walk/ribs.png` is credited as `body/wound/ribs.png`.
    """
    parts = _safe_relative_path(layer_path, label="selected layer path").split("/")
    animations = {"walk", *(name for name, _, _ in MOVES)}
    if len(parts) >= 2 and parts[-2] in animations:
        del parts[-2]
    elif len(parts) >= 2 and parts[-1].removesuffix(".png") in animations:
        parts[-2] += ".png"
        parts.pop()
    return "/".join(parts)


def validated_credit(raw: dict, *, stem: str, index: int) -> dict:
    """Copy the upstream credit record after validating distribution fields."""
    if not isinstance(raw, dict):
        raise ProvenanceError(f"{stem} credits[{index}] is not an object")
    selector = _safe_relative_path(raw.get("file"), label=f"{stem} credits[{index}].file")
    copied = deepcopy(raw)
    copied["file"] = selector
    for field in ("authors", "licenses", "urls"):
        values = copied.get(field)
        if field == "urls" and values == []:
            copied["urls"] = [ULPC_REPOSITORY_URL]
            values = copied["urls"]
        if not isinstance(values, list) or not values:
            raise ProvenanceError(f"{stem} credit {selector!r} has invalid {field}")
        if any(not isinstance(value, str) or not value.strip() for value in values):
            raise ProvenanceError(f"{stem} credit {selector!r} has invalid {field}")
    copied["urls"] = [re.sub(r"^(https?):/(?!/)", r"\1://", url) for url in copied["urls"]]
    for url in copied["urls"]:
        parsed_url = urllib.parse.urlsplit(url)
        if parsed_url.scheme not in ("http", "https") or not parsed_url.netloc:
            raise ProvenanceError(f"{stem} credit {selector!r} has invalid absolute URL")
    unknown = set(copied["licenses"]) - KNOWN_LICENSES
    if unknown:
        raise ProvenanceError(
            f"{stem} credit {selector!r} has unsupported licenses: {sorted(unknown)}"
        )
    return copied


def _elect_license(licenses: list[str]) -> tuple[str, bool]:
    """Elect one offered grant deterministically and report its SA obligation."""
    offered = set(licenses)
    for license_name in ATTRIB_ONLY_ORDER:
        if license_name in offered:
            return license_name, False
    for license_name in SHARE_ALIKE_ORDER:
        if license_name in offered:
            return license_name, True
    raise ProvenanceError(f"no supported license grant in {sorted(offered)}")


def _digest_record(content: bytes) -> dict:
    return {
        "sha256": hashlib.sha256(content).hexdigest(),
        "byteLength": len(content),
    }


def artifact_license_of(elected_licenses: list[str]) -> str:
    """Return the governing artifact license or reject incompatible copyleft."""
    copyleft = sorted(set(elected_licenses) & set(SHARE_ALIKE_ORDER))
    if set(copyleft) == BY_SA_VERSIONS:
        return "CC-BY-SA 4.0"
    if len(copyleft) > 1:
        raise ProvenanceError(
            "selected layers elect incompatible copyleft grants: " + ", ".join(copyleft)
        )
    return copyleft[0] if copyleft else "attribution-only"


def _sheets_of(stem: str) -> Path:
    """The folder a part's sheets are in: the library's, or the game's."""
    own = game_parts.sheets()
    return own if own is not None and game_parts.definition(stem) else SHEETS


def _listed_path(stem: str, path: Path) -> str:
    """How a sheet is named in the lineage of a figure."""
    root = _sheets_of(stem)
    try:
        relative = path.relative_to(root).as_posix()
    except ValueError as error:
        raise ProvenanceError(f"selected layer escapes spritesheets root: {path}") from error
    return relative if root == SHEETS else f"game/{relative}"


def resolve_layer_provenance(
    stem: str,
    path: Path,
    z_position: int,
    selected_bytes: bytes | None = None,
) -> dict:
    """Bind one selected sheet file to its exact applicable credit record(s).

    Only credits from the selected definition participate. Longest-prefix
    matching chooses a body/color-specific record over a definition-wide one;
    Duplicate equally-specific records are rejected: without an explicit data
    model the compositor cannot safely infer whether they are cumulative grants
    or alternatives.
    """
    relative = _listed_path(stem, path)
    match_path = _credit_match_path(path.relative_to(_sheets_of(stem)).as_posix())
    definition_bytes, definition = _load_def_snapshot(stem)
    credits = definition.get("credits")
    if not isinstance(credits, list) or not credits:
        raise ProvenanceError(f"{stem} has no credit records")

    candidates: list[dict] = []
    for index, raw in enumerate(credits):
        if not isinstance(raw, dict):
            raise ProvenanceError(f"{stem} credits[{index}] is not an object")
        selector = _safe_relative_path(raw.get("file"), label=f"{stem} credits[{index}].file")
        if match_path == selector or match_path.startswith(selector + "/"):
            candidates.append(validated_credit(raw, stem=stem, index=index))
    if not candidates:
        raise ProvenanceError(f"{stem} has no credit for selected layer {relative}")

    specificity = max(len(credit["file"].split("/")) for credit in candidates)
    applicable = [credit for credit in candidates if len(credit["file"].split("/")) == specificity]
    selectors = {credit["file"] for credit in applicable}
    if len(selectors) != 1:
        raise ProvenanceError(
            f"{stem} has ambiguous credits for selected layer {relative}: {sorted(selectors)}"
        )
    if len(applicable) != 1:
        raise ProvenanceError(
            f"{stem} has duplicate ambiguous credit records for selected layer {relative}"
        )

    resolved_credits = []
    forces_share_alike = False
    for credit in applicable:
        elected, is_share_alike = _elect_license(credit["licenses"])
        resolved_credits.append({**credit, "electedLicense": elected})
        forces_share_alike = forces_share_alike or is_share_alike
    return {
        "selectedPath": relative,
        "selectedArtifact": _digest_record(
            selected_bytes if selected_bytes is not None else path.read_bytes()
        ),
        "definition": (
            f"game/{stem}" if game_parts.definition(stem) else f"sheet_definitions/{stem}.json"
        ),
        "definitionArtifact": _digest_record(definition_bytes),
        "zPosition": int(z_position),
        "creditSelector": next(iter(selectors)),
        "credits": resolved_credits,
        "forcesShareAlike": forces_share_alike,
    }


def _manifest_digest(value: object, *, label: str) -> dict:
    if not isinstance(value, dict) or set(value) != {"sha256", "byteLength"}:
        raise ProvenanceError(f"{label} digest record has unexpected fields")
    digest = value.get("sha256")
    length = value.get("byteLength")
    if not isinstance(digest, str) or re.fullmatch(r"[0-9a-f]{64}", digest) is None:
        raise ProvenanceError(f"{label} has invalid sha256")
    if not isinstance(length, int) or isinstance(length, bool) or length < 1:
        raise ProvenanceError(f"{label} has invalid byteLength")
    return {"sha256": digest, "byteLength": length}


def _verify_marker_manifest(marker_body: str, path: Path, selected_bytes: bytes) -> dict:
    """Verify one marker against the exact raw-to-crop preprocessing authority."""
    expected_raw = MARKER_RAW_IDENTITIES.get(marker_body)
    if expected_raw is None:
        raise ProvenanceError(f"unknown marker-body provenance: {marker_body}")
    expected_name = f"{marker_body}.png"
    if path.name != expected_name or path.parent != MARKER_BODIES:
        raise ProvenanceError(f"marker body path is not the declared output: {path}")
    try:
        marker_root = MARKER_BODIES.resolve(strict=True)
        marker_root.relative_to(ULPC.resolve(strict=True))
        resolved_path = path.resolve(strict=True)
        resolved_path.relative_to(marker_root)
    except (FileNotFoundError, ValueError) as error:
        raise ProvenanceError(f"marker body escapes marker root: {path}") from error

    manifest_path = MARKER_BODIES / "manifest.json"
    manifest_bytes = manifest_path.read_bytes()
    try:
        manifest = json.loads(manifest_bytes)
    except (UnicodeError, json.JSONDecodeError) as error:
        raise ProvenanceError("marker manifest is not valid JSON") from error
    if not isinstance(manifest, dict) or set(manifest) != {
        "schemaVersion",
        "originUrl",
        "tool",
        "noticeClosure",
        "entries",
    }:
        raise ProvenanceError("marker manifest has unexpected fields")
    if manifest.get("schemaVersion") != 1 or manifest.get("originUrl") != MARKER_BODY_URL:
        raise ProvenanceError("marker manifest authority does not match the declared pack")

    tool = manifest.get("tool")
    if not isinstance(tool, dict) or set(tool) != {
        "file",
        "version",
        "sha256",
        "byteLength",
    }:
        raise ProvenanceError("marker manifest tool record has unexpected fields")
    tool_digest = _manifest_digest(
        {"sha256": tool.get("sha256"), "byteLength": tool.get("byteLength")},
        label="marker processor",
    )
    processor_bytes = MARKER_PROCESSOR.read_bytes()
    if (
        tool.get("file") != MARKER_PROCESSOR.name
        or tool.get("version") != MARKER_PROCESSOR_VERSION
        or tool_digest != _digest_record(processor_bytes)
    ):
        raise ProvenanceError("marker processor bytes/version do not match the manifest")

    notices = manifest.get("noticeClosure")
    if not isinstance(notices, list) or len(notices) != len(MARKER_NOTICE_PATHS):
        raise ProvenanceError("marker manifest notice closure is incomplete")
    verified_notices = []
    for expected_notice, notice in zip(MARKER_NOTICE_PATHS, notices, strict=True):
        if not isinstance(notice, dict) or set(notice) != {
            "path",
            "sha256",
            "byteLength",
        }:
            raise ProvenanceError("marker notice record has unexpected fields")
        notice_digest = _manifest_digest(
            {"sha256": notice.get("sha256"), "byteLength": notice.get("byteLength")},
            label=f"marker notice {expected_notice}",
        )
        notice_bytes = (ULPC / expected_notice).read_bytes()
        if notice.get("path") != expected_notice or notice_digest != _digest_record(notice_bytes):
            raise ProvenanceError(f"marker notice bytes do not match {expected_notice}")
        verified_notices.append({"path": expected_notice, **notice_digest})

    entries = manifest.get("entries")
    if not isinstance(entries, list) or len(entries) != len(MARKER_RAW_IDENTITIES):
        raise ProvenanceError("marker manifest entry closure is incomplete")
    selected_entry = None
    for expected_slug, entry in zip(MARKER_RAW_IDENTITIES, entries, strict=True):
        if not isinstance(entry, dict) or set(entry) != {"slug", "raw", "crop", "output"}:
            raise ProvenanceError("marker manifest entry has unexpected fields")
        raw = entry.get("raw")
        output = entry.get("output")
        if not isinstance(raw, dict) or set(raw) != {"file", "sha256", "byteLength"}:
            raise ProvenanceError("marker raw record has unexpected fields")
        if not isinstance(output, dict) or set(output) != {"file", "sha256", "byteLength"}:
            raise ProvenanceError("marker output record has unexpected fields")
        raw_digest = _manifest_digest(
            {"sha256": raw.get("sha256"), "byteLength": raw.get("byteLength")},
            label=f"marker raw {expected_slug}",
        )
        output_digest = _manifest_digest(
            {"sha256": output.get("sha256"), "byteLength": output.get("byteLength")},
            label=f"marker output {expected_slug}",
        )
        expected_entry_raw = MARKER_RAW_IDENTITIES[expected_slug]
        if (
            entry.get("slug") != expected_slug
            or raw.get("file") != expected_entry_raw
            or entry.get("crop") != MARKER_CROP
            or output.get("file") != f"{expected_slug}.png"
        ):
            raise ProvenanceError(f"marker manifest identity mismatch for {expected_slug}")
        raw_path = ULPC.parent / "undead lpc pack" / expected_entry_raw
        if raw_path.exists() and raw_digest != _digest_record(raw_path.read_bytes()):
            raise ProvenanceError(f"marker raw bytes do not match {expected_slug}")
        if expected_slug == marker_body:
            if output_digest != _digest_record(selected_bytes):
                raise ProvenanceError(f"marker output bytes do not match {marker_body}")
            selected_entry = {
                "slug": expected_slug,
                "raw": {"file": expected_entry_raw, **raw_digest},
                "crop": list(MARKER_CROP),
                "output": {"file": f"{expected_slug}.png", **output_digest},
            }
    if selected_entry is None:
        raise ProvenanceError(f"marker manifest does not contain {marker_body}")
    return {
        "manifestArtifact": _digest_record(manifest_bytes),
        "tool": {"file": MARKER_PROCESSOR.name, "version": MARKER_PROCESSOR_VERSION, **tool_digest},
        "noticeClosure": verified_notices,
        "entry": selected_entry,
    }


def resolve_marker_provenance(
    marker_body: str,
    path: Path,
    selected_bytes: bytes | None = None,
) -> dict:
    """Return checked raw-to-output provenance for one processed marker input."""
    content = selected_bytes if selected_bytes is not None else path.read_bytes()
    preprocessing = _verify_marker_manifest(marker_body, path, content)
    try:
        relative = path.relative_to(ULPC).as_posix()
    except ValueError as error:
        raise ProvenanceError(f"marker body escapes LPC asset root: {path}") from error
    return {
        "selectedPath": relative,
        "selectedArtifact": _digest_record(content),
        "definition": None,
        "definitionArtifact": None,
        "preprocessing": preprocessing,
        "provenanceBasis": "Exact checked raw-to-crop preprocessing manifest.",
        "zPosition": 0,
        "creditSelector": "undead lpc pack",
        "credits": [
            {
                "file": "undead lpc pack",
                "notes": "Flattened ULPC composite; processed marker bytes are bound directly.",
                "authors": [
                    "Sorthen (compositor)",
                    "ULPC contributors per generator CREDITS.csv",
                ],
                "licenses": ["CC-BY-SA 3.0"],
                "urls": [MARKER_BODY_URL],
                "electedLicense": "CC-BY-SA 3.0",
            }
        ],
        "forcesShareAlike": True,
    }


def _drawn_manifest_entries() -> tuple[bytes, dict[str, dict]]:
    manifest_path = DRAWN_FIGURES / DRAWN_MANIFEST_NAME
    try:
        manifest_bytes = manifest_path.read_bytes()
        manifest = json.loads(manifest_bytes)
    except (OSError, ValueError, UnicodeError) as error:
        raise ProvenanceError("drawn figure manifest is missing or unreadable") from error
    if not isinstance(manifest, dict) or manifest.get("schemaVersion") != 1:
        raise ProvenanceError("drawn figure manifest has an unsupported schema")
    entries = manifest.get("entries")
    if not isinstance(entries, list) or not entries:
        raise ProvenanceError("drawn figure manifest has no entries")
    by_slug: dict[str, dict] = {}
    for entry in entries:
        slug = entry.get("slug") if isinstance(entry, dict) else None
        if (
            not isinstance(slug, str)
            or STEM_RE.fullmatch(slug) is None
            or not slug.startswith(DRAWN_PREFIX)
            or slug in by_slug
        ):
            raise ProvenanceError("drawn figure manifest has an invalid or repeated slug")
        by_slug[slug] = entry
    return manifest_bytes, by_slug


def resolve_drawn_provenance(
    marker_body: str,
    path: Path,
    selected_bytes: bytes | None = None,
) -> dict:
    """Return checked provenance for one whole figure drawn for this game."""
    if STEM_RE.fullmatch(marker_body) is None or not marker_body.startswith(DRAWN_PREFIX):
        raise ProvenanceError(f"unknown drawn figure: {marker_body}")
    if path.name != f"{marker_body}.png" or path.parent != DRAWN_FIGURES:
        raise ProvenanceError(f"drawn figure path does not match {marker_body}")
    try:
        root = DRAWN_FIGURES.resolve(strict=True)
        path.resolve(strict=True).relative_to(root)
    except (OSError, ValueError) as error:
        raise ProvenanceError(f"drawn figure escapes its root: {path}") from error
    content = selected_bytes if selected_bytes is not None else path.read_bytes()
    manifest_bytes, by_slug = _drawn_manifest_entries()
    entry = by_slug.get(marker_body)
    if entry is None:
        raise ProvenanceError(f"drawn figure manifest does not contain {marker_body}")
    expected = _manifest_digest(entry.get("output"), label=f"drawn figure {marker_body}")
    if _digest_record(content) != expected:
        raise ProvenanceError(f"drawn figure bytes do not match {marker_body}")
    raw_credits = entry.get("credits")
    if not isinstance(raw_credits, list) or not raw_credits:
        raise ProvenanceError(f"drawn figure {marker_body} has no credits")
    credits = []
    forces_share_alike = False
    for index, raw in enumerate(raw_credits):
        credit = validated_credit(raw, stem=marker_body, index=index)
        elected, is_share_alike = _elect_license(credit["licenses"])
        credits.append({**credit, "electedLicense": elected})
        forces_share_alike = forces_share_alike or is_share_alike
    return {
        "selectedPath": f"generated/characters/{marker_body}.png",
        "selectedArtifact": _digest_record(content),
        "definition": None,
        "definitionArtifact": None,
        "preprocessing": {"manifestArtifact": _digest_record(manifest_bytes)},
        "provenanceBasis": "Tracked figure bound to its credits by the checked manifest.",
        "zPosition": 0,
        "creditSelector": "generated/characters",
        "credits": credits,
        "forcesShareAlike": forces_share_alike,
    }


def _drawn_readiness_failures() -> list[str]:
    try:
        _, by_slug = _drawn_manifest_entries()
    except ProvenanceError:
        return ["invalid drawn figure manifest"]
    failures = []
    for slug in by_slug:
        figure_path = DRAWN_FIGURES / f"{slug}.png"
        try:
            resolve_drawn_provenance(slug, figure_path)
        except (OSError, ProvenanceError):
            failures.append(f"invalid drawn figure {slug}")
    return failures


def compositor_readiness() -> dict:
    """Offline asset/definition/marker gate used by service readiness."""
    failures: list[str] = []
    for directory, label in ((SHEETS, "spritesheets"), (DEFS, "sheet definitions")):
        if not directory.is_dir():
            failures.append(f"missing {label}")
    for stem in ("body", "heads_human_male", "heads_human_female"):
        try:
            _load_def_snapshot(stem)
        except (OSError, ValueError, json.JSONDecodeError, UnicodeError):
            failures.append(f"invalid definition {stem}")
    # A game with no figures of its own says so; any other one has to have their figures whole.
    if os.environ.get("AVATAR_MARKER_BODIES", "true") != "false":
        try:
            first_marker = next(iter(MARKER_RAW_IDENTITIES))
            first_path = MARKER_BODIES / f"{first_marker}.png"
            _verify_marker_manifest(first_marker, first_path, first_path.read_bytes())
            marker_manifest = json.loads((MARKER_BODIES / "manifest.json").read_bytes())
            output_by_slug = {entry["slug"]: entry["output"] for entry in marker_manifest["entries"]}
            marker_root = MARKER_BODIES.resolve(strict=True)
            for marker_body in MARKER_RAW_IDENTITIES:
                marker_path = MARKER_BODIES / f"{marker_body}.png"
                marker_path.resolve(strict=True).relative_to(marker_root)
                if _digest_record(marker_path.read_bytes()) != {
                    "sha256": output_by_slug[marker_body]["sha256"],
                    "byteLength": output_by_slug[marker_body]["byteLength"],
                }:
                    failures.append(f"invalid marker {marker_body}")
        except (KeyError, OSError, TypeError, ValueError, ProvenanceError, json.JSONDecodeError):
            failures.append("invalid marker manifest")
        failures.extend(_drawn_readiness_failures())
    try:
        failures.extend(f"missing sheet {name}" for name in game_parts.missing_sheets())
    except (OSError, ValueError):
        failures.append("invalid character parts of the game")
    return {
        "schemaVersion": 1,
        "ok": not failures,
        "failures": failures,
    }


# Few clothes were drawn for a muscular body. It has the outline of the male one but for the arms and
# shoulders, so it wears the male cut of what has none of its own. packages/api/src/lpc-catalog.ts
# has the same rule.
WEARS_CUT_OF = {"muscular": "male"}
# Nobody drew a muscular body shooting or waving, so there the other body always stands in. It runs
# with its arms held another way: under such clothes the other body runs, or the arms would come out
# beside the sleeves.
LENT_MOVES = {"shoot", "emote"}
LENT_UNDER_CLOTHES = {"run"}


def resolve_item(stem: str, body: str, color: str) -> list[tuple[int, Path]] | None:
    """All layer_N sheets of a definition for a body type, or for the one whose clothes it can wear.
    Falls back to the first available color so palette gaps never drop items.
    Returns None if the item doesn't exist for this body type."""
    return _resolve_cut(stem, body, color) or (
        _resolve_cut(stem, WEARS_CUT_OF[body], color) if _borrows_cut(stem, body, color) else None
    )


def _borrows_cut(stem: str, body: str, color: str) -> bool:
    """A game says itself which bodies its own parts are for, and a body is nothing to wear."""
    if body not in WEARS_CUT_OF or game_parts.definition(stem) is not None:
        return False
    try:
        kind = _load_def_snapshot(stem)[1].get("type_name")
    except FileNotFoundError:
        return False
    return kind != "body" and _resolve_cut(stem, body, color) is None


def _resolve_cut(stem: str, body: str, color: str) -> list[tuple[int, Path]] | None:
    if not isinstance(color, str) or VARIANT_RE.fullmatch(color) is None:
        raise ProvenanceError("invalid variant token")
    try:
        _, d = _load_def_snapshot(stem)
    except FileNotFoundError:
        return None
    out: list[tuple[int, Path]] = []
    for key, layer in d.items():
        if not key.startswith("layer_"):
            continue
        prefix = layer.get(body)
        if not prefix:
            return None
        prefix = resolve_prefix_template(d, prefix, body)
        _safe_relative_path(prefix.rstrip("/"), label=f"{stem} layer path")
        root = _sheets_of(stem)
        base = root / prefix
        if layer.get("custom_animation") != WHEELCHAIR:
            base /= "walk"
        # Definitions such as wound_ribs encode their only selectable filename
        # in `variants`; an empty appearance color means that declared default,
        # not the alphabetically first neighboring file in the shared folder.
        selected_color = color or next(iter(d.get("variants") or []), "")
        color_names = []
        if selected_color:
            color_names.append(selected_color)
            underscored = selected_color.replace(" ", "_")
            if underscored != selected_color:
                color_names.append(underscored)
        if d.get("match_body_color") and _shades_for(stem, color) is not None:
            color_names.append(game_parts.LIGHT)
        candidates = [*(base / f"{name}.png" for name in color_names), root / prefix / "walk.png"]
        chosen = next((c for c in candidates if c.exists()), None)
        if chosen is None and base.is_dir():
            pngs = sorted(base.glob("*.png"))
            chosen = pngs[0] if pngs else None
        if chosen is None:
            return None
        try:
            chosen.resolve().relative_to(root.resolve())
        except ValueError as error:
            raise ProvenanceError(f"{stem} selected sheet escapes spritesheets root") from error
        out.append((int(layer.get("zPos", 50)), chosen))
    return out or None


def composite_layers(
    layers: list[tuple[int, Path]], stem: str | None = None, color: str = ""
) -> Image.Image:
    """Composite resolved LPC layer sheets into one 576x256 atlas."""
    comp = Image.new("RGBA", (576, 256), (0, 0, 0, 0))
    for _, p in sorted(layers, key=lambda t: t[0]):
        im = Image.open(p).convert("RGBA")
        comp.alpha_composite(im if stem is None else _in_skin(im, stem, p, color))
    return comp


@functools.lru_cache(maxsize=64)
def _library_shades(light: Path, other: Path) -> tuple[str, ...] | None:
    """The six shades of a skin of the library's, read off two of its bodies."""
    if not other.is_file():
        return None
    pair = [Image.open(path).convert("RGB").tobytes() for path in (light, other)]
    pixels = [[band[at : at + 3] for at in range(0, len(band), 3)] for band in pair]
    shades = {f"#{a.hex()}": f"#{b.hex()}" for a, b in zip(*pixels, strict=True)}
    found = tuple(shades.get(shade, "") for shade in game_parts.LIGHT_SHADES)
    return found if all(found) else None


def _shades_for(stem: str, skin: str) -> tuple[str, ...] | None:
    """What to draw the light skin of a part in, where nobody drew it in this one: a skin of the
    game's on any part, and any skin on a part of the game's."""
    own = game_parts.catalog()["skins"].get(skin)
    if own is not None:
        return tuple(own["shades"])
    if game_parts.definition(stem) is None or skin == game_parts.LIGHT:
        return None
    walk = SHEETS / "body" / "bodies" / "male" / "walk"
    return _library_shades(walk / "light.png", walk / f"{skin}.png")


def _in_skin(image: Image.Image, stem: str, path: Path, skin: str) -> Image.Image:
    if path.stem != game_parts.LIGHT or skin == game_parts.LIGHT or not _match_body_color(stem):
        return image
    shades = _shades_for(stem, skin)
    return image if shades is None else game_parts.in_shades(image, shades)


def _match_body_color(stem: str) -> bool:
    """True if the def recolors to the body's skin tint (bodies/heads/ears/faces)."""
    try:
        return bool(_load_def_snapshot(stem)[1].get("match_body_color"))
    except FileNotFoundError:
        return False


def _head_shifts(body: str, animation: str) -> list[list[tuple[int, int]]] | None:
    """Where the library's own head is in each frame of an animation. Everything on the head of
    somebody whose art only walks goes with it."""
    found = resolve_item(HUMAN_HEADS.get(body, "heads_human_male"), body, game_parts.LIGHT)
    if not found:
        return None
    walk = found[0][1]
    moving = _animated(walk, animation)
    return game_parts.head_shifts(walk, moving) if moving.is_file() else None


def _follows_head(stem: str) -> bool:
    own = game_parts.definition(stem)
    return bool(own and own["moves"] == "head")


def _goes_along(stem: str, animation: str) -> bool:
    """Whether a part of the game's without art for a move goes where the head goes. The trunk leans
    with it, but for a fall. Arms and legs go their own way."""
    own = game_parts.definition(stem)
    on_trunk = bool(own and own["moves"] == "trunk")
    return _follows_head(stem) or (on_trunk and animation not in {"hurt", "run"})


def _looks_own(app: dict, stems: list[str]) -> bool:
    """Whether a skin color or a build of the game's changes what is drawn."""
    if app.get("marker_body"):
        return False
    skin = app.get("skin", "light")
    own_skin = any(_match_body_color(stem) and _shades_for(stem, skin) for stem in stems)
    return own_skin or game_parts.build_of(app) is not None


def appearance_parts(app: dict) -> list[tuple[str, str, str]]:
    """Expand an appearance record into (label, stem, color) parts.
    Appearance schema (Increment 2 — data-driven, full ULPC):
      { body_type, body_base, skin, marker_body?,
        layers: { <typeName>: {stem, color} | null, ... },   # typeName-keyed map
        wounds: [stem | {stem,color}, ...] }
    Back-compat: if `layers` is absent, the legacy fixed top-level SLOTS
    (feet/legs/torso/hair/headwear) are read instead, so un-migrated rows work."""
    bt = app.get("body_type", "male")
    base = app.get("body_base", "human")
    skin = app.get("skin", "light")
    parts: list[tuple[str, str, str]] = []
    # A marker body supplies body+face itself (added in build_sheet); otherwise
    # use the standard tinted body + separate head.
    if not app.get("marker_body"):
        body_stem, head_stem = BODY_BASES[base](bt)
        parts += [
            ("body", body_stem, app.get("body_color", skin)),
            ("head", head_stem, skin),
        ]
    # Data-driven wardrobe: iterate the nested {typeName: {stem,color}|null} map.
    # `label` is only a problem-message tag; z-order is per-layer zPos (resolve_item).
    layers = app.get("layers")
    if isinstance(layers, dict):
        selections = [(tn, sel) for tn, sel in layers.items() if sel]
    else:
        selections = [(lbl, app[lbl]) for lbl in SLOTS if app.get(lbl)]
    # A build changes how the rest is drawn, and is no picture itself.
    selections = [(tn, sel) for tn, sel in selections if not game_parts.is_build(sel["stem"])]
    # A head of the library's lies over the plain one. One of the game's comes in its place.
    replaced = {tn for tn, sel in selections if game_parts.definition(sel["stem"])}
    parts = [part for part in parts if part[0] not in replaced]
    for label, item in selections:
        # match_body_color items follow the skin tint, not a chosen variant.
        color = skin if _match_body_color(item["stem"]) else item.get("color", "")
        parts.append((label, item["stem"], color))
    for w in app.get("wounds") or []:
        stem = w if isinstance(w, str) else w["stem"]
        color = "" if isinstance(w, str) else w.get("color", "")
        parts.append(("wound", stem, color))
    return parts


class Worn(NamedTuple):
    """What a sheet is of, for how it is drawn on somebody."""

    kind: str
    stem: str
    color: str


def _shape(
    sheet: Image.Image, build: dict | None, worn: Worn, body: str, animation: str
) -> Image.Image:
    """A finished sheet of one animation, on somebody of this build."""
    if build is None:
        return sheet
    shifts = [] if animation == "walk" else _head_shifts(body, animation)
    if shifts is None:
        shifts = [[(0, 0)] * (sheet.width // FRAME)] * (sheet.height // FRAME)
    on_head = game_parts.on_head(worn.kind, worn.stem)
    return game_parts.shaped(sheet, build, animation, on_head, shifts)


def _seated_build(build: dict | None) -> dict | None:
    """In a wheelchair their legs reach the same place, however long they are."""
    return build and {**build, "legs": 0}


def _has_wheels(stem: str) -> bool:
    try:
        definition = _load_def_snapshot(stem)[1]
    except FileNotFoundError:
        return False
    return definition.get("layer_1", {}).get("custom_animation") == WHEELCHAIR


def _frame(sheet: Image.Image, column: int, row: int) -> Image.Image:
    return sheet.crop(
        (column * FRAME, row * FRAME, (column + 1) * FRAME, (row + 1) * FRAME),
    )


def _moved(frame: Image.Image, right: int, down: int) -> Image.Image:
    out = Image.new("RGBA", frame.size, (0, 0, 0, 0))
    out.paste(frame, (right, down))
    return out


def _seated(walk: Image.Image, sit: Image.Image | None, row: int) -> Image.Image:
    """One layer of somebody on a chair. What was never drawn sitting is shown to the waist,
    and from the front also below it, where sitting looks most like standing."""
    if sit is not None:
        return _frame(sit, ON_CHAIR, row)
    standing = _frame(walk, 0, row)
    out = _moved(standing, *SEAT_SHIFTS[row])
    out.paste((0, 0, 0, 0), (0, WAIST, FRAME, FRAME))
    if row == 2:
        out.paste(standing.crop((0, WAIST, FRAME, FRAME)), (0, WAIST))
    return out


def _in_wheelchair(
    chair: list[tuple[int, Image.Image]], seated: list[tuple[int, Image.Image]], turn: int, row: int
) -> Image.Image:
    """Everybody's layers with the two halves of the chair among them."""
    comp = Image.new("RGBA", (FRAME, FRAME), (0, 0, 0, 0))
    halves = [(z, _frame(half, turn, row)) for z, half in chair]
    for _, frame in sorted([*halves, *seated], key=lambda layer: layer[0]):
        comp.alpha_composite(frame)
    return comp


def _sheet_provenance(sources: list[dict], used_paths: list[str], change: str) -> dict:
    elected = sorted({credit["electedLicense"] for source in sources for credit in source["credits"]})
    share_alike = any(source["forcesShareAlike"] for source in sources)
    return {
        "licenseClass": "share-alike" if share_alike else "attribution-only",
        "shareAlike": share_alike,
        "artifactLicense": artifact_license_of(elected),
        "electedLicenses": elected,
        "usedLayerPaths": used_paths,
        "sources": sources,
        "changeStatement": change,
    }


def build_sheet_with_provenance(
    app: dict,
) -> tuple[Image.Image | None, dict | None, list[str]]:
    """Composite an appearance and retain exact source/license lineage.

    Returns `(sheet | None, sheet_provenance | None, problems)`. Provenance
    contains public source facts only; the appearance record is deliberately
    never copied into it.
    """
    bt = app.get("body_type", "male")
    layers: list[tuple[int, Path, bytes, Worn]] = []
    used_paths: list[str] = []
    sources: list[dict] = []
    problems: list[str] = []
    parts = appearance_parts(app)
    build = game_parts.build_of(app)
    wheels = {stem for _, stem, _ in parts if _has_wheels(stem)}
    # Marker body (undead/gore) replaces body+head at the bottom of the stack.
    marker_body = app.get("marker_body")
    drawn = isinstance(marker_body, str) and marker_body.startswith(DRAWN_PREFIX)
    if drawn and STEM_RE.fullmatch(marker_body) is None:
        problems.append("marker_body (invalid name)")
    elif marker_body:
        mb_path = (DRAWN_FIGURES if drawn else MARKER_BODIES) / f"{marker_body}.png"
        if not mb_path.exists():
            problems.append(f"marker_body:{marker_body} (no sheet)")
        else:
            marker_bytes = mb_path.read_bytes()
            layers.append((0, mb_path, marker_bytes, Worn("marker_body", "", "")))
            try:
                if drawn:
                    source = resolve_drawn_provenance(marker_body, mb_path, marker_bytes)
                    used_paths.append(source["selectedPath"])
                else:
                    used_paths.append(mb_path.relative_to(ULPC).as_posix())
                    source = resolve_marker_provenance(marker_body, mb_path, marker_bytes)
                sources.append(source)
            except ProvenanceError as error:
                problems.append(f"marker_body:{marker_body} (provenance: {error})")
    chair_paths: set[Path] = set()
    for label, stem, color in parts:
        r = resolve_item(stem, bt, color)
        if r is None:
            problems.append(f"{label}:{stem} (no sheet for body '{bt}')")
            continue
        if stem in wheels:
            chair_paths.update(path for _, path in r)
        elif wheels:
            # Shoes that stand while the legs are bent look like somebody else's.
            r = [(z, _sat(path)) for z, path in r if _sat(path) != path or not _is_shoe(path, stem)]
        used_paths.extend(_listed_path(stem, p) for _, p in r)
        for z_position, path in r:
            try:
                selected_bytes = path.read_bytes()
                worn = Worn(stem if label == "wound" else label, stem, color)
                layers.append((z_position, path, selected_bytes, worn))
                sources.append(resolve_layer_provenance(stem, path, z_position, selected_bytes))
            except (OSError, ProvenanceError) as error:
                problems.append(f"{label}:{stem} (provenance: {error})")
    if problems:
        return None, None, problems
    drawn_layers: list[tuple[int, Path, Image.Image, Worn]] = []
    for z, p, content, worn in layers:
        im = Image.open(BytesIO(content)).convert("RGBA")
        if im.size != _size_of(p, chair_paths):
            problems.append(f"bad sheet {p} {im.size}")
            return None, None, problems
        drawn_layers.append((z, p, _in_skin(im, worn.stem, p, worn.color), worn))
    change = CHANGE_STATEMENT
    if _looks_own(app, [stem for _, stem, _ in parts]):
        change += OWN_LOOK_STATEMENT
    try:
        provenance = _sheet_provenance(sources, used_paths, change)
    except ProvenanceError as error:
        return None, None, [f"license provenance: {error}"]
    if wheels:
        chair = [(z, image) for z, p, image, _ in drawn_layers if p in chair_paths]
        build = _seated_build(build)
        rest = []
        for z, p, image, worn in drawn_layers:
            if p in chair_paths:
                continue
            sit = image if _is_sitting(p) else None
            if sit is None and _follows_head(worn.stem):
                shifts = _head_shifts(bt, "sit")
                sit = shifts and game_parts.follow(image, shifts)
            image = _shape(image, build, worn, bt, "sit" if _is_sitting(p) else "walk")
            rest.append((z, image, sit and _shape(sit, build, worn, bt, "sit")))
        return _rolling(chair, rest), provenance, problems
    comp = Image.new("RGBA", (576, 256), (0, 0, 0, 0))
    for _, _, image, worn in sorted(drawn_layers, key=lambda layer: layer[0]):
        comp.alpha_composite(_shape(image, build, worn, bt, "walk"))
    return convert(comp), provenance, problems


def _animated(walk: Path, animation: str) -> Path:
    """Where the same layer in the same colour is drawn for another animation."""
    if walk.name == "walk.png":
        return walk.with_name(f"{animation}.png")
    return walk.parent.with_name(animation) / walk.name


def _sat(walk: Path) -> Path:
    """A layer as it is drawn sitting, or as it stands when nobody drew that."""
    sit = _animated(walk, "sit")
    return sit if sit.is_file() else walk


def _is_shoe(path: Path, stem: str) -> bool:
    own = game_parts.definition(stem)
    return own["region"] == "feet" if own else path.is_relative_to(SHEETS / "feet")


def _is_sitting(path: Path) -> bool:
    return path.parent.name == "sit" or path.name == "sit.png"


def _size_of(path: Path, chair_paths: set[Path]) -> tuple[int, int]:
    if path in chair_paths:
        return (WHEEL_FRAMES * FRAME, 4 * FRAME)
    return ((ON_CHAIR + 1) * FRAME if _is_sitting(path) else 576, 4 * FRAME)


def _rolling(
    chair: list[tuple[int, Image.Image]],
    layers: list[tuple[int, Image.Image, Image.Image | None]],
) -> Image.Image:
    """The walk sheet of somebody in a wheelchair: still in the middle, the wheels turned a
    little on either side of it, as the game steps through them."""
    sheet = Image.new("RGBA", (3 * FRAME, 4 * FRAME), (0, 0, 0, 0))
    for out_row, row in enumerate(WA_ROWS):
        seated = [(z, _seated(walk, sit, row)) for z, walk, sit in layers]
        for column, turn in enumerate((1, 0, 1)):
            frame = _in_wheelchair(chair, seated, turn, row)
            sheet.alpha_composite(frame, (column * FRAME, out_row * FRAME))
    return sheet


def _stand_in(walk: Image.Image, frames: int, drops: tuple[int, ...]) -> Image.Image:
    """A layer's standing frame, once for every frame of an animation it wasn't drawn for."""
    sheet = Image.new("RGBA", (frames * FRAME, 4 * FRAME), (0, 0, 0, 0))
    for row in range(4):
        # Cut off below, or it would hang into the row under it.
        stand = walk.crop((0, row * FRAME, FRAME, (row + 1) * FRAME))
        for column in range(frames):
            drop = drops[column] if drops else 0
            sheet.alpha_composite(
                stand.crop((0, 0, FRAME, FRAME - drop)), (column * FRAME, row * FRAME + drop)
            )
    return sheet


def _pieces(mask: Image.Image) -> list[list[tuple[int, int]]]:
    """The pixels of a mask, one list for all that hang together by more than a corner."""
    pixels = mask.load()
    left = {(x, y) for y in range(mask.height) for x in range(mask.width) if pixels[x, y]}
    pieces = []
    while left:
        edge, piece = [left.pop()], []
        while edge:
            x, y = edge.pop()
            piece.append((x, y))
            around = {(x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)} & left
            left -= around
            edge += around
        pieces.append(piece)
    return pieces


def _may_leave_scraps(worn: Worn) -> bool:
    """A game sees to its own parts, and what is on the head never leaves it."""
    kind = worn.kind
    stays = kind in game_parts.ON_HEAD or kind.split("_")[0] in STANDS_OUT
    return not stays and game_parts.definition(worn.stem) is None


def _without_scraps(layer: Image.Image, figure: Image.Image) -> Image.Image:
    """Clothes that go along with somebody, without the bits that end up beside them."""
    alpha, on = layer.getchannel("A"), figure.load()
    for top in range(0, layer.height, FRAME):
        for left in range(0, layer.width, FRAME):
            for piece in _pieces(alpha.crop((left, top, left + FRAME, top + FRAME))):
                touching = sum(on[left + x, top + y] > 0 for x, y in piece)
                if len(piece) <= SCRAP and touching * 4 < len(piece):
                    for x, y in piece:
                        alpha.putpixel((left + x, top + y), 0)
    layer = layer.copy()
    layer.putalpha(alpha)
    return layer


def _lying(figure: Image.Image, frames: int) -> Image.Image:
    """Somebody whose clothes have no art for falling tips over sideways."""
    sheet = Image.new("RGBA", (frames * FRAME, FRAME), (0, 0, 0, 0))
    tipped = figure.rotate(-90)
    for column in range(frames):
        if column < 2:
            sheet.alpha_composite(figure, (column * FRAME, 0))
        else:
            sheet.alpha_composite(tipped.crop((0, 0, FRAME, FRAME - 14)), (column * FRAME, 14))
    return sheet


def _running(walk: Image.Image) -> Image.Image:
    """What has no art for running and is worn round the trunk goes along with it."""
    sheet = Image.new("RGBA", (len(RUN_BOB) * FRAME, 4 * FRAME), (0, 0, 0, 0))
    for row, lean in enumerate(RUN_LEAN):
        for column, bob in enumerate(RUN_BOB):
            frame = _moved(_frame(walk, 0, row), lean, bob)
            sheet.paste(frame, (column * FRAME, row * FRAME))
    return sheet


def _face_layers(app: dict, definition: str, eyes: str) -> list[tuple[str, int, Path]] | None:
    """What of a face is drawn in place of their own: the face, and the eyes that go with it.
    None when it was never drawn for this head or this skin."""
    body = app.get("body_type", "male")
    worn = app.get("layers") if isinstance(app.get("layers"), dict) else {}
    head = (worn.get("head") or {}).get("stem")
    if app.get("body_base", "human") != "human" or (
        head and "human" not in _load_def_snapshot(head)[1].get("tags", [])
    ):
        return None
    chosen = {"head": head and head.removeprefix("heads_").capitalize(), "expression": eyes}

    def path_of(stem: str, color: str) -> tuple[str, int, Path] | None:
        try:
            layer = (defn := _load_def_snapshot(stem)[1])["layer_1"]
        except FileNotFoundError:
            return None
        prefix = layer.get(body)
        if not prefix or not isinstance(color, str) or VARIANT_RE.fullmatch(color) is None:
            return None
        prefix = resolve_prefix_template(defn, prefix, body, **chosen)
        _safe_relative_path(prefix.rstrip("/"), label=f"{stem} layer path")
        walk = _sheets_of(stem) / prefix / "walk"
        path = walk / f"{color.replace(' ', '_')}.png"
        if not path.is_file() and _match_body_color(stem) and _shades_for(stem, color):
            path = walk / f"{game_parts.LIGHT}.png"
        return (stem, int(layer.get("zPos", 50)), path) if path.is_file() else None

    face = path_of(definition, app.get("skin", "light"))
    if face is None:
        return None
    tinted = worn.get("eye_color")
    eye = path_of(tinted["stem"], tinted.get("color", "")) if tinted else None
    return [face, eye] if eye else [face]


def _rides_along(worn: Worn) -> bool:
    own = game_parts.definition(worn.stem)
    return own["moves"] != "limbs" if own else worn.kind in RIDES_ALONG


# A face of their own goes when another one comes, and the eyes with it.
OWN_FACE = {"expression", "expression_crying", "eye_color", "eyes"}


def build_moves_with_provenance(
    app: dict,
) -> tuple[Image.Image | None, dict | None, list[str]]:
    """Everything a figure can do besides walk (`MOVES`), and its faces (`FACES`), with the
    same answers as `build_sheet_with_provenance`. Figures drawn whole have walking art only."""
    if app.get("marker_body"):
        return None, None, ["marker_body (walks only)"]
    body = app.get("body_type", "male")
    build = game_parts.build_of(app)
    skin = app.get("skin", "light")
    parts: list[tuple[int, Worn, Path]] = []
    chair_parts: list[tuple[int, str, Path]] = []
    problems: list[str] = []
    for label, stem, color in appearance_parts(app):
        resolved = resolve_item(stem, body, color)
        if resolved is None:
            problems.append(f"{label}:{stem} (no sheet for body '{body}')")
            continue
        if _has_wheels(stem):
            chair_parts += [(z_position, stem, path) for z_position, path in resolved]
            continue
        kind = stem if label == "wound" else label
        parts += [(z_position, Worn(kind, stem, color), path) for z_position, path in resolved]
    if problems:
        return None, None, problems
    parts.sort(key=lambda part: part[0])
    sources: list[dict] = []
    used_paths: list[str] = []
    borrows = any(_borrows_cut(worn.stem, body, worn.color) for _, worn, _ in parts)

    def read(stem: str, z_position: int, path: Path, size: tuple[int, int]) -> Image.Image | None:
        if not path.is_file():
            return None
        content = path.read_bytes()
        image = Image.open(BytesIO(content)).convert("RGBA")
        if image.size != size:
            return None
        relative = _listed_path(stem, path)
        if relative not in used_paths:
            used_paths.append(relative)
            sources.append(resolve_layer_provenance(stem, path, z_position, content))
        return _in_skin(image, stem, path, skin)

    def read_move(
        worn: Worn, z_position: int, path: Path, walk: Image.Image, animation: str, frames: int, rows: int
    ) -> Image.Image | None:
        """A layer as it is drawn for a move, or as it goes along with their head."""
        size = (frames * FRAME, rows * FRAME)
        is_lent = animation in LENT_MOVES or (borrows and animation in LENT_UNDER_CLOTHES)
        if is_lent and body in WEARS_CUT_OF:
            # Clothes of the muscular body's own come in the cut of the body that is lent.
            lent = resolve_item(worn.stem, WEARS_CUT_OF[body], worn.color)
            path = dict(lent or []).get(z_position, path)
        drawn = read(worn.stem, z_position, _animated(path, animation), size)
        if drawn is None and _goes_along(worn.stem, animation):
            shifts = _head_shifts(body, animation)
            return shifts and game_parts.follow(walk, shifts)
        return drawn

    sheet = Image.new("RGBA", (MOVES_COLS * FRAME, MOVES_ROWS * FRAME), (0, 0, 0, 0))
    try:
        walks = [read(worn.stem, z, path, (576, 256)) for z, worn, path in parts]
        wheels = (WHEEL_FRAMES * FRAME, 4 * FRAME)
        chair = [(z, read(stem, z, path, wheels)) for z, stem, path in chair_parts]
        if any(walk is None for walk in [*walks, *(half for _, half in chair)]):
            return None, None, ["bad walk sheet"]
        standing = Image.new("RGBA", (FRAME, FRAME), (0, 0, 0, 0))
        shaped_walks = [
            _shape(walk, build, worn, body, "walk")
            for walk, (_, worn, _) in zip(walks, parts, strict=True)
        ]
        for walk in shaped_walks:
            standing.alpha_composite(walk.crop((0, 2 * FRAME, FRAME, 3 * FRAME)))
        seated: list[list[tuple[int, Image.Image]]] = [[] for _ in range(4)]
        if chair:
            for (z, worn, path), walk in zip(parts, walks, strict=True):
                sit = read_move(worn, z, path, walk, "sit", ON_CHAIR + 1, 4)
                if sit is None and _is_shoe(path, worn.stem):
                    continue
                walk = _shape(walk, _seated_build(build), worn, body, "walk")
                sit = sit and _shape(sit, _seated_build(build), worn, body, "sit")
                for row in range(4):
                    seated[row].append((z, _seated(walk, sit, row)))
        top = 0
        for animation, frames, turns in MOVES:
            size = (frames * FRAME, (4 if turns else 1) * FRAME)
            layers = [
                read_move(worn, z, path, walk, animation, frames, size[1] // FRAME)
                for (z, worn, path), walk in zip(parts, walks, strict=True)
            ]
            # Out of a wheelchair, and while they fall out of it, their legs are their own.
            shape = _seated_build(build) if chair and animation != "hurt" else build
            comp = Image.new("RGBA", size, (0, 0, 0, 0))
            if not turns and any(layer is None for layer in layers):
                comp = _lying(standing, frames)
            elif animation == "run" and any(
                layer is None and not _rides_along(worn)
                for layer, (_, worn, _) in zip(layers, parts, strict=True)
            ):
                # Somebody whose clothes can't run walks faster.
                for walk in shaped_walks:
                    comp.alpha_composite(walk.crop((FRAME, 0, 9 * FRAME, 4 * FRAME)))
            else:
                drops = SIT_DROP if animation == "sit" else ()
                shifts = _head_shifts(body, animation) if animation in SELDOM_DRAWN else None
                figure = Image.new("L", size, 0)
                for layer, walk, (_, worn, _) in zip(layers, walks, parts, strict=True):
                    if shifts and worn.kind == "body":
                        layer = layer or game_parts.follow(walk, shifts)
                    if shifts and layer:
                        figure = ImageChops.lighter(figure, layer.getchannel("A"))
                for layer, walk, (_, worn, path) in zip(layers, walks, parts, strict=True):
                    if layer is None and animation == "sit" and _is_shoe(path, worn.stem):
                        continue
                    if layer is None and animation == "run":
                        layer = _running(walk)
                    if layer is None and shifts:
                        layer = game_parts.follow(walk, shifts)
                        if _may_leave_scraps(worn):
                            layer = _without_scraps(layer, figure)
                    layer = layer or _stand_in(walk, frames, drops)
                    comp.alpha_composite(_shape(layer, shape, worn, body, animation))
            if chair:
                comp = _wheeled(comp, animation, frames, chair, seated)
            for row, source_row in enumerate(WA_ROWS if turns else (0,)):
                band = (0, source_row * FRAME, size[0], (source_row + 1) * FRAME)
                sheet.alpha_composite(comp.crop(band), (0, (top + row) * FRAME))
            top += 4 if turns else 1
        for column, (definition, eyes) in enumerate(FACES):
            chosen = _face_layers(app, definition, eyes)
            if chosen is None:
                continue
            faces = [(z, read(stem, z, path, (576, 256))) for stem, z, path in chosen]
            if any(face is None for _, face in faces):
                continue
            faces = [
                (z, _shape(face, build, Worn("expression", "", ""), body, "walk")) for z, face in faces
            ]
            kept = [
                (z, walk)
                for (z, worn, _), walk in zip(parts, shaped_walks, strict=True)
                if worn.kind not in OWN_FACE
            ]
            changed = sorted([*kept, *faces], key=lambda layer: layer[0])
            for row, (source_row, source_column) in enumerate(FACE_ROWS):
                face = _difference(
                    [_frame(walk, source_column, source_row) for walk in shaped_walks],
                    [_frame(layer, source_column, source_row) for _, layer in changed],
                )
                sheet.alpha_composite(face, (column * FRAME, (top + row) * FRAME))
        change = MOVES_CHANGE_STATEMENT
        if _looks_own(app, [worn.stem for _, worn, _ in parts]):
            change += OWN_LOOK_STATEMENT
        return sheet, _sheet_provenance(sources, used_paths, change), []
    except (OSError, ProvenanceError) as error:
        return None, None, [f"provenance: {error}"]


def _difference(before: list[Image.Image], after: list[Image.Image]) -> Image.Image:
    """Only what another face changes, with their hair and glasses over it."""
    pictures = []
    for frames in (before, after):
        comp = Image.new("RGBA", (FRAME, FRAME), (0, 0, 0, 0))
        for frame in frames:
            comp.alpha_composite(frame)
        pictures.append(comp)
    was, now = pictures
    changed = functools.reduce(ImageChops.lighter, ImageChops.difference(was, now).split())
    out = Image.new("RGBA", (FRAME, FRAME), (0, 0, 0, 0))
    out.paste(now, mask=changed.point(lambda value: 255 if value else 0))
    return out


def _wheeled(
    comp: Image.Image,
    animation: str,
    frames: int,
    chair: list[tuple[int, Image.Image]],
    seated: list[list[tuple[int, Image.Image]]],
) -> Image.Image:
    """A move by somebody in a wheelchair. Their arms do it, and they stay in their chair."""
    out = Image.new("RGBA", comp.size, (0, 0, 0, 0))
    front = max(z for z, _ in chair)
    if animation == "hurt":
        # They fall out of it, and it stays behind them.
        behind = _in_wheelchair(chair, [], 0, 2)
        for column in range(frames):
            out.alpha_composite(behind, (column * FRAME, 0))
        out.alpha_composite(comp)
        return out
    for row in range(4):
        waist = LAP if row == 2 else WAIST
        for column in range(frames):
            if animation == "sit" and column == ON_CHAIR:
                # On a chair or a bench they are out of their own.
                frame = _frame(comp, column, row)
            elif animation in ("sit", "run"):
                turn = column % WHEEL_FRAMES if animation == "run" else 0
                frame = _in_wheelchair(chair, seated[row], turn, row)
            else:
                upper = _moved(_frame(comp, column, row), *SEAT_SHIFTS[row])
                upper.paste((0, 0, 0, 0), (0, waist, FRAME, FRAME))
                legs = [(z, layer.copy()) for z, layer in seated[row]]
                for _, layer in legs:
                    layer.paste((0, 0, 0, 0), (0, 0, FRAME, waist))
                frame = _in_wheelchair(chair, [*legs, (front - 1, upper)], 0, row)
            out.alpha_composite(frame, (column * FRAME, row * FRAME))
    return out


def build_held_with_provenance(name: str) -> tuple[Image.Image, dict]:
    """A weapon as it is swung: four rows in front of whoever holds it, then four behind."""
    stem, *files = HELD[name]
    sources = []
    halves = []
    for z_position, file in zip((1, 0), files, strict=True):
        path = SHEETS / file
        content = path.read_bytes()
        halves.append(Image.open(BytesIO(content)).convert("RGBA"))
        sources.append(resolve_layer_provenance(stem, path, z_position, content))
    width, height = halves[0].size
    if halves[1].size != (width, height):
        raise ProvenanceError(f"{name}: its two sheets differ in size")
    frame = height // 4
    sheet = Image.new("RGBA", (width, 2 * height), (0, 0, 0, 0))
    for half, image in enumerate(halves):
        for row, source_row in enumerate(WA_ROWS):
            band = (0, source_row * frame, width, (source_row + 1) * frame)
            sheet.alpha_composite(image.crop(band), (0, half * height + row * frame))
    return sheet, _sheet_provenance(sources, files, MOVES_CHANGE_STATEMENT)


def build_sheet(app: dict) -> tuple[Image.Image | None, list[str], bool, list[str]]:
    """Historical compositor API backed by path-specific provenance checks."""
    sheet, provenance, problems = build_sheet_with_provenance(app)
    if provenance is None:
        return sheet, [], False, problems
    return (
        sheet,
        provenance["usedLayerPaths"],
        provenance["shareAlike"],
        problems,
    )


def _public_attributions(sources: list[dict]) -> list[dict]:
    """Project private selected paths into public attribution/license facts."""
    seen: set[str] = set()
    public: list[dict] = []
    for source in sources:
        for credit in source["credits"]:
            item = {
                "authors": credit["authors"],
                "licenses": credit["licenses"],
                "urls": credit["urls"],
                "electedLicense": credit["electedLicense"],
                **(
                    {"notes": credit["notes"]}
                    if isinstance(credit.get("notes"), str) and credit["notes"].strip()
                    else {}
                ),
            }
            key = json.dumps(item, sort_keys=True, separators=(",", ":"))
            if key not in seen:
                seen.add(key)
                public.append(item)
    return public


def provenance_document(artifact_name: str, artifact_bytes: bytes, sheet_provenance: dict) -> dict:
    """Bind public source lineage to one exact rendered PNG.

    This deliberately excludes the appearance payload and its freshness hash.
    Consumers can verify the binding using the artifact SHA-256.
    """
    if Path(artifact_name).name != artifact_name or not artifact_name.endswith(".png"):
        raise ProvenanceError(f"invalid artifact name: {artifact_name!r}")
    return {
        "schemaVersion": PROVENANCE_SCHEMA_VERSION,
        "artifact": {
            "file": artifact_name,
            "sha256": hashlib.sha256(artifact_bytes).hexdigest(),
        },
        "licenseClass": sheet_provenance["licenseClass"],
        "shareAlike": sheet_provenance["shareAlike"],
        "artifactLicense": sheet_provenance["artifactLicense"],
        "electedLicenses": sheet_provenance["electedLicenses"],
        "changeStatement": sheet_provenance["changeStatement"],
        "attributions": _public_attributions(sheet_provenance["sources"]),
    }


def lineage_document(artifact_name: str, artifact_bytes: bytes, sheet_provenance: dict) -> dict:
    """Private exact-input lineage; never serve this document over HTTP."""
    if Path(artifact_name).name != artifact_name or not artifact_name.endswith(".png"):
        raise ProvenanceError(f"invalid artifact name: {artifact_name!r}")
    return {
        "schemaVersion": 1,
        "artifact": {
            "file": artifact_name,
            "sha256": hashlib.sha256(artifact_bytes).hexdigest(),
        },
        "usedLayerPaths": sheet_provenance["usedLayerPaths"],
        "sources": sheet_provenance["sources"],
    }


def _build_thumb(stem: str, body: str, skin: str, size: int) -> Image.Image | None:
    """Somebody of a build, all at the same scale, or the builds would look alike."""
    layers = {"build": {"stem": stem, "color": ""}}
    app = {"body_type": body, "skin": skin, "layers": layers}
    sheet, _, _ = build_sheet_with_provenance(app)
    if sheet is None:
        return None
    side = FRAME - 8
    figure = crop_woka_down_frame(sheet).crop((4, 8, 4 + side, FRAME))
    room = game_parts.largest()
    if room == 1:
        return figure.resize((size, size), Image.NEAREST if size >= side else Image.BOX)
    wide, high = (max(1, round(size * part / room)) for part in game_parts.size_of(app))
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    # On the same ground, all of them.
    out.paste(figure.resize((wide, high), Image.BOX), ((size - wide) // 2, size - high))
    return out


def build_item_thumb(
    stem: str,
    body: str,
    color: str,
    size: int = 44,
) -> Image.Image | None:
    """Render one item's down-facing preview into a small square thumbnail."""
    if game_parts.is_build(stem):
        return _build_thumb(stem, body, color, size)
    layers = resolve_item(stem, body, color)
    if layers is None:
        return None
    comp = composite_layers(layers, stem, color)
    _, meta = _load_def_snapshot(stem)
    col = int(meta.get("preview_column", 0))
    row = int(meta.get("preview_row", 2))
    x_off = int(meta.get("preview_x_offset", 0))
    y_off = int(meta.get("preview_y_offset", 0))
    left = max(0, min(comp.width - FRAME, col * FRAME + x_off))
    top = max(0, min(comp.height - FRAME, row * FRAME + y_off))
    frame = comp.crop((left, top, left + FRAME, top + FRAME))
    alpha = frame.split()[-1]
    bbox = alpha.getbbox()
    if not bbox:
        # Fallback to the standard down-facing stand frame when preview hints miss.
        frame = comp.crop((0, 2 * FRAME, FRAME, 3 * FRAME))
        bbox = frame.split()[-1].getbbox()
        if not bbox:
            return None
    crop = frame.crop(bbox)
    w, h = crop.size
    scale = min(size / w, size / h)
    ow, oh = max(1, round(w * scale)), max(1, round(h * scale))
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    thumb = crop.resize((ow, oh), Image.NEAREST if scale >= 1 else Image.BOX)
    out.alpha_composite(thumb, ((size - ow) // 2, (size - oh) // 2))
    return out


def convert(comp: Image.Image) -> Image.Image:
    """Retile selected LPC walk frames into game order without changing pixels."""
    sheet = Image.new("RGBA", (3 * OUT_FRAME, 4 * OUT_FRAME), (0, 0, 0, 0))
    for wr, lr in enumerate(WA_ROWS):
        for wc, lc in enumerate(FRAME_COLS):
            frame = comp.crop(
                (lc * FRAME, lr * FRAME, (lc + 1) * FRAME, (lr + 1) * FRAME),
            )
            sheet.alpha_composite(frame, (wc * OUT_FRAME, wr * OUT_FRAME))
    return sheet


def crop_woka_down_frame(sheet: Image.Image) -> Image.Image:
    """Crop the down-facing stand frame from a 3x4 WOKA sheet."""
    return sheet.crop((OUT_FRAME, 0, 2 * OUT_FRAME, OUT_FRAME))


def credits_for_sources(sources: list[dict]) -> list[dict]:
    """Aggregate only the exact credit records bound to selected sources."""
    seen: set[str] = set()
    out: list[dict] = []
    for source in sources:
        for credit in source["credits"]:
            key = json.dumps(credit, sort_keys=True, separators=(",", ":"))
            if key in seen:
                continue
            seen.add(key)
            out.append(credit)
    return out


# ── curated v1 wardrobe (attribution-clean items, referenced by def stem) ──
SKINS = ["light", "amber", "brown", "black"]
# All attribution-clean (audited): hair_parted/hair_swoop are SA-only and were
# dropped — they had leaked CC-BY-SA into the roster before per-sheet
# license computation existed.
HAIR_STYLES = [
    "hair_plain",
    "hair_afro",
    "hair_cornrows",
    "hair_lob",
    "hair_long_center_part",
    "hair_curly_short2",
]
HAIR_COLORS = ["black", "dark_brown", "brown", "blonde", "gray"]

# (name, torso, tcol, legs, lcol, feet, fcol)
OUTFITS = [
    (
        "scav",
        "torso_clothes_tshirt",
        "charcoal",
        "legs_pants",
        "walnut",
        "feet_boots_basic",
        "black",
    ),
    (
        "worker",
        "torso_clothes_longsleeve2",
        "slate",
        "legs_cuffed",
        "brown",
        "feet_shoes_basic",
        "brown",
    ),
    (
        "runner",
        "torso_clothes_sleeveless_tanktop",
        "maroon",
        "legs_shorts",
        "charcoal",
        "feet_boots_rim",
        "brown",
    ),
    (
        "medic",
        "torso_clothes_shortsleeve",
        "forest",
        "legs_pants2",
        "charcoal",
        "feet_shoes_revised",
        "black",
    ),
    (
        "formal",
        "torso_clothes_longsleeve2_cardigan",
        "gray",
        "legs_formal",
        "black",
        "feet_shoes_revised",
        "black",
    ),
]


def roster_appearance(body: str, skin: str, outfit: tuple, hi: int) -> dict:
    oname, torso, tcol, legs, lcol, feet, fcol = outfit
    return {
        "slug": f"survivor-{body}-{skin}-{oname}",
        "name": f"{oname.title()} ({body}, {skin})",
        "body_type": body,
        "body_base": "human",
        "skin": skin,
        "torso": {"stem": torso, "color": tcol},
        "legs": {"stem": legs, "color": lcol},
        "feet": {"stem": feet, "color": fcol},
        "hair": {
            "stem": HAIR_STYLES[hi % len(HAIR_STYLES)],
            "color": HAIR_COLORS[hi % len(HAIR_COLORS)],
        },
    }


# Proof variants, for looks a game sets by a character's kind. A game's own table comes from the
# game. These try a skin tint (clean) and the gore layers (SA), so both license classes flow
# through the same pipeline.
LOOK_DEMOS = [
    {  # rot-pallor via a green skin tint — NO share-alike layer (clean)
        "slug": "strain-rot-pallid",
        "name": "Pallid (clean)",
        "body_type": "male",
        "body_base": "human",
        "skin": "green",
        "torso": {"stem": "torso_clothes_tshirt", "color": "charcoal"},
        "legs": {"stem": "legs_pants", "color": "walnut"},
        "feet": {"stem": "feet_boots_basic", "color": "black"},
        "hair": {"stem": "hair_curly_short2", "color": "gray"},
    },
    {  # advanced undeath — body_zombie + heads_zombie (heads_zombie is SA)
        "slug": "strain-undead-full",
        "name": "Undead (full, CC-BY-SA)",
        "body_type": "male",
        "body_base": "zombie",
        "skin": "zombie_green",
        "torso": {"stem": "torso_clothes_longsleeve2", "color": "slate"},
        "legs": {"stem": "legs_pants", "color": "charcoal"},
        "feet": {"stem": "feet_boots_basic", "color": "black"},
    },
    {  # scarred marker — a wound overlay (SA)
        "slug": "strain-scarred-ribs",
        "name": "Scarred (ribs, CC-BY-SA)",
        "body_type": "female",
        "body_base": "human",
        "skin": "amber",
        "torso": {"stem": "torso_clothes_sleeveless_tanktop", "color": "maroon"},
        "legs": {"stem": "legs_shorts", "color": "charcoal"},
        "feet": {"stem": "feet_boots_rim", "color": "brown"},
        "hair": {"stem": "hair_lob", "color": "black"},
        "wounds": ["wound_ribs"],
    },
]


def emit(
    app: dict,
    out: Path,
    manifest: list,
    all_sources: list,
    *,
    allowed_skips: set[str] | None = None,
    observed_skips: set[str] | None = None,
) -> None:
    sheet, provenance, problems = build_sheet_with_provenance(app)
    if sheet is None:
        slug = app["slug"]
        expected_missing_sheet = (
            allowed_skips is not None
            and slug in allowed_skips
            and problems
            and all("(no sheet for body 'male')" in problem for problem in problems)
        )
        if expected_missing_sheet:
            if observed_skips is not None:
                observed_skips.add(slug)
            print(f"allowlisted skip {slug}: {'; '.join(problems)}")
            return
        raise ProvenanceError(f"{slug} roster render failed: {'; '.join(problems)}")
    assert provenance is not None
    artifact_name = f"{app['slug']}.png"
    buffer = BytesIO()
    sheet.save(buffer, format="PNG")
    artifact_bytes = buffer.getvalue()
    (out / artifact_name).write_bytes(artifact_bytes)
    provenance_name = f"{app['slug']}.provenance.json"
    (out / provenance_name).write_text(
        json.dumps(
            provenance_document(artifact_name, artifact_bytes, provenance),
            indent=2,
            sort_keys=True,
        )
        + "\n"
    )
    (out / f"{app['slug']}.lineage.json").write_text(
        json.dumps(
            lineage_document(artifact_name, artifact_bytes, provenance),
            indent=2,
            sort_keys=True,
        )
        + "\n"
    )
    manifest.append(
        {
            "id": f"lpc-{app['slug']}",
            "name": app["name"],
            "file": artifact_name,
            "provenance": provenance_name,
            "license": provenance["artifactLicense"],
        }
    )
    all_sources.extend(provenance["sources"])
    if provenance["shareAlike"]:
        print(f"  {app['slug']}: {provenance['artifactLicense']} (copyleft layer)")


def assert_roster_skips(observed_skips: set[str]) -> None:
    if observed_skips != ALLOWED_ROSTER_SKIPS:
        missing = sorted(ALLOWED_ROSTER_SKIPS - observed_skips)
        unexpected = sorted(observed_skips - ALLOWED_ROSTER_SKIPS)
        raise ProvenanceError(
            f"roster skip closure changed (missing={missing}, unexpected={unexpected})"
        )


def write_credits(out: Path, all_sources: list) -> int:
    creds = credits_for_sources(all_sources)
    lines = [
        "# LPC avatar credits",
        "",
        "Generated WOKA sheets derive from the Universal LPC Spritesheet",
        "Character Generator. Each manifest entry records its elected artifact",
        "license and names a digest-bound public provenance sidecar. Consult that",
        "sidecar and the source grants below before redistribution.",
        "",
    ]
    for cr in creds:
        lines.append(
            f"- **{cr.get('file')}** — {', '.join(cr.get('authors', []))} "
            f"({', '.join(cr.get('licenses', []))}) — "
            f"{'; '.join(cr.get('urls', []))}",
        )
    (out / "CREDITS.md").write_text("\n".join(lines))
    return len(creds)


def main() -> None:
    argv = sys.argv[1:]
    if argv and argv[0] == "--appearance":
        app = json.loads(Path(argv[1]).read_text())
        dest = Path(argv[2]) if len(argv) > 2 else Path(app.get("slug", "woka") + ".png")
        sheet, provenance, problems = build_sheet_with_provenance(app)
        if sheet is None:
            raise SystemExit(f"build failed: {'; '.join(problems)}")
        assert provenance is not None
        buffer = BytesIO()
        sheet.save(buffer, format="PNG")
        artifact_bytes = buffer.getvalue()
        document = provenance_document(dest.name, artifact_bytes, provenance)
        dest.write_bytes(artifact_bytes)
        sidecar = dest.with_suffix(".provenance.json")
        sidecar.write_text(
            json.dumps(
                document,
                indent=2,
                sort_keys=True,
            )
            + "\n"
        )
        dest.with_suffix(".lineage.json").write_text(
            json.dumps(
                lineage_document(dest.name, artifact_bytes, provenance),
                indent=2,
                sort_keys=True,
            )
            + "\n"
        )
        sa = provenance["shareAlike"]
        print(f"wrote {dest} ({'CC-BY-SA' if sa else 'attribution-only'})")
        return

    out = Path(argv[0]) if argv else DEFAULT_ROSTER_OUT
    out.mkdir(exist_ok=True)
    manifest: list = []
    all_sources: list[dict] = []
    observed_skips: set[str] = set()
    idx = 0
    for body in ["male", "female"]:
        for skin in SKINS:
            for oi, outfit in enumerate(OUTFITS):
                emit(
                    roster_appearance(body, skin, outfit, idx + oi),
                    out,
                    manifest,
                    all_sources,
                    allowed_skips=ALLOWED_ROSTER_SKIPS,
                    observed_skips=observed_skips,
                )
                idx += 1
    assert_roster_skips(observed_skips)
    print("proof variants:")
    for demo in LOOK_DEMOS:
        emit(demo, out, manifest, all_sources)

    (out / "manifest.json").write_text(json.dumps(manifest, indent=1))
    n_creds = write_credits(out, all_sources)
    copyleft_n = sum(1 for m in manifest if m["license"] != "attribution-only")
    print(
        f"{len(manifest)} avatars ({copyleft_n} copyleft) -> {out} "
        f"(+manifest.json, CREDITS.md, {n_creds} credited sources)"
    )


if __name__ == "__main__":
    main()
