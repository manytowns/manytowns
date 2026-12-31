#!/usr/bin/env python3
"""Emit reviewed promotion decisions for the Path-A architectural regions.

The interactive review server is the usual way to produce promotion decisions,
one hash-bound accept at a time. Path-A instead has an explicit, hand-maintained
approval authority in markup/authored-prop-approvals.json. Each semantic item is
bound there to its source, candidate, selected pixels, semantic/collision config,
review reference, and review date.

This tool can regenerate candidates and the derived decision ledger, but it can
never create or update approval authority. Any source, rect, candidate,
selection, or semantic/collision drift fails closed until the owner reviews the
new bundle and an approval record is changed separately.

Run:  python3 tools/author_prop_decisions.py [--check]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

import render_prop_candidates as review

PKG = Path(__file__).resolve().parents[1]
CONFIG = PKG / "markup/authored-prop-regions.json"
APPROVALS = PKG / "markup/authored-prop-approvals.json"
OUTPUT = PKG / "markup/authored-prop-decisions.json"

APPROVALS_SCHEMA = "authored-prop-approvals@1"
APPROVED_CONFIG_SCHEMA = "authored-prop-approved-config@1"
DECISIONS_SCHEMA = "prop-candidate-decisions@1"
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
REVIEWED_AT_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+00:00$")

APPROVAL_BINDING_FIELDS = (
    "source",
    "candidateId",
    "sourceSha256",
    "candidateSha256",
    "selectionSha256",
    "configSha256",
)
APPROVAL_METADATA_FIELDS = ("reviewReference",)
APPROVAL_FIELDS = frozenset((*APPROVAL_BINDING_FIELDS, *APPROVAL_METADATA_FIELDS))


class ApprovalError(ValueError):
    """Raised when generated content is not covered by explicit owner approval."""


def is_canonical_utc_timestamp(value: Any) -> bool:
    if not isinstance(value, str) or not REVIEWED_AT_RE.fullmatch(value):
        return False
    try:
        parsed = datetime.strptime(value, "%Y-%m-%dT%H:%M:%S+00:00")
    except ValueError:
        return False
    return parsed.strftime("%Y-%m-%dT%H:%M:%S+00:00") == value


def region_bounds(rect: list[int]) -> tuple[int, int, int, int]:
    x, y, width, height = rect
    return (x, y, x + width, y + height)


def contains(outer: tuple[int, int, int, int], inner: tuple[int, int, int, int]) -> bool:
    return (
        outer[0] <= inner[0]
        and outer[1] <= inner[1]
        and inner[2] <= outer[2]
        and inner[3] <= outer[3]
    )


def canonical_sha256(value: Any) -> str:
    encoded = json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode()
    return hashlib.sha256(encoded).hexdigest()


def surface_height_of(name: str, prefab: dict[str, Any], height: int) -> int | None:
    """Optional supporting surface, in world pixels above the image's bottom edge."""
    if "surfaceHeight" not in prefab:
        return None
    value = prefab["surfaceHeight"]
    if type(value) is not int or not 0 < value <= height or prefab.get("class") not in ("prop", "structure"):
        raise ApprovalError(f'{name}: "surfaceHeight" is a positive whole world-pixel height '
                            'within a prop or structure frame')
    return value


def approved_config(
    source: str,
    semantic_name: str,
    prefab: dict[str, Any],
) -> dict[str, Any]:
    """Return the exact authored rect and semantic/collision intent under review."""

    collision = prefab.get("collision")
    if collision is not None and collision != "none":
        if (
            not isinstance(collision, dict)
            or set(collision) != {"x", "width", "rows"}
            or not isinstance(collision["x"], int)
            or isinstance(collision["x"], bool)
            or not isinstance(collision["width"], int)
            or isinstance(collision["width"], bool)
            or not isinstance(collision["rows"], int)
            or isinstance(collision["rows"], bool)
            or collision["x"] < 0
            or collision["width"] < 1
            or collision["rows"] < 1
        ):
            raise ApprovalError(
                f"{semantic_name}: collision must be 'none' or positive x/width/rows"
            )
    collision_decision = "none" if collision == "none" else "correct"
    config = {
        "schemaVersion": APPROVED_CONFIG_SCHEMA,
        "source": source,
        "semanticName": semantic_name,
        "authoredRect": prefab["rect"],
        "decision": "approved",
        "collisionDecision": collision_decision,
        "metadataDecision": "accepted",
        "promotionDecision": "promoted",
        "semanticNameOrigin": "owner",
        "prefabClass": prefab["class"],
        "semanticRoles": prefab["semanticRoles"],
        "zoneTags": prefab["zoneTags"],
        "terrainTags": prefab["terrainTags"],
        "placementAnchors": prefab["placementAnchors"],
    }
    if collision is not None:
        config["collisionFootprint"] = None if collision == "none" else collision
    if "solid" in prefab:
        config["solid"] = prefab["solid"]
    surface = surface_height_of(semantic_name, prefab, prefab["rect"][3])
    if surface is not None:
        config["surfaceHeight"] = surface
    return config


