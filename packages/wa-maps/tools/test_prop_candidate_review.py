#!/usr/bin/env python3
"""Asset-free contract tests for render_prop_candidates.py."""

from __future__ import annotations

import json
import hashlib
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from PIL import Image, ImageDraw

import author_prop_decisions as authored_decisions
import render_prop_candidates as review
import render_prop_scene_studies as studies
import promote_prop_candidates as promotion
from seed_prop_semantics import build_catalog_documents, write_catalog
from suggest_prop_semantics import build_suggestion_documents, write_suggestions


class PropCandidateReviewTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.source = self.root / "source.png"
        image = Image.new("RGBA", (96, 64), (0, 0, 0, 0))
        draw = ImageDraw.Draw(image)
        draw.rectangle((4, 4, 18, 24), fill=(180, 70, 55, 255))
        draw.rectangle((40, 8, 55, 29), fill=(60, 125, 175, 255))
        draw.rectangle((88, 2, 90, 4), fill=(255, 255, 255, 255))
        image.save(self.source)
        self.avatar = self.root / "avatar.png"
        review.placeholder_avatar().save(self.avatar)
        self.spec = review.SourceSpec(
            key="synthetic",
            title="Synthetic candidates",
            path=self.source,
            min_area=100,
        )

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_detects_objects_and_discards_small_fragments(self) -> None:
        image = Image.open(self.source).convert("RGBA")
        discovery = review.detect_candidates(image, self.spec)
        self.assertEqual(len(discovery.candidates), 2)
        self.assertEqual(discovery.discarded_component_count, 1)
        self.assertTrue(all(candidate.status == "likely" for candidate in discovery.candidates))
        self.assertTrue(all(candidate.tile_width == 1 for candidate in discovery.candidates))
        self.assertTrue(all(candidate.footprint_rows == 1 for candidate in discovery.candidates))

    def test_isolated_source_keeps_disconnected_pixels_as_one_review_candidate(self) -> None:
        image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        draw = ImageDraw.Draw(image)
        draw.rectangle((4, 12, 20, 40), fill=(180, 70, 55, 255))
        draw.rectangle((40, 16, 56, 44), fill=(60, 125, 175, 255))
        spec = review.SourceSpec(
            key="generated-disconnected",
            title="Generated disconnected object",
            path=self.source,
            min_area=10,
            isolated=True,
        )

        discovery = review.detect_candidates(image, spec)

        self.assertEqual(len(discovery.candidates), 1)
        self.assertEqual(discovery.candidates[0].exact_components, 2)
        self.assertEqual(discovery.candidates[0].rect, (4, 12, 57, 45))

    def test_chroma_key_removes_baked_background_pixels(self) -> None:
        image = Image.new("RGBA", (16, 16), (129, 161, 0, 255))
        draw = ImageDraw.Draw(image)
        draw.rectangle((4, 4, 11, 11), fill=(180, 70, 55, 255))
        keyed, removed = review.apply_chroma_keys(image, ((129, 161, 0),))
        self.assertEqual(removed, 192)
        self.assertEqual(keyed.getpixel((0, 0)), (0, 0, 0, 0))
        self.assertEqual(keyed.getpixel((6, 6)), (180, 70, 55, 255))

    def test_lasso_mask_excludes_disconnected_art_inside_candidate_box(self) -> None:
        image = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
        draw = ImageDraw.Draw(image)
        draw.rectangle((2, 2, 25, 25), outline=(180, 70, 55, 255), width=2)
        draw.point((12, 12), fill=(60, 125, 175, 255))
        spec = review.SourceSpec(
            key="lasso",
            title="Lasso selection",
            path=self.source,
            min_area=100,
        )

        discovery = review.detect_candidates(image, spec)

        self.assertEqual(len(discovery.candidates), 1)
        candidate = discovery.candidates[0]
        selection = discovery.selection_masks[candidate.candidate_id]
        self.assertEqual(candidate.excluded_opaque_area, 1)
        raw = review.seat_candidate(image, candidate)
        isolated = review.seat_candidate(image, candidate, selection)
        crop_x = (raw.width - selection.width) // 2
        crop_y = raw.height - selection.height
        enclosed_pixel = (crop_x + 10, crop_y + 10)
        self.assertEqual(raw.getpixel(enclosed_pixel)[3], 255)
        self.assertEqual(isolated.getpixel(enclosed_pixel)[3], 0)

    def test_confidence_flags_packed_strips_and_large_merges(self) -> None:
        self.assertEqual(review.candidate_status(64, 64, 2, 2, 0.5, 1), "likely")
        self.assertEqual(review.candidate_status(128, 64, 4, 2, 0.5, 1), "review")
        self.assertEqual(review.candidate_status(192, 128, 6, 4, 0.5, 1), "merged")

    def test_grid_retry_splits_touching_units_on_the_global_authoring_grid(self) -> None:
        candidate = review.Candidate(
            candidate_id="HOME_OBJECTS_R00C02_002",
            rect=(64, 0, 192, 64),
            opaque_area=128 * 64,
            excluded_opaque_area=0,
            fill_ratio=1,
            exact_components=1,
            tile_width=4,
            tile_height=2,
            footprint_x=0,
            footprint_width=4,
            footprint_rows=1,
            status="review",
        )
        selection = Image.new("L", (128, 64), 255)

        regions = review.grid_split_regions(candidate, selection, (64, 64), 24)

        self.assertEqual([rect for rect, _ in regions], [(64, 0, 128, 64), (128, 0, 192, 64)])

    def test_reviewed_child_split_is_applied_recursively(self) -> None:
        image = Image.new("RGBA", (128, 64), (180, 70, 55, 255))
        spec = review.SourceSpec(
            key="home-objects",
            title="Home objects",
            path=self.source,
            min_area=100,
        )
        discovery = review.detect_candidates(image, spec)
        parent = discovery.candidates[0]
        parent_selection = discovery.selection_masks[parent.candidate_id]
        source_mask = review.binary_alpha(image)
        first_regions = review.grid_split_regions(parent, parent_selection, (64, 64), 24)
        first_child = review.refined_candidate(
            parent,
            source_mask,
            first_regions[0][0],
            first_regions[0][1],
            1,
            "owner-grid-64x64",
            "first retry",
        )
        decisions = {
            parent.candidate_id: {
                "source": spec.key,
                "sourceSha256": "a" * 64,
                "candidateSha256": review.candidate_sha256(parent, parent_selection),
                "decision": "needs-split",
            },
            first_child.candidate_id: {
                "source": spec.key,
                "sourceSha256": "a" * 64,
                "candidateSha256": review.candidate_sha256(first_child, first_regions[0][1]),
                "decision": "needs-split",
            },
        }

        refined = review.apply_review_refinement(
            spec,
            image,
            discovery,
            decisions,
            "a" * 64,
        )

        self.assertEqual(
            [candidate.candidate_id for candidate in refined.candidates],
            [
                f"{parent.candidate_id}_S01_S01",
                f"{parent.candidate_id}_S01_S02",
                f"{parent.candidate_id}_S01_S03",
                f"{parent.candidate_id}_S01_S04",
                f"{parent.candidate_id}_S02",
            ],
        )
        self.assertEqual(refined.retry_child_count, 6)

    def test_hash_bound_combine_retry_uses_the_exact_source_region(self) -> None:
        image = Image.new("RGBA", (32, 32), (0, 0, 0, 0))
        draw = ImageDraw.Draw(image)
        draw.rectangle((2, 2, 29, 12), fill=(180, 70, 55, 255))
        draw.rectangle((2, 19, 29, 29), fill=(60, 125, 175, 255))
        selection = review.binary_alpha(image.crop((2, 2, 30, 13)))
        candidate = review.Candidate(
            candidate_id="INTERIOR_R00C00_001_S01",
            rect=(2, 2, 30, 13),
            opaque_area=review.opaque_area(selection),
            excluded_opaque_area=0,
            fill_ratio=1,
            exact_components=1,
            tile_width=1,
            tile_height=1,
            footprint_x=0,
            footprint_width=1,
            footprint_rows=1,
            status="likely",
            parent_candidate_id="INTERIOR_R00C00_001",
        )
        discovery = review.Discovery(
            candidates=[candidate],
            selection_masks={candidate.candidate_id: selection},
            exact_component_count=2,
            grouped_component_count=2,
            discarded_component_count=0,
        )
        candidate_hash = review.candidate_sha256(candidate, selection)
        decisions = {
            candidate.candidate_id: {
                "source": "interior",
                "sourceSha256": "a" * 64,
                "candidateSha256": candidate_hash,
                "decision": "needs-combine",
            }
        }
        retries = {
            candidate.candidate_id: {
                "source": "interior",
                "sourceSha256": "a" * 64,
                "candidateSha256": candidate_hash,
                "decision": "needs-combine",
                "action": "replace-with-regions",
                "regions": [[0, 0, 32, 32]],
                "reason": "Rejoin the authored halves.",
            }
        }

        refined = review.apply_review_refinement(
            review.SourceSpec("interior", "Interior", self.source, 10),
            image,
            discovery,
            decisions,
            "a" * 64,
            retries,
        )

        self.assertEqual(len(refined.candidates), 1)
        combined = refined.candidates[0]
        self.assertEqual(combined.candidate_id, f"{candidate.candidate_id}_S01")
        self.assertEqual(combined.rect, (2, 2, 30, 30))
        self.assertEqual(combined.parent_candidate_id, candidate.candidate_id)
        self.assertEqual(combined.refinement, "owner-exact-retry")
        self.assertEqual(refined.retry_child_count, 1)

    def test_conifer_retry_keeps_canopy_and_trunk_together(self) -> None:
        candidate = review.Candidate(
            candidate_id="CONIFERS_R00C12_002",
            rect=(0, 0, 64, 192),
            opaque_area=2000,
            excluded_opaque_area=0,
            fill_ratio=0.2,
            exact_components=3,
            tile_width=2,
            tile_height=6,
            footprint_x=0,
            footprint_width=2,
            footprint_rows=1,
            status="review",
        )
        selection = Image.new("L", (64, 192), 0)
        draw = ImageDraw.Draw(selection)
        draw.rectangle((8, 0, 55, 119), fill=255)
        draw.rectangle((28, 130, 35, 159), fill=255)
        draw.rectangle((25, 170, 38, 191), fill=255)

        regions = review.conifer_split_regions(candidate, selection, 24)

        self.assertEqual(len(regions), 2)
        self.assertEqual(regions[0][0], (8, 0, 56, 160))
        self.assertEqual(regions[1][0], (25, 170, 39, 192))

    def test_collision_retry_preserves_crop_and_narrows_conifer_contact(self) -> None:
        candidate = review.Candidate(
            candidate_id="CONIFERS_R00C15_003",
            rect=(0, 0, 96, 160),
            opaque_area=1000,
            excluded_opaque_area=0,
            fill_ratio=0.1,
            exact_components=1,
            tile_width=3,
            tile_height=5,
            footprint_x=0,
            footprint_width=3,
            footprint_rows=1,
            status="review",
        )
        spec = review.SourceSpec("conifers", "Conifers", self.source, 100)

        retried = review.collision_retry(
            spec,
            candidate,
            {"decision": "approved", "collisionDecision": "needs-adjustment"},
        )

        self.assertIsNotNone(retried)
        self.assertEqual(retried.rect, candidate.rect)
        self.assertEqual((retried.footprint_x, retried.footprint_width), (1, 1))
        self.assertEqual(retried.refinement, "collision-retry")

    def test_reviewed_collision_retry_survives_the_next_generation(self) -> None:
        candidate = review.Candidate(
            candidate_id="CONIFERS_R00C15_003",
            rect=(0, 0, 96, 160),
            opaque_area=1000,
            excluded_opaque_area=0,
            fill_ratio=0.1,
            exact_components=1,
            tile_width=3,
            tile_height=5,
            footprint_x=0,
            footprint_width=3,
            footprint_rows=1,
            status="review",
        )
        spec = review.SourceSpec("conifers", "Conifers", self.source, 100)
        selection = Image.new("L", (96, 160), 255)
        retried = review.collision_retry(
            spec,
            candidate,
            {"decision": "approved", "collisionDecision": "needs-adjustment"},
        )
        self.assertIsNotNone(retried)
        decisions = {
            candidate.candidate_id: {
                "source": spec.key,
                "sourceSha256": "a" * 64,
                "candidateSha256": review.candidate_sha256(retried, selection),
                "decision": "approved",
                "collisionDecision": "correct",
            }
        }

        target = review.current_review_target(spec, candidate, selection, "a" * 64, decisions)

        self.assertIsNotNone(target)
        record, recovered = target
        self.assertEqual(record["collisionDecision"], "correct")
        self.assertEqual(
            (recovered.footprint_x, recovered.footprint_width, recovered.footprint_rows),
            (1, 1, 1),
        )
        self.assertEqual(recovered.refinement, "collision-retry")

    def test_collision_retry_uses_no_collision_for_sub_tile_narrowing(self) -> None:
        candidate = review.Candidate(
            candidate_id="PLANTS_WOOD_R20C10_062",
            rect=(0, 0, 28, 52),
            opaque_area=600,
            excluded_opaque_area=0,
            fill_ratio=0.4,
            exact_components=1,
            tile_width=1,
            tile_height=2,
            footprint_x=0,
            footprint_width=1,
            footprint_rows=1,
            status="likely",
        )

        retried = review.collision_retry(
            review.SourceSpec("plants-wood", "Plants", self.source, 100),
            candidate,
            {
                "decision": "approved",
                "collisionDecision": "needs-adjustment",
                "collisionNote": "narrow",
            },
        )

        self.assertIsNotNone(retried)
        self.assertEqual(retried.footprint_rows, 0)

    def test_collision_retry_uses_full_prop_block_when_requested(self) -> None:
        candidate = review.Candidate(
            candidate_id="CONIFERS_R00C00_001_S02",
            rect=(0, 0, 96, 96),
            opaque_area=1000,
            excluded_opaque_area=0,
            fill_ratio=0.2,
            exact_components=1,
            tile_width=3,
            tile_height=3,
            footprint_x=1,
            footprint_width=1,
            footprint_rows=1,
            status="review",
        )

        retried = review.collision_retry(
            review.SourceSpec("conifers", "Conifers", self.source, 100),
            candidate,
            {
                "decision": "approved",
                "collisionDecision": "needs-adjustment",
                "collisionNote": "needs block collision for full size",
            },
        )

        self.assertIsNotNone(retried)
        self.assertEqual(
            (retried.footprint_x, retried.footprint_width, retried.footprint_rows),
            (0, 3, 3),
        )

    def test_collision_retry_honors_explicit_centered_two_tile_request(self) -> None:
        candidate = review.Candidate(
            candidate_id="CONIFERS_R00C20_004",
            rect=(0, 0, 128, 224),
            opaque_area=2000,
            excluded_opaque_area=0,
            fill_ratio=0.2,
            exact_components=1,
            tile_width=4,
            tile_height=7,
            footprint_x=1,
            footprint_width=1,
            footprint_rows=1,
            status="review",
        )

        retried = review.collision_retry(
            review.SourceSpec("conifers", "Conifers", self.source, 100),
            candidate,
            {
                "decision": "approved",
                "collisionDecision": "needs-adjustment",
                "collisionNote": "needs to be centered/2wide",
            },
        )

        self.assertIsNotNone(retried)
        self.assertEqual((retried.footprint_x, retried.footprint_width), (1, 2))

    def test_collision_retry_centers_even_width_props_without_half_tiles(self) -> None:
        candidate = review.Candidate(
            candidate_id="PLANTS_WOOD_R20C06_061",
            rect=(0, 0, 64, 64),
            opaque_area=800,
            excluded_opaque_area=0,
            fill_ratio=0.2,
            exact_components=1,
            tile_width=2,
            tile_height=2,
            footprint_x=0,
            footprint_width=1,
            footprint_rows=1,
            status="likely",
        )

        retried = review.collision_retry(
            review.SourceSpec("plants-wood", "Plants", self.source, 100),
            candidate,
            {
                "decision": "approved",
                "collisionDecision": "needs-adjustment",
                "collisionNote": "center",
            },
        )

        self.assertIsNotNone(retried)
        self.assertEqual((retried.footprint_x, retried.footprint_width), (0, 2))

    def test_collision_retry_shortens_a_too_tall_single_tile_footprint(self) -> None:
        candidate = review.Candidate(
            candidate_id="PLANTS_WOOD_R13C06_043",
            rect=(0, 0, 32, 32),
            opaque_area=400,
            excluded_opaque_area=0,
            fill_ratio=0.4,
            exact_components=1,
            tile_width=1,
            tile_height=1,
            footprint_x=0,
            footprint_width=1,
            footprint_rows=1,
            status="likely",
        )

        retried = review.collision_retry(
            review.SourceSpec("plants-wood", "Plants", self.source, 100),
            candidate,
            {
                "decision": "approved",
                "collisionDecision": "needs-adjustment",
                "collisionNote": "too tall",
            },
        )

        self.assertIsNotNone(retried)
        self.assertEqual(retried.footprint_rows, 0)

    def test_collision_retry_disables_an_already_minimum_width_contact(self) -> None:
        candidate = review.Candidate(
            candidate_id="CONIFERS_R07C20_017",
            rect=(0, 0, 128, 224),
            opaque_area=2000,
            excluded_opaque_area=0,
            fill_ratio=0.2,
            exact_components=1,
            tile_width=4,
            tile_height=7,
            footprint_x=1,
            footprint_width=1,
            footprint_rows=1,
            status="review",
        )

        retried = review.collision_retry(
            review.SourceSpec("conifers", "Conifers", self.source, 100),
            candidate,
            {
                "decision": "approved",
                "collisionDecision": "needs-adjustment",
                "collisionNote": "too wide",
            },
        )

        self.assertIsNotNone(retried)
        self.assertEqual(retried.footprint_rows, 0)

    def test_collision_retry_learns_full_block_for_reviewed_camp_structures(self) -> None:
        candidate = review.Candidate(
            candidate_id="MEDIEVAL_R54C12_141",
            rect=(386, 1733, 510, 1873),
            opaque_area=6000,
            excluded_opaque_area=0,
            fill_ratio=0.4,
            exact_components=1,
            tile_width=4,
            tile_height=5,
            footprint_x=0,
            footprint_width=4,
            footprint_rows=1,
            status="likely",
        )

        retried = review.collision_retry(
            review.SourceSpec("medieval", "Medieval", self.source, 100),
            candidate,
            {
                "decision": "approved",
                "collisionDecision": "needs-adjustment",
                "note": "tents need block collision",
            },
        )

        self.assertIsNotNone(retried)
        self.assertEqual(
            (retried.footprint_x, retried.footprint_width, retried.footprint_rows),
            (0, 4, 5),
        )

    def test_collision_retry_restores_one_row_when_no_collision_is_reopened(self) -> None:
        candidate = review.Candidate(
            candidate_id="INTERIOR_R02C09_024_S13",
            rect=(0, 0, 32, 32),
            opaque_area=600,
            excluded_opaque_area=0,
            fill_ratio=0.6,
            exact_components=1,
            tile_width=1,
            tile_height=1,
            footprint_x=0,
            footprint_width=1,
            footprint_rows=0,
            status="likely",
        )

        retried = review.collision_retry(
            review.SourceSpec("interior", "Interior", self.source, 100),
            candidate,
            {
                "decision": "approved",
                "collisionDecision": "needs-adjustment",
            },
        )

        self.assertIsNotNone(retried)
        self.assertEqual(retried.footprint_rows, 1)

    def test_collision_retry_widens_and_centers_a_too_narrow_contact(self) -> None:
        candidate = review.Candidate(
            candidate_id="RUINS_R29C11_033",
            rect=(0, 0, 45, 45),
            opaque_area=900,
            excluded_opaque_area=0,
            fill_ratio=0.45,
            exact_components=1,
            tile_width=3,
            tile_height=2,
            footprint_x=0,
            footprint_width=1,
            footprint_rows=1,
            status="likely",
        )

        retried = review.collision_retry(
            review.SourceSpec("ruins", "Ruins", self.source, 100),
            candidate,
            {
                "decision": "approved",
                "collisionDecision": "needs-adjustment",
                "collisionNote": "too narrow/uncentered",
            },
        )

        self.assertIsNotNone(retried)
        self.assertEqual((retried.footprint_x, retried.footprint_width), (0, 2))

    def test_unrefined_candidate_hash_remains_backward_compatible(self) -> None:
        image = Image.open(self.source).convert("RGBA")
        discovery = review.detect_candidates(image, self.spec)
        candidate = discovery.candidates[0]
        selection = discovery.selection_masks[candidate.candidate_id]
        stable = {
            "rect": candidate.rect,
            "opaqueArea": candidate.opaque_area,
            "excludedOpaqueArea": candidate.excluded_opaque_area,
            "exactComponents": candidate.exact_components,
            "tileWidth": candidate.tile_width,
            "tileHeight": candidate.tile_height,
            "footprintX": candidate.footprint_x,
            "footprintWidth": candidate.footprint_width,
            "footprintRows": candidate.footprint_rows,
        }
        digest = hashlib.sha256(json.dumps(stable, sort_keys=True, separators=(",", ":")).encode())
        digest.update(selection.tobytes())

        self.assertEqual(review.candidate_sha256(candidate, selection), digest.hexdigest())

    def test_selection_hash_ignores_collision_only_retries(self) -> None:
        image = Image.open(self.source).convert("RGBA")
        discovery = review.detect_candidates(image, self.spec)
        candidate = discovery.candidates[0]
        selection = discovery.selection_masks[candidate.candidate_id]
        retried = replace(
            candidate,
            footprint_rows=0,
            refinement="collision-retry",
        )

        self.assertEqual(
            review.selection_sha256(candidate, selection),
            review.selection_sha256(retried, selection),
        )
        self.assertNotEqual(
            review.candidate_sha256(candidate, selection),
            review.candidate_sha256(retried, selection),
        )

    def test_hash_bound_catalog_overlays_only_curated_semantic_fields(self) -> None:
        image = Image.open(self.source).convert("RGBA")
        discovery = review.detect_candidates(image, self.spec)
        candidate = discovery.candidates[0]
        selection = discovery.selection_masks[candidate.candidate_id]
        source_hash = review.file_sha256(self.source)
        semantics = self.root / "semantics"
        semantics.mkdir()
        (semantics / "synthetic.json").write_text(
            json.dumps(
                {
                    "schemaVersion": "prop-source-semantics@1",
                    "source": "synthetic",
                    "sourceSha256": source_hash,
                    "entries": [
                        {
                            "id": "owner-synthetic-001",
                            "rect": list(candidate.rect),
                            "selectionSha256": review.selection_sha256(candidate, selection),
                            "fields": {
                                "semanticName": {
                                    "value": "CAMP_CHAIR",
                                    "confidence": "high",
                                    "evidence": ["owner-adjusted-review"],
                                }
                            },
                        }
                    ],
                }
            )
        )

        fallback, resolved = review.resolve_metadata(
            self.spec,
            candidate,
            selection,
            source_hash,
            review.load_semantic_catalog(semantics),
        )

        self.assertEqual(resolved["semanticName"], "CAMP_CHAIR")
        self.assertEqual(resolved["prefabClass"], fallback["prefabClass"])
        self.assertEqual(resolved["origin"], "catalog")
        self.assertEqual(resolved["fieldConfidence"]["semanticName"], "high")
        self.assertEqual(resolved["fieldConfidence"]["prefabClass"], "low")

    def test_owner_catalog_overrides_classifier_and_batch_field_by_field(self) -> None:
        image = Image.open(self.source).convert("RGBA")
        discovery = review.detect_candidates(image, self.spec)
        candidate = discovery.candidates[0]
        selection = discovery.selection_masks[candidate.candidate_id]
        source_hash = review.file_sha256(self.source)
        selection_hash = review.selection_sha256(candidate, selection)

        def write_layer(path: Path, entry_id: str, fields: dict[str, object]) -> None:
            path.mkdir()
            (path / "synthetic.json").write_text(
                json.dumps(
                    {
                        "schemaVersion": "prop-source-semantics@1",
                        "source": "synthetic",
                        "sourceSha256": source_hash,
                        "entries": [
                            {
                                "id": entry_id,
                                "rect": list(candidate.rect),
                                "selectionSha256": selection_hash,
                                "fields": fields,
                            }
                        ],
                    }
                )
            )

        suggestions = self.root / "suggestions"
        write_layer(
            suggestions,
            "batch-synthetic-001",
            {
                "semanticName": {
                    "value": "BATCH_CHAIR_A",
                    "confidence": "medium",
                    "evidence": ["batch-source-atlas"],
                },
                "prefabClass": {
                    "value": "prop",
                    "confidence": "medium",
                    "evidence": ["batch-source-atlas"],
                },
            },
        )
        classifier_suggestions = self.root / "classifier-suggestions"
        write_layer(
            classifier_suggestions,
            "classifier-synthetic-001",
            {
                "semanticName": {
                    "value": "VISION_CHAIR_A",
                    "confidence": "medium",
                    "evidence": ["closed-set-vision-classifier"],
                }
            },
        )
        semantics = self.root / "semantics"
        write_layer(
            semantics,
            "owner-synthetic-001",
            {
                "prefabClass": {
                    "value": "structure",
                    "confidence": "high",
                    "evidence": ["owner-adjusted-review"],
                }
            },
        )

        _, resolved = review.resolve_metadata(
            self.spec,
            candidate,
            selection,
            source_hash,
            review.load_semantic_catalog(semantics),
            review.load_semantic_catalog(suggestions),
            review.load_semantic_catalog(classifier_suggestions),
        )

        self.assertEqual(resolved["semanticName"], "VISION_CHAIR_A")
        self.assertEqual(resolved["prefabClass"], "structure")
        self.assertEqual(resolved["origin"], "batch+classifier+catalog")
        self.assertEqual(resolved["fieldConfidence"]["semanticName"], "medium")
        self.assertEqual(resolved["fieldConfidence"]["prefabClass"], "high")

    def test_catalog_rejects_stale_source_hashes(self) -> None:
        image = Image.open(self.source).convert("RGBA")
        discovery = review.detect_candidates(image, self.spec)
        candidate = discovery.candidates[0]
        selection = discovery.selection_masks[candidate.candidate_id]
        semantics = self.root / "semantics"
        semantics.mkdir()
        (semantics / "synthetic.json").write_text(
            json.dumps(
                {
                    "schemaVersion": "prop-source-semantics@1",
                    "source": "synthetic",
                    "sourceSha256": "a" * 64,
                    "entries": [
                        {
                            "id": "owner-synthetic-001",
                            "rect": list(candidate.rect),
                            "selectionSha256": review.selection_sha256(candidate, selection),
                            "fields": {
                                "semanticName": {
                                    "value": "CAMP_CHAIR",
                                    "confidence": "high",
                                    "evidence": ["owner-adjusted-review"],
                                }
                            },
                        }
                    ],
                }
            )
        )

        with self.assertRaisesRegex(ValueError, "source hash no longer matches"):
            review.resolve_metadata(
                self.spec,
                candidate,
                selection,
                review.file_sha256(self.source),
                review.load_semantic_catalog(semantics),
            )

    def test_catalog_rejects_coordinate_placeholder_semantic_names(self) -> None:
        with self.assertRaisesRegex(ValueError, "invalid semantic name"):
            review.semantic_field_value(
                "semanticName",
                "HOUSEHOLD_OBJECT_R02C09_024_S04",
                self.root / "semantic.json",
                "synthetic",
            )

    def test_infers_complete_source_and_geometry_metadata(self) -> None:
        candidate = review.Candidate(
            candidate_id="CONIFERS_R08C02_001",
            rect=(64, 256, 128, 384),
            opaque_area=1000,
            excluded_opaque_area=0,
            fill_ratio=0.5,
            exact_components=1,
            tile_width=2,
            tile_height=4,
            footprint_x=0,
            footprint_width=2,
            footprint_rows=1,
            status="likely",
        )
        spec = review.SourceSpec(
            key="conifers",
            title="Conifers",
            path=self.source,
            min_area=100,
        )

        metadata = review.infer_metadata(spec, candidate)

        self.assertEqual(metadata.semantic_name, "CONIFER_SNOW_R08C02_001")
        self.assertEqual(metadata.prefab_class, "flora")
        self.assertEqual(metadata.semantic_roles, ("conifer", "tree", "vegetation"))
        self.assertIn("winter", metadata.zone_tags)
        self.assertEqual(metadata.confidence, "high")
        self.assertEqual(metadata.collision_recommendation, "footprint")

    def test_unknown_sources_receive_an_editable_metadata_starting_point(self) -> None:
        image = Image.open(self.source).convert("RGBA")
        candidate = review.detect_candidates(image, self.spec).candidates[0]

        metadata = review.infer_metadata(self.spec, candidate)

        self.assertRegex(metadata.semantic_name, r"^SYNTHETIC_ASSET_R\d+C\d+_\d+$")
        self.assertEqual(metadata.prefab_class, "prop")
        self.assertTrue(metadata.semantic_roles)
        self.assertTrue(metadata.zone_tags)
        self.assertTrue(metadata.terrain_tags)
        self.assertTrue(metadata.placement_anchors)
        self.assertEqual(metadata.confidence, "low")

    def test_infers_source_aware_modern_street_metadata(self) -> None:
        candidate = review.Candidate(
            candidate_id="MODERN_TRAFFIC_CONES_R00C00_001",
            rect=(6, 5, 27, 29),
            opaque_area=300,
            excluded_opaque_area=0,
            fill_ratio=0.6,
            exact_components=1,
            tile_width=1,
            tile_height=1,
            footprint_x=0,
            footprint_width=1,
            footprint_rows=1,
            status="likely",
        )
        spec = review.SourceSpec(
            key="modern-traffic-cones",
            title="Modern traffic cones",
            path=self.source,
            min_area=40,
        )

        metadata = review.infer_metadata(spec, candidate)

        self.assertEqual(metadata.semantic_name, "TRAFFIC_CONE_R00C00_001")
        self.assertEqual(metadata.semantic_roles, ("road-safety", "traffic-control"))
        self.assertEqual(metadata.zone_tags, ("exterior", "industrial", "roadside"))
        self.assertEqual(metadata.confidence, "high")

    def test_recursive_retry_names_keep_only_the_stable_location_suffix(self) -> None:
        candidate = review.Candidate(
            candidate_id="CONIFERS_R00C00_001_S03_S01",
            rect=(0, 0, 32, 32),
            opaque_area=500,
            excluded_opaque_area=0,
            fill_ratio=0.5,
            exact_components=1,
            tile_width=1,
            tile_height=1,
            footprint_x=0,
            footprint_width=1,
            footprint_rows=1,
            status="likely",
        )

        metadata = review.infer_metadata(
            review.SourceSpec("conifers", "Conifers", self.source, 100), candidate
        )

        self.assertEqual(metadata.semantic_name, "CONIFER_GREEN_R00C00_001_S03_S01")

    def test_refuses_to_replace_protected_output_directories(self) -> None:
        for protected in (Path("/"), Path.home(), review.REPO, review.PKG, review.PKG / "preview"):
            with self.subTest(path=protected):
                with self.assertRaises(ValueError):
                    review.reset_output(protected)

    def test_builds_a_bounded_browsable_review_bundle(self) -> None:
        output = self.root / "review"
        output.mkdir()
        (output / "stale.txt").write_text("remove me")

        manifest = review.build_review([self.spec], output, self.avatar)

        self.assertFalse((output / "stale.txt").exists())
        self.assertEqual(manifest["schemaVersion"], "prop-candidate-review@1")
        self.assertEqual(manifest["retention"], "replace-current")
        self.assertEqual(
            manifest["scale"],
            {"authorTilePx": 32, "worldTilePx": 32, "worldDownscale": 1},
        )
        self.assertTrue((output / "index.html").is_file())
        self.assertTrue((output / "manifest.json").is_file())
        self.assertTrue((output / "review.css").is_file())
        self.assertTrue((output / "review.js").is_file())
        self.assertTrue((output / "review-checklist.md").is_file())
        self.assertTrue((output / "synthetic/index.html").is_file())
        self.assertTrue((output / "synthetic/source-overlay.png").is_file())
        self.assertEqual(manifest["sources"][0]["initial_candidate_count"], 2)
        self.assertEqual(manifest["sources"][0]["retry_child_count"], 0)
        self.assertEqual(manifest["sources"][0]["collision_retry_count"], 0)
        self.assertEqual(manifest["sources"][0]["feedback_exclusions"], [])
        self.assertEqual(manifest["sources"][0]["superseded_candidate_ids"], [])
        source_html = (output / "synthetic/index.html").read_text()
        self.assertIn('data-decision="approved"', source_html)
        self.assertIn('data-decision="needs-combine"', source_html)
        self.assertIn('<option value="needs-combine">Needs combine</option>', source_html)
        self.assertIn('data-field="semanticName"', source_html)
        self.assertIn('data-field="prefabClass"', source_html)
        self.assertIn('data-metadata-proposal="', source_html)
        self.assertIn('data-metadata-fallback="', source_html)
        self.assertIn("Reset to current proposal", source_html)
        self.assertIn("Use proposed name", source_html)
        self.assertIn('data-metadata-decision="accepted"', source_html)
        self.assertIn("Accept name + tags", source_html)
        self.assertIn('data-promotion-decision="promoted"', source_html)
        self.assertIn("Runtime promotion decision", source_html)
        self.assertIn("data-metadata-filter", source_html)
        self.assertIn('<option value="classifier">Classifier review</option>', source_html)
        self.assertIn("data-promotion-filter", source_html)
        self.assertIn('data-review-group="manual" data-default-open="true" open', source_html)
        self.assertIn('data-review-group="naming" data-default-open="true" open', source_html)
        self.assertIn('data-review-group="promotion"', source_html)
        self.assertIn('data-review-group="promoted"', source_html)
        self.assertIn('data-review-group="rejected"', source_html)
        self.assertIn('data-review-group-cards="manual"', source_html)
        self.assertIn("Name and classify", source_html)
        self.assertIn("data-semantic-name-summary", source_html)
        self.assertIn("data-semantic-state-summary", source_html)
        self.assertIn("data-metadata-progress", source_html)
        self.assertIn("Ready to promote", source_html)

        saved = json.loads((output / "manifest.json").read_text())
        candidates = saved["sources"][0]["candidates"]
        self.assertEqual(len(candidates), 2)
        for candidate in candidates:
            self.assertRegex(candidate["candidate_sha256"], r"^[0-9a-f]{64}$")
            self.assertRegex(candidate["selection_sha256"], r"^[0-9a-f]{64}$")
            self.assertEqual(candidate["metadata_fallback"]["origin"], "heuristic")
            proposal = candidate["metadata_proposal"]
            self.assertRegex(proposal["semanticName"], r"^SYNTHETIC_ASSET_R\d+C\d+_\d+$")
            self.assertEqual(proposal["prefabClass"], "prop")
            self.assertTrue(proposal["semanticRoles"])
            self.assertTrue(proposal["zoneTags"])
            self.assertTrue(proposal["terrainTags"])
            self.assertTrue(proposal["placementAnchors"])
            preview = output / "synthetic/cards" / f"{candidate['candidate_id']}.png"
            self.assertTrue(preview.is_file())
            with Image.open(preview) as image:
                self.assertEqual(image.size, (1080, 212))
                self.assertIsNotNone(image.getbbox())

        (output / "stale-again.txt").write_text("remove me too")
        review.build_review([self.spec], output, self.avatar)
        self.assertFalse((output / "stale-again.txt").exists())


class AuthoredPropSourceManifestTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.repo = Path(self.temp.name)
        self.assets = self.repo / "assets/upstream"
        self.assets.mkdir(parents=True)
        self.manifest = self.repo / "markup/authored-prop-regions.json"
        self.manifest.parent.mkdir(parents=True)

    def tearDown(self) -> None:
        self.temp.cleanup()

    @staticmethod
    def prefab(rect: list[int], **direct: object) -> dict[str, object]:
        return {
            "rect": rect,
            "class": "prop",
            "semanticRoles": ["synthetic-fixture"],
            "zoneTags": ["settlement"],
            "terrainTags": ["floor"],
            "placementAnchors": ["freestanding"],
            **direct,
        }

    def write_manifest(self, source: dict[str, object]) -> None:
        self.manifest.write_text(
            json.dumps(
                {
                    "schemaVersion": "authored-prop-regions@1",
                    "sources": [source],
                }
            )
        )

    @staticmethod
    def source_record(prefabs: dict[str, object]) -> dict[str, object]:
        return {
            "key": "authored-synthetic-direct",
            "title": "Synthetic direct crops",
            "promotion": {
                "packName": "props-authored-synthetic-direct",
                "retone": "oklab",
                "copyright": "Synthetic fixture",
            },
            "prefabs": prefabs,
        }

    def test_direct_regions_match_equivalent_sheet_pixels_hashes_and_geometry(self) -> None:
        first_path = self.assets / "first.png"
        first = Image.new("RGBA", (48, 40), (0, 0, 0, 0))
        first_draw = ImageDraw.Draw(first)
        first_draw.rectangle((7, 8, 24, 21), fill=(180, 70, 55, 255))
        first_draw.point((12, 12), fill=(245, 190, 55, 255))
        first.save(first_path)

        second_path = self.assets / "second.png"
        second = Image.new("RGBA", (40, 48), (0, 0, 0, 0))
        second_draw = ImageDraw.Draw(second)
        second_draw.rectangle((11, 12, 22, 29), fill=(60, 125, 175, 255))
        second.save(second_path)

        equivalent_path = self.assets / "equivalent.png"
        equivalent = Image.new("RGBA", (48, 56), (0, 0, 0, 0))
        equivalent.paste(first.crop((5, 6, 29, 26)), (0, 0))
        equivalent.paste(second.crop((9, 10, 25, 34)), (32, 32))
        equivalent.save(equivalent_path)

        sheet_source = self.source_record(
            {
                "SYNTHETIC_FIRST": self.prefab([0, 0, 24, 20]),
                "SYNTHETIC_SECOND": self.prefab([32, 32, 16, 24]),
            }
        )
        sheet_source["path"] = "assets/upstream/equivalent.png"
        self.write_manifest(sheet_source)
        sheet_spec = review.load_authored_sources(self.manifest, self.repo)[0].source

        direct_source = self.source_record(
            {
                "SYNTHETIC_FIRST": self.prefab(
                    [0, 0, 24, 20],
                    sourceImage="assets/upstream/first.png",
                    sourceX=5,
                    sourceY=6,
                ),
                "SYNTHETIC_SECOND": self.prefab(
                    [32, 32, 16, 24],
                    sourceImage="assets/upstream/second.png",
                    sourceX=9,
                    sourceY=10,
                ),
            }
        )
        self.write_manifest(direct_source)
        direct_spec = review.load_authored_sources(self.manifest, self.repo)[0].source

        sheet_material = review.materialize_source(sheet_spec, self.repo)
        direct_material = review.materialize_source(direct_spec, self.repo)
        self.assertEqual(direct_material.image.mode, "RGBA")
        self.assertEqual(direct_material.image.size, sheet_material.image.size)
        self.assertEqual(direct_material.image.tobytes(), sheet_material.image.tobytes())
        self.assertEqual(direct_material.sha256, sheet_material.sha256)

        sheet_discovery = review.detect_candidates(sheet_material.image, sheet_spec)
        direct_discovery = review.detect_candidates(direct_material.image, direct_spec)
        self.assertEqual(direct_discovery.candidates, sheet_discovery.candidates)
        authored_source = review.AuthoredSourceSpec(
            source=direct_spec,
            pack_name="props-authored-synthetic-direct",
            retone="oklab",
            copyright="Synthetic fixture",
        )
        with patch.object(review, "AUTHORED_SOURCES", [authored_source]):
            bundles = authored_decisions.discover_bundles({"sources": [direct_source]})
        self.assertEqual(set(bundles), {"SYNTHETIC_FIRST", "SYNTHETIC_SECOND"})
        direct_candidates = {
            candidate.candidate_id: candidate for candidate in direct_discovery.candidates
        }
        for bundle in bundles.values():
            candidate = direct_candidates[bundle["candidateId"]]
            selection = direct_discovery.selection_masks[candidate.candidate_id]
            self.assertEqual(bundle["sourceSha256"], direct_material.sha256)
            self.assertEqual(
                bundle["candidateSha256"],
                review.candidate_sha256(candidate, selection),
            )
            self.assertEqual(
                bundle["selectionSha256"],
                review.selection_sha256(candidate, selection),
            )
        for candidate in sheet_discovery.candidates:
            sheet_selection = sheet_discovery.selection_masks[candidate.candidate_id]
            direct_selection = direct_discovery.selection_masks[candidate.candidate_id]
            self.assertEqual(direct_selection.tobytes(), sheet_selection.tobytes())
            self.assertEqual(
                review.selection_sha256(candidate, direct_selection),
                review.selection_sha256(candidate, sheet_selection),
            )
            self.assertEqual(
                review.candidate_sha256(candidate, direct_selection),
                review.candidate_sha256(candidate, sheet_selection),
            )
            self.assertEqual(
                review.seat_candidate(direct_material.image, candidate, direct_selection).tobytes(),
                review.seat_candidate(sheet_material.image, candidate, sheet_selection).tobytes(),
            )

        first.putpixel((12, 12), (35, 210, 95, 255))
        first.save(first_path)
        self.assertNotEqual(
            review.materialize_source(direct_spec, self.repo).sha256,
            direct_material.sha256,
        )

    def test_direct_region_rejects_missing_source_image(self) -> None:
        source = self.source_record(
            {
                "SYNTHETIC_MISSING": self.prefab(
                    [0, 0, 16, 16],
                    sourceImage="assets/upstream/missing.png",
                    sourceX=0,
                    sourceY=0,
                )
            }
        )
        self.write_manifest(source)

        with self.assertRaises(ValueError) as raised:
            review.load_authored_sources(self.manifest, self.repo)
        self.assertIn("SYNTHETIC_MISSING", str(raised.exception))
        self.assertIn(
            "sourceImage does not exist: assets/upstream/missing.png", str(raised.exception)
        )
        lazy_spec = review.load_authored_sources(
            self.manifest, self.repo, require_direct_assets=False
        )[0].source
        with self.assertRaisesRegex(ValueError, "sourceImage does not exist"):
            review.materialize_source(lazy_spec, self.repo)

    def test_rejects_mixed_sheet_and_direct_region_forms(self) -> None:
        sheet = self.assets / "sheet.png"
        Image.new("RGBA", (16, 16), (180, 70, 55, 255)).save(sheet)
        source = self.source_record(
            {
                "SYNTHETIC_MIXED": self.prefab(
                    [0, 0, 16, 16],
                    sourceImage="assets/upstream/sheet.png",
                    sourceX=0,
                    sourceY=0,
                )
            }
        )
        source["path"] = "assets/upstream/sheet.png"
        self.write_manifest(source)

        with self.assertRaisesRegex(
            ValueError, "path sheet form cannot be mixed with per-region sourceImage"
        ):
            review.load_authored_sources(self.manifest, self.repo)

    def test_rejects_traversal_absolute_and_outside_asset_source_images(self) -> None:
        outside = self.repo / "outside.png"
        Image.new("RGBA", (16, 16), (180, 70, 55, 255)).save(outside)
        (self.assets / "escape.png").symlink_to(outside)
        for source_image in (
            "../outside.png",
            "assets/upstream/../upstream/missing.png",
            str(outside.resolve()),
            "outside.png",
            "assets/upstream/escape.png",
        ):
            with self.subTest(sourceImage=source_image):
                source = self.source_record(
                    {
                        "SYNTHETIC_UNSAFE": self.prefab(
                            [0, 0, 16, 16],
                            sourceImage=source_image,
                            sourceX=0,
                            sourceY=0,
                        )
                    }
                )
                self.write_manifest(source)
                with self.assertRaises(ValueError) as raised:
                    review.load_authored_sources(self.manifest, self.repo)
                self.assertIn("sourceImage", str(raised.exception))
                self.assertIn(source_image, str(raised.exception))

    def test_rejects_incomplete_direct_coordinates_and_out_of_bounds_crops(self) -> None:
        source_path = self.assets / "source.png"
        Image.new("RGBA", (16, 16), (180, 70, 55, 255)).save(source_path)
        incomplete = self.source_record(
            {
                "SYNTHETIC_INCOMPLETE": self.prefab(
                    [0, 0, 8, 8],
                    sourceImage="assets/upstream/source.png",
                    sourceX=0,
                )
            }
        )
        self.write_manifest(incomplete)
        with self.assertRaisesRegex(ValueError, "must define sourceImage, sourceX, and sourceY"):
            review.load_authored_sources(self.manifest, self.repo)

        out_of_bounds = self.source_record(
            {
                "SYNTHETIC_BOUNDS": self.prefab(
                    [0, 0, 8, 8],
                    sourceImage="assets/upstream/source.png",
                    sourceX=12,
                    sourceY=12,
                )
            }
        )
        self.write_manifest(out_of_bounds)
        with self.assertRaisesRegex(ValueError, "exceeds sourceImage bounds 16x16"):
            review.load_authored_sources(self.manifest, self.repo)

    def test_rejects_overlapping_and_oversized_direct_composites(self) -> None:
        source_path = self.assets / "source.png"
        Image.new("RGBA", (16, 16), (180, 70, 55, 255)).save(source_path)
        overlapping = self.source_record(
            {
                "SYNTHETIC_OVERLAP_FIRST": self.prefab(
                    [0, 0, 8, 8],
                    sourceImage="assets/upstream/source.png",
                    sourceX=0,
                    sourceY=0,
                ),
                "SYNTHETIC_OVERLAP_SECOND": self.prefab(
                    [4, 4, 8, 8],
                    sourceImage="assets/upstream/source.png",
                    sourceX=8,
                    sourceY=8,
                ),
            }
        )
        self.write_manifest(overlapping)
        with self.assertRaisesRegex(
            ValueError, "SYNTHETIC_OVERLAP_SECOND: destination rect overlaps"
        ):
            review.load_authored_sources(self.manifest, self.repo)

        oversized = self.source_record(
            {
                "SYNTHETIC_OVERSIZED": self.prefab(
                    [review.MAX_DIRECT_COMPOSITE_DIMENSION, 0, 8, 8],
                    sourceImage="assets/upstream/source.png",
                    sourceX=0,
                    sourceY=0,
                )
            }
        )
        self.write_manifest(oversized)
        with self.assertRaisesRegex(ValueError, "exceeds the authored source size limit"):
            review.load_authored_sources(self.manifest, self.repo)

        too_many = self.source_record(
            {
                f"SYNTHETIC_REGION_{index:04d}": self.prefab(
                    [0, 0, 8, 8],
                    sourceImage="assets/upstream/source.png",
                    sourceX=0,
                    sourceY=0,
                )
                for index in range(review.MAX_DIRECT_REGIONS + 1)
            }
        )
        self.write_manifest(too_many)
        with self.assertRaisesRegex(ValueError, "direct source has 1025 regions; limit is 1024"):
            review.load_authored_sources(self.manifest, self.repo)


class GeneratedPropSourceManifestTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.repo = Path(self.temp.name)
        self.source = self.repo / "assets/generated/props/rusted-generator.png"
        self.source.parent.mkdir(parents=True)
        Image.new("RGBA", (64, 64), (180, 70, 55, 255)).save(self.source)
        self.manifest = self.repo / "assets/generated/prop-intake.json"
        self.document = {
            "schemaVersion": "generated-prop-sources@1",
            "promotion": {
                "atlasKey": "generated-props",
                "packName": "props-reviewed-generated",
                "retone": "oklab",
                "copyright": "Synthetic generated fixture",
            },
            "sources": [
                {
                    "key": "generated-pixellab-rusted-generator",
                    "title": "PixelLab rusted generator",
                    "path": "assets/generated/props/rusted-generator.png",
                    "minArea": 10,
                    "provenance": {
                        "provider": "pixellab",
                        "model": "map-object-v1",
                        "prompt": "A rusted portable generator",
                        "generatedAt": "2026-07-13T20:00:00-04:00",
                        "license": "project-owned",
                        "generationCredits": 1,
                        "settings": {"view": "low-top-down"},
                    },
                    "semantics": {
                        "semanticName": "RUSTED_PORTABLE_GENERATOR",
                        "prefabClass": "prop",
                        "semanticRoles": ["power-generation", "utility"],
                        "zoneTags": ["exterior", "industrial", "settlement"],
                        "terrainTags": ["floor", "pavement"],
                        "placementAnchors": ["freestanding"],
                    },
                }
            ],
        }
        self.manifest.write_text(json.dumps(self.document))

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_loads_isolated_hash_independent_sources_with_provenance_and_semantics(self) -> None:
        generated = review.load_generated_sources(self.manifest, self.repo)

        self.assertEqual(len(generated), 1)
        source = generated[0]
        self.assertTrue(source.source.isolated)
        self.assertEqual(source.source.path, self.source)
        self.assertEqual(source.source.provenance["provider"], "pixellab")
        self.assertEqual(
            source.source.semantic_metadata["semanticName"], "RUSTED_PORTABLE_GENERATOR"
        )
        self.assertEqual(source.atlas_key, "generated-props")
        self.assertEqual(source.pack_name, "props-reviewed-generated")

        image = Image.open(self.source).convert("RGBA")
        candidate = review.detect_candidates(image, source.source).candidates[0]
        proposal = review.infer_metadata(source.source, candidate)
        self.assertEqual(proposal.semantic_name, "RUSTED_PORTABLE_GENERATOR")
        self.assertEqual(proposal.semantic_roles, ("power-generation", "utility"))
        self.assertEqual(review.metadata_proposal_record(proposal)["origin"], "manifest")

        avatar = self.repo / "avatar.png"
        review.placeholder_avatar().save(avatar)
        output = self.repo / "review"
        review.build_review(
            [source.source],
            output,
            avatar,
            decisions_path=None,
            retries_path=None,
            semantics_path=None,
            suggestions_path=None,
            classifier_suggestions_path=None,
            naming_suggestions_path=None,
        )
        page = (output / source.source.key / "index.html").read_text()
        self.assertIn("Generation provenance", page)
        self.assertIn("pixellab", page)
        self.assertIn("Generated manifest", page)

    def test_rejects_paths_outside_owned_generated_assets(self) -> None:
        self.document["sources"][0]["path"] = "../outside.png"
        self.manifest.write_text(json.dumps(self.document))

        with self.assertRaisesRegex(ValueError, "under assets/generated"):
            review.load_generated_sources(self.manifest, self.repo)

    def test_rejects_missing_generated_source(self) -> None:
        self.document["sources"][0]["path"] = "assets/generated/props/missing.png"
        self.manifest.write_text(json.dumps(self.document))

        with self.assertRaisesRegex(ValueError, "source PNG does not exist"):
            review.load_generated_sources(self.manifest, self.repo)


class PropCandidatePromotionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.source = self.root / "source.png"
        image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        draw = ImageDraw.Draw(image)
        draw.rectangle((2, 2, 29, 29), outline=(180, 70, 55, 255), width=2)
        draw.point((12, 12), fill=(60, 125, 175, 255))
        image.save(self.source)
        self.spec = review.SourceSpec(
            key="synthetic",
            title="Synthetic promotion",
            path=self.source,
            min_area=100,
        )
        prepared = Image.open(self.source).convert("RGBA")
        discovery = review.detect_candidates(prepared, self.spec)
        self.candidate = discovery.candidates[0]
        self.selection = discovery.selection_masks[self.candidate.candidate_id]
        self.assertEqual(self.candidate.excluded_opaque_area, 1)
        self.decisions = self.root / "decisions.json"
        self.retries = self.root / "retries.json"
        self.config = promotion.PromotionSourceConfig(
            key="synthetic",
            pack_name="props-reviewed-synthetic",
            retone="oklab",
            copyright="Synthetic test fixture",
        )
        self.record = {
            "source": "synthetic",
            "sourceSha256": review.file_sha256(self.source),
            "candidateSha256": review.candidate_sha256(self.candidate, self.selection),
            "decision": "approved",
            "collisionDecision": "correct",
            "metadataDecision": "accepted",
            "promotionDecision": "promoted",
            "semanticName": "TEST_PROP_A",
            "prefabClass": "prop",
            "semanticRoles": ["decoration"],
            "zoneTags": ["test"],
            "terrainTags": ["floor"],
            "placementAnchors": ["freestanding"],
        }
        self.write_decision(self.record)

    def tearDown(self) -> None:
        self.temp.cleanup()

    def write_decision(self, record: dict[str, object]) -> None:
        self.decisions.write_text(
            json.dumps(
                {
                    "schemaVersion": "prop-candidate-decisions@1",
                    "decisions": {self.candidate.candidate_id: record},
                }
            )
        )

    def build(self, reserved_names: set[str] | None = None) -> dict[str, promotion.PromotedSheet]:
        return promotion.build_promoted_sheets(
            [self.spec],
            {"synthetic": self.config},
            self.decisions,
            self.retries,
            reserved_names,
        )

    def test_promotes_exact_masked_pixels_and_writes_bounded_outputs(self) -> None:
        sheets = self.build()
        sheet = sheets["synthetic"]
        prefab = sheet.prefabs["TEST_PROP_A"]
        actual = sheet.image.crop(
            (
                prefab["x"] * review.TILE,
                prefab["y"] * review.TILE,
                (prefab["x"] + prefab["w"]) * review.TILE,
                (prefab["y"] + prefab["h"]) * review.TILE,
            )
        )
        expected = review.seat_candidate(
            Image.open(self.source).convert("RGBA"), self.candidate, self.selection
        )
        self.assertEqual(actual.tobytes(), expected.tobytes())
        crop_x = (expected.width - (self.candidate.rect[2] - self.candidate.rect[0])) // 2
        crop_y = expected.height - (self.candidate.rect[3] - self.candidate.rect[1])
        excluded = (
            crop_x + 12 - self.candidate.rect[0],
            crop_y + 12 - self.candidate.rect[1],
        )
        self.assertEqual(actual.getpixel(excluded)[3], 0)
        self.assertEqual(prefab["source"]["candidateId"], self.candidate.candidate_id)

        output_ts = self.root / "promoted.generated.ts"
        output_dir = self.root / "atlases"
        promotion.write_outputs(sheets, output_ts, output_dir)
        promotion.write_outputs(sheets, output_ts, output_dir, check=True)
        stale = output_dir / "prefabs-reviewed-stale.png"
        stale.write_bytes(b"stale")
        promotion.write_outputs(sheets, output_ts, output_dir)
        self.assertFalse(stale.exists())

    def test_promotes_in_memory_source_with_hash_bound_provenance(self) -> None:
        direct_spec = replace(
            self.spec,
            path=None,
            direct_regions=(
                review.DirectSourceRegion(
                    name="TEST_PROP_A",
                    source_path=self.source,
                    source_image="source.png",
                    source_x=0,
                    source_y=0,
                    rect=(0, 0, 64, 64),
                ),
            ),
            direct_assets_root=self.root,
            source_label="markup/authored-prop-regions.json#authored-synthetic",
        )

        sheet = promotion.build_promoted_sheets(
            [direct_spec],
            {"synthetic": self.config},
            self.decisions,
            self.retries,
        )["synthetic"]

        self.assertEqual(
            sheet.prefabs["TEST_PROP_A"]["source"]["sourceSha256"],
            self.record["sourceSha256"],
        )

    def test_applies_hash_bound_authored_collision_overrides(self) -> None:
        no_collision = {
            **self.record,
            "collisionDecision": "none",
            "collisionFootprint": None,
        }
        self.write_decision(no_collision)
        prefab = self.build()["synthetic"].prefabs["TEST_PROP_A"]
        self.assertEqual(prefab["footprintRows"], 0)
        self.assertNotIn("footprint", prefab)

        reviewed_footprint = {
            **self.record,
            "collisionFootprint": {"x": 0, "width": 1, "rows": 1},
        }
        self.write_decision(reviewed_footprint)
        prefab = self.build()["synthetic"].prefabs["TEST_PROP_A"]
        self.assertEqual(prefab["footprintRows"], 1)

        invalid = {
            **self.record,
            "collisionFootprint": {"x": 0, "width": 2, "rows": 1},
        }
        self.write_decision(invalid)
        with self.assertRaisesRegex(ValueError, "invalid reviewed collision footprint"):
            self.build()

    def test_aggregates_independently_hashed_sources_into_one_runtime_atlas(self) -> None:
        second_source = self.root / "source-two.png"
        second_image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        ImageDraw.Draw(second_image).rectangle((8, 8, 31, 39), fill=(90, 150, 90, 255))
        second_image.save(second_source)
        second_spec = review.SourceSpec(
            key="synthetic-two",
            title="Second synthetic promotion",
            path=second_source,
            min_area=100,
            isolated=True,
        )
        second_discovery = review.detect_candidates(second_image, second_spec)
        second_candidate = second_discovery.candidates[0]
        second_selection = second_discovery.selection_masks[second_candidate.candidate_id]
        second_record = {
            **self.record,
            "source": "synthetic-two",
            "sourceSha256": review.file_sha256(second_source),
            "candidateSha256": review.candidate_sha256(second_candidate, second_selection),
            "semanticName": "TEST_PROP_B",
        }
        first_config = replace(self.config, atlas_key="synthetic-generated")
        second_config = promotion.PromotionSourceConfig(
            key="synthetic-two",
            pack_name=first_config.pack_name,
            retone=first_config.retone,
            copyright=first_config.copyright,
            atlas_key="synthetic-generated",
        )

        sheets = promotion.build_promoted_sheets(
            [self.spec, second_spec],
            {"synthetic": first_config, "synthetic-two": second_config},
            self.decisions,
            self.retries,
            decisions={
                self.candidate.candidate_id: self.record,
                second_candidate.candidate_id: second_record,
            },
        )

        self.assertEqual(list(sheets), ["synthetic-generated"])
        self.assertEqual(set(sheets["synthetic-generated"].prefabs), {"TEST_PROP_A", "TEST_PROP_B"})

    def test_rejects_stale_or_ineligible_promotions(self) -> None:
        stale = {**self.record, "candidateSha256": "0" * 64}
        self.write_decision(stale)
        with self.assertRaisesRegex(ValueError, "candidate hash is stale"):
            self.build()

        unresolved = {**self.record, "collisionDecision": "pending"}
        self.write_decision(unresolved)
        with self.assertRaisesRegex(ValueError, "resolved collision"):
            self.build()

    def test_rejects_names_already_owned_by_the_legacy_catalog(self) -> None:
        with self.assertRaisesRegex(ValueError, "collides with legacy prefab"):
            self.build({"TEST_PROP_A"})

    def test_builds_from_the_in_memory_ledger_used_by_the_review_server(self) -> None:
        self.decisions.unlink()

        sheets = promotion.build_promoted_sheets(
            [self.spec],
            {"synthetic": self.config},
            self.decisions,
            self.retries,
            decisions={self.candidate.candidate_id: self.record},
        )

        self.assertIn("TEST_PROP_A", sheets["synthetic"].prefabs)

    def compose(self, places: dict[str, list[int]], names: list[str]) -> promotion.PromotedSheet:
        assets = [
            promotion.PromotedAsset(
                name=name,
                candidate=self.candidate,
                candidate_sha256="a" * 64,
                selection_sha256="b" * 64,
                source_sha256="c" * 64,
                record=self.record,
                image=Image.new("RGBA", (self.width * 32, self.height * 32), (90, 60, 30, 255)),
            )
            for name in names
        ]
        return promotion.compose_sheet(self.config, assets, {"rows": 6, "places": places})

    @property
    def width(self) -> int:
        return self.candidate.tile_width

    @property
    def height(self) -> int:
        return self.candidate.tile_height

    def test_a_prop_keeps_its_place_when_others_leave_and_new_ones_go_below(self) -> None:
        places = {"GONE": [0, 0], "KEPT": [5, 3]}
        sheet = self.compose(places, ["KEPT", "ADDED"])
        self.assertEqual((sheet.prefabs["KEPT"]["x"], sheet.prefabs["KEPT"]["y"]), (5, 3))
        self.assertEqual((sheet.prefabs["ADDED"]["x"], sheet.prefabs["ADDED"]["y"]), (0, 6))
        self.assertEqual(self.compose(places, ["KEPT"]).image.height, 6 * review.TILE)

    def test_kept_places_must_be_free_and_on_the_sheet(self) -> None:
        with self.assertRaisesRegex(ValueError, "is also A's"):
            self.compose({"A": [2, 2], "B": [2, 2]}, ["A", "B"])
        with self.assertRaisesRegex(ValueError, "not on the sheet"):
            self.compose({"A": [2, 6]}, ["A"])


