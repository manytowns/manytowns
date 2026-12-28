#!/usr/bin/env python3
"""Build and score a hash-bound visual benchmark for prop semantics.

The benchmark is deliberately separate from the owner decision ledger. It emits
label-free classifier requests and local gold labels, but it cannot accept,
promote, or otherwise mutate a reviewed candidate.
"""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import re
import shutil
from collections import Counter, defaultdict
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont

import render_prop_candidates as review

GOLD_SCHEMA = "prop-semantic-benchmark-gold@1"
REQUEST_SCHEMA = "prop-semantic-classification-request@1"
PREDICTION_SCHEMA = "prop-semantic-classification-prediction@1"
PROTOCOL_SCHEMA = "prop-semantic-classification-protocol@1"
REPORT_SCHEMA = "prop-semantic-benchmark-report@1"
CONSTRAINED_PLAN_SCHEMA = "prop-semantic-constrained-plan@1"
CONSTRAINED_OUTPUT_SCHEMA = "prop-semantic-constrained-output@1"
DEFAULT_OUTPUT = review.PKG / "preview/prop-semantic-benchmark-current"
DEFAULT_RETRIES = review.DEFAULT_RETRIES
PRESENTATION_PANEL_SIZE = 256
MAX_PREDICTIONS = 3
MAX_MEDIA_BATCH = 10
CONTACT_SHEET_COLUMNS = 2
CONTACT_SHEET_LABEL_HEIGHT = 32
COMPACT_CODE_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
NEW_FAMILY_CODE = "ZZ"
VARIANT_TOKEN_RE = re.compile(r"^(?:[A-Z]{1,2}|\d+)$")
SEMANTIC_LIST_FIELDS = (
    "semanticRoles",
    "zoneTags",
    "terrainTags",
    "placementAnchors",
)


def load_document(path: Path, schema: str) -> dict[str, Any]:
    document = json.loads(path.read_text())
    if document.get("schemaVersion") != schema:
        raise ValueError(f"{path}: expected {schema}")
    return document


def serialized(document: object) -> str:
    return json.dumps(document, indent=2, sort_keys=True) + "\n"


