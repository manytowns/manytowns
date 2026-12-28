#!/usr/bin/env python3
"""Build review-only semantic suggestions for geometry-ready prop candidates.

The batch is deterministic and source-atlas aware. Its output is exact-crop and
selection-hash bound, but remains a proposal: the reviewer must explicitly accept
the bundle before any asset can be promoted.
"""

from __future__ import annotations

import argparse
import json
import re
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

import render_prop_candidates as review

GENERATED_BY = "tools/suggest_prop_semantics.py"
EVIDENCE = ["batch-source-atlas", "candidate-geometry", "source-family"]


@dataclass(frozen=True)
class Classification:
    name_family: str
    confidence: str = "medium"
    prefab_class: str | None = None
    semantic_role: str | None = None


def load_document(path: Path, schema: str) -> dict[str, object]:
    document = json.loads(path.read_text())
    if document.get("schemaVersion") != schema:
        raise ValueError(f"{path}: unsupported schema")
    return document


def medieval_classification(candidate: dict[str, object]) -> Classification:
    x0, y0, x1, y1 = candidate["rect"]
    width = x1 - x0
    height = y1 - y0
    cx = (x0 + x1) // 2
    cy = (y0 + y1) // 2

    if cy < 192:
        if cx < 192:
            if width >= 48 and height <= 48:
                return Classification("STONE_SARCOPHAGUS", semantic_role="sarcophagus")
            return Classification("STONE_GRAVE_MARKER", semantic_role="grave-marker")
        if cx < 384:
            return Classification(
                "HANGING_SHOP_SIGN", prefab_class="wall-mount", semantic_role="shop-sign"
            )
        if cx < 448:
            return Classification(
                "HANGING_CAGE_OR_LANTERN",
                prefab_class="wall-mount",
                semantic_role="hanging-fixture",
            )
        return Classification("HANGING_BANNER", prefab_class="drape", semantic_role="banner")

    if cy < 416:
        if cx < 192:
            if width >= 80 and height <= 20:
                return Classification("WOODEN_RAIL_OR_FRAME", semantic_role="wooden-frame")
            return Classification("STONE_MONUMENT", semantic_role="monument")
        if cx < 288:
            return Classification("WOODEN_RAIL_OR_FRAME", semantic_role="wooden-frame")
        if cx < 352:
            return Classification(
                "LAUNDRY_OR_CLOTH_DISPLAY", prefab_class="drape", semantic_role="cloth-display"
            )
        if cx < 416:
            return Classification("SETTLEMENT_POST", semantic_role="post")
        return Classification("HANGING_LANTERN", prefab_class="wall-mount", semantic_role="lantern")

    if cy < 512:
        if cx < 64:
            return Classification("STONE_WELL", prefab_class="structure", semantic_role="well")
        if cx < 96:
            return Classification("HANGING_CAULDRON", semantic_role="cauldron")
        if cx < 192:
            return Classification("WOODEN_POST_OR_SIGN", semantic_role="post")
        if cx < 256:
            return Classification("WOODEN_DOOR", prefab_class="structure", semantic_role="door")
        return Classification(
            "ROOF_TILE_SECTION", prefab_class="structure", semantic_role="roof-section"
        )

    if cy < 640:
        if cx < 192:
            return Classification(
                "STONE_FOUNTAIN", prefab_class="structure", semantic_role="fountain"
            )
        if width <= 32 and height >= 40:
            return Classification("FARM_HAND_TOOL", semantic_role="hand-tool")
        if cx < 288:
            return Classification("WOODEN_HANDCART", prefab_class="vehicle", semantic_role="cart")
        if cx < 416:
            return Classification("WOODEN_RACK_OR_CRATE", semantic_role="storage")
        return Classification("HAY_TROUGH_OR_BENCH", semantic_role="farm-furnishing")

    if cy < 1056:
        if (x0 < 128 and y0 < 700) or x0 < 64:
            return Classification("HAY_BALE", semantic_role="hay-bale")
        if 64 <= x0 < 96 and 700 <= y0 < 800:
            return Classification("WOODEN_BARREL", semantic_role="barrel")
        if x0 < 192:
            return Classification("WOODEN_HANDCART", prefab_class="vehicle", semantic_role="cart")
        if width <= 32 and height >= 40:
            return Classification("FARM_HAND_TOOL", semantic_role="hand-tool")
        if width >= 64 and height >= 64 and 220 <= cx <= 380:
            return Classification(
                "WOODEN_STORAGE_SHED", prefab_class="structure", semantic_role="storage-shed"
            )
        if width >= 50 and height >= 40 and cx < 360:
            return Classification("WOODEN_HANDCART", prefab_class="vehicle", semantic_role="cart")
        if 340 <= x0 < 448 and 640 <= y0 < 736:
            return Classification("STACKED_FIREWOOD", semantic_role="firewood")
        if x0 >= 410 and y0 >= 736:
            return Classification("BLACKSMITH_TOOL", semantic_role="blacksmithing")
        if cx < 416:
            return Classification("FARMYARD_STORAGE", semantic_role="farm-storage")
        return Classification("BLACKSMITH_TOOL", semantic_role="blacksmithing")

    if cy < 1216:
        if height <= 32:
            return Classification("MARKET_COUNTER", semantic_role="market-counter")
        return Classification("MARKET_STALL_FRAME", prefab_class="structure", semantic_role="stall")

    if cy < 1504:
        if x0 < 192 and y0 < 1320:
            return Classification("MARKET_CURTAIN", prefab_class="drape", semantic_role="curtain")
        if width >= 80 and height >= 60:
            return Classification(
                "MARKET_STALL_OR_WAGON", prefab_class="structure", semantic_role="market-stall"
            )
        if height > width * 1.4:
            return Classification("MARKET_POST", semantic_role="post")
        return Classification("MARKET_COUNTER_OR_CRATE", semantic_role="market-fixture")

    if 256 <= cx < 448 and cy >= 1536:
        return Classification("CAMPFIRE", semantic_role="campfire")
    if cy >= 1632:
        return Classification("CANVAS_TENT", prefab_class="structure", semantic_role="tent")
    if cx >= 448:
        return Classification(
            "CAMP_TRIPOD_OR_FRAME", semantic_role="camp-fixture", confidence="low"
        )
    if cx < 192:
        return Classification("ARCHERY_RANGE_PROP", semantic_role="archery")
    return Classification("CAMP_TOOL_OR_RACK", semantic_role="camp-fixture")


