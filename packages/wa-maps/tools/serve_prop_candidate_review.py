#!/usr/bin/env python3
"""Serve the prefab candidate gallery and persist owner review decisions."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from typing import Any, Callable
from urllib.parse import urlsplit

REPO = Path(__file__).resolve().parents[3]
PKG = REPO / "packages/wa-maps"
DEFAULT_REVIEW = PKG / "preview/prop-candidates-current"
DEFAULT_DECISIONS = PKG / "markup/prop-candidate-decisions.json"
DECISIONS_SCHEMA = "prop-candidate-decisions@1"
ALLOWED_DECISIONS = {
    "pending",
    "approved",
    "rejected",
    "needs-split",
    "needs-combine",
}
ALLOWED_COLLISION_DECISIONS = {"pending", "correct", "needs-adjustment", "none"}
ALLOWED_METADATA_DECISIONS = {"pending", "accepted"}
ALLOWED_PROMOTION_DECISIONS = {"pending", "promoted"}
ALLOWED_SEMANTIC_NAME_ORIGINS = {"generated", "owner"}
PREFAB_CLASSES = {
    "prop",
    "structure",
    "canopy",
    "vehicle",
    "drape",
    "wall-mount",
    "ground-decal",
    "flora",
}
PLACEMENT_ANCHORS = {
    "freestanding",
    "structure",
    "door",
    "feature-end",
    "patch",
    "decal",
    "self-decal",
}
STABLE_ID_RE = re.compile(r"^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$")
SEMANTIC_NAME_RE = re.compile(r"^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$")
SEMANTIC_PLACEHOLDER_RE = re.compile(r"(?:^|_)(?:R\d+C\d+|S\d+)(?:_|$)")
MAX_NAME_LENGTH = 100
MAX_NOTE_LENGTH = 1000
MAX_TAGS = 24
MAX_REQUEST_BYTES = 16 * 1024


class ReviewError(ValueError):
    pass


@dataclass(frozen=True)
class CatalogCandidate:
    source: str
    source_sha256: str
    candidate_sha256: str


@dataclass(frozen=True)
class ReviewCatalog:
    fingerprint: str
    source_hashes: dict[str, str]
    candidates: dict[str, CatalogCandidate]
    superseded_candidate_ids: frozenset[str]


def utc_now() -> str:
    return datetime.now(UTC).isoformat()


def load_catalog(manifest_path: Path) -> ReviewCatalog:
    try:
        manifest = json.loads(manifest_path.read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise ReviewError(f"cannot read review manifest: {manifest_path}") from error
    if manifest.get("schemaVersion") != "prop-candidate-review@1":
        raise ReviewError("review manifest has an unsupported schema")

    source_hashes: dict[str, str] = {}
    candidates: dict[str, CatalogCandidate] = {}
    superseded_candidate_ids: set[str] = set()
    stable_sources = []
    for source in manifest.get("sources", []):
        key = source.get("key")
        source_sha256 = source.get("source_sha256")
        if not isinstance(key, str) or not isinstance(source_sha256, str):
            raise ReviewError("review manifest contains an invalid source")
        source_hashes[key] = source_sha256
        stable_candidates = []
        for candidate in source.get("candidates", []):
            candidate_id = candidate.get("candidate_id")
            candidate_sha256 = candidate.get("candidate_sha256")
            rect = candidate.get("rect")
            if (
                not isinstance(candidate_id, str)
                or not isinstance(candidate_sha256, str)
                or not isinstance(rect, list)
            ):
                raise ReviewError(f"{key}: review manifest contains an invalid candidate")
            if candidate_id in candidates:
                raise ReviewError(f"duplicate candidate id: {candidate_id}")
            candidates[candidate_id] = CatalogCandidate(
                source=key,
                source_sha256=source_sha256,
                candidate_sha256=candidate_sha256,
            )
            parent_candidate_id = candidate.get("parent_candidate_id")
            if isinstance(parent_candidate_id, str):
                superseded_candidate_ids.add(parent_candidate_id)
            if candidate.get("refinement") == "collision-retry":
                superseded_candidate_ids.add(candidate_id)
            stable_candidates.append(
                {
                    "candidateId": candidate_id,
                    "candidateSha256": candidate_sha256,
                    "rect": rect,
                }
            )
        stable_sources.append(
            {
                "key": key,
                "sourceSha256": source_sha256,
                "candidates": stable_candidates,
            }
        )
        for exclusion in source.get("feedback_exclusions", []):
            candidate_id = exclusion.get("candidateId") if isinstance(exclusion, dict) else None
            if isinstance(candidate_id, str):
                superseded_candidate_ids.add(candidate_id)
        for candidate_id in source.get("superseded_candidate_ids", []):
            if isinstance(candidate_id, str):
                superseded_candidate_ids.add(candidate_id)

    stable = json.dumps(
        {"schemaVersion": manifest["schemaVersion"], "sources": stable_sources},
        sort_keys=True,
        separators=(",", ":"),
    ).encode()
    return ReviewCatalog(
        fingerprint=hashlib.sha256(stable).hexdigest(),
        source_hashes=source_hashes,
        candidates=candidates,
        superseded_candidate_ids=frozenset(superseded_candidate_ids),
    )


def clean_text(value: Any, field_name: str, limit: int) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ReviewError(f"{field_name} must be a string")
    cleaned = value.strip()
    if len(cleaned) > limit:
        raise ReviewError(f"{field_name} exceeds {limit} characters")
    return cleaned


def clean_stable_ids(
    value: Any,
    field_name: str,
    *,
    allowed: set[str] | None = None,
) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > MAX_TAGS:
        raise ReviewError(f"{field_name} must be an array of at most {MAX_TAGS} values")
    cleaned = []
    for item in value:
        if not isinstance(item, str) or not STABLE_ID_RE.fullmatch(item):
            raise ReviewError(f"{field_name} contains an invalid stable id")
        if allowed is not None and item not in allowed:
            raise ReviewError(f"{field_name} contains an unsupported value")
        cleaned.append(item)
    if cleaned != sorted(set(cleaned)):
        raise ReviewError(f"{field_name} must be sorted and unique")
    return cleaned


def semantic_bundle_complete(record: dict[str, Any]) -> bool:
    semantic_name = record.get("semanticName")
    prefab_class = record.get("prefabClass")
    semantic_roles = record.get("semanticRoles")
    zone_tags = record.get("zoneTags")
    terrain_tags = record.get("terrainTags")
    placement_anchors = record.get("placementAnchors")

    def stable_ids(value: Any, *, required: bool = False) -> bool:
        return bool(
            isinstance(value, list)
            and (value or not required)
            and len(value) <= MAX_TAGS
            and value == sorted(set(value))
            and all(isinstance(item, str) and STABLE_ID_RE.fullmatch(item) for item in value)
        )

    return bool(
        isinstance(semantic_name, str)
        and SEMANTIC_NAME_RE.fullmatch(semantic_name)
        and not SEMANTIC_PLACEHOLDER_RE.search(semantic_name)
        and prefab_class in PREFAB_CLASSES
        and stable_ids(semantic_roles, required=True)
        and stable_ids(zone_tags, required=True)
        and stable_ids(terrain_tags)
        and stable_ids(placement_anchors, required=True)
        and all(anchor in PLACEMENT_ANCHORS for anchor in placement_anchors)
    )


def promotion_eligibility_error(record: dict[str, Any]) -> str | None:
    if record.get("decision") != "approved":
        return "runtime promotion requires an approved crop"
    if record.get("collisionDecision") not in {"correct", "none"}:
        return "runtime promotion requires resolved collision"
    if record.get("metadataDecision") != "accepted":
        return "runtime promotion requires accepted semantic metadata"
    if not semantic_bundle_complete(record):
        return "runtime promotion requires a complete semantic bundle"
    return None


@dataclass
class DecisionStore:
    path: Path
    catalog: ReviewCatalog
    publisher: Callable[[dict[str, dict[str, Any]]], None] | None = None
    lock: Lock = field(default_factory=Lock)

    def _runtime_records(self, records: dict[str, Any]) -> dict[str, dict[str, Any]]:
        runtime_fields = (
            "source",
            "sourceSha256",
            "candidateSha256",
            "decision",
            "collisionDecision",
            "metadataDecision",
            "promotionDecision",
            "semanticName",
            "prefabClass",
            "semanticRoles",
            "zoneTags",
            "terrainTags",
            "placementAnchors",
        )
        return {
            candidate_id: {key: record.get(key) for key in runtime_fields}
            for candidate_id, record in records.items()
            if self._is_current(candidate_id, record)
            and record.get("promotionDecision") == "promoted"
        }

    def _read(self) -> dict[str, Any]:
        if not self.path.exists():
            return {"schemaVersion": DECISIONS_SCHEMA, "decisions": {}}
        try:
            document = json.loads(self.path.read_text())
        except (OSError, json.JSONDecodeError) as error:
            raise ReviewError(f"cannot read decisions: {self.path}") from error
        if document.get("schemaVersion") != DECISIONS_SCHEMA:
            raise ReviewError("decision file has an unsupported schema")
        if not isinstance(document.get("decisions"), dict):
            raise ReviewError("decision file must contain a decisions object")
        return document

    def _is_current(self, candidate_id: str, record: Any) -> bool:
        candidate = self.catalog.candidates.get(candidate_id)
        return (
            candidate is not None
            and isinstance(record, dict)
            and record.get("source") == candidate.source
            and record.get("sourceSha256") == candidate.source_sha256
            and record.get("candidateSha256") == candidate.candidate_sha256
            and record.get("decision") in ALLOWED_DECISIONS
            and record.get("collisionDecision") in ALLOWED_COLLISION_DECISIONS
            and record.get("metadataDecision", "pending") in ALLOWED_METADATA_DECISIONS
            and record.get("promotionDecision", "pending") in ALLOWED_PROMOTION_DECISIONS
        )

    def _public_state(self, document: dict[str, Any]) -> dict[str, Any]:
        records = document["decisions"]
        active = {}
        for candidate_id, record in records.items():
            if self._is_current(candidate_id, record):
                active[candidate_id] = {
                    **record,
                    "metadataDecision": record.get("metadataDecision", "pending"),
                    "promotionDecision": record.get("promotionDecision", "pending"),
                }
        inactive = set(records) - set(active)
        superseded = inactive & self.catalog.superseded_candidate_ids
        return {
            "schemaVersion": DECISIONS_SCHEMA,
            "reviewFingerprint": self.catalog.fingerprint,
            "decisions": active,
            "supersededDecisionCount": len(superseded),
            "staleDecisionCount": len(inactive - superseded),
        }

    def read_public(self) -> dict[str, Any]:
        with self.lock:
            return self._public_state(self._read())

    def sync_runtime(self) -> None:
        if self.publisher is None:
            return
        with self.lock:
            records = self._read()["decisions"]
            self.publisher(records)

    def update(self, payload: Any) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ReviewError("request body must be an object")
        candidate_id = payload.get("candidateId")
        if not isinstance(candidate_id, str) or candidate_id not in self.catalog.candidates:
            raise ReviewError("candidateId is not in the current review manifest")
        decision = payload.get("decision", "pending")
        if decision not in ALLOWED_DECISIONS:
            raise ReviewError(
                "decision must be pending, approved, rejected, needs-split, or needs-combine"
            )
        collision_decision = payload.get("collisionDecision", "pending")
        if collision_decision not in ALLOWED_COLLISION_DECISIONS:
            raise ReviewError(
                "collisionDecision must be pending, correct, needs-adjustment, or none"
            )
        metadata_decision = payload.get("metadataDecision", "pending")
        if metadata_decision not in ALLOWED_METADATA_DECISIONS:
            raise ReviewError("metadataDecision must be pending or accepted")
        semantic_name_origin = payload.get("semanticNameOrigin", "generated")
        if semantic_name_origin not in ALLOWED_SEMANTIC_NAME_ORIGINS:
            raise ReviewError("semanticNameOrigin must be generated or owner")
        promotion_decision = payload.get("promotionDecision", "pending")
        if promotion_decision not in ALLOWED_PROMOTION_DECISIONS:
            raise ReviewError("promotionDecision must be pending or promoted")
        semantic_name = clean_text(payload.get("semanticName"), "semanticName", MAX_NAME_LENGTH)
        prefab_class = clean_text(payload.get("prefabClass"), "prefabClass", 32)
        if prefab_class and prefab_class not in PREFAB_CLASSES:
            raise ReviewError("prefabClass is not supported by the current builder")
        semantic_roles = clean_stable_ids(payload.get("semanticRoles"), "semanticRoles")
        zone_tags = clean_stable_ids(payload.get("zoneTags"), "zoneTags")
        terrain_tags = clean_stable_ids(payload.get("terrainTags"), "terrainTags")
        placement_anchors = clean_stable_ids(
            payload.get("placementAnchors"),
            "placementAnchors",
            allowed=PLACEMENT_ANCHORS,
        )
        collision_note = clean_text(payload.get("collisionNote"), "collisionNote", MAX_NOTE_LENGTH)
        note = clean_text(payload.get("note"), "note", MAX_NOTE_LENGTH)
        candidate_record = {
            "decision": decision,
            "collisionDecision": collision_decision,
            "metadataDecision": metadata_decision,
            "semanticNameOrigin": semantic_name_origin,
            "semanticName": semantic_name,
            "prefabClass": prefab_class,
            "semanticRoles": semantic_roles,
            "zoneTags": zone_tags,
            "terrainTags": terrain_tags,
            "placementAnchors": placement_anchors,
        }
        metadata_complete = semantic_bundle_complete(candidate_record)
        if metadata_decision == "accepted" and decision != "approved":
            raise ReviewError("semantic metadata can be accepted only for an approved crop")
        if metadata_decision == "accepted" and not metadata_complete:
            raise ReviewError("accepted semantic metadata is incomplete or invalid")
        if promotion_decision == "promoted":
            promotion_error = promotion_eligibility_error(candidate_record)
            if promotion_error:
                raise ReviewError(promotion_error)
        candidate = self.catalog.candidates[candidate_id]

        with self.lock:
            document = self._read()
            records = document["decisions"]
            previous_runtime = self._runtime_records(records)
            if (
                decision == "pending"
                and collision_decision == "pending"
                and metadata_decision == "pending"
                and promotion_decision == "pending"
                and not semantic_name
                and not prefab_class
                and not semantic_roles
                and not zone_tags
                and not terrain_tags
                and not placement_anchors
                and not collision_note
                and not note
            ):
                records.pop(candidate_id, None)
            else:
                if metadata_decision == "accepted":
                    for other_id, other in records.items():
                        if (
                            other_id != candidate_id
                            and self._is_current(other_id, other)
                            and other.get("decision") == "approved"
                            and other.get("metadataDecision", "pending") == "accepted"
                            and other.get("semanticName") == semantic_name
                        ):
                            raise ReviewError(f"semanticName is already accepted by {other_id}")
                records[candidate_id] = {
                    "source": candidate.source,
                    "sourceSha256": candidate.source_sha256,
                    "candidateSha256": candidate.candidate_sha256,
                    "decision": decision,
                    "collisionDecision": collision_decision,
                    "metadataDecision": metadata_decision,
                    "semanticNameOrigin": semantic_name_origin,
                    "promotionDecision": promotion_decision,
                    "semanticName": semantic_name,
                    "prefabClass": prefab_class,
                    "semanticRoles": semantic_roles,
                    "zoneTags": zone_tags,
                    "terrainTags": terrain_tags,
                    "placementAnchors": placement_anchors,
                    "collisionNote": collision_note,
                    "note": note,
                    "updatedAt": utc_now(),
                }
            document.update(
                {
                    "schemaVersion": DECISIONS_SCHEMA,
                    "reviewFingerprint": self.catalog.fingerprint,
                    "sourceHashes": self.catalog.source_hashes,
                    "updatedAt": utc_now(),
                }
            )
            self.path.parent.mkdir(parents=True, exist_ok=True)
            temporary = self.path.with_name(f".{self.path.name}.tmp")
            temporary.write_text(json.dumps(document, indent=2, sort_keys=True) + "\n")
            runtime_records = self._runtime_records(records)
            if self.publisher is not None and runtime_records != previous_runtime:
                try:
                    # The generator needs the complete review lineage to reproduce
                    # split/combine children, even though only current promoted
                    # records become runtime assets.
                    self.publisher(records)
                except (OSError, ValueError) as error:
                    temporary.unlink(missing_ok=True)
                    raise ReviewError(f"runtime promotion failed: {error}") from error
            temporary.replace(self.path)
            return self._public_state(document)


class ReviewServer(ThreadingHTTPServer):
    def __init__(self, address: tuple[str, int], handler: type, store: DecisionStore):
        super().__init__(address, handler)
        self.store = store


class ReviewHandler(SimpleHTTPRequestHandler):
    server: ReviewServer

    def send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = (json.dumps(payload, separators=(",", ":")) + "\n").encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        path = urlsplit(self.path).path
        if path == "/api/decisions":
            try:
                self.send_json(200, self.server.store.read_public())
            except ReviewError as error:
                self.send_json(500, {"error": str(error)})
            return
        if path == "/healthz":
            self.send_json(200, {"status": "ok"})
            return
        super().do_GET()

    def do_POST(self) -> None:
        if urlsplit(self.path).path != "/api/decisions":
            self.send_json(404, {"error": "not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > MAX_REQUEST_BYTES:
                raise ReviewError("request body has an invalid size")
            payload = json.loads(self.rfile.read(length))
            self.send_json(200, self.server.store.update(payload))
        except (ReviewError, json.JSONDecodeError) as error:
            self.send_json(400, {"error": str(error)})


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--review", type=Path, default=DEFAULT_REVIEW)
    parser.add_argument("--decisions", type=Path, default=DEFAULT_DECISIONS)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument(
        "--no-publish",
        action="store_true",
        help="persist review decisions without regenerating the runtime promoted prefab catalog",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    review_root = args.review.resolve()
    if not (review_root / "index.html").is_file():
        raise SystemExit(f"review gallery not found: {review_root}")
    catalog = load_catalog(review_root / "manifest.json")
    publisher = None
    if not args.no_publish:
        from promote_prop_candidates import (
            PROMOTION_SOURCES,
            build_promoted_sheets,
            legacy_prefab_names,
            write_outputs,
        )
        from render_prop_candidates import SOURCES

        reserved_names = legacy_prefab_names()

        def publish(records: dict[str, dict[str, Any]]) -> None:
            sheets = build_promoted_sheets(
                list(SOURCES.values()),
                PROMOTION_SOURCES,
                decisions_path=args.decisions.resolve(),
                reserved_names=reserved_names,
                decisions=records,
            )
            write_outputs(sheets)

        publisher = publish

    store = DecisionStore(args.decisions.resolve(), catalog, publisher=publisher)
    try:
        store.sync_runtime()
    except (OSError, ValueError) as error:
        raise SystemExit(f"cannot publish current runtime promotions: {error}") from error
    handler = partial(ReviewHandler, directory=str(review_root))
    server = ReviewServer((args.host, args.port), handler, store)
    host, port = server.server_address
    print(f"review http://{host}:{port}/")
    print(f"decisions {store.path}")
    print(f"runtime publishing {'disabled' if args.no_publish else 'enabled'}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
