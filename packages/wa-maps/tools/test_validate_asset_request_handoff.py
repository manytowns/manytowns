#!/usr/bin/env python3

from __future__ import annotations

import contextlib
import hashlib
import io
import json
import runpy
import tempfile
import unittest
from pathlib import Path
from unittest import mock


TOOLS_DIR = Path(__file__).resolve().parent
VALIDATOR = runpy.run_path(
    str(TOOLS_DIR / "validate_asset_request_handoff.py"),
    run_name="world_prop_asset_handoff_validator_test",
)


def valid_payload(*, route: str = "world_prop") -> dict[str, object]:
    return {
        "schemaVersion": "asset-request-handoff@1",
        "route": route,
        "curatorBrief": "Curate a readable world prop from these independently vetted references.",
        "provenance": {
            "sourceLane": "reference_only",
            "sourceUrls": ["https://assets.example.test/reference/industrial-lamp"],
            "offeredLicenseIds": ["CC0-1.0"],
            "electedLicenseId": "CC0-1.0",
            "licenseEvidenceUrls": ["http://assets.example.test/license/cc0"],
            "authors": ["Example Studio"],
            "attributionUrls": ["https://assets.example.test/credits/example-studio"],
        },
    }


def wrap(payload: dict[str, object]) -> dict[str, object]:
    canonical = json.dumps(
        payload,
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    return {
        "payload": payload,
        "sha256": digest,
        "idempotencyKey": f"asset-request-handoff@1:{digest}",
    }


def error_set(document: object) -> set[tuple[str, str]]:
    return set(VALIDATOR["validate_document"](document))


class WorldPropAssetRequestHandoffValidatorTests(unittest.TestCase):
    def test_accepts_only_digest_bound_world_prop_handoffs(self) -> None:
        self.assertEqual(error_set(wrap(valid_payload())), set())
        self.assertIn(
            ("payload.route", "wrong_lane"),
            error_set(wrap(valid_payload(route="avatar_layer"))),
        )

    def test_adapter_recomputes_digest_and_enforces_shared_contract(self) -> None:
        payload = valid_payload()
        document = wrap(payload)
        payload["curatorBrief"] = "Changed after staff export."
        errors = error_set(document)
        self.assertIn(("sha256", "digest_mismatch"), errors)
        self.assertIn(("idempotencyKey", "digest_mismatch"), errors)

        provenance = payload["provenance"]
        assert isinstance(provenance, dict)
        provenance["sourceLane"] = "direct_source"
        rebound = wrap(payload)
        self.assertIn(
            ("payload.provenance.sourceSha256", "missing_field"),
            error_set(rebound),
        )

    def test_rejects_intake_github_and_non_http_provenance_fields(self) -> None:
        payload = valid_payload()
        payload["rawReportBody"] = "private player narrative"
        provenance = payload["provenance"]
        assert isinstance(provenance, dict)
        provenance["githubIssueNumber"] = 8675309
        provenance["sourceUrls"] = ["ssh://private.example.test/source"]
        errors = error_set(wrap(payload))

        self.assertIn(("payload", "unexpected_field"), errors)
        self.assertIn(("payload.provenance", "unexpected_field"), errors)
        self.assertIn(("payload.provenance.sourceUrls[0]", "invalid_url_scheme"), errors)

    def test_cli_is_check_only_and_does_not_echo_values(self) -> None:
        payload = valid_payload()
        provenance = payload["provenance"]
        assert isinstance(provenance, dict)
        provenance["authors"] = ["private-author-value"]
        payload["githubIssueUrl"] = "https://private.example.test/issue/1"

        with tempfile.TemporaryDirectory() as temporary_directory:
            directory = Path(temporary_directory)
            input_path = directory / "handoff.json"
            input_path.write_text(json.dumps(wrap(payload)), encoding="utf-8")
            before = {path.name for path in directory.iterdir()}
            stdout = io.StringIO()
            stderr = io.StringIO()
            with mock.patch("socket.socket", side_effect=AssertionError("network access")):
                with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                    result = VALIDATOR["main"]([str(input_path)])
            after = {path.name for path in directory.iterdir()}

        self.assertEqual(result, 1)
        self.assertEqual(before, after)
        output = stdout.getvalue() + stderr.getvalue()
        self.assertNotIn("private-author-value", output)
        self.assertNotIn("private.example.test", output)
        self.assertIn("ERROR payload: unexpected_field", output)


if __name__ == "__main__":
    unittest.main()