def classify(source: str, candidate: dict[str, object]) -> Classification:
    if source == "medieval":
        return medieval_classification(candidate)

    fallback = candidate.get("metadata_fallback")
    if not isinstance(fallback, dict):
        raise ValueError(f"{source}:{candidate.get('candidate_id')}: missing metadata fallback")
    category = str(fallback.get("category", f"{source}-asset"))
    family = re.sub(r"[^A-Z0-9]+", "_", category.upper()).strip("_")
    if source == "conifers":
        return Classification(family, confidence="high", semantic_role="tree")
    if source == "plants-wood":
        return Classification(family, semantic_role="vegetation")
    if source == "ruins":
        return Classification(family, semantic_role="ruin")
    if source in {"interior", "home-objects"}:
        return Classification(family, semantic_role="furnishing")
    if source == "city-inside":
        return Classification(family, semantic_role="urban-interior")
    if source == "city-outside":
        return Classification(family, semantic_role="urban-exterior")
    if source.startswith("modern-"):
        return Classification(family, semantic_role="roadside-prop")
    return Classification(family, confidence="low", semantic_role="decorative-object")


def alpha_variant(index: int) -> str:
    value = index + 1
    output = ""
    while value:
        value, remainder = divmod(value - 1, 26)
        output = chr(ord("A") + remainder) + output
    return output


def stable_list(value: object) -> list[str]:
    if not isinstance(value, list):
        return []
    return sorted({str(item) for item in value})


def proposed_fields(
    candidate: dict[str, object],
    classification: Classification,
    semantic_name: str,
) -> dict[str, object]:
    fallback = candidate["metadata_fallback"]
    prefab_class = classification.prefab_class or str(fallback["prefabClass"])
    roles = stable_list(fallback["semanticRoles"])
    if classification.semantic_role:
        roles = sorted(set(roles) | {classification.semantic_role})
    anchors = stable_list(fallback["placementAnchors"])
    if prefab_class in {"drape", "wall-mount"}:
        anchors = ["structure"]
    elif prefab_class == "ground-decal":
        anchors = ["decal", "patch"]
    values = {
        "semanticName": semantic_name,
        "prefabClass": prefab_class,
        "semanticRoles": roles,
        "zoneTags": stable_list(fallback["zoneTags"]),
        "terrainTags": stable_list(fallback["terrainTags"]),
        "placementAnchors": anchors,
    }
    return {
        field_name: {
            "value": review.semantic_field_value(
                field_name,
                value,
                Path(GENERATED_BY),
                str(candidate["candidate_id"]),
            ),
            "confidence": classification.confidence,
            "evidence": EVIDENCE,
        }
        for field_name, value in values.items()
    }


