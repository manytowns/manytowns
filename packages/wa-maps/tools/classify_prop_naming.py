#!/usr/bin/env python3
"""Build and import a bounded open-set naming queue for reviewed prop crops."""

from __future__ import annotations

import argparse
import json
import re
import shutil
from collections import defaultdict
from pathlib import Path
from typing import Any

import benchmark_prop_semantics as benchmark
import import_prop_classifier_suggestions as classifier
import render_prop_candidates as review

PLAN_SCHEMA = "prop-semantic-naming-plan@1"
OUTPUT_SCHEMA = "prop-semantic-naming-output@1"
GENERATED_BY = "tools/classify_prop_naming.py"
DEFAULT_OUTPUT = review.PKG / "preview/prop-semantic-naming-current"
DEFAULT_SUGGESTIONS = review.PKG / "markup/prop-semantic-naming-suggestions"
DEFAULT_CLOSED_SUGGESTIONS = review.DEFAULT_CLASSIFIER_SUGGESTIONS
MAX_BATCH_SIZE = 10


def serialized(document: object) -> str:
    return json.dumps(document, indent=2, sort_keys=True) + "\n"


def semantic_key(
    source: str, rect: list[int], selection_hash: str
) -> tuple[str, tuple[int, ...], str]:
    return source, tuple(rect), selection_hash


def catalog_keys(catalog: dict[str, dict[str, object]]) -> set[tuple[str, tuple[int, ...], str]]:
    return {
        semantic_key(source, entry["rect"], str(entry["selectionSha256"]))
        for source, document in catalog.items()
        for entry in document["entries"]
    }


def owner_keys(catalog: dict[str, dict[str, object]]) -> set[tuple[str, tuple[int, ...], str]]:
    return {
        semantic_key(source, entry["rect"], str(entry["selectionSha256"]))
        for source, document in catalog.items()
        for entry in document["entries"]
        if "semanticName" in entry["fields"]
    }


def current_decisions(path: Path) -> tuple[dict[str, Any], dict[str, Any]]:
    document = benchmark.load_document(path, "prop-candidate-decisions@1")
    decisions = document.get("decisions")
    if not isinstance(decisions, dict):
        raise ValueError(f"{path}: decisions must be an object")
    return document, decisions


def naming_ready_ids(
    manifest: dict[str, Any],
    decisions: dict[str, Any],
    owner_catalog: dict[str, dict[str, object]],
    covered_catalogs: list[dict[str, dict[str, object]]],
) -> dict[str, list[str]]:
    protected = owner_keys(owner_catalog)
    covered = set().union(*(catalog_keys(catalog) for catalog in covered_catalogs))
    result: dict[str, list[str]] = defaultdict(list)
    for source in manifest.get("sources", []):
        source_key = source.get("key")
        source_hash = source.get("source_sha256")
        if not isinstance(source_key, str) or not isinstance(source_hash, str):
            raise ValueError("manifest contains an invalid source identity")
        for candidate in source.get("candidates", []):
            candidate_id = candidate.get("candidate_id")
            rect = candidate.get("rect")
            selection_hash = candidate.get("selection_sha256")
            if (
                not isinstance(candidate_id, str)
                or not isinstance(rect, list)
                or not isinstance(selection_hash, str)
            ):
                raise ValueError(f"{source_key}: candidate is missing its naming identity")
            decision = decisions.get(candidate_id)
            if not isinstance(decision, dict):
                continue
            if (
                decision.get("source") != source_key
                or decision.get("sourceSha256") != source_hash
                or decision.get("candidateSha256") != candidate.get("candidate_sha256")
            ):
                continue
            if decision.get("decision") != "approved":
                continue
            if decision.get("collisionDecision") not in {"correct", "none"}:
                continue
            origin = decision.get("semanticNameOrigin")
            if origin not in {None, "generated", "owner"}:
                raise ValueError(f"{candidate_id}: invalid semanticNameOrigin")
            key = semantic_key(source_key, rect, selection_hash)
            legacy_owner = origin is None and key in protected
            if origin == "owner" or legacy_owner or key in covered:
                continue
            result[source_key].append(candidate_id)
    return {source: sorted(candidate_ids) for source, candidate_ids in result.items()}