def pictures(source: dict[str, object]) -> set[Path]:
    if "path" in source:
        return {promotion.REPO / source["path"]}
    return {promotion.REPO / prefab["sourceImage"] for prefab in source["prefabs"].values()}


class CatalogTests(unittest.TestCase):
    """The committed catalog says what the files in markup say. Where they differ, a release from the
    full art stops."""

    def setUp(self) -> None:
        self.config = authored_decisions.load_json(authored_decisions.CONFIG)
        self.catalog = promotion.DEFAULT_OUTPUT_TS.read_text(encoding="utf-8")
        self.promoted = promotion.promoted_records(
            {
                **review.load_review_decisions(promotion.DEFAULT_DECISIONS),
                **review.load_review_decisions(promotion.DEFAULT_AUTHORED_DECISIONS),
            }
        )

    def test_every_sheet_is_described_alike(self) -> None:
        # The tool leaves out a source whose picture isn't here, so those come from the file.
        configs = dict(promotion.PROMOTION_SOURCES)
        for entry in self.config["sources"]:
            said = entry["promotion"]
            configs[entry["key"]] = promotion.PromotionSourceConfig(
                key=entry["key"],
                pack_name=said["packName"],
                retone=said["retone"],
                copyright=said["copyright"],
            )
        for source in {str(record["source"]) for record in self.promoted.values()}:
            config = configs[source]
            key = config.atlas_key or config.key
            head = (
                f'  "{key}": {{\n'
                f'    image: "lpc-composed/prefabs-reviewed-{key}.png",\n'
                f"    packName: {json.dumps(config.pack_name)},\n"
                f"    retone: {json.dumps(config.retone)},\n"
                f"    copyright: {json.dumps(config.copyright)},\n"
            )
            self.assertTrue(head in self.catalog, f"{key} is described otherwise in the catalog")

    def test_every_prop_is_described_alike(self) -> None:
        for candidate, record in self.promoted.items():
            said = (
                f"        class: {json.dumps(record['prefabClass'])},\n"
                f"        semanticRoles: {json.dumps(record['semanticRoles'])},\n"
                f"        zoneTags: {json.dumps(record['zoneTags'])},\n"
                f"        terrainTags: {json.dumps(record['terrainTags'])},\n"
                f"        placementAnchors: {json.dumps(record['placementAnchors'])},\n"
                "        source: {\n"
                f"          candidateId: {json.dumps(candidate)},\n"
                f"          sourceSha256: {json.dumps(record['sourceSha256'])},\n"
                f"          candidateSha256: {json.dumps(record['candidateSha256'])},\n"
            )
            name = f"      {json.dumps(record['semanticName'])}: {{\n"
            entry = self.catalog.partition(name)[2].partition("\n      },\n")[0]
            self.assertTrue(said in entry, f"{record['semanticName']} is otherwise in the catalog")
        self.assertEqual(self.catalog.count("          candidateId: "), len(self.promoted))

    def test_sheets_that_can_be_made_here_are_what_was_approved(self) -> None:
        # Most pictures of the other sheets aren't in the repository.
        sources = [
            source
            for source in self.config["sources"]
            if all(path.is_file() for path in pictures(source))
        ]
        keys = {source["key"] for source in sources}
        self.assertLessEqual({"authored-drawn-home", "authored-everyday-garden"}, keys)
        bundles = authored_decisions.discover_bundles({**self.config, "sources": sources})
        approvals = authored_decisions.load_approval_authority()
        authored_decisions.verify_approval_authority(
            bundles, {name: approvals[name] for name in bundles if name in approvals}
        )

        ledger = review.load_review_decisions(promotion.DEFAULT_AUTHORED_DECISIONS)
        sheets = promotion.build_promoted_sheets(
            list(review.SOURCES.values()),
            promotion.PROMOTION_SOURCES,
            retries_path=None,
            decisions={key: value for key, value in ledger.items() if value["source"] in keys},
        )
        self.assertEqual(set(sheets), keys)
        made = promotion.render_typescript(sheets).split("PromotedPrefabSheet> = {\n")[1]
        for sheet in made.removesuffix("};\n").split("\n  },\n")[:-1]:
            self.assertTrue(f"{sheet}\n  }},\n" in self.catalog, sheet.split("\n")[0])


class PropSemanticSeedTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.manifest = self.root / "manifest.json"
        self.decisions = self.root / "decisions.json"
        self.output = self.root / "semantics"
        fallback = {
            "semanticName": "SYNTHETIC_ASSET_001",
            "prefabClass": "prop",
            "semanticRoles": ["decoration"],
            "zoneTags": ["interior"],
            "terrainTags": ["floor"],
            "placementAnchors": ["freestanding"],
        }
        self.manifest.write_text(
            json.dumps(
                {
                    "schemaVersion": "prop-candidate-review@1",
                    "sources": [
                        {
                            "key": "synthetic",
                            "source_sha256": "a" * 64,
                            "candidates": [
                                {
                                    "candidate_id": "SYNTHETIC_001",
                                    "candidate_sha256": "b" * 64,
                                    "selection_sha256": "c" * 64,
                                    "rect": [1, 2, 10, 20],
                                    "metadata_fallback": fallback,
                                },
                                {
                                    "candidate_id": "SYNTHETIC_002",
                                    "candidate_sha256": "d" * 64,
                                    "selection_sha256": "e" * 64,
                                    "rect": [11, 2, 20, 20],
                                    "metadata_fallback": fallback,
                                },
                            ],
                        }
                    ],
                }
            )
        )

    def tearDown(self) -> None:
        self.temp.cleanup()

    def write_decisions(self, decisions: dict[str, object]) -> None:
        self.decisions.write_text(
            json.dumps(
                {
                    "schemaVersion": "prop-candidate-decisions@1",
                    "decisions": decisions,
                }
            )
        )

    def base_decision(self, candidate_hash: str) -> dict[str, object]:
        return {
            "source": "synthetic",
            "sourceSha256": "a" * 64,
            "candidateSha256": candidate_hash,
            "decision": "approved",
            "collisionDecision": "correct",
            "semanticName": "SYNTHETIC_ASSET_001",
            "prefabClass": "prop",
            "semanticRoles": ["decoration"],
            "zoneTags": ["interior"],
            "terrainTags": ["floor"],
            "placementAnchors": ["freestanding"],
        }

    def test_seeds_only_owner_adjusted_fields_until_bundle_acceptance(self) -> None:
        adjusted = self.base_decision("b" * 64)
        adjusted["semanticName"] = "CAMP_CHAIR"
        adjusted["semanticNameOrigin"] = "owner"
        accepted = self.base_decision("d" * 64)
        accepted["semanticName"] = "CAMP_TABLE"
        accepted["metadataDecision"] = "accepted"
        accepted["semanticNameOrigin"] = "owner"
        self.write_decisions({"SYNTHETIC_001": adjusted, "SYNTHETIC_002": accepted})

        documents, stats = build_catalog_documents(self.manifest, self.decisions)

        entries = documents["synthetic"]["entries"]
        self.assertEqual(list(entries[0]["fields"]), ["semanticName"])
        self.assertEqual(
            set(entries[1]["fields"]),
            {
                "semanticName",
                "prefabClass",
                "semanticRoles",
                "zoneTags",
                "terrainTags",
                "placementAnchors",
            },
        )
        self.assertEqual(stats["seededCandidates"], 2)
        self.assertEqual(stats["seededFields"], 7)

    def test_does_not_freeze_an_accepted_generated_name(self) -> None:
        generated = self.base_decision("b" * 64)
        generated["semanticName"] = "BATCH_CHAIR_A"
        generated["metadataDecision"] = "accepted"
        generated["semanticNameOrigin"] = "generated"
        self.write_decisions({"SYNTHETIC_001": generated})

        documents, stats = build_catalog_documents(self.manifest, self.decisions)

        self.assertNotIn(
            "semanticName",
            documents["synthetic"]["entries"][0]["fields"],
        )
        self.assertEqual(stats["currentApproved"], 1)

    def test_ignores_stale_approvals_and_check_detects_drift(self) -> None:
        current = self.base_decision("b" * 64)
        current["semanticName"] = "CAMP_CHAIR"
        stale = self.base_decision("wrong")
        stale["semanticName"] = "CAMP_TABLE"
        self.write_decisions({"SYNTHETIC_001": current, "SYNTHETIC_002": stale})
        documents, stats = build_catalog_documents(self.manifest, self.decisions)

        write_catalog(documents, self.output, check=False)
        write_catalog(documents, self.output, check=True)
        (self.output / "synthetic.json").write_text("{}")

        self.assertEqual(stats["ignoredInactive"], 1)
        with self.assertRaises(ValueError):
            write_catalog(documents, self.output, check=True)

    def test_does_not_trust_coordinate_placeholders_from_pending_reviews(self) -> None:
        placeholder = self.base_decision("b" * 64)
        placeholder["semanticName"] = "HOUSEHOLD_OBJECT_R02C09_024_S04"
        self.write_decisions({"SYNTHETIC_001": placeholder})

        documents, stats = build_catalog_documents(self.manifest, self.decisions)

        self.assertEqual(documents, {})
        self.assertEqual(stats["currentApproved"], 1)
        self.assertEqual(stats["seededFields"], 0)

    def test_does_not_promote_unaccepted_batch_proposal_as_owner_metadata(self) -> None:
        manifest = json.loads(self.manifest.read_text())
        candidate = manifest["sources"][0]["candidates"][0]
        candidate["metadata_suggestion"] = {
            **candidate["metadata_fallback"],
            "semanticName": "BATCH_CHAIR_A",
        }
        self.manifest.write_text(json.dumps(manifest))
        pending = self.base_decision("b" * 64)
        pending["semanticName"] = "BATCH_CHAIR_A"
        self.write_decisions({"SYNTHETIC_001": pending})

        documents, stats = build_catalog_documents(self.manifest, self.decisions)

        self.assertEqual(documents, {})
        self.assertEqual(stats["currentApproved"], 1)
        self.assertEqual(stats["seededFields"], 0)


class PropSemanticSuggestionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.manifest = self.root / "manifest.json"
        self.decisions = self.root / "decisions.json"
        self.output = self.root / "suggestions"
        fallback = {
            "semanticName": "SYNTHETIC_ASSET_R00C00_001",
            "prefabClass": "prop",
            "semanticRoles": ["decoration"],
            "zoneTags": ["settlement"],
            "terrainTags": ["floor"],
            "placementAnchors": ["freestanding"],
            "category": "synthetic-asset",
        }
        candidates = []
        decisions = {}
        for index in range(3):
            candidate_id = f"SYNTHETIC_{index + 1:03d}"
            candidate_hash = f"{index + 1:x}" * 64
            candidates.append(
                {
                    "candidate_id": candidate_id,
                    "candidate_sha256": candidate_hash,
                    "selection_sha256": f"{index + 4:x}" * 64,
                    "rect": [index * 12, 2, index * 12 + 10, 20],
                    "metadata_fallback": fallback,
                }
            )
            decisions[candidate_id] = {
                "source": "synthetic",
                "sourceSha256": "a" * 64,
                "candidateSha256": candidate_hash,
                "decision": "approved",
                "collisionDecision": "correct" if index < 2 else "pending",
                "metadataDecision": "pending",
                "semanticName": fallback["semanticName"],
            }
        self.manifest.write_text(
            json.dumps(
                {
                    "schemaVersion": "prop-candidate-review@1",
                    "sources": [
                        {
                            "key": "synthetic",
                            "source_sha256": "a" * 64,
                            "candidates": candidates,
                        }
                    ],
                }
            )
        )
        self.decisions.write_text(
            json.dumps(
                {
                    "schemaVersion": "prop-candidate-decisions@1",
                    "decisions": decisions,
                }
            )
        )

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_suggests_unique_descriptive_variants_only_for_geometry_ready_crops(self) -> None:
        documents, stats = build_suggestion_documents(self.manifest, self.decisions)

        entries = documents["synthetic"]["entries"]
        names = [entry["fields"]["semanticName"]["value"] for entry in entries]
        self.assertEqual(names, ["SYNTHETIC_ASSET_A", "SYNTHETIC_ASSET_B"])
        self.assertTrue(all(not review.SEMANTIC_PLACEHOLDER_RE.search(name) for name in names))
        self.assertEqual(stats["currentApproved"], 3)
        self.assertEqual(stats["geometryReady"], 2)
        self.assertEqual(stats["suggestedCandidates"], 2)

    def test_suggestion_check_detects_generated_drift(self) -> None:
        documents, _ = build_suggestion_documents(self.manifest, self.decisions)
        write_suggestions(documents, self.output, check=False)
        write_suggestions(documents, self.output, check=True)
        (self.output / "synthetic.json").write_text("{}")

        with self.assertRaises(ValueError):
            write_suggestions(documents, self.output, check=True)

    def test_batch_remains_stable_after_owner_acceptance(self) -> None:
        decisions = json.loads(self.decisions.read_text())
        decisions["decisions"]["SYNTHETIC_001"]["metadataDecision"] = "accepted"
        self.decisions.write_text(json.dumps(decisions))

        documents, stats = build_suggestion_documents(self.manifest, self.decisions)

        self.assertEqual(len(documents["synthetic"]["entries"]), 2)
        self.assertEqual(stats["acceptedCovered"], 1)