def build_suggestion_documents(
    manifest_path: Path,
    decisions_path: Path,
) -> tuple[dict[str, dict[str, object]], dict[str, int]]:
    manifest = load_document(manifest_path, "prop-candidate-review@1")
    decisions_document = load_document(decisions_path, "prop-candidate-decisions@1")
    decisions = decisions_document.get("decisions")
    if not isinstance(decisions, dict):
        raise ValueError(f"{decisions_path}: decisions must be an object")

    eligible: list[tuple[dict[str, object], dict[str, object], Classification]] = []
    reserved_names: set[str] = set()
    stats = {
        "currentApproved": 0,
        "geometryReady": 0,
        "acceptedCovered": 0,
        "suggestedCandidates": 0,
    }
    for source in manifest.get("sources", []):
        if not isinstance(source, dict):
            raise ValueError(f"{manifest_path}: invalid source")
        source_key = source.get("key")
        source_hash = source.get("source_sha256")
        if not isinstance(source_key, str) or not isinstance(source_hash, str):
            raise ValueError(f"{manifest_path}: invalid source identity")
        for candidate in source.get("candidates", []):
            if not isinstance(candidate, dict) or not isinstance(
                candidate.get("candidate_id"), str
            ):
                raise ValueError(f"{manifest_path}:{source_key}: invalid candidate")
            decision = decisions.get(candidate["candidate_id"])
            if not isinstance(decision, dict):
                continue
            if (
                decision.get("source") != source_key
                or decision.get("sourceSha256") != source_hash
                or decision.get("candidateSha256") != candidate.get("candidate_sha256")
                or decision.get("decision") != "approved"
            ):
                continue
            stats["currentApproved"] += 1
            existing_name = decision.get("semanticName")
            if (
                isinstance(existing_name, str)
                and existing_name
                and not review.SEMANTIC_PLACEHOLDER_RE.search(existing_name)
            ):
                reserved_names.add(existing_name)
            if decision.get("collisionDecision") not in {"correct", "none"}:
                continue
            stats["geometryReady"] += 1
            if decision.get("metadataDecision", "pending") == "accepted":
                stats["acceptedCovered"] += 1
            eligible.append((source, candidate, classify(source_key, candidate)))

    grouped: dict[str, list[tuple[dict[str, object], dict[str, object], Classification]]] = (
        defaultdict(list)
    )
    for item in eligible:
        grouped[item[2].name_family].append(item)

    entries_by_source: dict[str, list[dict[str, object]]] = defaultdict(list)
    for family in sorted(grouped):
        items = sorted(
            grouped[family],
            key=lambda item: (item[0]["key"], item[1]["rect"], item[1]["candidate_id"]),
        )
        variant = 0
        for source, candidate, classification in items:
            while True:
                semantic_name = f"{family}_{alpha_variant(variant)}"
                variant += 1
                if semantic_name not in reserved_names:
                    break
            reserved_names.add(semantic_name)
            candidate_id = str(candidate["candidate_id"])
            entries_by_source[str(source["key"])].append(
                {
                    "id": f"batch-{candidate_id.lower().replace('_', '-')}",
                    "rect": candidate["rect"],
                    "selectionSha256": candidate["selection_sha256"],
                    "fields": proposed_fields(candidate, classification, semantic_name),
                }
            )
            stats["suggestedCandidates"] += 1

    source_records = {
        str(source["key"]): source
        for source in manifest.get("sources", [])
        if isinstance(source, dict) and isinstance(source.get("key"), str)
    }
    documents = {}
    for source_key, entries in sorted(entries_by_source.items()):
        source = source_records[source_key]
        documents[source_key] = {
            "schemaVersion": review.SEMANTIC_CATALOG_SCHEMA,
            "generatedBy": GENERATED_BY,
            "source": source_key,
            "sourceSha256": source["source_sha256"],
            "entries": sorted(entries, key=lambda entry: entry["id"]),
        }
    return documents, stats


def serialized(document: dict[str, object]) -> str:
    return json.dumps(document, indent=2, sort_keys=True) + "\n"


def write_suggestions(
    documents: dict[str, dict[str, object]],
    output: Path,
    *,
    check: bool,
) -> None:
    expected = {f"{source}.json": serialized(document) for source, document in documents.items()}
    existing = {path.name: path for path in output.glob("*.json")} if output.is_dir() else {}
    unexpected = sorted(set(existing) - set(expected))
    changed = sorted(
        name
        for name, content in expected.items()
        if name not in existing or existing[name].read_text() != content
    )
    if check:
        if changed or unexpected:
            details = ", ".join(changed + [f"stale:{name}" for name in unexpected])
            raise ValueError(f"semantic suggestions are not current: {details}")
        return

    output.mkdir(parents=True, exist_ok=True)
    for name in unexpected:
        document = json.loads(existing[name].read_text())
        if document.get("generatedBy") != GENERATED_BY:
            raise ValueError(
                f"refusing to delete non-generated suggestion catalog: {existing[name]}"
            )
        existing[name].unlink()
    for name, content in expected.items():
        path = output / name
        if path.exists():
            document = json.loads(path.read_text())
            if document.get("generatedBy") != GENERATED_BY:
                raise ValueError(f"refusing to replace non-generated suggestion catalog: {path}")
        path.write_text(content)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, default=review.DEFAULT_OUTPUT / "manifest.json")
    parser.add_argument("--decisions", type=Path, default=review.DEFAULT_DECISIONS)
    parser.add_argument("--output", type=Path, default=review.DEFAULT_SUGGESTIONS)
    parser.add_argument("--check", action="store_true")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    documents, stats = build_suggestion_documents(args.manifest, args.decisions)
    write_suggestions(documents, args.output, check=args.check)
    action = "verified" if args.check else "wrote"
    print(
        f"{action} {len(documents)} suggestion catalogs: "
        f"{stats['suggestedCandidates']} candidates from "
        f"{stats['geometryReady']} geometry-ready / "
        f"{stats['currentApproved']} current approved crops; "
        f"covered {stats['acceptedCovered']} accepted bundles"
    )


if __name__ == "__main__":
    main()
