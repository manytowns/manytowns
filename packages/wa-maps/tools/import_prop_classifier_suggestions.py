#!/usr/bin/env python3
"""Import compact vision results as collision-safe, review-only name suggestions."""

from __future__ import annotations

import argparse
import json
import re
from collections import defaultdict
from pathlib import Path
from typing import Any

import benchmark_prop_semantics as benchmark
import render_prop_candidates as review

GENERATED_BY = "tools/import_prop_classifier_suggestions.py"
DEFAULT_BENCHMARK = review.PKG / "preview/prop-semantic-benchmark-current"
DEFAULT_OUTPUT = review.DEFAULT_CLASSIFIER_SUGGESTIONS
DEFAULT_DECISIONS = review.DEFAULT_DECISIONS
DEFAULT_OWNER_CATALOG = review.DEFAULT_SEMANTICS
ALLOWED_NAME_ORIGINS = {"generated", "owner"}
ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"


def serialized(document: object) -> str:
    return json.dumps(document, indent=2, sort_keys=True) + "\n"


def alpha_suffix(index: int) -> str:
    if index < 0:
        raise ValueError("suffix index must be non-negative")
    value = ""
    while True:
        value = ALPHA[index % len(ALPHA)] + value
        index = index // len(ALPHA) - 1
        if index < 0:
            return value


def owner_name_for_entry(
    entry: dict[str, Any],
    owner_catalog: dict[str, dict[str, object]],
) -> str | None:
    source = owner_catalog.get(str(entry["source"]))
    if source is None:
        return None
    matches = [
        candidate
        for candidate in source["entries"]
        if candidate["rect"] == entry["rect"]
        and candidate["selectionSha256"] == entry["selectionSha256"]
        and "semanticName" in candidate["fields"]
    ]
    if len(matches) > 1:
        raise ValueError(f"{entry['candidateId']}: multiple owner semantic names match")
    if not matches:
        return None
    return str(matches[0]["fields"]["semanticName"]["value"])


def current_decision(entry: dict[str, Any], decisions: dict[str, Any]) -> dict[str, Any]:
    decision = decisions.get(entry["candidateId"])
    if not isinstance(decision, dict):
        raise ValueError(f"{entry['candidateId']}: current review decision is missing")
    expected = (
        decision.get("source") == entry["source"]
        and decision.get("sourceSha256") == entry["sourceSha256"]
        and decision.get("candidateSha256") == entry["candidateSha256"]
    )
    if not expected:
        raise ValueError(f"{entry['candidateId']}: review decision hash is stale")
    return decision


def is_owner_name(
    entry: dict[str, Any],
    decision: dict[str, Any],
    owner_catalog: dict[str, dict[str, object]],
) -> bool:
    origin = decision.get("semanticNameOrigin")
    if origin not in ALLOWED_NAME_ORIGINS | {None}:
        raise ValueError(f"{entry['candidateId']}: invalid semanticNameOrigin")
    if origin is not None:
        return origin == "owner"
    owner_name = owner_name_for_entry(entry, owner_catalog)
    return owner_name is not None and owner_name == decision.get("semanticName")


def allocate_variant(base: str, unavailable: set[str]) -> str:
    for index in range(26 * 27):
        candidate = f"{base}_{alpha_suffix(index)}"
        if len(candidate) <= 100 and candidate not in unavailable:
            return candidate
    raise ValueError(f"cannot allocate a collision-safe variant for {base}")