def sha256_bytes(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def image_sha256(image: Image.Image) -> str:
    rgba = image.convert("RGBA")
    dimensions = f"{rgba.width}x{rgba.height}:".encode()
    return sha256_bytes(dimensions + rgba.tobytes())


def isolated_sprite(
    source: Image.Image,
    candidate: review.Candidate,
    selection: Image.Image,
) -> Image.Image:
    crop = source.crop(candidate.rect).convert("RGBA")
    if crop.size != selection.size:
        raise ValueError(f"{candidate.candidate_id}: selection size does not match source crop")
    isolated = Image.new("RGBA", crop.size)
    isolated.paste(crop, mask=selection)
    bounds = isolated.getbbox()
    if bounds is None:
        raise ValueError(f"{candidate.candidate_id}: selected crop is empty")
    return isolated.crop(bounds)


def fit_nearest(image: Image.Image, max_width: int, max_height: int) -> Image.Image:
    ratio = min(max_width / image.width, max_height / image.height)
    if ratio >= 1:
        scale = max(1, int(ratio))
        size = (image.width * scale, image.height * scale)
    else:
        size = (
            max(1, int(image.width * ratio)),
            max(1, int(image.height * ratio)),
        )
    return image.resize(size, Image.Resampling.NEAREST)


def classifier_presentation(image: Image.Image) -> Image.Image:
    """Show the same transparent sprite on dark and light neutral backgrounds."""

    panel = PRESENTATION_PANEL_SIZE
    output = Image.new("RGB", (panel * 2, panel), (20, 18, 16))
    fitted = fit_nearest(image, panel - 32, panel - 32)
    for index, color in enumerate(((20, 18, 16), (232, 228, 220))):
        background = Image.new("RGBA", (panel, panel), (*color, 255))
        x = (panel - fitted.width) // 2
        y = (panel - fitted.height) // 2
        background.alpha_composite(fitted, (x, y))
        output.paste(background.convert("RGB"), (index * panel, 0))
    return output


def accepted_metadata(
    decision: dict[str, Any],
    decisions_path: Path,
    candidate_id: str,
) -> dict[str, Any]:
    fields: dict[str, Any] = {}
    for field_name in review.SEMANTIC_FIELDS:
        fields[field_name] = review.semantic_field_value(
            field_name,
            decision.get(field_name),
            decisions_path,
            candidate_id,
        )
    return fields


def current_accepted_ids(
    manifest: dict[str, Any],
    decisions: dict[str, Any],
) -> dict[str, list[str]]:
    result: dict[str, list[str]] = defaultdict(list)
    for source in manifest.get("sources", []):
        source_key = source.get("key")
        source_hash = source.get("source_sha256")
        if not isinstance(source_key, str) or not isinstance(source_hash, str):
            raise ValueError("manifest contains an invalid source identity")
        for candidate in source.get("candidates", []):
            candidate_id = candidate.get("candidate_id")
            if not isinstance(candidate_id, str):
                raise ValueError(f"{source_key}: candidate is missing its ID")
            decision = decisions.get(candidate_id)
            if not isinstance(decision, dict):
                continue
            if decision.get("decision") != "approved":
                continue
            if decision.get("metadataDecision") != "accepted":
                continue
            if decision.get("source") != source_key:
                continue
            if decision.get("sourceSha256") != source_hash:
                continue
            if decision.get("candidateSha256") != candidate.get("candidate_sha256"):
                continue
            result[source_key].append(candidate_id)
    return {source: sorted(candidate_ids) for source, candidate_ids in result.items()}


def candidate_index(manifest: dict[str, Any]) -> dict[str, tuple[dict[str, Any], dict[str, Any]]]:
    index: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
    for source in manifest.get("sources", []):
        for candidate in source.get("candidates", []):
            candidate_id = candidate.get("candidate_id")
            if not isinstance(candidate_id, str):
                raise ValueError("manifest contains a candidate without an ID")
            if candidate_id in index:
                raise ValueError(f"manifest contains duplicate candidate ID {candidate_id}")
            index[candidate_id] = (source, candidate)
    return index


def context_for_source(source: dict[str, Any]) -> dict[str, str]:
    source_path = Path(str(source.get("source", "")))
    return {
        "key": str(source["key"]),
        "title": str(source.get("title", source["key"])),
        "assetFile": source_path.name,
    }


def geometry_for_candidate(candidate: review.Candidate, native: Image.Image) -> dict[str, Any]:
    return {
        "nativeWidth": native.width,
        "nativeHeight": native.height,
        "tileWidth": candidate.tile_width,
        "tileHeight": candidate.tile_height,
        "footprintWidth": candidate.footprint_width,
        "footprintRows": candidate.footprint_rows,
        "opaqueArea": candidate.opaque_area,
        "fillRatio": candidate.fill_ratio,
    }


def nearest_siblings(entries: list[dict[str, Any]], candidate_id: str) -> list[dict[str, str]]:
    target = next(entry for entry in entries if entry["candidateId"] == candidate_id)
    tx0, ty0, tx1, ty1 = target["rect"]
    tx = (tx0 + tx1) / 2
    ty = (ty0 + ty1) / 2

    def distance(entry: dict[str, Any]) -> tuple[float, str]:
        x0, y0, x1, y1 = entry["rect"]
        x = (x0 + x1) / 2
        y = (y0 + y1) / 2
        return ((x - tx) ** 2 + (y - ty) ** 2, str(entry["itemId"]))

    siblings = sorted(
        (entry for entry in entries if entry["candidateId"] != candidate_id),
        key=distance,
    )[:4]
    return [
        {"itemId": str(entry["itemId"]), "imagePath": str(entry["imagePath"])} for entry in siblings
    ]


def baseline_record(
    entry: dict[str, Any],
    fields: dict[str, Any],
    provider: str,
) -> dict[str, Any]:
    prediction = {
        field_name: fields[field_name]
        for field_name in review.SEMANTIC_FIELDS
        if field_name in fields
    }
    return {
        "schemaVersion": PREDICTION_SCHEMA,
        "itemId": entry["itemId"],
        "source": entry["source"],
        "selectionSha256": entry["selectionSha256"],
        "provider": provider,
        "predictions": [prediction],
    }


def build_materialized_corpus(
    manifest_path: Path,
    decisions_path: Path,
    retries_path: Path,
    staging: Path,
    specs: dict[str, review.SourceSpec],
) -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    manifest = load_document(manifest_path, "prop-candidate-review@1")
    decisions_document = load_document(decisions_path, "prop-candidate-decisions@1")
    decisions = decisions_document.get("decisions")
    if not isinstance(decisions, dict):
        raise ValueError(f"{decisions_path}: decisions must be an object")
    retries = review.load_review_retries(retries_path)
    accepted_by_source = current_accepted_ids(manifest, decisions)
    manifest_candidates = candidate_index(manifest)
    entries: list[dict[str, Any]] = []
    baselines: dict[str, list[dict[str, Any]]] = {
        "heuristic": [],
        "resolved": [],
    }
    seen_item_ids: set[str] = set()

    for source_key in sorted(accepted_by_source):
        spec = specs.get(source_key)
        if spec is None:
            raise ValueError(f"{source_key}: no source specification is available")
        source_record = manifest_candidates[accepted_by_source[source_key][0]][0]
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
        source_entries: list[dict[str, Any]] = []
        for candidate_id in accepted_by_source[source_key]:
            manifest_source, manifest_candidate = manifest_candidates[candidate_id]
            candidate = active.get(candidate_id)
            if candidate is None:
                raise ValueError(f"{candidate_id}: accepted candidate is no longer active")
            selection = refinement.selection_masks[candidate_id]
            candidate_hash = review.candidate_sha256(candidate, selection)
            selection_hash = review.selection_sha256(candidate, selection)
            if candidate_hash != manifest_candidate.get("candidate_sha256"):
                raise ValueError(f"{candidate_id}: candidate hash is stale")
            if selection_hash != manifest_candidate.get("selection_sha256"):
                raise ValueError(f"{candidate_id}: selection hash is stale")
            item_id = sha256_bytes(
                f"{source_key}:{source_hash}:{candidate_hash}:{selection_hash}".encode()
            )[:20]
            if item_id in seen_item_ids:
                raise ValueError(f"{candidate_id}: opaque item ID collision")
            seen_item_ids.add(item_id)
            native = isolated_sprite(source_image, candidate, selection)
            presentation = classifier_presentation(native)
            image_path = Path("images") / source_key / f"{item_id}.png"
            native_path = Path("native") / source_key / f"{item_id}.png"
            (staging / image_path).parent.mkdir(parents=True, exist_ok=True)
            (staging / native_path).parent.mkdir(parents=True, exist_ok=True)
            presentation.save(staging / image_path)
            native.save(staging / native_path)
            decision = decisions[candidate_id]
            entry = {
                "itemId": item_id,
                "candidateId": candidate_id,
                "source": source_key,
                "sourceSha256": source_hash,
                "candidateSha256": candidate_hash,
                "selectionSha256": selection_hash,
                "spriteSha256": image_sha256(native),
                "imagePath": image_path.as_posix(),
                "imageSha256": review.file_sha256(staging / image_path),
                "nativeImagePath": native_path.as_posix(),
                "nativeImageSha256": review.file_sha256(staging / native_path),
                "rect": list(candidate.rect),
                "geometry": geometry_for_candidate(candidate, native),
                "sourceContext": context_for_source(manifest_source),
                "gold": accepted_metadata(decision, decisions_path, candidate_id),
            }
            entries.append(entry)
            source_entries.append(entry)
            fallback = manifest_candidate.get("metadata_fallback")
            resolved = manifest_candidate.get("metadata_suggestion") or fallback
            if isinstance(fallback, dict):
                baselines["heuristic"].append(
                    baseline_record(entry, fallback, "current-source-geometry-heuristic")
                )
            if isinstance(resolved, dict):
                baselines["resolved"].append(
                    baseline_record(entry, resolved, "current-resolved-proposal")
                )

    entries.sort(key=lambda entry: (entry["source"], entry["candidateId"]))
    source_groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for entry in entries:
        source_groups[str(entry["source"])].append(entry)
    requests = []
    for entry in entries:
        requests.append(
            {
                "schemaVersion": REQUEST_SCHEMA,
                "itemId": entry["itemId"],
                "source": entry["source"],
                "selectionSha256": entry["selectionSha256"],
                "imagePath": entry["imagePath"],
                "imageSha256": entry["imageSha256"],
                "sourceContext": entry["sourceContext"],
                "geometry": entry["geometry"],
                "unlabeledSiblings": nearest_siblings(
                    source_groups[str(entry["source"])], str(entry["candidateId"])
                ),
            }
        )

    sources = sorted(source_groups)
    folds = [
        {
            "id": f"holdout-{source}",
            "heldOutSource": source,
            "testItemIds": [entry["itemId"] for entry in source_groups[source]],
            "trainingSources": [candidate for candidate in sources if candidate != source],
        }
        for source in sources
    ]
    fingerprint_payload = [
        [entry["itemId"], entry["candidateSha256"], entry["gold"]] for entry in entries
    ]
    gold = {
        "schemaVersion": GOLD_SCHEMA,
        "manifestSha256": review.file_sha256(manifest_path),
        "decisionsSha256": review.file_sha256(decisions_path),
        "corpusSha256": sha256_bytes(
            json.dumps(fingerprint_payload, sort_keys=True, separators=(",", ":")).encode()
        ),
        "entryCount": len(entries),
        "sourceCount": len(sources),
        "folds": folds,
        "entries": entries,
    }
    return gold, requests, baselines


def write_jsonl(path: Path, records: Iterable[dict[str, Any]]) -> None:
    path.write_text("".join(json.dumps(record, sort_keys=True) + "\n" for record in records))


def compact_code(index: int) -> str:
    base = len(COMPACT_CODE_ALPHABET)
    if index < 0 or index >= base * base:
        raise ValueError(f"compact code index is out of range: {index}")
    code = COMPACT_CODE_ALPHABET[index // base] + COMPACT_CODE_ALPHABET[index % base]
    if code == NEW_FAMILY_CODE:
        raise ValueError(f"compact vocabulary collides with reserved code {NEW_FAMILY_CODE}")
    return code


def build_constrained_plan(
    gold: dict[str, Any],
    *,
    batch_size: int = MAX_MEDIA_BATCH,
) -> dict[str, Any]:
    """Build a label-vocabulary plan without exposing item-to-label answers."""

    if not 1 <= batch_size <= MAX_MEDIA_BATCH:
        raise ValueError(f"batch size must be between 1 and {MAX_MEDIA_BATCH}")
    by_source: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for entry in gold["entries"]:
        by_source[str(entry["source"])].append(entry)

    batches = []
    for source in sorted(by_source):
        entries = sorted(by_source[source], key=lambda entry: str(entry["itemId"]))
        names = sorted({normalized_name(entry["gold"]["semanticName"]) for entry in entries})
        vocabulary = [
            {"code": compact_code(index), "semanticName": name} for index, name in enumerate(names)
        ]
        for batch_index, offset in enumerate(range(0, len(entries), batch_size), start=1):
            items = entries[offset : offset + batch_size]
            batches.append(
                {
                    "id": f"{source}-{batch_index:03d}",
                    "source": source,
                    "sourceContext": items[0]["sourceContext"],
                    "vocabulary": vocabulary,
                    "newFamilyCode": NEW_FAMILY_CODE,
                    "requiredOutputLength": len(items) * 2,
                    "items": [
                        {
                            "itemId": entry["itemId"],
                            "selectionSha256": entry["selectionSha256"],
                            "imagePath": entry["imagePath"],
                            "imageSha256": entry["imageSha256"],
                        }
                        for entry in items
                    ],
                }
            )
    return {
        "schemaVersion": CONSTRAINED_PLAN_SCHEMA,
        "corpusSha256": gold["corpusSha256"],
        "batchSize": batch_size,
        "newFamilyCode": NEW_FAMILY_CODE,
        "closedSetNotice": (
            "This plan measures closed-set relabeling. It is not a source-holdout "
            "generalization benchmark and cannot name an unseen semantic family."
        ),
        "batches": batches,
    }


def contact_sheet_font() -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    try:
        return ImageFont.truetype("DejaVuSansMono-Bold.ttf", 20)
    except OSError:
        return ImageFont.load_default()


def render_constrained_sheets(
    plan: dict[str, Any],
    *,
    image_root: Path,
    output_dir: Path,
) -> None:
    """Replace the bounded set of numbered contact sheets for a constrained plan."""

    staging = output_dir.with_name(f".{output_dir.name}.staging")
    shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=True)
    font = contact_sheet_font()
    cell_width = PRESENTATION_PANEL_SIZE * 2
    cell_height = CONTACT_SHEET_LABEL_HEIGHT + PRESENTATION_PANEL_SIZE
    try:
        for batch in plan["batches"]:
            items = batch["items"]
            columns = min(CONTACT_SHEET_COLUMNS, len(items))
            rows = (len(items) + columns - 1) // columns
            sheet = Image.new("RGB", (cell_width * columns, cell_height * rows), (12, 11, 10))
            draw = ImageDraw.Draw(sheet)
            for index, item in enumerate(items):
                column = index % columns
                row = index // columns
                x = column * cell_width
                y = row * cell_height
                image_path = image_root / item["imagePath"]
                with Image.open(image_path) as presentation:
                    presentation = presentation.convert("RGB")
                    if presentation.size != (cell_width, PRESENTATION_PANEL_SIZE):
                        raise ValueError(
                            f"{batch['id']}:{item['itemId']}: expected a "
                            f"{cell_width}x{PRESENTATION_PANEL_SIZE} presentation"
                        )
                    sheet.paste(presentation, (x, y + CONTACT_SHEET_LABEL_HEIGHT))
                draw.rectangle(
                    (x, y, x + cell_width - 1, y + cell_height - 1),
                    outline=(104, 92, 76),
                )
                draw.text((x + 10, y + 5), f"IMAGE {index + 1:02d}", fill=(240, 174, 53), font=font)
            filename = f"{batch['id']}.png"
            sheet_path = staging / filename
            sheet.save(sheet_path, optimize=True)
            relative_path = output_dir.relative_to(image_root) / filename
            batch["contactSheetPath"] = relative_path.as_posix()
            batch["contactSheetSha256"] = review.file_sha256(sheet_path)
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    if output_dir.exists():
        shutil.rmtree(output_dir)
    staging.replace(output_dir)


def compact_response_codes(response: object, batch: dict[str, Any]) -> list[str]:
    if not isinstance(response, str):
        raise ValueError(f"{batch['id']}: compact response must be a string")
    required_length = int(batch["requiredOutputLength"])
    if len(response) != required_length or not re.fullmatch(r"[0-9A-Z]+", response):
        raise ValueError(
            f"{batch['id']}: expected exactly {required_length} uppercase alphanumeric characters"
        )
    codes = [response[index : index + 2] for index in range(0, len(response), 2)]
    allowed = {entry["code"] for entry in batch["vocabulary"]} | {str(batch["newFamilyCode"])}
    unknown = sorted(set(codes) - allowed)
    if unknown:
        raise ValueError(f"{batch['id']}: unknown compact codes: {', '.join(unknown)}")
    return codes


def import_constrained_outputs(
    plan: dict[str, Any],
    outputs: dict[str, Any],
    gold: dict[str, Any],
) -> list[dict[str, Any]]:
    if plan.get("schemaVersion") != CONSTRAINED_PLAN_SCHEMA:
        raise ValueError(f"expected {CONSTRAINED_PLAN_SCHEMA}")
    if outputs.get("schemaVersion") != CONSTRAINED_OUTPUT_SCHEMA:
        raise ValueError(f"expected {CONSTRAINED_OUTPUT_SCHEMA}")
    for document_name, document in (("plan", plan), ("outputs", outputs)):
        if document.get("corpusSha256") != gold["corpusSha256"]:
            raise ValueError(f"{document_name}: corpus hash is stale")
    provider = outputs.get("provider")
    model = outputs.get("model")
    if not isinstance(provider, str) or not provider.strip():
        raise ValueError("outputs: provider is required")
    if not isinstance(model, str) or not model.strip():
        raise ValueError("outputs: model is required")

    batches = {batch["id"]: batch for batch in plan["batches"]}
    response_by_batch: dict[str, str] = {}
    for record in outputs.get("responses", []):
        if not isinstance(record, dict) or not isinstance(record.get("batchId"), str):
            raise ValueError("outputs: every response requires a batchId")
        batch_id = record["batchId"]
        if batch_id not in batches:
            raise ValueError(f"outputs: unknown batchId {batch_id}")
        if batch_id in response_by_batch:
            raise ValueError(f"outputs: duplicate batchId {batch_id}")
        response_by_batch[batch_id] = record.get("response")
    missing = sorted(set(batches) - set(response_by_batch))
    if missing:
        raise ValueError(f"outputs: missing batches: {', '.join(missing)}")

    gold_by_id = {entry["itemId"]: entry for entry in gold["entries"]}
    records = []
    for batch in plan["batches"]:
        names = {entry["code"]: entry["semanticName"] for entry in batch["vocabulary"]}
        codes = compact_response_codes(response_by_batch[batch["id"]], batch)
        for item, code in zip(batch["items"], codes, strict=True):
            gold_entry = gold_by_id.get(item["itemId"])
            if gold_entry is None:
                raise ValueError(f"{batch['id']}: unknown itemId {item['itemId']}")
            if item["selectionSha256"] != gold_entry["selectionSha256"]:
                raise ValueError(f"{batch['id']}:{item['itemId']}: selection hash is stale")
            if code == batch["newFamilyCode"]:
                continue
            records.append(
                {
                    "schemaVersion": PREDICTION_SCHEMA,
                    "itemId": item["itemId"],
                    "source": batch["source"],
                    "selectionSha256": item["selectionSha256"],
                    "provider": provider.strip(),
                    "model": model.strip(),
                    "closedSetBatchId": batch["id"],
                    "closedSetCode": code,
                    "predictions": [{"semanticName": names[code]}],
                }
            )
    return records


def render_constrained_review(
    plan: dict[str, Any],
    outputs: dict[str, Any],
    gold: dict[str, Any],
    output: Path,
) -> dict[str, int]:
    """Write a read-only review gallery without changing accepted metadata."""

    predictions = {
        record["itemId"]: record for record in import_constrained_outputs(plan, outputs, gold)
    }
    all_names = [entry["gold"]["semanticName"] for entry in gold["entries"]]
    all_names.extend(record["predictions"][0]["semanticName"] for record in predictions.values())
    prefixes = family_prefixes(all_names)
    status_order = ("different-family", "same-family", "abstained", "unchanged")
    status_labels = {
        "different-family": "Changed family",
        "same-family": "Same family, different variant",
        "abstained": "Abstained",
        "unchanged": "Unchanged",
    }
    cards: dict[str, list[str]] = {status: [] for status in status_order}
    for entry in sorted(gold["entries"], key=lambda value: (value["source"], value["itemId"])):
        current_name = normalized_name(entry["gold"]["semanticName"])
        prediction = predictions.get(entry["itemId"])
        if prediction is None:
            status = "abstained"
            proposed_name = "ZZ / manual naming"
            code = "ZZ"
        else:
            proposed_name = normalized_name(prediction["predictions"][0]["semanticName"])
            code = str(prediction["closedSetCode"])
            if proposed_name == current_name:
                status = "unchanged"
            elif semantic_family(proposed_name, prefixes) == semantic_family(
                current_name, prefixes
            ):
                status = "same-family"
            else:
                status = "different-family"
        cards[status].append(
            f"""
<article class="proposal {status}">
  <img src="{html.escape(str(entry['imagePath']), quote=True)}"
    alt="{html.escape(str(entry['candidateId']), quote=True)}" loading="lazy">
  <div class="proposal-body">
    <div class="proposal-meta">
      <span class="status">{html.escape(status_labels[status])}</span>
      <span>{html.escape(str(entry['source']))}</span>
      <code>{html.escape(code)}</code>
    </div>
    <h3>{html.escape(str(entry['candidateId']))}</h3>
    <dl>
      <dt>Current</dt><dd><code>{html.escape(current_name)}</code></dd>
      <dt>Proposal</dt><dd><code>{html.escape(proposed_name)}</code></dd>
    </dl>
  </div>
</article>"""
        )

    counts = {status: len(cards[status]) for status in status_order}
    sections = []
    for status in status_order:
        open_attribute = " open" if status != "unchanged" else ""
        sections.append(
            f"""
<details class="review-group {status}"{open_attribute}>
  <summary>{html.escape(status_labels[status])} <span>{counts[status]}</span></summary>
  <div class="proposal-grid">{''.join(cards[status])}</div>
</details>"""
        )
    total = len(gold["entries"])
    provider = html.escape(str(outputs["provider"]))
    model = html.escape(str(outputs["model"]))
    document = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Constrained semantic proposals</title>
  <style>
    :root {{ color-scheme: dark; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }}
    * {{ box-sizing: border-box; }}
    body {{ margin: 0; background: #12110f; color: #e9e1d2; }}
    main {{ width: min(1500px, calc(100% - 32px)); margin: 0 auto; padding: 28px 0 64px; }}
    header {{ display: flex; align-items: end; justify-content: space-between; gap: 20px;
      border-bottom: 1px solid #544a3b; padding-bottom: 18px; }}
    h1 {{ margin: 0; color: #f0ae35; font-size: 24px; }}
    header p {{ margin: 5px 0 0; color: #aaa093; font-size: 13px; }}
    .counts {{ display: flex; flex-wrap: wrap; gap: 8px; justify-content: end; }}
    .counts span {{ border: 1px solid #544a3b; padding: 6px 8px; font-size: 12px; }}
    details {{ border-bottom: 1px solid #3c352b; }}
    summary {{ cursor: pointer; list-style-position: outside; padding: 18px 4px;
      color: #f2eadc; font-weight: 700; }}
    summary span {{ color: #aaa093; font-weight: 400; }}
    .proposal-grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
      gap: 12px; padding: 0 0 24px; }}
    .proposal {{ min-width: 0; overflow: hidden; border: 1px solid #4b4337;
      border-radius: 6px; background: #191714; }}
    .proposal.different-family {{ border-color: #bd6548; }}
    .proposal.same-family {{ border-color: #c39a43; }}
    .proposal.abstained {{ border-color: #827d74; }}
    .proposal.unchanged {{ border-color: #57744f; }}
    .proposal img {{ display: block; width: 100%; height: 160px; object-fit: contain;
      image-rendering: pixelated; background: #0d0c0b; }}
    .proposal-body {{ padding: 11px 12px 13px; }}
    .proposal-meta {{ display: flex; align-items: center; gap: 8px; color: #aaa093;
      font-size: 11px; }}
    .proposal-meta .status {{ margin-right: auto; color: #e9e1d2; }}
    h3 {{ overflow-wrap: anywhere; margin: 9px 0; color: #d5c8b5; font-size: 12px; }}
    dl {{ display: grid; grid-template-columns: 64px minmax(0, 1fr); gap: 5px 8px;
      margin: 0; font-size: 12px; }}
    dt {{ color: #887f73; }}
    dd {{ min-width: 0; margin: 0; overflow-wrap: anywhere; }}
    code {{ color: #f3c56d; }}
    @media (max-width: 700px) {{
      main {{ width: min(100% - 20px, 1500px); padding-top: 18px; }}
      header {{ align-items: start; flex-direction: column; }}
      .counts {{ justify-content: start; }}
      .proposal-grid {{ grid-template-columns: 1fr; }}
    }}
  </style>
</head>
<body>
<main>
  <header>
    <div><h1>Constrained semantic proposals</h1>
      <p>{provider} / {model} · {total} accepted crops · read-only</p></div>
    <div class="counts">
      <span>{counts['different-family']} changed family</span>
      <span>{counts['same-family']} same family</span>
      <span>{counts['abstained']} abstained</span>
      <span>{counts['unchanged']} unchanged</span>
    </div>
  </header>
  {''.join(sections)}
</main>
</body>
</html>
"""
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(document)
    return counts


def prediction_protocol() -> dict[str, Any]:
    return {
        "schemaVersion": PROTOCOL_SCHEMA,
        "requestSchema": REQUEST_SCHEMA,
        "predictionSchema": PREDICTION_SCHEMA,
        "task": (
            "Classify the visible pixel-art prop. Return up to three ranked, descriptive "
            "uppercase semantic names. Describe what is visible, not source coordinates."
        ),
        "allowedPrefabClasses": sorted(review.PREFAB_CLASSES),
        "allowedPlacementAnchors": sorted(review.PLACEMENT_ANCHORS),
        "predictionFields": {
            "semanticName": "required uppercase identifier without coordinates",
            "prefabClass": "optional controlled runtime class",
            "semanticRoles": "optional stable-ID list",
            "zoneTags": "optional stable-ID list",
            "terrainTags": "optional stable-ID list",
            "placementAnchors": "optional controlled stable-ID list",
            "confidence": "optional number from 0 through 1",
            "description": "optional short visual description",
            "descriptors": {
                "kind": "optional lower-case object noun",
                "materials": "optional lower-case list",
                "colors": "optional lower-case list",
                "states": "optional lower-case list",
                "orientation": "optional lower-case direction or null",
            },
        },
        "privacyBoundary": [
            "Upload only protocol.json, requests.jsonl, and referenced images/ crops.",
            "Do not upload gold.json, reports, the decision ledger, or source sheets.",
            "Provider output is a proposal and must never mutate owner decisions directly.",
        ],
    }


def normalized_name(value: object) -> str:
    return re.sub(r"_+", "_", str(value).strip().upper().replace("-", "_").replace(" ", "_"))


def family_prefixes(names: Iterable[str]) -> set[str]:
    normalized = {normalized_name(name) for name in names}
    variants: dict[str, set[str]] = defaultdict(set)
    for name in normalized:
        if "_" not in name:
            continue
        prefix, suffix = name.rsplit("_", 1)
        if VARIANT_TOKEN_RE.fullmatch(suffix):
            variants[prefix].add(suffix)
    return {
        prefix
        for prefix, suffixes in variants.items()
        if prefix in normalized or len(suffixes) >= 2
    }


def semantic_family(name: object, prefixes: set[str]) -> str:
    normalized = normalized_name(name)
    if "_" not in normalized:
        return normalized
    prefix, suffix = normalized.rsplit("_", 1)
    if prefix in prefixes and VARIANT_TOKEN_RE.fullmatch(suffix):
        return prefix
    return normalized


def levenshtein_distance(left: str, right: str) -> int:
    if len(left) < len(right):
        left, right = right, left
    previous = list(range(len(right) + 1))
    for left_index, left_character in enumerate(left, start=1):
        current = [left_index]
        for right_index, right_character in enumerate(right, start=1):
            current.append(
                min(
                    current[-1] + 1,
                    previous[right_index] + 1,
                    previous[right_index - 1] + (left_character != right_character),
                )
            )
        previous = current
    return previous[-1]


def set_scores(predicted: Iterable[str], expected: Iterable[str]) -> tuple[int, int, int]:
    predicted_set = set(predicted)
    expected_set = set(expected)
    return (
        len(predicted_set & expected_set),
        len(predicted_set - expected_set),
        len(expected_set - predicted_set),
    )


def ratio(numerator: int | float, denominator: int | float) -> float:
    return float(numerator / denominator) if denominator else 0.0


def prf(true_positive: int, false_positive: int, false_negative: int) -> dict[str, float]:
    precision = ratio(true_positive, true_positive + false_positive)
    recall = ratio(true_positive, true_positive + false_negative)
    return {
        "precision": precision,
        "recall": recall,
        "f1": ratio(2 * precision * recall, precision + recall),
    }


def validate_prediction(
    record: dict[str, Any],
    gold_by_id: dict[str, dict[str, Any]],
    source_path: Path,
    line_number: int,
) -> None:
    prefix = f"{source_path}:{line_number}"
    if record.get("schemaVersion") != PREDICTION_SCHEMA:
        raise ValueError(f"{prefix}: expected {PREDICTION_SCHEMA}")
    item_id = record.get("itemId")
    if not isinstance(item_id, str) or item_id not in gold_by_id:
        raise ValueError(f"{prefix}: unknown itemId {item_id!r}")
    gold = gold_by_id[item_id]
    if record.get("source") != gold["source"]:
        raise ValueError(f"{prefix}: source does not match gold corpus")
    if record.get("selectionSha256") != gold["selectionSha256"]:
        raise ValueError(f"{prefix}: selection hash is stale")
    predictions = record.get("predictions")
    if not isinstance(predictions, list) or not 1 <= len(predictions) <= MAX_PREDICTIONS:
        raise ValueError(f"{prefix}: predictions must contain one to three entries")
    for prediction in predictions:
        if not isinstance(prediction, dict):
            raise ValueError(f"{prefix}: prediction must be an object")
        semantic_name = normalized_name(prediction.get("semanticName", ""))
        if not review.SEMANTIC_NAME_RE.fullmatch(semantic_name):
            raise ValueError(f"{prefix}: invalid semanticName {semantic_name!r}")
        if review.SEMANTIC_PLACEHOLDER_RE.search(semantic_name):
            raise ValueError(f"{prefix}: semanticName must not contain source coordinates")
        prefab_class = prediction.get("prefabClass")
        if prefab_class is not None and prefab_class not in review.PREFAB_CLASSES:
            raise ValueError(f"{prefix}: unsupported prefabClass {prefab_class!r}")
        for field_name in SEMANTIC_LIST_FIELDS:
            value = prediction.get(field_name)
            if value is None:
                continue
            if not isinstance(value, list) or not all(
                isinstance(item, str) and review.STABLE_ID_RE.fullmatch(item) for item in value
            ):
                raise ValueError(f"{prefix}: invalid {field_name}")
        anchors = prediction.get("placementAnchors")
        if anchors is not None and not set(anchors) <= review.PLACEMENT_ANCHORS:
            raise ValueError(f"{prefix}: unsupported placement anchor")


def read_predictions(
    path: Path,
    gold: dict[str, Any],
    *,
    strict: bool = True,
) -> list[dict[str, Any]]:
    gold_by_id = {entry["itemId"]: entry for entry in gold["entries"]}
    records: list[dict[str, Any]] = []
    seen: set[str] = set()
    for line_number, line in enumerate(path.read_text().splitlines(), start=1):
        if not line.strip():
            continue
        record = json.loads(line)
        if strict:
            validate_prediction(record, gold_by_id, path, line_number)
        item_id = str(record.get("itemId"))
        if item_id in seen:
            raise ValueError(f"{path}:{line_number}: duplicate itemId {item_id}")
        seen.add(item_id)
        records.append(record)
    return records


def score_subset(
    gold_entries: list[dict[str, Any]],
    prediction_by_id: dict[str, dict[str, Any]],
    prefixes: set[str],
) -> dict[str, Any]:
    name_totals = Counter()
    class_totals = Counter()
    field_totals = {field: Counter() for field in SEMANTIC_LIST_FIELDS}
    cases: list[dict[str, Any]] = []
    for entry in gold_entries:
        record = prediction_by_id.get(entry["itemId"])
        if record is None:
            continue
        predictions = record["predictions"]
        top = predictions[0]
        expected_name = normalized_name(entry["gold"]["semanticName"])
        predicted_names = [normalized_name(value["semanticName"]) for value in predictions]
        expected_family = semantic_family(expected_name, prefixes)
        predicted_families = [semantic_family(name, prefixes) for name in predicted_names]
        expected_tokens = expected_family.split("_")
        predicted_tokens = predicted_families[0].split("_")
        token_tp, token_fp, token_fn = set_scores(predicted_tokens, expected_tokens)
        token_f1 = prf(token_tp, token_fp, token_fn)["f1"]
        best_top3_token_f1 = max(
            prf(*set_scores(family.split("_"), expected_tokens))["f1"]
            for family in predicted_families
        )
        edit_distance = levenshtein_distance(predicted_names[0], expected_name)
        edit_burden = ratio(edit_distance, max(len(predicted_names[0]), len(expected_name), 1))
        name_totals["predicted"] += 1
        name_totals["top1Exact"] += predicted_names[0] == expected_name
        name_totals["top3Exact"] += expected_name in predicted_names
        name_totals["top1Family"] += predicted_families[0] == expected_family
        name_totals["top3Family"] += expected_family in predicted_families
        name_totals["placeholder"] += bool(
            review.SEMANTIC_PLACEHOLDER_RE.search(predicted_names[0])
        )
        name_totals["tokenF1Sum"] += token_f1
        name_totals["bestTop3TokenF1Sum"] += best_top3_token_f1
        name_totals["editBurdenSum"] += edit_burden

        expected_class = entry["gold"]["prefabClass"]
        if "prefabClass" in top:
            class_totals["provided"] += 1
            class_totals["correct"] += top["prefabClass"] == expected_class
        for field_name, totals in field_totals.items():
            if field_name not in top:
                continue
            totals["provided"] += 1
            tp, fp, fn = set_scores(top[field_name], entry["gold"][field_name])
            totals["tp"] += tp
            totals["fp"] += fp
            totals["fn"] += fn
            totals["exact"] += set(top[field_name]) == set(entry["gold"][field_name])
        cases.append(
            {
                "itemId": entry["itemId"],
                "candidateId": entry["candidateId"],
                "source": entry["source"],
                "goldName": expected_name,
                "top1Name": predicted_names[0],
                "top1Exact": predicted_names[0] == expected_name,
                "top1Family": predicted_families[0] == expected_family,
                "tokenF1": token_f1,
                "editBurden": edit_burden,
            }
        )

    predicted = int(name_totals["predicted"])
    total = len(gold_entries)
    field_metrics = {}
    for field_name, totals in field_totals.items():
        metrics = prf(totals["tp"], totals["fp"], totals["fn"])
        metrics.update(
            {
                "coverage": ratio(totals["provided"], total),
                "exact": ratio(totals["exact"], totals["provided"]),
            }
        )
        field_metrics[field_name] = metrics
    return {
        "total": total,
        "predicted": predicted,
        "coverage": ratio(predicted, total),
        "name": {
            "top1Exact": ratio(name_totals["top1Exact"], predicted),
            "top3Exact": ratio(name_totals["top3Exact"], predicted),
            "top1Family": ratio(name_totals["top1Family"], predicted),
            "top3Family": ratio(name_totals["top3Family"], predicted),
            "top1TokenF1": ratio(name_totals["tokenF1Sum"], predicted),
            "bestTop3TokenF1": ratio(name_totals["bestTop3TokenF1Sum"], predicted),
            "meanEditBurden": ratio(name_totals["editBurdenSum"], predicted),
            "placeholderRate": ratio(name_totals["placeholder"], predicted),
        },
        "prefabClass": {
            "coverage": ratio(class_totals["provided"], total),
            "accuracy": ratio(class_totals["correct"], class_totals["provided"]),
        },
        **field_metrics,
        "worstNameCases": sorted(
            cases,
            key=lambda case: (-case["editBurden"], case["source"], case["candidateId"]),
        )[:50],
    }


def score_predictions(
    gold: dict[str, Any],
    records: list[dict[str, Any]],
    label: str,
) -> dict[str, Any]:
    prediction_by_id = {record["itemId"]: record for record in records}
    all_names = [entry["gold"]["semanticName"] for entry in gold["entries"]]
    all_names.extend(
        prediction["semanticName"]
        for record in records
        for prediction in record.get("predictions", [])
        if isinstance(prediction, dict) and "semanticName" in prediction
    )
    prefixes = family_prefixes(all_names)
    by_source = {
        source: score_subset(
            [entry for entry in gold["entries"] if entry["source"] == source],
            prediction_by_id,
            prefixes,
        )
        for source in sorted({entry["source"] for entry in gold["entries"]})
    }
    return {
        "schemaVersion": REPORT_SCHEMA,
        "label": label,
        "corpusSha256": gold["corpusSha256"],
        "overall": score_subset(gold["entries"], prediction_by_id, prefixes),
        "bySource": by_source,
    }


def exact_duplicate_predictions(gold: dict[str, Any]) -> list[dict[str, Any]]:
    by_hash: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for entry in gold["entries"]:
        by_hash[entry["spriteSha256"]].append(entry)
    records = []
    for entry in gold["entries"]:
        training_matches = [
            other for other in by_hash[entry["spriteSha256"]] if other["source"] != entry["source"]
        ]
        if not training_matches:
            continue
        name_counts = Counter(other["gold"]["semanticName"] for other in training_matches)
        semantic_name = sorted(name_counts, key=lambda name: (-name_counts[name], name))[0]
        exemplar = next(
            other for other in training_matches if other["gold"]["semanticName"] == semantic_name
        )
        records.append(
            baseline_record(entry, exemplar["gold"], "exact-pixel-cross-source-retrieval")
        )
    return records


def percent(value: float) -> str:
    return f"{value * 100:.1f}%"


def summary_markdown(reports: dict[str, dict[str, Any]]) -> str:
    lines = [
        "# Prop semantic benchmark",
        "",
        "| Baseline | Coverage | Exact name | Family | Token F1 | Edit burden | Class |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for label, report in reports.items():
        overall = report["overall"]
        lines.append(
            "| "
            + " | ".join(
                [
                    label,
                    percent(overall["coverage"]),
                    percent(overall["name"]["top1Exact"]),
                    percent(overall["name"]["top1Family"]),
                    percent(overall["name"]["top1TokenF1"]),
                    percent(overall["name"]["meanEditBurden"]),
                    percent(overall["prefabClass"]["accuracy"]),
                ]
            )
            + " |"
        )
    lines.extend(
        [
            "",
            "Coverage is scored over all owner-accepted crops. Edit burden is normalized",
            "character distance, so lower is better. Exact-duplicate retrieval is evaluated",
            "only across source-sheet boundaries.",
            "",
        ]
    )
    return "\n".join(lines)


def build_benchmark(
    manifest_path: Path,
    decisions_path: Path,
    retries_path: Path,
    output: Path,
    *,
    specs: dict[str, review.SourceSpec] | None = None,
) -> dict[str, Any]:
    staging = output.with_name(f"{output.name}.tmp")
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(parents=True)
    try:
        gold, requests, baselines = build_materialized_corpus(
            manifest_path,
            decisions_path,
            retries_path,
            staging,
            specs or review.SOURCES,
        )
        (staging / "gold.json").write_text(serialized(gold))
        (staging / "protocol.json").write_text(serialized(prediction_protocol()))
        write_jsonl(staging / "requests.jsonl", requests)
        reports = {}
        for key, records in baselines.items():
            prediction_path = staging / f"baseline-{key}.jsonl"
            write_jsonl(prediction_path, records)
            report = score_predictions(gold, records, key)
            reports[key] = report
            (staging / f"baseline-{key}-report.json").write_text(serialized(report))
        duplicate_records = exact_duplicate_predictions(gold)
        write_jsonl(staging / "baseline-exact-duplicate.jsonl", duplicate_records)
        duplicate_report = score_predictions(gold, duplicate_records, "exact-duplicate")
        reports["exact-duplicate"] = duplicate_report
        (staging / "baseline-exact-duplicate-report.json").write_text(serialized(duplicate_report))
        (staging / "README.md").write_text(summary_markdown(reports))
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    if output.exists():
        shutil.rmtree(output)
    staging.replace(output)
    return {
        "entries": gold["entryCount"],
        "sources": gold["sourceCount"],
        "corpusSha256": gold["corpusSha256"],
        "reports": reports,
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="command", required=True)
    build = subcommands.add_parser("build", help="replace the bounded current benchmark")
    build.add_argument("--manifest", type=Path, default=review.DEFAULT_OUTPUT / "manifest.json")
    build.add_argument("--decisions", type=Path, default=review.DEFAULT_DECISIONS)
    build.add_argument("--retries", type=Path, default=DEFAULT_RETRIES)
    build.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    score = subcommands.add_parser("score", help="score a provider JSONL response")
    score.add_argument("predictions", type=Path)
    score.add_argument("--gold", type=Path, default=DEFAULT_OUTPUT / "gold.json")
    score.add_argument("--output", type=Path)
    score.add_argument("--label")
    plan = subcommands.add_parser(
        "plan-constrained",
        help="build a compact closed-set relabeling plan",
    )
    plan.add_argument("--gold", type=Path, default=DEFAULT_OUTPUT / "gold.json")
    plan.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT / "constrained-plan.json",
    )
    plan.add_argument(
        "--sheets",
        type=Path,
        default=DEFAULT_OUTPUT / "constrained-sheets",
    )
    plan.add_argument("--batch-size", type=int, default=MAX_MEDIA_BATCH)
    imported = subcommands.add_parser(
        "import-constrained",
        help="validate compact provider outputs and write benchmark predictions",
    )
    imported.add_argument("responses", type=Path)
    imported.add_argument(
        "--plan",
        type=Path,
        default=DEFAULT_OUTPUT / "constrained-plan.json",
    )
    imported.add_argument("--gold", type=Path, default=DEFAULT_OUTPUT / "gold.json")
    imported.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT / "constrained-predictions.jsonl",
    )
    constrained_review = subcommands.add_parser(
        "review-constrained",
        help="write a bounded read-only comparison gallery for compact outputs",
    )
    constrained_review.add_argument(
        "responses",
        type=Path,
        default=DEFAULT_OUTPUT / "constrained-magica-responses.json",
        nargs="?",
    )
    constrained_review.add_argument(
        "--plan",
        type=Path,
        default=DEFAULT_OUTPUT / "constrained-plan.json",
    )
    constrained_review.add_argument("--gold", type=Path, default=DEFAULT_OUTPUT / "gold.json")
    constrained_review.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT / "constrained-review.html",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    if args.command == "build":
        result = build_benchmark(args.manifest, args.decisions, args.retries, args.output)
        heuristic = result["reports"]["heuristic"]["overall"]
        resolved = result["reports"]["resolved"]["overall"]
        print(
            f"built {result['entries']} accepted crops from {result['sources']} source sheets; "
            f"heuristic exact={percent(heuristic['name']['top1Exact'])}, "
            f"resolved exact={percent(resolved['name']['top1Exact'])}"
        )
        print(f"bounded output: {args.output}")
        return
    if args.command == "plan-constrained":
        gold = load_document(args.gold, GOLD_SCHEMA)
        plan = build_constrained_plan(gold, batch_size=args.batch_size)
        render_constrained_sheets(
            plan,
            image_root=args.gold.parent,
            output_dir=args.sheets,
        )
        args.output.write_text(serialized(plan))
        print(
            f"planned {len(gold['entries'])} crops in {len(plan['batches'])} compact batches; "
            f"output: {args.output}"
        )
        print(f"bounded contact sheets: {args.sheets}")
        return
    if args.command == "import-constrained":
        gold = load_document(args.gold, GOLD_SCHEMA)
        plan = load_document(args.plan, CONSTRAINED_PLAN_SCHEMA)
        outputs = load_document(args.responses, CONSTRAINED_OUTPUT_SCHEMA)
        records = import_constrained_outputs(plan, outputs, gold)
        write_jsonl(args.output, records)
        print(
            f"imported {len(records)}/{len(gold['entries'])} compact predictions; "
            f"output: {args.output}"
        )
        return
    if args.command == "review-constrained":
        gold = load_document(args.gold, GOLD_SCHEMA)
        plan = load_document(args.plan, CONSTRAINED_PLAN_SCHEMA)
        outputs = load_document(args.responses, CONSTRAINED_OUTPUT_SCHEMA)
        counts = render_constrained_review(plan, outputs, gold, args.output)
        print(
            f"reviewed {len(gold['entries'])} crops: "
            f"changed-family={counts['different-family']}, "
            f"same-family={counts['same-family']}, "
            f"abstained={counts['abstained']}, unchanged={counts['unchanged']}"
        )
        print(f"gallery: {args.output}")
        return
    gold = load_document(args.gold, GOLD_SCHEMA)
    records = read_predictions(args.predictions, gold)
    label = args.label or args.predictions.stem
    report = score_predictions(gold, records, label)
    output = args.output or args.predictions.with_suffix(".report.json")
    output.write_text(serialized(report))
    overall = report["overall"]
    print(
        f"scored {overall['predicted']}/{overall['total']} crops: "
        f"exact={percent(overall['name']['top1Exact'])}, "
        f"family={percent(overall['name']['top1Family'])}, "
        f"token-f1={percent(overall['name']['top1TokenF1'])}"
    )
    print(f"report: {output}")


if __name__ == "__main__":
    main()