def _reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ApprovalError(f"duplicate JSON key: {key}")
        result[key] = value
    return result


def load_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(), object_pairs_hook=_reject_duplicate_keys)
    except FileNotFoundError as error:
        raise ApprovalError(f"required JSON file is missing: {path}") from error
    except json.JSONDecodeError as error:
        raise ApprovalError(f"{path}: invalid JSON: {error}") from error


def load_approval_authority(path: Path = APPROVALS) -> dict[str, dict[str, str]]:
    document = load_json(path)
    if not isinstance(document, dict) or document.get("schemaVersion") != APPROVALS_SCHEMA:
        raise ApprovalError(f"{path}: expected schemaVersion {APPROVALS_SCHEMA}")
    if set(document) != {"schemaVersion", "reviews", "approvals"}:
        raise ApprovalError(f"{path}: expected only schemaVersion, reviews, and approvals")
    reviews = document.get("reviews")
    if not isinstance(reviews, dict) or not reviews:
        raise ApprovalError(f"{path}: reviews must be a non-empty object")
    reviewed_at_by_reference: dict[str, str] = {}
    for reference, raw in reviews.items():
        if not isinstance(reference, str) or not reference:
            raise ApprovalError(f"{path}: review references must be non-empty strings")
        if not isinstance(raw, dict) or set(raw) != {"reviewedAt"}:
            raise ApprovalError(f"{reference}: review must contain only reviewedAt")
        reviewed_at = raw["reviewedAt"]
        if not is_canonical_utc_timestamp(reviewed_at):
            raise ApprovalError(f"{reference}: reviewedAt must be a canonical UTC timestamp")
        reviewed_at_by_reference[reference] = reviewed_at

    approvals = document.get("approvals")
    if not isinstance(approvals, dict):
        raise ApprovalError(f"{path}: approvals must be an object")

    validated: dict[str, dict[str, str]] = {}
    for semantic_name, raw in approvals.items():
        if not isinstance(semantic_name, str) or not semantic_name:
            raise ApprovalError(f"{path}: approval keys must be non-empty semantic names")
        if not isinstance(raw, dict):
            raise ApprovalError(f"{semantic_name}: approval must be an object")
        unknown = sorted(set(raw) - APPROVAL_FIELDS)
        missing = sorted(APPROVAL_FIELDS - set(raw))
        if unknown or missing:
            details = []
            if missing:
                details.append(f"missing {', '.join(missing)}")
            if unknown:
                details.append(f"unknown {', '.join(unknown)}")
            raise ApprovalError(f"{semantic_name}: invalid approval fields ({'; '.join(details)})")
        if any(not isinstance(raw[field], str) or not raw[field] for field in APPROVAL_FIELDS):
            raise ApprovalError(f"{semantic_name}: approval fields must be non-empty strings")
        for field in ("sourceSha256", "candidateSha256", "selectionSha256", "configSha256"):
            if not SHA256_RE.fullmatch(raw[field]):
                raise ApprovalError(f"{semantic_name}: {field} must be a lowercase SHA-256")
        reference = raw["reviewReference"]
        if reference not in reviewed_at_by_reference:
            raise ApprovalError(f"{semantic_name}: unknown reviewReference {reference}")
        validated[semantic_name] = {field: raw[field] for field in APPROVAL_FIELDS}
        validated[semantic_name]["reviewedAt"] = reviewed_at_by_reference[reference]

    unused_reviews = sorted(
        set(reviewed_at_by_reference) - {a["reviewReference"] for a in validated.values()}
    )
    if unused_reviews:
        raise ApprovalError(f"{path}: unused review references: {', '.join(unused_reviews)}")
    return validated


