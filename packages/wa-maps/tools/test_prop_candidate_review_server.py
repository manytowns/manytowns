#!/usr/bin/env python3
"""Contract tests for the prefab candidate decision store."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from serve_prop_candidate_review import DecisionStore, ReviewError, load_catalog


class PropCandidateDecisionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.manifest = self.root / "manifest.json"
        self.decisions = self.root / "decisions.json"
        self.write_manifest(source_hash="a" * 64, generated_at="first")

    def tearDown(self) -> None:
        self.temp.cleanup()

    def write_manifest(self, source_hash: str, generated_at: str) -> None:
        self.manifest.write_text(
            json.dumps(
                {
                    "schemaVersion": "prop-candidate-review@1",
                    "generatedAt": generated_at,
                    "sources": [
                        {
                            "key": "synthetic",
                            "source_sha256": source_hash,
                            "candidates": [
                                {
                                    "candidate_id": "SYNTHETIC_001",
                                    "candidate_sha256": "b" * 64,
                                    "preview_sha256": "d" * 64,
                                    "rect": [1, 2, 10, 20],
                                }
                            ],
                        }
                    ],
                }
            )
        )

    def test_catalog_fingerprint_ignores_generation_time(self) -> None:
        first = load_catalog(self.manifest)
        self.write_manifest(source_hash="a" * 64, generated_at="second")
        second = load_catalog(self.manifest)
        self.assertEqual(first.fingerprint, second.fingerprint)

    def test_persists_and_reads_a_current_decision(self) -> None:
        store = DecisionStore(self.decisions, load_catalog(self.manifest))
        state = store.update(
            {
                "candidateId": "SYNTHETIC_001",
                "decision": "approved",
                "collisionDecision": "correct",
                "semanticNameOrigin": "owner",
                "semanticName": "  CAMP_CHAIR  ",
                "prefabClass": "prop",
                "semanticRoles": ["seating"],
                "zoneTags": ["camp", "settlement"],
                "terrainTags": ["floor", "soil"],
                "placementAnchors": ["freestanding", "patch"],
                "collisionNote": "One bottom row.",
                "note": " Looks clean. ",
            }
        )

        record = state["decisions"]["SYNTHETIC_001"]
        self.assertEqual(record["decision"], "approved")
        self.assertEqual(record["collisionDecision"], "correct")
        self.assertEqual(record["metadataDecision"], "pending")
        self.assertEqual(record["semanticNameOrigin"], "owner")
        self.assertEqual(record["promotionDecision"], "pending")
        self.assertEqual(record["semanticName"], "CAMP_CHAIR")
        self.assertEqual(record["prefabClass"], "prop")
        self.assertEqual(record["semanticRoles"], ["seating"])
        self.assertEqual(record["zoneTags"], ["camp", "settlement"])
        self.assertEqual(record["terrainTags"], ["floor", "soil"])
        self.assertEqual(record["placementAnchors"], ["freestanding", "patch"])
        self.assertEqual(record["collisionNote"], "One bottom row.")
        self.assertEqual(record["note"], "Looks clean.")
        saved = json.loads(self.decisions.read_text())
        self.assertEqual(saved["schemaVersion"], "prop-candidate-decisions@1")
        self.assertEqual(saved["sourceHashes"], {"synthetic": "a" * 64})
        self.assertEqual(state["supersededDecisionCount"], 0)
        self.assertEqual(state["staleDecisionCount"], 0)

    def test_source_change_marks_old_decision_stale_without_deleting_it(self) -> None:
        DecisionStore(self.decisions, load_catalog(self.manifest)).update(
            {"candidateId": "SYNTHETIC_001", "decision": "rejected"}
        )
        self.write_manifest(source_hash="c" * 64, generated_at="second")

        state = DecisionStore(self.decisions, load_catalog(self.manifest)).read_public()

        self.assertEqual(state["decisions"], {})
        self.assertEqual(state["supersededDecisionCount"], 0)
        self.assertEqual(state["staleDecisionCount"], 1)
        self.assertIn("SYNTHETIC_001", json.loads(self.decisions.read_text())["decisions"])

    def test_retry_hash_marks_old_decision_superseded_not_stale(self) -> None:
        DecisionStore(self.decisions, load_catalog(self.manifest)).update(
            {
                "candidateId": "SYNTHETIC_001",
                "decision": "approved",
                "collisionDecision": "needs-adjustment",
            }
        )
        manifest = json.loads(self.manifest.read_text())
        candidate = manifest["sources"][0]["candidates"][0]
        candidate["candidate_sha256"] = "c" * 64
        candidate["refinement"] = "collision-retry"
        self.manifest.write_text(json.dumps(manifest))

        state = DecisionStore(self.decisions, load_catalog(self.manifest)).read_public()

        self.assertEqual(state["decisions"], {})
        self.assertEqual(state["supersededDecisionCount"], 1)
        self.assertEqual(state["staleDecisionCount"], 0)

    def test_explicit_retry_history_marks_transitive_parent_superseded(self) -> None:
        DecisionStore(self.decisions, load_catalog(self.manifest)).update(
            {"candidateId": "SYNTHETIC_001", "decision": "needs-split"}
        )
        manifest = json.loads(self.manifest.read_text())
        source = manifest["sources"][0]
        source["candidates"] = []
        source["superseded_candidate_ids"] = ["SYNTHETIC_001"]
        self.manifest.write_text(json.dumps(manifest))

        state = DecisionStore(self.decisions, load_catalog(self.manifest)).read_public()

        self.assertEqual(state["decisions"], {})
        self.assertEqual(state["supersededDecisionCount"], 1)
        self.assertEqual(state["staleDecisionCount"], 0)

    def test_empty_pending_decision_clears_the_record(self) -> None:
        store = DecisionStore(self.decisions, load_catalog(self.manifest))
        store.update({"candidateId": "SYNTHETIC_001", "decision": "needs-split"})

        state = store.update({"candidateId": "SYNTHETIC_001", "decision": "pending"})

        self.assertEqual(state["decisions"], {})

    def test_persists_needs_combine_as_a_distinct_disposition(self) -> None:
        store = DecisionStore(self.decisions, load_catalog(self.manifest))

        state = store.update(
            {
                "candidateId": "SYNTHETIC_001",
                "decision": "needs-combine",
                "note": "Pair with the cabinet tile below.",
            }
        )

        record = state["decisions"]["SYNTHETIC_001"]
        self.assertEqual(record["decision"], "needs-combine")
        self.assertEqual(record["note"], "Pair with the cabinet tile below.")

    def test_crop_approval_and_collision_adjustment_are_independent(self) -> None:
        store = DecisionStore(self.decisions, load_catalog(self.manifest))

        state = store.update(
            {
                "candidateId": "SYNTHETIC_001",
                "decision": "approved",
                "collisionDecision": "needs-adjustment",
                "collisionNote": "Use a narrower bottom-row footprint.",
            }
        )

        record = state["decisions"]["SYNTHETIC_001"]
        self.assertEqual(record["decision"], "approved")
        self.assertEqual(record["collisionDecision"], "needs-adjustment")
        self.assertEqual(record["collisionNote"], "Use a narrower bottom-row footprint.")

    def test_accepts_a_complete_semantic_bundle_independently_of_collision(self) -> None:
        store = DecisionStore(self.decisions, load_catalog(self.manifest))

        state = store.update(
            {
                "candidateId": "SYNTHETIC_001",
                "decision": "approved",
                "collisionDecision": "pending",
                "metadataDecision": "accepted",
                "semanticName": "CAMP_CHAIR_A",
                "prefabClass": "prop",
                "semanticRoles": ["seating"],
                "zoneTags": ["camp"],
                "terrainTags": ["floor"],
                "placementAnchors": ["freestanding"],
            }
        )

        record = state["decisions"]["SYNTHETIC_001"]
        self.assertEqual(record["metadataDecision"], "accepted")
        self.assertEqual(record["collisionDecision"], "pending")

    def test_promotes_and_removes_a_runtime_ready_candidate(self) -> None:
        published = []
        store = DecisionStore(
            self.decisions,
            load_catalog(self.manifest),
            publisher=lambda records: published.append(records),
        )
        ready = {
            "candidateId": "SYNTHETIC_001",
            "decision": "approved",
            "collisionDecision": "correct",
            "metadataDecision": "accepted",
            "semanticName": "CAMP_CHAIR_A",
            "prefabClass": "prop",
            "semanticRoles": ["seating"],
            "zoneTags": ["camp"],
            "terrainTags": ["floor"],
            "placementAnchors": ["freestanding"],
        }

        promoted = store.update({**ready, "promotionDecision": "promoted"})
        removed = store.update({**ready, "promotionDecision": "pending"})

        self.assertEqual(promoted["decisions"]["SYNTHETIC_001"]["promotionDecision"], "promoted")
        self.assertEqual(removed["decisions"]["SYNTHETIC_001"]["promotionDecision"], "pending")
        self.assertEqual(
            published[0]["SYNTHETIC_001"]["semanticName"],
            "CAMP_CHAIR_A",
        )
        self.assertEqual(
            published[1]["SYNTHETIC_001"]["promotionDecision"],
            "pending",
        )

    def test_publisher_failure_does_not_persist_the_promotion(self) -> None:
        def fail_publish(_records: dict[str, dict[str, object]]) -> None:
            raise ValueError("synthetic atlas failure")

        store = DecisionStore(
            self.decisions,
            load_catalog(self.manifest),
            publisher=fail_publish,
        )

        with self.assertRaisesRegex(ReviewError, "runtime promotion failed"):
            store.update(
                {
                    "candidateId": "SYNTHETIC_001",
                    "decision": "approved",
                    "collisionDecision": "correct",
                    "metadataDecision": "accepted",
                    "promotionDecision": "promoted",
                    "semanticName": "CAMP_CHAIR_A",
                    "prefabClass": "prop",
                    "semanticRoles": ["seating"],
                    "zoneTags": ["camp"],
                    "terrainTags": ["floor"],
                    "placementAnchors": ["freestanding"],
                }
            )

        self.assertFalse(self.decisions.exists())

    def test_rejects_runtime_promotion_before_all_upstream_gates(self) -> None:
        store = DecisionStore(self.decisions, load_catalog(self.manifest))
        ready = {
            "candidateId": "SYNTHETIC_001",
            "decision": "approved",
            "collisionDecision": "correct",
            "metadataDecision": "accepted",
            "promotionDecision": "promoted",
            "semanticName": "CAMP_CHAIR_A",
            "prefabClass": "prop",
            "semanticRoles": ["seating"],
            "zoneTags": ["camp"],
            "terrainTags": ["floor"],
            "placementAnchors": ["freestanding"],
        }
        invalid = [
            {**ready, "decision": "pending"},
            {**ready, "collisionDecision": "pending"},
            {**ready, "metadataDecision": "pending"},
            {**ready, "semanticName": "HOUSEHOLD_OBJECT_R02C09_024_S04"},
        ]

        for payload in invalid:
            with self.subTest(payload=payload):
                with self.assertRaises(ReviewError):
                    store.update(payload)

    def test_rejects_semantic_acceptance_before_crop_approval_or_completion(self) -> None:
        store = DecisionStore(self.decisions, load_catalog(self.manifest))
        invalid = [
            {
                "candidateId": "SYNTHETIC_001",
                "metadataDecision": "accepted",
                "semanticName": "CAMP_CHAIR_A",
                "prefabClass": "prop",
                "semanticRoles": ["seating"],
                "zoneTags": ["camp"],
                "placementAnchors": ["freestanding"],
            },
            {
                "candidateId": "SYNTHETIC_001",
                "decision": "approved",
                "metadataDecision": "accepted",
                "semanticName": "CAMP_CHAIR_A",
                "prefabClass": "prop",
                "semanticRoles": [],
                "zoneTags": ["camp"],
                "placementAnchors": ["freestanding"],
            },
            {
                "candidateId": "SYNTHETIC_001",
                "decision": "approved",
                "metadataDecision": "accepted",
                "semanticName": "HOUSEHOLD_OBJECT_R02C09_024_S04",
                "prefabClass": "prop",
                "semanticRoles": ["decoration"],
                "zoneTags": ["interior"],
                "placementAnchors": ["freestanding"],
            },
        ]

        for payload in invalid:
            with self.subTest(payload=payload):
                with self.assertRaises(ReviewError):
                    store.update(payload)

    def test_rejects_duplicate_accepted_semantic_names(self) -> None:
        manifest = json.loads(self.manifest.read_text())
        manifest["sources"][0]["candidates"].append(
            {
                "candidate_id": "SYNTHETIC_002",
                "candidate_sha256": "c" * 64,
                "preview_sha256": "e" * 64,
                "rect": [11, 2, 20, 20],
            }
        )
        self.manifest.write_text(json.dumps(manifest))
        store = DecisionStore(self.decisions, load_catalog(self.manifest))
        semantic_bundle = {
            "decision": "approved",
            "metadataDecision": "accepted",
            "semanticName": "CAMP_CHAIR_A",
            "prefabClass": "prop",
            "semanticRoles": ["seating"],
            "zoneTags": ["camp"],
            "placementAnchors": ["freestanding"],
        }
        store.update({"candidateId": "SYNTHETIC_001", **semantic_bundle})

        with self.assertRaisesRegex(ReviewError, "already accepted"):
            store.update({"candidateId": "SYNTHETIC_002", **semantic_bundle})

    def test_rejects_unknown_candidates_and_invalid_values(self) -> None:
        store = DecisionStore(self.decisions, load_catalog(self.manifest))
        invalid = [
            {"candidateId": "UNKNOWN", "decision": "approved"},
            {"candidateId": "SYNTHETIC_001", "decision": "maybe"},
            {
                "candidateId": "SYNTHETIC_001",
                "collisionDecision": "maybe",
            },
            {
                "candidateId": "SYNTHETIC_001",
                "metadataDecision": "maybe",
            },
            {
                "candidateId": "SYNTHETIC_001",
                "semanticNameOrigin": "maybe",
            },
            {
                "candidateId": "SYNTHETIC_001",
                "promotionDecision": "maybe",
            },
            {
                "candidateId": "SYNTHETIC_001",
                "decision": "approved",
                "semanticName": 4,
            },
            {
                "candidateId": "SYNTHETIC_001",
                "decision": "approved",
                "prefabClass": "furniture",
            },
            {
                "candidateId": "SYNTHETIC_001",
                "decision": "approved",
                "semanticRoles": ["storage", "seating"],
            },
            {
                "candidateId": "SYNTHETIC_001",
                "decision": "approved",
                "placementAnchors": ["ceiling"],
            },
            {
                "candidateId": "SYNTHETIC_001",
                "decision": "approved",
                "note": "x" * 1001,
            },
        ]
        for payload in invalid:
            with self.subTest(payload=payload):
                with self.assertRaises(ReviewError):
                    store.update(payload)


if __name__ == "__main__":
    unittest.main()