def naming_prompt(source_context: dict[str, str], item_count: int) -> str:
    return (
        f"Name {item_count} isolated pixel-art props from the "
        f"{source_context['title']} collection. The contact sheet cells are labeled IMAGE 01 "
        f"through IMAGE {item_count:02d}; each cell shows the same transparent sprite on dark "
        "and light backgrounds. Return only a JSON array of exactly that many uppercase ASCII "
        "semantic identifiers in image order. Use two to six concrete visual tokens joined by "
        "underscores, such as STACKED_RUBBER_TIRES or BLUE_METAL_TRASH_BIN. Do not use source "
        "coordinates, PROP, OBJECT, ASSET, UNKNOWN, prose, markdown, or explanations. Every name "
        "must be unique within the batch. Distinguish similar variants by visible count, material, "
        "color, orientation, contents, or condition; use a letter suffix only when two sprites are "
        "visually indistinguishable."
    )


def build_plan(
    manifest_path: Path,
    decisions_path: Path,
    retries_path: Path,
    owner_catalog_path: Path,
    closed_suggestions_path: Path,
    open_suggestions_path: Path,
    output: Path,
    *,
    specs: dict[str, review.SourceSpec] | None = None,
    batch_size: int = MAX_BATCH_SIZE,
) -> dict[str, Any]:
    if not 1 <= batch_size <= MAX_BATCH_SIZE:
        raise ValueError(f"batch size must be between 1 and {MAX_BATCH_SIZE}")
    manifest = benchmark.load_document(manifest_path, "prop-candidate-review@1")
    _, decisions = current_decisions(decisions_path)
    retries = review.load_review_retries(retries_path)
    owner_catalog = review.load_semantic_catalog(owner_catalog_path)
    closed_suggestions = review.load_semantic_catalog(closed_suggestions_path)
    open_suggestions = review.load_semantic_catalog(open_suggestions_path)
    ready_by_source = naming_ready_ids(
        manifest,
        decisions,
        owner_catalog,
        [closed_suggestions, open_suggestions],
    )
    manifest_candidates = benchmark.candidate_index(manifest)
    source_specs = specs or review.SOURCES
    staging = output.with_name(f".{output.name}.staging")
    shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=True)
    entries: list[dict[str, Any]] = []
    try:
        for source_key in sorted(ready_by_source):
            spec = source_specs.get(source_key)
            if spec is None:
                raise ValueError(f"{source_key}: no source specification is available")
            source_record = manifest_candidates[ready_by_source[source_key][0]][0]
            material = review.materialize_source(spec)
            source_hash = material.sha256
            if source_hash != source_record.get("source_sha256"):
                raise ValueError(f"{source_key}: source image hash is stale")
            source_image, _ = review.apply_chroma_keys(material.image, spec.chroma_keys)
            discovery = review.detect_candidates(source_image, spec)
            refinement = review.apply_review_refinement(
                spec,
                source_image,
                discovery,
                decisions,
                source_hash,
                retries,
            )
            active = {candidate.candidate_id: candidate for candidate in refinement.candidates}
            for candidate_id in ready_by_source[source_key]:
                manifest_source, manifest_candidate = manifest_candidates[candidate_id]
                candidate = active.get(candidate_id)
                if candidate is None:
                    raise ValueError(f"{candidate_id}: naming-ready candidate is no longer active")
                selection = refinement.selection_masks[candidate_id]
                candidate_hash = review.candidate_sha256(candidate, selection)
                selection_hash = review.selection_sha256(candidate, selection)
                if candidate_hash != manifest_candidate.get("candidate_sha256"):
                    raise ValueError(f"{candidate_id}: candidate hash is stale")
                if selection_hash != manifest_candidate.get("selection_sha256"):
                    raise ValueError(f"{candidate_id}: selection hash is stale")
                item_id = benchmark.sha256_bytes(
                    f"naming:{source_key}:{source_hash}:{candidate_hash}:{selection_hash}".encode()
                )[:20]
                native = benchmark.isolated_sprite(source_image, candidate, selection)
                presentation = benchmark.classifier_presentation(native)
                image_path = Path("images") / source_key / f"{item_id}.png"
                native_path = Path("native") / source_key / f"{item_id}.png"
                (staging / image_path).parent.mkdir(parents=True, exist_ok=True)
                (staging / native_path).parent.mkdir(parents=True, exist_ok=True)
                presentation.save(staging / image_path)
                native.save(staging / native_path)
                entries.append(
                    {
                        "itemId": item_id,
                        "candidateId": candidate_id,
                        "source": source_key,
                        "sourceSha256": source_hash,
                        "candidateSha256": candidate_hash,
                        "selectionSha256": selection_hash,
                        "rect": list(candidate.rect),
                        "imagePath": image_path.as_posix(),
                        "imageSha256": review.file_sha256(staging / image_path),
                        "nativeImagePath": native_path.as_posix(),
                        "nativeImageSha256": review.file_sha256(staging / native_path),
                        "sourceContext": benchmark.context_for_source(manifest_source),
                        "geometry": benchmark.geometry_for_candidate(candidate, native),
                        "currentSemanticName": decisions[candidate_id].get("semanticName"),
                    }
                )
        entries.sort(key=lambda entry: (entry["source"], entry["candidateId"]))
        corpus_hash = benchmark.sha256_bytes(
            json.dumps(
                [
                    [entry["itemId"], entry["candidateSha256"], entry["selectionSha256"]]
                    for entry in entries
                ],
                separators=(",", ":"),
            ).encode()
        )
        batches = []
        by_source: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for entry in entries:
            by_source[str(entry["source"])].append(entry)
        for source in sorted(by_source):
            source_entries = by_source[source]
            for batch_index, offset in enumerate(
                range(0, len(source_entries), batch_size), start=1
            ):
                items = source_entries[offset : offset + batch_size]
                context = items[0]["sourceContext"]
                batches.append(
                    {
                        "id": f"{source}-{batch_index:03d}",
                        "source": source,
                        "sourceContext": context,
                        "prompt": naming_prompt(context, len(items)),
                        "requiredOutputCount": len(items),
                        "items": items,
                    }
                )
        plan = {
            "schemaVersion": PLAN_SCHEMA,
            "manifestSha256": review.file_sha256(manifest_path),
            "decisionsSha256": review.file_sha256(decisions_path),
            "corpusSha256": corpus_hash,
            "entryCount": len(entries),
            "sourceCount": len(by_source),
            "batchSize": batch_size,
            "batches": batches,
        }
        benchmark.render_constrained_sheets(
            plan,
            image_root=staging,
            output_dir=staging / "contact-sheets",
        )
        (staging / "plan.json").write_text(serialized(plan))
        (staging / "README.md").write_text(
            "# Current prop naming queue\n\n"
            f"{len(entries)} hash-bound crops in {len(batches)} batches. This directory is "
            "replaced on every plan run. Upload only the numbered contact sheets; the decision "
            "ledger and source sheets remain local.\n"
        )
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    if output.exists():
        shutil.rmtree(output)
    staging.replace(output)
    return plan


