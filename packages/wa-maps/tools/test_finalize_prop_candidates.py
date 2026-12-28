#!/usr/bin/env python3
"""Contract tests for guarded bulk prefab finalization."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import finalize_prop_candidates as finalizer


def metadata(name: str, origin: str = "heuristic") -> dict[str, object]:
    return {
        "semanticName": name,
        "prefabClass": "prop",
        "semanticRoles": ["decoration"],
        "zoneTags": ["interior"],
        "terrainTags": ["floor"],
        "placementAnchors": ["freestanding"],
        "origin": origin,
    }


class BulkFinalizationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.manifest_path = self.root / "manifest.json"
        self.decisions_path = self.root / "decisions.json"
        self.manifest = {
            "schemaVersion": "prop-candidate-review@1",
            "sources": [
                {
                    "key": "synthetic",
                    "source_sha256": "a" * 64,
                    "candidates": [
                        self.candidate("SYNTHETIC_A", "b" * 64, "OLD_CHAIR", "WOOD_CHAIR"),
                        self.candidate("SYNTHETIC_B", "c" * 64, "OLD_TABLE", "WOOD_TABLE"),
                        self.candidate(
                            "SYNTHETIC_C",
                            "d" * 64,
                            "OLD_LANTERN",
                            "OLD_LANTERN",
                            origin="heuristic",
                        ),
                    ],
                }
            ],
        }
        self.decisions = {
            "schemaVersion": "prop-candidate-decisions@1",
            "decisions": {
                "SYNTHETIC_A": self.decision("b" * 64, "OLD_CHAIR", zone_tags=["camp"]),
                "SYNTHETIC_B": self.decision(
                    "c" * 64,
                    "WOOD_TABLE",
                    metadata_decision="accepted",
                    semantic_name_origin="owner",
                ),
                "SYNTHETIC_C": self.decision("d" * 64, "OLD_LANTERN"),
                "STALE": {
                    "source": "synthetic",
                    "sourceSha256": "0" * 64,
                    "candidateSha256": "e" * 64,
                    "decision": "approved",
                    "collisionDecision": "correct",
                },
            },
        }
        self.write_documents()

    def tearDown(self) -> None:
        self.temp.cleanup()

    def candidate(
        self,
        candidate_id: str,
        candidate_hash: str,
        fallback_name: str,
        proposed_name: str,
        *,
        origin: str = "classifier",
    ) -> dict[str, object]:
        return {
            "candidate_id": candidate_id,
            "candidate_sha256": candidate_hash,
            "rect": [0, 0, 16, 16],
            "metadata_fallback": metadata(fallback_name),
            "metadata_proposal": metadata(proposed_name, origin),
        }

    def decision(
        self,
        candidate_hash: str,
        name: str,
        *,
        zone_tags: list[str] | None = None,
        metadata_decision: str = "pending",
        semantic_name_origin: str = "generated",
    ) -> dict[str, object]:
        return {
            "source": "synthetic",
            "sourceSha256": "a" * 64,
            "candidateSha256": candidate_hash,
            "decision": "approved",
            "collisionDecision": "correct",
            "metadataDecision": metadata_decision,
            "semanticNameOrigin": semantic_name_origin,
            "promotionDecision": "pending",
            "semanticName": name,
            "prefabClass": "prop",
            "semanticRoles": ["decoration"],
            "zoneTags": zone_tags or ["interior"],
            "terrainTags": ["floor"],
            "placementAnchors": ["freestanding"],
        }

    def write_documents(self) -> None:
        self.manifest_path.write_text(json.dumps(self.manifest))
        self.decisions_path.write_text(json.dumps(self.decisions))

    def test_plans_classifier_owner_and_explicitly_named_winners(self) -> None:
        plan = finalizer.build_plan(
            self.manifest,
            self.decisions,
            {"SYNTHETIC_C": "BRASS_LANTERN"},
        )

        self.assertEqual(len(plan.payloads), 3)
        self.assertEqual(plan.accepted_now, 2)
        self.assertEqual(plan.promoted_now, 3)
        self.assertEqual(plan.total_promoted, 3)
        by_id = {payload["candidateId"]: payload for payload in plan.payloads}
        self.assertEqual(by_id["SYNTHETIC_A"]["semanticName"], "WOOD_CHAIR")
        self.assertEqual(by_id["SYNTHETIC_A"]["zoneTags"], ["camp"])
        self.assertEqual(by_id["SYNTHETIC_B"]["semanticName"], "WOOD_TABLE")
        self.assertEqual(by_id["SYNTHETIC_B"]["zoneTags"], ["interior"])
        self.assertEqual(by_id["SYNTHETIC_C"]["semanticName"], "BRASS_LANTERN")
        self.assertTrue(all(payload["semanticNameOrigin"] == "owner" for payload in plan.payloads))

    def test_heuristic_generated_name_blocks_partial_bulk_acceptance(self) -> None:
        plan = finalizer.build_plan(self.manifest, self.decisions)

        self.assertEqual(len(plan.payloads), 2)
        self.assertEqual(
            plan.blockers,
            ("SYNTHETIC_C: no owner- or classifier-reviewed semantic name",),
        )

    def test_accepted_legacy_duplicate_is_reported_but_not_promoted(self) -> None:
        plan = finalizer.build_plan(
            self.manifest,
            self.decisions,
            {"SYNTHETIC_C": "BRASS_LANTERN"},
            {"WOOD_TABLE"},
        )

        self.assertEqual(len(plan.payloads), 2)
        self.assertEqual(plan.retained_legacy, ("SYNTHETIC_B: WOOD_TABLE",))
        self.assertEqual(plan.total_promoted, 2)

    def test_materialization_is_transactional_and_preserves_stale_records(self) -> None:
        plan = finalizer.build_plan(
            self.manifest,
            self.decisions,
            {"SYNTHETIC_C": "BRASS_LANTERN"},
        )
        before = self.decisions_path.read_bytes()

        document = finalizer.materialize_plan(plan, self.manifest_path, self.decisions_path)

        self.assertEqual(self.decisions_path.read_bytes(), before)
        self.assertIn("STALE", document["decisions"])
        self.assertTrue(
            all(
                document["decisions"][candidate_id]["promotionDecision"] == "promoted"
                for candidate_id in ("SYNTHETIC_A", "SYNTHETIC_B", "SYNTHETIC_C")
            )
        )

    def test_duplicate_names_fail_without_touching_the_ledger(self) -> None:
        self.manifest["sources"][0]["candidates"][0]["metadata_proposal"][
            "semanticName"
        ] = "WOOD_TABLE"
        self.write_documents()
        plan = finalizer.build_plan(
            self.manifest,
            self.decisions,
            {"SYNTHETIC_C": "BRASS_LANTERN"},
        )
        before = self.decisions_path.read_bytes()

        with self.assertRaisesRegex(ValueError, "already accepted"):
            finalizer.materialize_plan(plan, self.manifest_path, self.decisions_path)

        self.assertEqual(self.decisions_path.read_bytes(), before)

    def test_rejects_unused_or_duplicate_name_overrides(self) -> None:
        with self.assertRaisesRegex(ValueError, "unused name overrides"):
            finalizer.build_plan(self.manifest, self.decisions, {"UNKNOWN": "THING"})
        with self.assertRaisesRegex(ValueError, "duplicate name override"):
            finalizer.parse_name_overrides(["SYNTHETIC_A=ONE", "SYNTHETIC_A=TWO"])


if __name__ == "__main__":
    unittest.main()