class PropSceneStudyTests(unittest.TestCase):
    def test_scene_study_renders_native_assets_and_collision_as_separate_views(self) -> None:
        image = Image.new("RGBA", (32, 64), (0, 0, 0, 0))
        ImageDraw.Draw(image).rectangle((4, 4, 27, 63), fill=(180, 70, 55, 255))
        asset = studies.StudyAsset(
            source="synthetic",
            candidate_id="SYNTHETIC_001",
            candidate_sha256="a" * 64,
            semantic_name="TEST_PROP_A",
            family="TEST_PROP",
            image=image,
            footprint_x=0,
            footprint_width=1,
            footprint_rows=1,
        )
        scene = studies.Scene(
            key="test",
            title="Test scene",
            ground="dirt",
            placements=(studies.Placement("TEST_PROP", 0, 5, 6),),
        )
        resolved = studies.resolve_scene_assets(scene, {"TEST_PROP": [asset]})

        standard = studies.render_scene(scene, resolved, collision=False)
        collision = studies.render_scene(scene, resolved, collision=True)

        self.assertEqual(standard.size, studies.CANVAS_SIZE)
        self.assertEqual(collision.size, studies.CANVAS_SIZE)
        self.assertNotEqual(standard.tobytes(), collision.tobytes())
        self.assertEqual(studies.semantic_family("TEST_PROP_AA"), "TEST_PROP")

    def test_scene_study_rejects_an_unavailable_review_variant(self) -> None:
        scene = studies.Scene(
            key="test",
            title="Test scene",
            ground="dirt",
            placements=(studies.Placement("MISSING", 0, 1, 1),),
        )

        with self.assertRaisesRegex(ValueError, "MISSING"):
            studies.resolve_scene_assets(scene, {})


if __name__ == "__main__":
    unittest.main()