def normalized_model_name(value: object) -> str:
    name = re.sub(r"[^A-Z0-9]+", "_", str(value).strip().upper()).strip("_")
    name = re.sub(r"_+", "_", name)
    if not review.SEMANTIC_NAME_RE.fullmatch(name):
        raise ValueError(f"invalid classifier semantic name {value!r}")
    if review.SEMANTIC_PLACEHOLDER_RE.search(name):
        raise ValueError(f"classifier semantic name contains source coordinates: {name}")
    banned = {"PROP", "OBJECT", "ASSET", "UNKNOWN"}
    if name in banned or any(token in banned for token in name.split("_")):
        raise ValueError(f"classifier semantic name is too generic: {name}")
    return name


def response_names(response: object, batch: dict[str, Any]) -> list[str]:
    if not isinstance(response, str):
        raise ValueError(f"{batch['id']}: classifier response must be text")
    start = response.find("[")
    end = response.rfind("]")
    if start < 0 or end < start:
        raise ValueError(f"{batch['id']}: classifier response does not contain a JSON array")
    try:
        values = json.loads(response[start : end + 1])
    except json.JSONDecodeError as error:
        raise ValueError(f"{batch['id']}: invalid classifier JSON array") from error
    if not isinstance(values, list) or len(values) != batch["requiredOutputCount"]:
        raise ValueError(f"{batch['id']}: expected {batch['requiredOutputCount']} classifier names")
    if not all(isinstance(value, str) for value in values):
        raise ValueError(f"{batch['id']}: classifier names must be strings")
    return [normalized_model_name(value) for value in values]


