#!/usr/bin/env python3
"""Bulk-accept and promote the current, fully reviewed prefab candidate set.

The default mode is a read-only plan. Applying the plan requires an explicit
``--apply`` flag and publishes the complete runtime catalog before replacing the
decision ledger. Generated heuristic names are never accepted implicitly: a
candidate needs a classifier-backed proposal, an owner-authored name, or an
explicit command-line name override.
"""

from __future__ import annotations

import argparse
import json
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import promote_prop_candidates as promotion
import render_prop_candidates as review
from serve_prop_candidate_review import DecisionStore, load_catalog

DEFAULT_MANIFEST = review.DEFAULT_OUTPUT / "manifest.json"


@dataclass(frozen=True)
class BulkFinalizationPlan:
    payloads: tuple[dict[str, Any], ...]
    blockers: tuple[str, ...]
    retained_legacy: tuple[str, ...]
    already_promoted: int
    accepted_now: int
    promoted_now: int
    total_promoted: int


def load_document(path: Path, schema: str) -> dict[str, Any]:
    try:
        document = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError(f"cannot read {path}") from error
    if document.get("schemaVersion") != schema:
        raise ValueError(f"{path}: unsupported schema")
    return document


def parse_name_overrides(values: list[str]) -> dict[str, str]:
    overrides: dict[str, str] = {}
    for value in values:
        candidate_id, separator, semantic_name = value.partition("=")
        candidate_id = candidate_id.strip()
        semantic_name = semantic_name.strip()
        if not separator or not candidate_id or not semantic_name:
            raise ValueError("name overrides must use CANDIDATE_ID=SEMANTIC_NAME")
        if candidate_id in overrides:
            raise ValueError(f"duplicate name override for {candidate_id}")
        overrides[candidate_id] = semantic_name
    return overrides


def current_candidates(manifest: dict[str, Any]) -> dict[str, dict[str, Any]]:
    candidates: dict[str, dict[str, Any]] = {}
    for source in manifest.get("sources", []):
        if not isinstance(source, dict):
            raise ValueError("review manifest contains an invalid source")
        source_key = source.get("key")
        source_hash = source.get("source_sha256")
        if not isinstance(source_key, str) or not isinstance(source_hash, str):
            raise ValueError("review manifest contains an invalid source")
        for candidate in source.get("candidates", []):
            if not isinstance(candidate, dict) or not isinstance(
                candidate.get("candidate_id"), str
            ):
                raise ValueError(f"{source_key}: review manifest contains an invalid candidate")
            candidate_id = candidate["candidate_id"]
            if candidate_id in candidates:
                raise ValueError(f"duplicate candidate id: {candidate_id}")
            candidates[candidate_id] = {
                **candidate,
                "source": source_key,
                "sourceSha256": source_hash,
            }
    return candidates


def is_current(decision: dict[str, Any], candidate: dict[str, Any]) -> bool:
    return bool(
        decision.get("source") == candidate["source"]
        and decision.get("sourceSha256") == candidate["sourceSha256"]
        and decision.get("candidateSha256") == candidate.get("candidate_sha256")
    )


def effective_metadata(
    decision: dict[str, Any],
    candidate: dict[str, Any],
    semantic_name_override: str | None,
) -> dict[str, Any]:
    fallback = candidate.get("metadata_fallback")
    proposal = candidate.get("metadata_proposal")
    if not isinstance(fallback, dict) or not isinstance(proposal, dict):
        raise ValueError(f"{candidate['candidate_id']}: regenerate the review metadata")

    effective: dict[str, Any] = {}
    for field_name in review.SEMANTIC_FIELDS:
        saved = decision.get(field_name)
        inherited = field_name not in decision or saved == fallback.get(field_name)
        effective[field_name] = proposal.get(field_name) if inherited else saved
    if semantic_name_override is not None:
        effective["semanticName"] = semantic_name_override
    return effective


def finalization_payload(
    decision: dict[str, Any],
    candidate: dict[str, Any],
    semantic_name_override: str | None,
) -> dict[str, Any]:
    if decision.get("metadataDecision", "pending") == "accepted":
        metadata = {field_name: decision.get(field_name) for field_name in review.SEMANTIC_FIELDS}
        if semantic_name_override is not None:
            metadata["semanticName"] = semantic_name_override
    else:
        metadata = effective_metadata(decision, candidate, semantic_name_override)
    return {
        "candidateId": candidate["candidate_id"],
        "decision": decision["decision"],
        "collisionDecision": decision["collisionDecision"],
        "metadataDecision": "accepted",
        "semanticNameOrigin": "owner",
        "promotionDecision": "promoted",
        **metadata,
        "collisionNote": decision.get("collisionNote", ""),
        "note": decision.get("note", ""),
    }