def discover_bundles(
    config: dict[str, Any],
    sources: list[review.AuthoredSourceSpec] | None = None,
) -> dict[str, dict[str, Any]]:
    loaded = review.AUTHORED_SOURCES if sources is None else sources
    authored = {spec.source.key: spec.source for spec in loaded}
    bundles: dict[str, dict[str, Any]] = {}
    candidate_ids: set[str] = set()

    for record in config["sources"]:
        source_key = record["key"]
        spec = authored.get(source_key)
        if spec is None:
            raise ApprovalError(
                f"{source_key}: not loaded by render_prop_candidates.AUTHORED_SOURCES"
            )
        prefab_regions = [
            (name, region_bounds(prefab["rect"]), prefab)
            for name, prefab in record["prefabs"].items()
        ]

        material = review.materialize_source(spec)
        image = material.image
        source_sha256 = material.sha256
        discovery = review.detect_candidates(image, spec)
        if len(discovery.candidates) != len(prefab_regions):
            raise ApprovalError(
                f"{source_key}: generated {len(discovery.candidates)} candidates for "
                f"{len(prefab_regions)} authored regions"
            )

        for candidate in discovery.candidates:
            matches = [entry for entry in prefab_regions if contains(entry[1], candidate.rect)]
            if len(matches) != 1:
                raise ApprovalError(
                    f"{source_key}: candidate {candidate.candidate_id} rect {candidate.rect} "
                    f"matched {len(matches)} authored regions (want exactly 1)"
                )
            semantic_name, _bounds, prefab = matches[0]
            if semantic_name in bundles:
                raise ApprovalError(f"{semantic_name}: duplicate authored semantic name")
            if candidate.candidate_id in candidate_ids:
                raise ApprovalError(f"{candidate.candidate_id}: duplicate authored candidate id")
            candidate_ids.add(candidate.candidate_id)
            selection = discovery.selection_masks[candidate.candidate_id]
            config_projection = approved_config(source_key, semantic_name, prefab)
            bundle = {
                "source": source_key,
                "candidateId": candidate.candidate_id,
                "sourceSha256": source_sha256,
                "candidateSha256": review.candidate_sha256(candidate, selection),
                "selectionSha256": review.selection_sha256(candidate, selection),
                "configSha256": canonical_sha256(config_projection),
                "decision": "approved",
                "collisionDecision": config_projection["collisionDecision"],
                "collisionNote": "",
                "metadataDecision": "accepted",
                "promotionDecision": "promoted",
                "semanticName": semantic_name,
                "semanticNameOrigin": "owner",
                "prefabClass": prefab["class"],
                "semanticRoles": prefab["semanticRoles"],
                "zoneTags": prefab["zoneTags"],
                "terrainTags": prefab["terrainTags"],
                "placementAnchors": prefab["placementAnchors"],
                "note": "",
            }
            if "collisionFootprint" in config_projection:
                bundle["collisionFootprint"] = config_projection["collisionFootprint"]
            bundles[semantic_name] = bundle
    return bundles


def verify_approval_authority(
    bundles: dict[str, dict[str, Any]],
    approvals: dict[str, dict[str, str]],
) -> None:
    missing = sorted(set(bundles) - set(approvals))
    unexpected = sorted(set(approvals) - set(bundles))
    if missing or unexpected:
        details = []
        if missing:
            details.append(f"unapproved: {', '.join(missing)}")
        if unexpected:
            details.append(f"no generated item: {', '.join(unexpected)}")
        raise ApprovalError(
            f"approval authority does not close over authored props ({'; '.join(details)})"
        )

    for semantic_name, bundle in sorted(bundles.items()):
        approval = approvals[semantic_name]
        drift = [field for field in APPROVAL_BINDING_FIELDS if approval[field] != bundle[field]]
        if drift:
            raise ApprovalError(
                f"{semantic_name}: owner approval is stale for {', '.join(drift)}; "
                "review the changed bundle and update the approval authority explicitly"
            )


def build_decisions(
    config_path: Path = CONFIG,
    approvals_path: Path = APPROVALS,
    sources: list[review.AuthoredSourceSpec] | None = None,
) -> dict[str, dict[str, Any]]:
    config = load_json(config_path)
    bundles = discover_bundles(config, sources)
    approvals = load_approval_authority(approvals_path)
    verify_approval_authority(bundles, approvals)

    decisions: dict[str, dict[str, Any]] = {}
    for semantic_name, bundle in sorted(bundles.items()):
        approval = approvals[semantic_name]
        candidate_id = bundle["candidateId"]
        decision = {
            field: value
            for field, value in bundle.items()
            if field not in {"candidateId", "configSha256", "selectionSha256"}
        }
        decision.update(
            {
                "selectionSha256": bundle["selectionSha256"],
                "approvalConfigSha256": bundle["configSha256"],
                "approvalReference": approval["reviewReference"],
                "approvalReviewedAt": approval["reviewedAt"],
                "updatedAt": approval["reviewedAt"],
            }
        )
        decisions[candidate_id] = decision
    return dict(sorted(decisions.items()))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="fail if the ledger is stale")
    args = parser.parse_args()

    try:
        document = {
            "schemaVersion": DECISIONS_SCHEMA,
            "decisions": build_decisions(),
        }
    except ApprovalError as error:
        raise SystemExit(str(error)) from error
    rendered = json.dumps(document, indent=2) + "\n"

    if args.check:
        current = OUTPUT.read_text() if OUTPUT.is_file() else ""
        if current != rendered:
            print(f"{OUTPUT.name} is stale; rerun tools/author_prop_decisions.py", file=sys.stderr)
            raise SystemExit(1)
        print(f"{OUTPUT.name} up to date ({len(document['decisions'])} decisions)")
        return

    OUTPUT.write_text(rendered)
    print(f"wrote {OUTPUT.name} — {len(document['decisions'])} promoted decisions")


if __name__ == "__main__":
    main()
