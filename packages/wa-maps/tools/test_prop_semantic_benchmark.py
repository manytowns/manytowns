#!/usr/bin/env python3
"""Asset-free contract tests for benchmark_prop_semantics.py."""

from __future__ import annotations

import json
import tempfile
import unittest
from dataclasses import asdict
from pathlib import Path

from PIL import Image, ImageDraw

import benchmark_prop_semantics as benchmark
import classify_prop_naming as naming
import import_prop_classifier_suggestions as classifier
import render_prop_candidates as review


class PropSemanticBenchmarkTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.manifest = self.root / "manifest.json"
        self.decisions = self.root / "decisions.json"
        self.retries = self.root / "missing-retries.json"
        self.output = self.root / "benchmark"
        self.specs: dict[str, review.SourceSpec] = {}
        self.sources: list[dict[str, object]] = []
        self.decision_records: dict[str, dict[str, object]] = {}
        self.add_source("alpha", "WOODEN_CHAIR_A", (174, 95, 56, 255))
        self.add_source("beta", "WOODEN_CHAIR_B", (174, 95, 56, 255))
        self.write_inputs()

    def tearDown(self) -> None:
        self.temp.cleanup()

    def add_source(
        self,
        source_key: str,
        semantic_name: str,
        color: tuple[int, int, int, int],
    ) -> None:
        path = self.root / f"{source_key}.png"
        image = Image.new("RGBA", (32, 32))
        draw = ImageDraw.Draw(image)
        draw.rectangle((5, 4, 25, 27), fill=color)
        draw.rectangle((9, 0, 21, 8), fill=color)
        image.save(path)
        spec = review.SourceSpec(
            key=source_key,
            title=f"{source_key.title()} fixtures",
            path=path,
            min_area=20,
        )
        self.specs[source_key] = spec
        discovery = review.detect_candidates(image, spec)
        self.assertEqual(len(discovery.candidates), 1)
        candidate = discovery.candidates[0]
        selection = discovery.selection_masks[candidate.candidate_id]
        source_hash = review.file_sha256(path)
        candidate_hash = review.candidate_sha256(candidate, selection)
        selection_hash = review.selection_sha256(candidate, selection)
        fallback = {
            "semanticName": f"GENERIC_FIXTURE_{source_key.upper()}",
            "prefabClass": "prop",
            "semanticRoles": ["furnishing"],
            "zoneTags": ["interior"],
            "terrainTags": ["floor"],
            "placementAnchors": ["freestanding"],
        }
        candidate_record = asdict(candidate)
        candidate_record.update(
            {
                "candidate_sha256": candidate_hash,
                "selection_sha256": selection_hash,
                "metadata_fallback": fallback,
                "metadata_suggestion": fallback,
            }
        )
        self.sources.append(
            {
                "key": source_key,
                "title": spec.title,
                "source": path.as_posix(),
                "source_sha256": source_hash,
                "candidates": [candidate_record],
            }
        )
        self.decision_records[candidate.candidate_id] = {
            "source": source_key,
            "sourceSha256": source_hash,
            "candidateSha256": candidate_hash,
            "decision": "approved",
            "metadataDecision": "accepted",
            "semanticName": semantic_name,
            "prefabClass": "prop",
            "semanticRoles": ["furnishing", "seating"],
            "zoneTags": ["interior", "settlement"],
            "terrainTags": ["floor"],
            "placementAnchors": ["freestanding"],
        }

    def write_inputs(self) -> None:
        self.manifest.write_text(
            json.dumps(
                {
                    "schemaVersion": "prop-candidate-review@1",
                    "sources": self.sources,
                }
            )
        )
        self.decisions.write_text(
            json.dumps(
                {
                    "schemaVersion": "prop-candidate-decisions@1",
                    "decisions": self.decision_records,
                }
            )
        )

    def build(self) -> dict[str, object]:
        return benchmark.build_benchmark(
            self.manifest,
            self.decisions,
            self.retries,
            self.output,
            specs=self.specs,
        )

    def test_exports_hash_bound_label_free_requests_and_source_holdouts(self) -> None:
        result = self.build()

        self.assertEqual(result["entries"], 2)
        gold = benchmark.load_document(self.output / "gold.json", benchmark.GOLD_SCHEMA)
        self.assertEqual(gold["entryCount"], 2)
        self.assertEqual(
            {fold["heldOutSource"] for fold in gold["folds"]},
            {"alpha", "beta"},
        )
        request_text = (self.output / "requests.jsonl").read_text()
        self.assertNotIn("WOODEN_CHAIR", request_text)
        for entry in gold["entries"]:
            self.assertNotIn(entry["candidateId"], request_text)
            with Image.open(self.output / entry["imagePath"]) as presentation:
                self.assertEqual(presentation.size, (512, 256))
            self.assertTrue((self.output / entry["nativeImagePath"]).is_file())

    def test_replaces_bounded_output_instead_of_accumulating_runs(self) -> None:
        self.build()
        stale = self.output / "stale-run.png"
        stale.write_bytes(b"old")

        self.build()

        self.assertFalse(stale.exists())

    def test_scores_exact_family_and_edit_burden(self) -> None:
        self.build()
        gold = benchmark.load_document(self.output / "gold.json", benchmark.GOLD_SCHEMA)
        first, second = gold["entries"]
        records = [
            benchmark.baseline_record(first, first["gold"], "fixture"),
            benchmark.baseline_record(
                second,
                {
                    **second["gold"],
                    "semanticName": "WOODEN_TABLE",
                },
                "fixture",
            ),
        ]

        report = benchmark.score_predictions(gold, records, "fixture")

        self.assertEqual(report["overall"]["coverage"], 1)
        self.assertEqual(report["overall"]["name"]["top1Exact"], 0.5)
        self.assertEqual(report["overall"]["name"]["top1Family"], 0.5)
        self.assertGreater(report["overall"]["name"]["meanEditBurden"], 0)
        self.assertEqual(report["overall"]["prefabClass"]["accuracy"], 1)

    def test_rejects_stale_or_coordinate_derived_provider_output(self) -> None:
        self.build()
        gold = benchmark.load_document(self.output / "gold.json", benchmark.GOLD_SCHEMA)
        entry = gold["entries"][0]
        prediction = benchmark.baseline_record(entry, entry["gold"], "fixture")
        prediction["selectionSha256"] = "0" * 64
        path = self.root / "stale.jsonl"
        benchmark.write_jsonl(path, [prediction])

        with self.assertRaisesRegex(ValueError, "selection hash is stale"):
            benchmark.read_predictions(path, gold)

        prediction["selectionSha256"] = entry["selectionSha256"]
        prediction["predictions"][0]["semanticName"] = "CHAIR_R00C00"
        benchmark.write_jsonl(path, [prediction])
        with self.assertRaisesRegex(ValueError, "source coordinates"):
            benchmark.read_predictions(path, gold)

    def test_exact_duplicate_baseline_never_reads_same_source_labels(self) -> None:
        self.build()
        gold = benchmark.load_document(self.output / "gold.json", benchmark.GOLD_SCHEMA)

        records = benchmark.exact_duplicate_predictions(gold)
        report = benchmark.score_predictions(gold, records, "duplicates")

        self.assertEqual(len(records), 2)
        self.assertEqual(report["overall"]["coverage"], 1)
        self.assertEqual(report["overall"]["name"]["top1Exact"], 0)
        self.assertEqual(report["overall"]["name"]["top1Family"], 1)

    def test_compact_plan_and_import_are_hash_bound_and_abstain_on_new_family(self) -> None:
        self.build()
        gold = benchmark.load_document(self.output / "gold.json", benchmark.GOLD_SCHEMA)
        plan = benchmark.build_constrained_plan(gold, batch_size=1)

        self.assertEqual(plan["schemaVersion"], benchmark.CONSTRAINED_PLAN_SCHEMA)
        self.assertIn("closed-set relabeling", plan["closedSetNotice"])
        self.assertEqual(len(plan["batches"]), 2)
        self.assertNotIn("candidateId", json.dumps(plan))
        self.assertNotIn("goldName", json.dumps(plan))

        first, second = plan["batches"]
        outputs = {
            "schemaVersion": benchmark.CONSTRAINED_OUTPUT_SCHEMA,
            "corpusSha256": gold["corpusSha256"],
            "provider": "fixture-provider",
            "model": "fixture-model",
            "responses": [
                {"batchId": first["id"], "response": first["vocabulary"][0]["code"]},
                {"batchId": second["id"], "response": benchmark.NEW_FAMILY_CODE},
            ],
        }

        records = benchmark.import_constrained_outputs(plan, outputs, gold)

        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["provider"], "fixture-provider")
        self.assertEqual(
            records[0]["predictions"][0]["semanticName"],
            first["vocabulary"][0]["semanticName"],
        )
        self.assertEqual(records[0]["selectionSha256"], first["items"][0]["selectionSha256"])

    def test_compact_contact_sheets_are_numbered_hash_bound_and_bounded(self) -> None:
        self.build()
        gold = benchmark.load_document(self.output / "gold.json", benchmark.GOLD_SCHEMA)
        plan = benchmark.build_constrained_plan(gold, batch_size=1)
        sheets = self.output / "constrained-sheets"

        benchmark.render_constrained_sheets(plan, image_root=self.output, output_dir=sheets)

        self.assertEqual(len(list(sheets.glob("*.png"))), 2)
        for batch in plan["batches"]:
            sheet_path = self.output / batch["contactSheetPath"]
            self.assertTrue(sheet_path.is_file())
            self.assertEqual(batch["contactSheetSha256"], review.file_sha256(sheet_path))
            with Image.open(sheet_path) as sheet:
                self.assertEqual(sheet.size, (512, 288))
        stale = sheets / "stale.png"
        stale.write_bytes(b"old")

        benchmark.render_constrained_sheets(plan, image_root=self.output, output_dir=sheets)

        self.assertFalse(stale.exists())

    def test_compact_import_rejects_malformed_unknown_and_stale_responses(self) -> None:
        self.build()
        gold = benchmark.load_document(self.output / "gold.json", benchmark.GOLD_SCHEMA)
        plan = benchmark.build_constrained_plan(gold, batch_size=1)
        responses = [
            {"batchId": batch["id"], "response": batch["vocabulary"][0]["code"]}
            for batch in plan["batches"]
        ]
        outputs = {
            "schemaVersion": benchmark.CONSTRAINED_OUTPUT_SCHEMA,
            "corpusSha256": gold["corpusSha256"],
            "provider": "fixture-provider",
            "model": "fixture-model",
            "responses": responses,
        }

        outputs["responses"][0]["response"] = "0"
        with self.assertRaisesRegex(ValueError, "expected exactly 2"):
            benchmark.import_constrained_outputs(plan, outputs, gold)

        outputs["responses"][0]["response"] = "ZY"
        with self.assertRaisesRegex(ValueError, "unknown compact codes"):
            benchmark.import_constrained_outputs(plan, outputs, gold)

        outputs["responses"][0]["response"] = plan["batches"][0]["vocabulary"][0]["code"]
        outputs["corpusSha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "corpus hash is stale"):
            benchmark.import_constrained_outputs(plan, outputs, gold)

    def test_compact_review_groups_proposals_without_mutating_gold(self) -> None:
        self.build()
        gold = benchmark.load_document(self.output / "gold.json", benchmark.GOLD_SCHEMA)
        original_gold = json.dumps(gold, sort_keys=True)
        plan = benchmark.build_constrained_plan(gold, batch_size=1)
        first, second = plan["batches"]
        outputs = {
            "schemaVersion": benchmark.CONSTRAINED_OUTPUT_SCHEMA,
            "corpusSha256": gold["corpusSha256"],
            "provider": "fixture-provider",
            "model": "fixture-model",
            "responses": [
                {"batchId": first["id"], "response": first["vocabulary"][0]["code"]},
                {"batchId": second["id"], "response": benchmark.NEW_FAMILY_CODE},
            ],
        }
        output = self.output / "constrained-review.html"

        counts = benchmark.render_constrained_review(plan, outputs, gold, output)

        page = output.read_text()
        self.assertEqual(counts["unchanged"], 1)
        self.assertEqual(counts["abstained"], 1)
        self.assertIn("ZZ / manual naming", page)
        self.assertIn(gold["entries"][0]["imagePath"], page)
        self.assertEqual(json.dumps(gold, sort_keys=True), original_gold)

    def test_classifier_import_protects_owner_names_and_resolves_collisions(self) -> None:
        source_hash = "a" * 64
        corpus_hash = "b" * 64
        names = ["OLD_CRATE_A", "OLD_CRATE_B", "WOOD_CRATE", "OLD_CRATE_D"]
        candidate_ids = ["SYNTHETIC_A", "SYNTHETIC_B", "SYNTHETIC_C", "SYNTHETIC_D"]
        entries = []
        decisions = {}
        items = []
        for index, (candidate_id, name) in enumerate(zip(candidate_ids, names, strict=True)):
            item_id = f"item-{index}"
            candidate_hash = str(index + 1) * 64
            selection_hash = str(index + 5) * 64
            rect = [index * 10, 0, index * 10 + 8, 8]
            entries.append(
                {
                    "itemId": item_id,
                    "candidateId": candidate_id,
                    "candidateSha256": candidate_hash,
                    "selectionSha256": selection_hash,
                    "source": "synthetic",
                    "sourceSha256": source_hash,
                    "rect": rect,
                    "gold": {"semanticName": name},
                }
            )
            items.append(
                {
                    "itemId": item_id,
                    "selectionSha256": selection_hash,
                    "imagePath": f"images/{item_id}.png",
                    "imageSha256": "f" * 64,
                }
            )
            decisions[candidate_id] = {
                "source": "synthetic",
                "sourceSha256": source_hash,
                "candidateSha256": candidate_hash,
                "decision": "approved",
                "collisionDecision": "correct",
                "semanticName": name,
            }
        decisions["SYNTHETIC_C"]["semanticNameOrigin"] = "owner"
        decisions["SYNTHETIC_D"]["collisionDecision"] = "needs-adjustment"
        gold = {
            "schemaVersion": benchmark.GOLD_SCHEMA,
            "corpusSha256": corpus_hash,
            "entries": entries,
        }
        vocabulary = [{"code": "00", "semanticName": "WOOD_CRATE"}]
        plan = {
            "schemaVersion": benchmark.CONSTRAINED_PLAN_SCHEMA,
            "corpusSha256": corpus_hash,
            "batches": [
                {
                    "id": "synthetic-001",
                    "source": "synthetic",
                    "vocabulary": vocabulary,
                    "newFamilyCode": benchmark.NEW_FAMILY_CODE,
                    "requiredOutputLength": 8,
                    "items": items,
                }
            ],
        }
        outputs = {
            "schemaVersion": benchmark.CONSTRAINED_OUTPUT_SCHEMA,
            "corpusSha256": corpus_hash,
            "provider": "fixture-provider",
            "model": "fixture-model",
            "responses": [{"batchId": "synthetic-001", "response": "000000ZZ"}],
        }

        documents, stats = classifier.build_classifier_catalogs(
            plan,
            outputs,
            gold,
            decisions,
            {},
        )

        proposals = documents["synthetic"]["entries"]
        proposal_names = [entry["fields"]["semanticName"]["value"] for entry in proposals]
        self.assertEqual(stats["ownerProtected"], 1)
        self.assertEqual(stats["generatedTargets"], 3)
        self.assertEqual(stats["collisionDisambiguated"], 2)
        self.assertEqual(stats["abstained"], 1)
        self.assertEqual(len(proposal_names), len(set(proposal_names)))
        self.assertEqual(set(proposal_names), {"WOOD_CRATE_A", "WOOD_CRATE_B", "OLD_CRATE_D"})
        self.assertNotIn("SYNTHETIC_C", json.dumps(proposals))

    def test_builds_a_bounded_open_naming_queue_for_resolved_generated_crops(self) -> None:
        for decision in self.decision_records.values():
            decision["collisionDecision"] = "correct"
            decision["semanticNameOrigin"] = "generated"
        self.write_inputs()
        output = self.root / "naming"

        plan = naming.build_plan(
            self.manifest,
            self.decisions,
            self.retries,
            self.root / "missing-owner",
            self.root / "missing-closed",
            self.root / "missing-open",
            output,
            specs=self.specs,
        )

        self.assertEqual(plan["entryCount"], 2)
        self.assertEqual(plan["sourceCount"], 2)
        self.assertEqual(len(plan["batches"]), 2)
        self.assertTrue((output / "plan.json").is_file())
        for batch in plan["batches"]:
            self.assertEqual(len(batch["items"]), 1)
            self.assertTrue((output / batch["contactSheetPath"]).is_file())
            self.assertNotIn("WOODEN_CHAIR", batch["prompt"])

        covered = {
            "alpha": {
                "sourceSha256": self.sources[0]["source_sha256"],
                "path": "fixture",
                "entries": [
                    {
                        "id": "covered-alpha",
                        "rect": self.sources[0]["candidates"][0]["rect"],
                        "selectionSha256": self.sources[0]["candidates"][0]["selection_sha256"],
                        "fields": {},
                    }
                ],
            }
        }
        ready = naming.naming_ready_ids(
            json.loads(self.manifest.read_text()),
            self.decision_records,
            {},
            [covered],
        )
        self.assertEqual(sum(map(len, ready.values())), 1)
        self.assertNotIn("alpha", ready)

    def test_open_naming_import_parses_wrappers_and_disambiguates_names(self) -> None:
        for decision in self.decision_records.values():
            decision["collisionDecision"] = "correct"
            decision["semanticNameOrigin"] = "generated"
        items = []
        for source in self.sources:
            candidate = source["candidates"][0]
            items.append(
                {
                    "itemId": f"item-{source['key']}",
                    "candidateId": candidate["candidate_id"],
                    "source": source["key"],
                    "sourceSha256": source["source_sha256"],
                    "candidateSha256": candidate["candidate_sha256"],
                    "selectionSha256": candidate["selection_sha256"],
                    "rect": candidate["rect"],
                    "currentSemanticName": self.decision_records[candidate["candidate_id"]][
                        "semanticName"
                    ],
                }
            )
        plan = {
            "schemaVersion": naming.PLAN_SCHEMA,
            "corpusSha256": "c" * 64,
            "batches": [
                {
                    "id": "mixed-001",
                    "requiredOutputCount": 2,
                    "items": items,
                }
            ],
        }
        outputs = {
            "schemaVersion": naming.OUTPUT_SCHEMA,
            "corpusSha256": "c" * 64,
            "provider": "fixture-provider",
            "model": "fixture-model",
            "responses": [
                {
                    "batchId": "mixed-001",
                    "response": '```json\n["metal chair", "METAL_CHAIR"]\n```',
                }
            ],
        }

        documents, stats = naming.build_suggestion_documents(
            plan,
            outputs,
            json.loads(self.manifest.read_text()),
            self.decision_records,
            {},
            [],
        )

        names = {
            entry["fields"]["semanticName"]["value"]
            for document in documents.values()
            for entry in document["entries"]
        }
        self.assertEqual(names, {"METAL_CHAIR", "METAL_CHAIR_A"})
        self.assertEqual(stats["added"], 2)
        self.assertEqual(stats["collisionDisambiguated"], 1)
        self.assertEqual(
            naming.validate_current_catalog(
                json.loads(self.manifest.read_text()),
                self.decision_records,
                documents,
                [],
            ),
            2,
        )

    def test_open_naming_prune_removes_owner_accepted_and_inactive_entries(self) -> None:
        manifest = json.loads(self.manifest.read_text())
        alpha = self.sources[0]["candidates"][0]
        beta = self.sources[1]["candidates"][0]
        entries = {
            "alpha": {
                "sourceSha256": self.sources[0]["source_sha256"],
                "entries": [
                    {
                        "id": "naming-alpha",
                        "rect": alpha["rect"],
                        "selectionSha256": alpha["selection_sha256"],
                        "fields": {"semanticName": {"value": "CHAIR_ALPHA"}},
                    }
                ],
            },
            "beta": {
                "sourceSha256": self.sources[1]["source_sha256"],
                "entries": [
                    {
                        "id": "naming-beta",
                        "rect": beta["rect"],
                        "selectionSha256": beta["selection_sha256"],
                        "fields": {"semanticName": {"value": "CHAIR_BETA"}},
                    },
                    {
                        "id": "naming-inactive",
                        "rect": [10, 10, 20, 20],
                        "selectionSha256": "f" * 64,
                        "fields": {"semanticName": {"value": "OLD_CHAIR"}},
                    },
                ],
            },
        }
        owner = {
            "alpha": {
                "entries": [
                    {
                        "rect": alpha["rect"],
                        "selectionSha256": alpha["selection_sha256"],
                        "fields": {"semanticName": {"value": "WOODEN_CHAIR_A"}},
                    }
                ]
            }
        }

        documents, stats = naming.prune_suggestion_documents(
            manifest,
            self.decision_records,
            entries,
            [owner],
        )

        self.assertEqual(stats, {"retained": 1, "superseded": 1, "inactive": 1})
        self.assertEqual(list(documents), ["beta"])
        self.assertEqual(documents["beta"]["entries"][0]["id"], "naming-beta")


if __name__ == "__main__":
    unittest.main()