def build_plan(
    manifest: dict[str, Any],
    decision_document: dict[str, Any],
    name_overrides: dict[str, str] | None = None,
    reserved_names: set[str] | None = None,
) -> BulkFinalizationPlan:
    decisions = decision_document.get("decisions")
    if not isinstance(decisions, dict):
        raise ValueError("decision file must contain a decisions object")
    candidates = current_candidates(manifest)
    overrides = dict(name_overrides or {})
    used_overrides: set[str] = set()
    payloads: list[dict[str, Any]] = []
    blockers: list[str] = []
    retained_legacy: list[str] = []
    already_promoted = 0
    accepted_now = 0
    promoted_now = 0

    for candidate_id, candidate in sorted(candidates.items()):
        raw_decision = decisions.get(candidate_id)
        if not isinstance(raw_decision, dict) or not is_current(raw_decision, candidate):
            continue
        if raw_decision.get("promotionDecision", "pending") == "promoted":
            already_promoted += 1
            continue
        if raw_decision.get("decision") != "approved" or raw_decision.get(
            "collisionDecision"
        ) not in {"correct", "none"}:
            continue

        metadata_accepted = raw_decision.get("metadataDecision", "pending") == "accepted"
        name_override = overrides.get(candidate_id)
        accepted_name = raw_decision.get("semanticName")
        if (
            metadata_accepted
            and name_override is None
            and isinstance(accepted_name, str)
            and accepted_name in (reserved_names or set())
        ):
            retained_legacy.append(f"{candidate_id}: {accepted_name}")
            continue
        proposal = candidate.get("metadata_proposal")
        proposal_origin = proposal.get("origin", "") if isinstance(proposal, dict) else ""
        owner_authored = raw_decision.get("semanticNameOrigin") == "owner"
        if not metadata_accepted and not (
            name_override is not None
            or owner_authored
            or "classifier" in str(proposal_origin).split("+")
        ):
            blockers.append(f"{candidate_id}: no owner- or classifier-reviewed semantic name")
            continue
        if name_override is not None:
            used_overrides.add(candidate_id)

        payload = finalization_payload(raw_decision, candidate, name_override)
        if payload["semanticName"] in (reserved_names or set()):
            blockers.append(
                f"{candidate_id}: semantic name collides with legacy prefab "
                f"{payload['semanticName']}"
            )
            continue
        payloads.append(payload)
        accepted_now += int(not metadata_accepted)
        promoted_now += 1

    unused_overrides = sorted(set(overrides) - used_overrides)
    if unused_overrides:
        raise ValueError(f"unused name overrides: {', '.join(unused_overrides)}")
    return BulkFinalizationPlan(
        payloads=tuple(payloads),
        blockers=tuple(blockers),
        retained_legacy=tuple(retained_legacy),
        already_promoted=already_promoted,
        accepted_now=accepted_now,
        promoted_now=promoted_now,
        total_promoted=already_promoted + promoted_now,
    )


def materialize_plan(
    plan: BulkFinalizationPlan,
    manifest_path: Path,
    decisions_path: Path,
) -> dict[str, Any]:
    with tempfile.TemporaryDirectory() as directory:
        temporary_decisions = Path(directory) / decisions_path.name
        if decisions_path.exists():
            shutil.copyfile(decisions_path, temporary_decisions)
        store = DecisionStore(temporary_decisions, load_catalog(manifest_path))
        for payload in plan.payloads:
            store.update(payload)
        return json.loads(temporary_decisions.read_text())


def publish_and_replace(
    document: dict[str, Any],
    decisions_path: Path,
    retries_path: Path,
    output_ts: Path,
    output_dir: Path,
) -> int:
    records = document.get("decisions")
    if not isinstance(records, dict):
        raise ValueError("finalized decision document is invalid")
    sheets = promotion.build_promoted_sheets(
        list(review.SOURCES.values()),
        promotion.PROMOTION_SOURCES,
        decisions_path,
        retries_path,
        promotion.legacy_prefab_names(),
        decisions=records,
    )
    promotion.write_outputs(sheets, output_ts, output_dir)

    decisions_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = decisions_path.with_name(f".{decisions_path.name}.bulk.tmp")
    try:
        temporary.write_text(json.dumps(document, indent=2, sort_keys=True) + "\n")
        temporary.replace(decisions_path)
    finally:
        temporary.unlink(missing_ok=True)
    return sum(len(sheet.prefabs) for sheet in sheets.values())


