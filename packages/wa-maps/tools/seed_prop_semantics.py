#!/usr/bin/env python3
"""Seed hash-bound prop semantics from current owner review decisions."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import render_prop_candidates as review

GENERATED_BY = "tools/seed_prop_semantics.py"


def load_document(path: Path, schema: str) -> dict[str, object]:
    document = json.loads(path.read_text())
    if document.get("schemaVersion") != schema:
        raise ValueError(f"{path}: unsupported schema")
    return document


def semantic_value(record: dict[str, object], field_name: str) -> object:
    value = record.get(field_name, [] if field_name in review.SEMANTIC_LIST_FIELDS else "")
    if isinstance(value, list):
        return sorted(set(value))
    return value


def build_catalog_documents(
    manifest_path: Path,
    decisions_path: Path,
    existing_catalog: dict[str, dict[str, object]] | None = None,
) -> tuple[dict[str, dict[str, object]], dict[str, int]]:
    manifest = load_document(manifest_path, "prop-candidate-review@1")
    decisions = load_document(decisions_path, "prop-candidate-decisions@1").get("decisions")
    if not isinstance(decisions, dict):
        raise ValueError(f"{decisions_path}: decisions must be an object")

    source_records: dict[str, dict[str, object]] = {}
    candidates: dict[str, tuple[dict[str, object], dict[str, object]]] = {}
    for source in manifest.get("sources", []):
        if not isinstance(source, dict):
            raise ValueError(f"{manifest_path}: source must be an object")
        source_key = source.get("key")
        source_hash = source.get("source_sha256")
        if not isinstance(source_key, str) or not isinstance(source_hash, str):
            raise ValueError(f"{manifest_path}: invalid source")
        source_records[source_key] = source
        for candidate in source.get("candidates", []):
            if not isinstance(candidate, dict) or not isinstance(
                candidate.get("candidate_id"), str
            ):
                raise ValueError(f"{manifest_path}:{source_key}: invalid candidate")
            candidates[candidate["candidate_id"]] = (source, candidate)

    entries_by_source: dict[str, list[dict[str, object]]] = {
        source_key: [] for source_key in source_records
    }
    stats = {
        "currentApproved": 0,
        "seededCandidates": 0,
        "seededFields": 0,
        "ignoredInactive": 0,
    }
    for candidate_id, raw_decision in sorted(decisions.items()):
        if not isinstance(raw_decision, dict) or raw_decision.get("decision") != "approved":
            continue
        target = candidates.get(candidate_id)
        if target is None:
            stats["ignoredInactive"] += 1
            continue
        source, candidate = target
        if (
            raw_decision.get("source") != source.get("key")
            or raw_decision.get("sourceSha256") != source.get("source_sha256")
            or raw_decision.get("candidateSha256") != candidate.get("candidate_sha256")
        ):
            stats["ignoredInactive"] += 1
            continue
        fallback = candidate.get("metadata_fallback")
        current_proposal = candidate.get("metadata_suggestion", fallback)
        rect = candidate.get("rect")
        selection_hash = candidate.get("selection_sha256")
        if (
            not isinstance(fallback, dict)
            or not isinstance(current_proposal, dict)
            or not isinstance(rect, list)
            or not isinstance(selection_hash, str)
        ):
            raise ValueError(
                f"{manifest_path}:{candidate_id}: regenerate the review before seeding semantics"
            )

        stats["currentApproved"] += 1
        accepted = raw_decision.get("metadataDecision", "pending") == "accepted"
        semantic_name_origin = raw_decision.get("semanticNameOrigin")
        if semantic_name_origin not in {None, "generated", "owner"}:
            raise ValueError(f"{decisions_path}:{candidate_id}: invalid semanticNameOrigin")
        existing_fields: dict[str, dict[str, object]] = {}
        existing_source = (existing_catalog or {}).get(str(source["key"]))
        if existing_source is not None:
            if existing_source.get("sourceSha256") != source.get("source_sha256"):
                raise ValueError(
                    f"{existing_source['path']}: source hash no longer matches current manifest"
                )
            matches = [
                entry
                for entry in existing_source["entries"]
                if entry["rect"] == rect and entry["selectionSha256"] == selection_hash
            ]
            if len(matches) > 1:
                raise ValueError(f"{candidate_id}: multiple existing semantic entries match")
            if matches:
                existing_fields = matches[0]["fields"]
        fields: dict[str, dict[str, object]] = {}
        for field_name in review.SEMANTIC_FIELDS:
            value = semantic_value(raw_decision, field_name)
            fallback_value = semantic_value(fallback, field_name)
            proposal_value = semantic_value(current_proposal, field_name)
            existing_field = existing_fields.get(field_name)
            preserves_existing = bool(
                existing_field is not None and value == existing_field.get("value")
            )
            owner_name = semantic_name_origin == "owner" or (
                semantic_name_origin is None and preserves_existing
            )
            if field_name == "semanticName" and not owner_name:
                continue
            if (
                field_name == "semanticName"
                and isinstance(value, str)
                and review.SEMANTIC_PLACEHOLDER_RE.search(value)
                and not accepted
            ):
                continue
            if value in ("", []) or (
                not accepted
                and not preserves_existing
                and value in (fallback_value, proposal_value)
            ):
                continue
            validated = review.semantic_field_value(
                field_name,
                value,
                decisions_path,
                candidate_id,
            )
            if preserves_existing and not accepted:
                fields[field_name] = {
                    "value": validated,
                    "confidence": existing_field["confidence"],
                    "evidence": existing_field["evidence"],
                }
            else:
                fields[field_name] = {
                    "value": validated,
                    "confidence": "high",
                    "evidence": ["owner-accepted-review" if accepted else "owner-adjusted-review"],
                }
        if not fields:
            continue
        entries_by_source[str(source["key"])].append(
            {
                "id": f"review-{candidate_id.lower().replace('_', '-')}",
                "rect": rect,
                "selectionSha256": selection_hash,
                "fields": fields,
            }
        )
        stats["seededCandidates"] += 1
        stats["seededFields"] += len(fields)

    documents = {}
    for source_key, entries in entries_by_source.items():
        if not entries:
            continue
        source = source_records[source_key]
        documents[source_key] = {
            "schemaVersion": review.SEMANTIC_CATALOG_SCHEMA,
            "generatedBy": GENERATED_BY,
            "source": source_key,
            "sourceSha256": source["source_sha256"],
            "entries": entries,
        }
    return documents, stats


def serialized(document: dict[str, object]) -> str:
    return json.dumps(document, indent=2, sort_keys=True) + "\n"


def write_catalog(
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
            raise ValueError(f"semantic catalog is not current: {details}")
        return

    output.mkdir(parents=True, exist_ok=True)
    for name in unexpected:
        document = json.loads(existing[name].read_text())
        if document.get("generatedBy") != GENERATED_BY:
            raise ValueError(f"refusing to delete non-generated semantic catalog: {existing[name]}")
        existing[name].unlink()
    for name, content in expected.items():
        path = output / name
        if path.exists():
            document = json.loads(path.read_text())
            if document.get("generatedBy") != GENERATED_BY:
                raise ValueError(f"refusing to replace non-generated semantic catalog: {path}")
        path.write_text(content)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--manifest",
        type=Path,
        default=review.DEFAULT_OUTPUT / "manifest.json",
    )
    parser.add_argument("--decisions", type=Path, default=review.DEFAULT_DECISIONS)
    parser.add_argument("--output", type=Path, default=review.DEFAULT_SEMANTICS)
    parser.add_argument("--check", action="store_true")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    documents, stats = build_catalog_documents(
        args.manifest,
        args.decisions,
        review.load_semantic_catalog(args.output),
    )
    write_catalog(documents, args.output, check=args.check)
    action = "verified" if args.check else "wrote"
    print(
        f"{action} {len(documents)} source catalogs: "
        f"{stats['seededCandidates']} candidates / {stats['seededFields']} fields "
        f"from {stats['currentApproved']} current approved crops; "
        f"ignored {stats['ignoredInactive']} inactive approvals"
    )


if __name__ == "__main__":
    main()