def response_by_item(plan: dict[str, Any], outputs: dict[str, Any]) -> dict[str, str]:
    if outputs.get("corpusSha256") != plan.get("corpusSha256"):
        raise ValueError("classifier output corpus hash does not match the naming plan")
    batches = {batch["id"]: batch for batch in plan["batches"]}
    responses: dict[str, dict[str, Any]] = {}
    for record in outputs.get("responses", []):
        if not isinstance(record, dict) or not isinstance(record.get("batchId"), str):
            raise ValueError("every classifier response requires a batchId")
        batch_id = record["batchId"]
        if batch_id not in batches:
            raise ValueError(f"unknown classifier batch {batch_id}")
        if batch_id in responses:
            raise ValueError(f"duplicate classifier batch {batch_id}")
        responses[batch_id] = record
    missing = sorted(set(batches) - set(responses))
    if missing:
        raise ValueError(f"classifier responses are missing batches: {', '.join(missing)}")
    predictions = {}
    for batch_id, batch in batches.items():
        names = response_names(responses[batch_id].get("response"), batch)
        for item, name in zip(batch["items"], names, strict=True):
            predictions[str(item["itemId"])] = name
    return predictions


def raw_generated_catalog(path: Path) -> dict[str, dict[str, Any]]:
    if not path.exists():
        return {}
    review.load_semantic_catalog(path)
    documents = {}
    for document_path in sorted(path.glob("*.json")):
        document = json.loads(document_path.read_text())
        if document.get("generatedBy") != GENERATED_BY:
            raise ValueError(f"refusing to merge non-generated naming catalog: {document_path}")
        documents[str(document["source"])] = document
    return documents


def active_approved_keys(
    manifest: dict[str, Any], decisions: dict[str, Any]
) -> set[tuple[str, tuple[int, ...], str]]:
    active = set()
    for source in manifest.get("sources", []):
        source_key = str(source["key"])
        source_hash = source["source_sha256"]
        for candidate in source.get("candidates", []):
            candidate_id = candidate["candidate_id"]
            decision = decisions.get(candidate_id)
            if not isinstance(decision, dict) or decision.get("decision") != "approved":
                continue
            if (
                decision.get("source") == source_key
                and decision.get("sourceSha256") == source_hash
                and decision.get("candidateSha256") == candidate.get("candidate_sha256")
            ):
                active.add(
                    semantic_key(
                        source_key,
                        candidate["rect"],
                        candidate["selection_sha256"],
                    )
                )
    return active