def verify_published(
    document: dict[str, Any],
    decisions_path: Path,
    retries_path: Path,
    output_ts: Path,
    output_dir: Path,
) -> int:
    records = document.get("decisions")
    if not isinstance(records, dict):
        raise ValueError("decision document is invalid")
    sheets = promotion.build_promoted_sheets(
        list(review.SOURCES.values()),
        promotion.PROMOTION_SOURCES,
        decisions_path,
        retries_path,
        promotion.legacy_prefab_names(),
        decisions=records,
    )
    promotion.write_outputs(sheets, output_ts, output_dir, check=True)
    return sum(len(sheet.prefabs) for sheet in sheets.values())


def assert_expected(plan: BulkFinalizationPlan, updates: int | None, promoted: int | None) -> None:
    if updates is not None and len(plan.payloads) != updates:
        raise ValueError(f"expected {updates} updates, planned {len(plan.payloads)}")
    if promoted is not None and plan.total_promoted != promoted:
        raise ValueError(f"expected {promoted} promoted candidates, planned {plan.total_promoted}")


def print_plan(plan: BulkFinalizationPlan) -> None:
    print(
        f"plan: {len(plan.payloads)} updates; {plan.accepted_now} metadata acceptances; "
        f"{plan.promoted_now} promotions; {plan.total_promoted} promoted after apply"
    )
    if plan.blockers:
        print(f"blocked: {len(plan.blockers)}")
        for blocker in plan.blockers:
            print(f"- {blocker}")
    if plan.retained_legacy:
        print(f"retained legacy equivalents: {len(plan.retained_legacy)}")
        for retained in plan.retained_legacy:
            print(f"- {retained}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true", help="publish and persist the plan")
    mode.add_argument("--check", action="store_true", help="verify nothing remains to finalize")
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument("--decisions", type=Path, default=review.DEFAULT_DECISIONS)
    parser.add_argument("--retries", type=Path, default=promotion.DEFAULT_RETRIES)
    parser.add_argument("--output-ts", type=Path, default=promotion.DEFAULT_OUTPUT_TS)
    parser.add_argument("--output-dir", type=Path, default=promotion.DEFAULT_OUTPUT_DIR)
    parser.add_argument(
        "--name-override",
        action="append",
        default=[],
        metavar="CANDIDATE_ID=SEMANTIC_NAME",
    )
    parser.add_argument("--expect-updates", type=int)
    parser.add_argument("--expect-promoted", type=int)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    manifest = load_document(args.manifest, "prop-candidate-review@1")
    decisions = load_document(args.decisions, "prop-candidate-decisions@1")
    plan = build_plan(
        manifest,
        decisions,
        parse_name_overrides(args.name_override),
        promotion.legacy_prefab_names(),
    )
    assert_expected(plan, args.expect_updates, args.expect_promoted)
    print_plan(plan)

    finalized = decisions
    if plan.payloads and not plan.blockers:
        finalized = materialize_plan(plan, args.manifest, args.decisions)

    if args.check:
        if plan.payloads or plan.blockers:
            raise SystemExit("bulk finalization is incomplete")
        count = verify_published(
            decisions,
            args.decisions,
            args.retries,
            args.output_ts,
            args.output_dir,
        )
        print(f"verified {count} finalized prefabs")
        return
    if not args.apply:
        if plan.payloads and not plan.blockers:
            print("validated prospective decision ledger")
        return
    if plan.blockers:
        raise SystemExit("refusing to apply a partial bulk finalization")
    if not plan.payloads:
        raise SystemExit("nothing to finalize")

    count = publish_and_replace(
        finalized,
        args.decisions,
        args.retries,
        args.output_ts,
        args.output_dir,
    )
    if count != plan.total_promoted:
        raise SystemExit(f"published {count} prefabs, expected {plan.total_promoted}")
    print(f"published and persisted {count} finalized prefabs")


if __name__ == "__main__":
    main()