def build_classifier_catalogs(
    plan: dict[str, Any],
    outputs: dict[str, Any],
    gold: dict[str, Any],
    decisions: dict[str, Any],
    owner_catalog: dict[str, dict[str, object]],
) -> tuple[dict[str, dict[str, Any]], dict[str, int]]:
    prediction_records = benchmark.import_constrained_outputs(plan, outputs, gold)
    predictions = {
        record["itemId"]: record["predictions"][0]["semanticName"] for record in prediction_records
    }
    entries = []
    protected = 0
    for entry in gold["entries"]:
        decision = current_decision(entry, decisions)
        if decision.get("decision") != "approved":
            continue
        if is_owner_name(entry, decision, owner_catalog):
            protected += 1
            continue
        current_name = review.semantic_field_value(
            "semanticName",
            decision.get("semanticName"),
            DEFAULT_DECISIONS,
            str(entry["candidateId"]),
        )
        entries.append(
            {
                "gold": entry,
                "currentName": current_name,
                "classifierLabel": predictions.get(entry["itemId"]),
            }
        )

    reserved = {
        str(decision.get("semanticName"))
        for decision in decisions.values()
        if isinstance(decision, dict)
        and decision.get("decision") == "approved"
        and isinstance(decision.get("semanticName"), str)
        and review.SEMANTIC_NAME_RE.fullmatch(str(decision["semanticName"]))
    }
    predicted_names = [
        str(entry["classifierLabel"]) for entry in entries if entry["classifierLabel"] is not None
    ]
    prefixes = benchmark.family_prefixes(list(reserved) + predicted_names)
    allocated: set[str] = set()
    entries.sort(
        key=lambda entry: (
            str(entry["classifierLabel"] or "~"),
            entry["classifierLabel"] != entry["currentName"],
            entry["gold"]["source"],
            entry["gold"]["itemId"],
        )
    )
    status_counts: dict[str, int] = defaultdict(int)
    documents_by_source: dict[str, list[dict[str, Any]]] = defaultdict(list)
    source_hashes: dict[str, str] = {}
    for entry in entries:
        gold_entry = entry["gold"]
        current_name = str(entry["currentName"])
        classifier_label = entry["classifierLabel"]
        evidence = {"closed-set-vision-classifier"}
        if classifier_label is None:
            proposed_name = current_name
            status = "abstained"
            confidence = "low"
            evidence.add("classifier-abstained")
        elif classifier_label == current_name:
            proposed_name = current_name
            status = "unchanged"
            confidence = "medium"
            evidence.add("classifier-unchanged")
        elif classifier_label not in reserved and classifier_label not in allocated:
            proposed_name = str(classifier_label)
            status = "classified"
            confidence = "medium"
        else:
            family = benchmark.semantic_family(classifier_label, prefixes)
            proposed_name = allocate_variant(family, reserved | allocated)
            status = "collision-disambiguated"
            confidence = "medium"
            evidence.add("collision-safe-variant")
        if proposed_name in allocated:
            raise ValueError(f"duplicate classifier proposal: {proposed_name}")
        owners = {
            candidate_id
            for candidate_id, decision in decisions.items()
            if isinstance(decision, dict)
            and decision.get("decision") == "approved"
            and decision.get("semanticName") == proposed_name
        }
        if owners - {gold_entry["candidateId"]}:
            raise ValueError(
                f"{gold_entry['candidateId']}: proposal collides with {sorted(owners)[0]}"
            )
        allocated.add(proposed_name)
        status_counts[status] += 1
        source = str(gold_entry["source"])
        source_hashes[source] = str(gold_entry["sourceSha256"])
        documents_by_source[source].append(
            {
                "id": f"classifier-{str(gold_entry['candidateId']).lower().replace('_', '-')}",
                "rect": gold_entry["rect"],
                "selectionSha256": gold_entry["selectionSha256"],
                "reviewStatus": status,
                "classifierLabel": classifier_label,
                "currentSemanticName": current_name,
                "fields": {
                    "semanticName": {
                        "value": proposed_name,
                        "confidence": confidence,
                        "evidence": sorted(evidence),
                    }
                },
            }
        )

    documents = {
        source: {
            "schemaVersion": review.SEMANTIC_CATALOG_SCHEMA,
            "generatedBy": GENERATED_BY,
            "source": source,
            "sourceSha256": source_hashes[source],
            "classifier": {
                "provider": outputs["provider"],
                "model": outputs["model"],
                "corpusSha256": gold["corpusSha256"],
            },
            "entries": sorted(source_entries, key=lambda entry: entry["id"]),
        }
        for source, source_entries in documents_by_source.items()
    }
    stats = {
        "ownerProtected": protected,
        "generatedTargets": len(entries),
        "classified": status_counts["classified"],
        "collisionDisambiguated": status_counts["collision-disambiguated"],
        "unchanged": status_counts["unchanged"],
        "abstained": status_counts["abstained"],
    }
    return documents, stats


def write_catalog(documents: dict[str, dict[str, Any]], output: Path, *, check: bool) -> None:
    expected = {f"{source}.json": serialized(document) for source, document in documents.items()}
    existing = {path.name: path for path in output.glob("*.json")} if output.exists() else {}
    if check:
        if set(existing) != set(expected):
            raise ValueError(f"{output}: classifier suggestion file set is stale")
        for filename, content in expected.items():
            if existing[filename].read_text() != content:
                raise ValueError(f"{existing[filename]}: classifier suggestions are stale")
        return
    output.mkdir(parents=True, exist_ok=True)
    for filename, path in existing.items():
        document = json.loads(path.read_text())
        if document.get("generatedBy") != GENERATED_BY:
            raise ValueError(f"refusing to replace non-generated classifier catalog: {path}")
        if filename not in expected:
            path.unlink()
    for filename, content in expected.items():
        path = output / filename
        if path.exists():
            document = json.loads(path.read_text())
            if document.get("generatedBy") != GENERATED_BY:
                raise ValueError(f"refusing to replace non-generated classifier catalog: {path}")
        path.write_text(content)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "responses",
        type=Path,
        nargs="?",
        default=DEFAULT_BENCHMARK / "constrained-magica-responses.json",
    )
    parser.add_argument("--plan", type=Path, default=DEFAULT_BENCHMARK / "constrained-plan.json")
    parser.add_argument("--gold", type=Path, default=DEFAULT_BENCHMARK / "gold.json")
    parser.add_argument("--decisions", type=Path, default=DEFAULT_DECISIONS)
    parser.add_argument("--owner-catalog", type=Path, default=DEFAULT_OWNER_CATALOG)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--check", action="store_true")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    gold = benchmark.load_document(args.gold, benchmark.GOLD_SCHEMA)
    plan = benchmark.load_document(args.plan, benchmark.CONSTRAINED_PLAN_SCHEMA)
    outputs = benchmark.load_document(args.responses, benchmark.CONSTRAINED_OUTPUT_SCHEMA)
    decision_document = json.loads(args.decisions.read_text())
    if decision_document.get("schemaVersion") != "prop-candidate-decisions@1":
        raise ValueError(f"{args.decisions}: unsupported decision schema")
    owner_catalog = review.load_semantic_catalog(args.owner_catalog)
    documents, stats = build_classifier_catalogs(
        plan,
        outputs,
        gold,
        decision_document["decisions"],
        owner_catalog,
    )
    write_catalog(documents, args.output, check=args.check)
    action = "verified" if args.check else "wrote"
    print(
        f"{action} {stats['generatedTargets']} generated-name suggestions; "
        f"owner-protected={stats['ownerProtected']}, "
        f"classified={stats['classified']}, "
        f"collision-safe={stats['collisionDisambiguated']}, "
        f"unchanged={stats['unchanged']}, abstained={stats['abstained']}"
    )
    print(f"classifier catalog: {args.output}")


if __name__ == "__main__":
    main()