def build_suggestion_documents(
    plan: dict[str, Any],
    outputs: dict[str, Any],
    manifest: dict[str, Any],
    decisions: dict[str, Any],
    existing_documents: dict[str, dict[str, Any]],
    reserved_catalogs: list[dict[str, dict[str, object]]],
) -> tuple[dict[str, dict[str, Any]], dict[str, int]]:
    predictions = response_by_item(plan, outputs)
    active = active_approved_keys(manifest, decisions)
    source_hashes = {
        str(source["key"]): str(source["source_sha256"]) for source in manifest["sources"]
    }
    retained: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for source, document in existing_documents.items():
        if document.get("sourceSha256") != source_hashes.get(source):
            continue
        for entry in document["entries"]:
            key = semantic_key(source, entry["rect"], str(entry["selectionSha256"]))
            if key in active:
                retained[source].append(entry)

    reserved = {
        str(decision.get("semanticName"))
        for decision in decisions.values()
        if isinstance(decision, dict)
        and decision.get("decision") == "approved"
        and isinstance(decision.get("semanticName"), str)
        and review.SEMANTIC_NAME_RE.fullmatch(str(decision["semanticName"]))
    }
    for catalog in reserved_catalogs:
        for document in catalog.values():
            for entry in document["entries"]:
                field = entry["fields"].get("semanticName")
                if field is not None:
                    reserved.add(str(field["value"]))
    for entries in retained.values():
        for entry in entries:
            reserved.add(str(entry["fields"]["semanticName"]["value"]))

    existing_keys = {
        semantic_key(source, entry["rect"], str(entry["selectionSha256"]))
        for source, entries in retained.items()
        for entry in entries
    }
    item_records = [item for batch in plan["batches"] for item in batch["items"]]
    item_records.sort(key=lambda item: (item["source"], item["candidateId"]))
    added = 0
    collision_safe = 0
    for item in item_records:
        key = semantic_key(item["source"], item["rect"], item["selectionSha256"])
        if key in existing_keys:
            continue
        decision = decisions.get(item["candidateId"])
        if (
            not isinstance(decision, dict)
            or decision.get("decision") != "approved"
            or decision.get("collisionDecision") not in {"correct", "none"}
            or decision.get("source") != item["source"]
            or decision.get("sourceSha256") != item["sourceSha256"]
            or decision.get("candidateSha256") != item["candidateSha256"]
        ):
            raise ValueError(f"{item['candidateId']}: naming plan is stale")
        base_name = predictions[item["itemId"]]
        proposed_name = base_name
        evidence = {"open-set-vision-classifier"}
        status = "classified"
        if proposed_name in reserved:
            proposed_name = classifier.allocate_variant(base_name, reserved)
            evidence.add("collision-safe-variant")
            status = "collision-disambiguated"
            collision_safe += 1
        reserved.add(proposed_name)
        source = str(item["source"])
        retained[source].append(
            {
                "id": f"naming-{str(item['candidateId']).lower().replace('_', '-')}",
                "rect": item["rect"],
                "selectionSha256": item["selectionSha256"],
                "reviewStatus": status,
                "classifierLabel": base_name,
                "currentSemanticName": item.get("currentSemanticName"),
                "classifier": {
                    "provider": outputs["provider"],
                    "model": outputs["model"],
                    "corpusSha256": plan["corpusSha256"],
                },
                "fields": {
                    "semanticName": {
                        "value": proposed_name,
                        "confidence": "medium",
                        "evidence": sorted(evidence),
                    }
                },
            }
        )
        existing_keys.add(key)
        added += 1

    documents = {
        source: {
            "schemaVersion": review.SEMANTIC_CATALOG_SCHEMA,
            "generatedBy": GENERATED_BY,
            "source": source,
            "sourceSha256": source_hashes[source],
            "entries": sorted(entries, key=lambda entry: entry["id"]),
        }
        for source, entries in retained.items()
        if entries
    }
    return documents, {
        "added": added,
        "collisionDisambiguated": collision_safe,
        "retained": sum(len(entries) for entries in retained.values()) - added,
        "total": sum(len(document["entries"]) for document in documents.values()),
    }


def prune_suggestion_documents(
    manifest: dict[str, Any],
    decisions: dict[str, Any],
    existing_documents: dict[str, dict[str, Any]],
    reserved_catalogs: list[dict[str, dict[str, object]]],
) -> tuple[dict[str, dict[str, Any]], dict[str, int]]:
    active = active_approved_keys(manifest, decisions)
    reserved = set().union(*(catalog_keys(catalog) for catalog in reserved_catalogs))
    source_hashes = {
        str(source["key"]): str(source["source_sha256"]) for source in manifest["sources"]
    }
    retained: dict[str, list[dict[str, Any]]] = defaultdict(list)
    superseded = 0
    inactive = 0
    for source, document in existing_documents.items():
        if document.get("sourceSha256") != source_hashes.get(source):
            inactive += len(document["entries"])
            continue
        for entry in document["entries"]:
            key = semantic_key(source, entry["rect"], str(entry["selectionSha256"]))
            if key not in active:
                inactive += 1
            elif key in reserved:
                superseded += 1
            else:
                retained[source].append(entry)

    documents = {
        source: {
            "schemaVersion": review.SEMANTIC_CATALOG_SCHEMA,
            "generatedBy": GENERATED_BY,
            "source": source,
            "sourceSha256": source_hashes[source],
            "entries": sorted(entries, key=lambda entry: entry["id"]),
        }
        for source, entries in retained.items()
        if entries
    }
    return documents, {
        "retained": sum(len(entries) for entries in retained.values()),
        "superseded": superseded,
        "inactive": inactive,
    }


