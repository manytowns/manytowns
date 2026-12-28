#!/usr/bin/env python3
"""Focused tests for deterministic prop presentation classification."""

from __future__ import annotations

import copy
import unittest
from unittest import mock

import classify_prop_presentation as classifier


class PropPresentationClassifierTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.manifest = classifier.load_json(classifier.DEFAULT_MANIFEST)
        cls.decisions = classifier.load_json(classifier.DEFAULT_DECISIONS)
        cls.definition = classifier.load_json(classifier.DEFAULT_DEFINITION)
        cls.tracked_overrides = classifier.load_json(classifier.DEFAULT_OVERRIDES)
        cls.baseline = classifier.build_taxonomy(
            cls.manifest,
            cls.decisions,
            cls.definition,
            cls.tracked_overrides,
        )

    def test_canonical_digest_fixture_matches_runtime_contract(self) -> None:
        digest = classifier.canonical_digest(
            classifier.ASSIGNMENT_DIGEST_DOMAIN,
            {"z": [3, "é"], "a": {"b": True}},
        )
        self.assertEqual(
            digest,
            "15bd71fb3ef2cea6bccde72643c2833fd2660e70f6c0160e60b9b5c640156eb0",
        )

    def test_legacy_manifest_presentation_is_not_a_classifier_input(self) -> None:
        manifest = copy.deepcopy(self.manifest)
        for item in manifest["items"]:
            item["displayName"] = "Ignored legacy label"
            item["presentationCategory"] = "mt-ignored-legacy-category"
            item["tags"] = ["mt-ignored-legacy-category"]

        rebuilt = classifier.build_taxonomy(
            manifest,
            self.decisions,
            self.definition,
            self.tracked_overrides,
        )
        self.assertEqual(rebuilt, self.baseline)

    def test_override_is_exact_keyed_and_semantic_digest_bound(self) -> None:
        manifest_key = "mt:beach-desert:BONE_PILE"
        baseline_item = next(
            item for item in self.baseline["items"] if item["manifestKey"] == manifest_key
        )
        overrides = {
            "schemaVersion": classifier.OVERRIDES_SCHEMA,
            "entries": {
                manifest_key: {
                    "semanticInputDigest": baseline_item["semanticInputDigest"],
                    "presentationCategory": "mt-ruins",
                    "addTags": ["curated"],
                    "removeTags": [],
                    "reason": "Test-only ambiguity resolution.",
                }
            },
        }

        rebuilt = classifier.build_taxonomy(
            self.manifest,
            self.decisions,
            self.definition,
            overrides,
        )
        overridden = next(item for item in rebuilt["items"] if item["manifestKey"] == manifest_key)
        self.assertEqual(overridden["presentationCategory"], "mt-ruins")
        self.assertIn("curated", overridden["tags"])
        self.assertEqual(overridden["ruleId"], "override:beach-desert:bone-pile")

        overrides["entries"][manifest_key]["semanticInputDigest"] = "0" * 64
        with self.assertRaisesRegex(classifier.TaxonomyError, "override is stale"):
            classifier.build_taxonomy(
                self.manifest,
                self.decisions,
                self.definition,
                overrides,
            )

    def test_structures_family_split_from_building(self) -> None:
        assignments = {item["manifestKey"]: item for item in self.baseline["items"]}
        rule_moved = [
            "mt:reviewed-medieval:MARKET_STALL_D",
            "mt:reviewed-medieval:MARKET_STALL_FRAME_D",
            "mt:reviewed-medieval:MARKET_STALL_FRAME_GREEN",
            "mt:reviewed-medieval:MARKET_TENT_POLE",
            "mt:reviewed-medieval:MARKET_TENT_POLE_B",
            "mt:reviewed-medieval:ROOF_PLANK_TILE",
            "mt:reviewed-medieval:ROOF_TILE_SECTION_A",
            "mt:reviewed-medieval:TENT_LARGE_OPEN",
            "mt:reviewed-medieval:TENT_MEDIUM_CLOSED",
            "mt:reviewed-medieval:TENT_SMALL_OPEN",
            "mt:reviewed-medieval:WOODEN_STORAGE_SHED_A",
            "mt:reviewed-medieval:WOOD_OUTHOUSE",
        ]
        for manifest_key in rule_moved:
            item = assignments[manifest_key]
            self.assertEqual(item["presentationCategory"], "mt-structures", manifest_key)
            self.assertEqual(item["ruleId"], "name:structure", manifest_key)
        for manifest_key in (
            "mt:reviewed-medieval:MARKET_STALL_OR_WAGON_B",
            "mt:reviewed-medieval:STAGE_OR_GALLERY",
        ):
            item = assignments[manifest_key]
            self.assertEqual(item["presentationCategory"], "mt-structures", manifest_key)
            self.assertTrue(item["ruleId"].startswith("override:"), manifest_key)
        structure_count = sum(
            1
            for item in self.baseline["items"]
            if item["presentationCategory"] == "mt-structures"
            and not item["manifestKey"].startswith("mt:authored-drawn-")
        )
        # The owner-approved membership as of wiring this suite into discovery
        # (2026-07-27), beside the props drawn for the project, of which a game can
        # leave some out. Update deliberately on reclassification.
        self.assertEqual(structure_count, 49)
        for manifest_key in (
            "mt:reviewed-medieval:MARKET_OVERHANG_GREEN_LEFT",
            "mt:reviewed-plants-wood:PLANK_BRIDGE_A",
            "mt:windows:WINDOW_BLACK_A",
            "mt:doors:DOOR_STONE",
        ):
            self.assertEqual(
                assignments[manifest_key]["presentationCategory"],
                "mt-building",
                manifest_key,
            )

    def test_audited_vessels_sort_by_physical_form(self) -> None:
        assignments = {item["manifestKey"]: item for item in self.baseline["items"]}
        for manifest_key in (
            "mt:containers:LAMP_OIL_A",
            "mt:containers:LAMP_OIL_B",
        ):
            item = assignments[manifest_key]
            self.assertEqual(item["presentationCategory"], "mt-containers", manifest_key)
            self.assertEqual(item["ruleId"], "name:fuel-vessel", manifest_key)
        for manifest_key in (
            "mt:containers:ALEMBIC_ALCHEMY",
            "mt:containers:FLASK_ALCHEMY",
            "mt:containers:RETORT_ALCHEMY",
        ):
            item = assignments[manifest_key]
            self.assertEqual(item["presentationCategory"], "mt-containers", manifest_key)
            self.assertEqual(item["ruleId"], "name:alchemy-vessel", manifest_key)
            self.assertIn("alchemy", item["tags"], manifest_key)
        for manifest_key in (
            "mt:containers:STILL_ALCHEMY",
            "mt:reviewed-interior:ALCHEMY_LEFT_LIT",
            "mt:reviewed-interior:HOUSEHOLD_OBJECT_ALCHEMY_MIXER",
        ):
            self.assertEqual(
                assignments[manifest_key]["presentationCategory"],
                "mt-workshop",
                manifest_key,
            )

    def test_unresolved_identity_fails_closed(self) -> None:
        item = {
            "manifestKey": "mt:unknown-pack:UNKNOWN_PROP",
            "sourceDigest": "0" * 64,
            "prefabName": "UNKNOWN_PROP",
            "namespace": "unknown-pack",
            "packName": "props-unknown",
            "class": "prop",
        }
        with self.assertRaisesRegex(classifier.TaxonomyError, "unresolved presentation category"):
            classifier.choose_category(
                item,
                None,
                None,
                "0" * 64,
                set(classifier.CATEGORY_BASE_TAGS),
            )

    def test_dead_exact_rule_fails_closed(self) -> None:
        with mock.patch.dict(
            classifier.EXACT_NAME_CATEGORIES,
            {"NO_CURRENT_PROP": ("mt-furniture", ("dead-rule",))},
        ):
            with self.assertRaisesRegex(classifier.TaxonomyError, "match no current prop"):
                classifier.build_taxonomy(
                    self.manifest,
                    self.decisions,
                    self.definition,
                    self.tracked_overrides,
                )


if __name__ == "__main__":
    unittest.main()