def write_catalog(documents: dict[str, dict[str, Any]], output: Path, *, check: bool) -> None:
    expected = {f"{source}.json": serialized(document) for source, document in documents.items()}
    existing = {path.name: path for path in output.glob("*.json")} if output.exists() else {}
    if check:
        if set(existing) != set(expected):
            raise ValueError(f"{output}: naming suggestion file set is stale")
        for filename, content in expected.items():
            if existing[filename].read_text() != content:
                raise ValueError(f"{existing[filename]}: naming suggestions are stale")
        return
    output.mkdir(parents=True, exist_ok=True)
    for filename, path in existing.items():
        document = json.loads(path.read_text())
        if document.get("generatedBy") != GENERATED_BY:
            raise ValueError(f"refusing to replace non-generated naming catalog: {path}")
        if filename not in expected:
            path.unlink()
    for filename, content in expected.items():
        path = output / filename
        if path.exists():
            document = json.loads(path.read_text())
            if document.get("generatedBy") != GENERATED_BY:
                raise ValueError(f"refusing to replace non-generated naming catalog: {path}")
        path.write_text(content)


def validate_current_catalog(
    manifest: dict[str, Any],
    decisions: dict[str, Any],
    naming_catalog: dict[str, dict[str, object]],
    reserved_catalogs: list[dict[str, dict[str, object]]],
) -> int:
    active = active_approved_keys(manifest, decisions)
    reserved_keys = set().union(*(catalog_keys(catalog) for catalog in reserved_catalogs))
    reserved_names = {
        str(field["value"])
        for catalog in reserved_catalogs
        for document in catalog.values()
        for entry in document["entries"]
        if (field := entry["fields"].get("semanticName")) is not None
    }
    count = 0
    for source, document in naming_catalog.items():
        for entry in document["entries"]:
            key = semantic_key(source, entry["rect"], str(entry["selectionSha256"]))
            if key not in active:
                raise ValueError(f"{source}:{entry['id']}: naming suggestion is not current")
            if key in reserved_keys:
                raise ValueError(f"{source}:{entry['id']}: naming catalogs overlap")
            name = str(entry["fields"]["semanticName"]["value"])
            if name in reserved_names:
                raise ValueError(f"{source}:{entry['id']}: duplicate semantic name {name}")
            reserved_names.add(name)
            count += 1
    return count


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="command", required=True)
    plan = subcommands.add_parser("plan", help="replace the bounded current naming queue")
    plan.add_argument("--manifest", type=Path, default=review.DEFAULT_OUTPUT / "manifest.json")
    plan.add_argument("--decisions", type=Path, default=review.DEFAULT_DECISIONS)
    plan.add_argument("--retries", type=Path, default=review.DEFAULT_RETRIES)
    plan.add_argument("--owner-catalog", type=Path, default=review.DEFAULT_SEMANTICS)
    plan.add_argument("--closed-suggestions", type=Path, default=DEFAULT_CLOSED_SUGGESTIONS)
    plan.add_argument("--open-suggestions", type=Path, default=DEFAULT_SUGGESTIONS)
    plan.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    plan.add_argument("--batch-size", type=int, default=MAX_BATCH_SIZE)

    import_parser = subcommands.add_parser("import", help="import completed naming responses")
    import_parser.add_argument(
        "responses",
        type=Path,
        nargs="?",
        default=DEFAULT_OUTPUT / "responses.json",
    )
    import_parser.add_argument("--plan", type=Path, default=DEFAULT_OUTPUT / "plan.json")
    import_parser.add_argument(
        "--manifest", type=Path, default=review.DEFAULT_OUTPUT / "manifest.json"
    )
    import_parser.add_argument("--decisions", type=Path, default=review.DEFAULT_DECISIONS)
    import_parser.add_argument("--owner-catalog", type=Path, default=review.DEFAULT_SEMANTICS)
    import_parser.add_argument(
        "--closed-suggestions", type=Path, default=DEFAULT_CLOSED_SUGGESTIONS
    )
    import_parser.add_argument("--output", type=Path, default=DEFAULT_SUGGESTIONS)
    import_parser.add_argument("--check", action="store_true")
    check = subcommands.add_parser(
        "check", help="validate naming suggestions against current crops"
    )
    check.add_argument("--manifest", type=Path, default=review.DEFAULT_OUTPUT / "manifest.json")
    check.add_argument("--decisions", type=Path, default=review.DEFAULT_DECISIONS)
    check.add_argument("--owner-catalog", type=Path, default=review.DEFAULT_SEMANTICS)
    check.add_argument("--closed-suggestions", type=Path, default=DEFAULT_CLOSED_SUGGESTIONS)
    check.add_argument("--output", type=Path, default=DEFAULT_SUGGESTIONS)
    prune = subcommands.add_parser(
        "prune", help="remove generated suggestions superseded by owner review"
    )
    prune.add_argument("--manifest", type=Path, default=review.DEFAULT_OUTPUT / "manifest.json")
    prune.add_argument("--decisions", type=Path, default=review.DEFAULT_DECISIONS)
    prune.add_argument("--owner-catalog", type=Path, default=review.DEFAULT_SEMANTICS)
    prune.add_argument("--closed-suggestions", type=Path, default=DEFAULT_CLOSED_SUGGESTIONS)
    prune.add_argument("--output", type=Path, default=DEFAULT_SUGGESTIONS)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    if args.command == "plan":
        plan = build_plan(
            args.manifest,
            args.decisions,
            args.retries,
            args.owner_catalog,
            args.closed_suggestions,
            args.open_suggestions,
            args.output,
            batch_size=args.batch_size,
        )
        print(
            f"planned {plan['entryCount']} naming-ready crops from {plan['sourceCount']} "
            f"sources in {len(plan['batches'])} batches"
        )
        print(f"naming queue: {args.output}")
        return

    if args.command == "check":
        manifest = benchmark.load_document(args.manifest, "prop-candidate-review@1")
        _, decisions = current_decisions(args.decisions)
        naming_catalog = review.load_semantic_catalog(args.output)
        reserved_catalogs = [
            review.load_semantic_catalog(args.owner_catalog),
            review.load_semantic_catalog(args.closed_suggestions),
        ]
        count = validate_current_catalog(
            manifest,
            decisions,
            naming_catalog,
            reserved_catalogs,
        )
        print(f"verified {count} current open naming suggestions")
        print(f"naming catalog: {args.output}")
        return

    if args.command == "prune":
        manifest = benchmark.load_document(args.manifest, "prop-candidate-review@1")
        _, decisions = current_decisions(args.decisions)
        existing = raw_generated_catalog(args.output)
        reserved_catalogs = [
            review.load_semantic_catalog(args.owner_catalog),
            review.load_semantic_catalog(args.closed_suggestions),
        ]
        documents, stats = prune_suggestion_documents(
            manifest,
            decisions,
            existing,
            reserved_catalogs,
        )
        write_catalog(documents, args.output, check=False)
        print(
            f"wrote {stats['retained']} open naming suggestions; "
            f"pruned accepted={stats['superseded']}, inactive={stats['inactive']}"
        )
        print(f"naming catalog: {args.output}")
        return

    plan = benchmark.load_document(args.plan, PLAN_SCHEMA)
    outputs = benchmark.load_document(args.responses, OUTPUT_SCHEMA)
    manifest = benchmark.load_document(args.manifest, "prop-candidate-review@1")
    if plan.get("manifestSha256") != review.file_sha256(args.manifest):
        raise ValueError("naming plan manifest hash is stale")
    if plan.get("decisionsSha256") != review.file_sha256(args.decisions):
        raise ValueError("naming plan decision hash is stale")
    _, decisions = current_decisions(args.decisions)
    existing = raw_generated_catalog(args.output)
    reserved_catalogs = [
        review.load_semantic_catalog(args.owner_catalog),
        review.load_semantic_catalog(args.closed_suggestions),
    ]
    documents, stats = build_suggestion_documents(
        plan,
        outputs,
        manifest,
        decisions,
        existing,
        reserved_catalogs,
    )
    write_catalog(documents, args.output, check=args.check)
    action = "verified" if args.check else "wrote"
    print(
        f"{action} {stats['total']} open naming suggestions; added={stats['added']}, "
        f"retained={stats['retained']}, collision-safe={stats['collisionDisambiguated']}"
    )
    print(f"naming catalog: {args.output}")


if __name__ == "__main__":
    main()
