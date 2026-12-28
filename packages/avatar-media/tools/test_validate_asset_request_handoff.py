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
    run_name="avatar_asset_handoff_validator_test",
)


def valid_payload(
    *, route: str = "avatar_layer", source_lane: str = "direct_source"
) -> dict[str, object]:
    provenance: dict[str, object] = {
        "sourceLane": source_lane,
        "sourceUrls": ["https://assets.example.test/diving-helmet.png"],
        "offeredLicenseIds": ["CC-BY-4.0", "CC0-1.0"],
        "electedLicenseId": "CC-BY-4.0",
        "licenseEvidenceUrls": ["https://creativecommons.org/licenses/by/4.0/"],
        "authors": ["Ada Artist"],
        "attributionUrls": ["https://assets.example.test/credits/ada"],
    }
    if source_lane == "direct_source":
        provenance["sourceSha256"] = "b" * 64
    return {
        "schemaVersion": "asset-request-handoff@1",
        "route": route,
        "curatorBrief": "Create a brass diving helmet layer from the vetted source.",
        "provenance": provenance,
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


class AvatarAssetRequestHandoffValidatorTests(unittest.TestCase):
    def test_accepts_digest_bound_direct_and_reference_only_handoffs(self) -> None:
        self.assertEqual(error_set(wrap(valid_payload())), set())
        self.assertEqual(
            error_set(wrap(valid_payload(source_lane="reference_only"))),
            set(),
        )

    def test_recomputes_recursive_compact_canonical_digest(self) -> None:
        payload = valid_payload()
        document = wrap(payload)
        payload["curatorBrief"] = "A changed, independently vetted brief."

        errors = error_set(document)
        self.assertIn(("sha256", "digest_mismatch"), errors)
        self.assertIn(("idempotencyKey", "digest_mismatch"), errors)
        self.assertEqual(
            VALIDATOR["canonical_json"]({"z": {"b": 2, "a": 1}, "a": []}),
            '{"a":[],"z":{"a":1,"b":2}}',
        )

    def test_fails_closed_on_wrong_lane_version_and_unknown_fields(self) -> None:
        payload = valid_payload(route="world_prop")
        payload["schemaVersion"] = "asset-request-handoff@2"
        payload["reporterAuthentikSub"] = "player-secret"
        provenance = payload["provenance"]
        assert isinstance(provenance, dict)
        provenance["githubIssueUrl"] = "https://github.example/private/secret"
        document = wrap(payload)
        document["rawIntake"] = "do not print this player text"

        errors = error_set(document)
        self.assertIn(("payload.route", "wrong_lane"), errors)
        self.assertIn(("payload.schemaVersion", "unsupported_schema_version"), errors)
        self.assertIn(("document", "unexpected_field"), errors)
        self.assertIn(("payload", "unexpected_field"), errors)
        self.assertIn(("payload.provenance", "unexpected_field"), errors)

    def test_requires_allowlisted_licenses_and_direct_source_digest(self) -> None:
        payload = valid_payload()
        provenance = payload["provenance"]
        assert isinstance(provenance, dict)
        del provenance["sourceSha256"]
        provenance["offeredLicenseIds"] = ["custom-no-redistribution"]
        provenance["electedLicenseId"] = "CC-BY-4.0"

        errors = error_set(wrap(payload))
        self.assertIn(("payload.provenance.sourceSha256", "missing_field"), errors)
        self.assertIn(
            ("payload.provenance.offeredLicenseIds[0]", "unsupported_license"),
            errors,
        )

        payload = valid_payload()
        provenance = payload["provenance"]
        assert isinstance(provenance, dict)
        provenance["electedLicenseId"] = "GPL-3.0"
        self.assertIn(
            ("payload.provenance.electedLicenseId", "license_not_offered"),
            error_set(wrap(payload)),
        )

    def test_rejects_non_http_urls_credentials_and_duplicate_values(self) -> None:
        payload = valid_payload()
        provenance = payload["provenance"]
        assert isinstance(provenance, dict)
        provenance["sourceUrls"] = [
            "file:///tmp/private.png",
            "https://user:password@assets.example.test/source.png",
        ]
        provenance["attributionUrls"] = [
            "https://assets.example.test/credits",
            "https://assets.example.test/credits",
        ]

        errors = error_set(wrap(payload))
        self.assertIn(("payload.provenance.sourceUrls[0]", "invalid_url_scheme"), errors)
        self.assertIn(
            ("payload.provenance.sourceUrls[1]", "url_credentials_forbidden"),
            errors,
        )
        self.assertIn(("payload.provenance.attributionUrls", "duplicate_item"), errors)

    def test_cli_is_read_only_and_never_echoes_provenance_or_intake_values(self) -> None:
        payload = valid_payload()
        provenance = payload["provenance"]
        assert isinstance(provenance, dict)
        provenance["sourceUrls"] = ["https://do-not-echo.example/private-source"]
        payload["reporterEmail"] = "private-player@example.test"
        document = wrap(payload)

        with tempfile.TemporaryDirectory() as temporary_directory:
            directory = Path(temporary_directory)
            input_path = directory / "handoff.json"
            input_path.write_text(json.dumps(document), encoding="utf-8")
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
        self.assertNotIn("private-source", output)
        self.assertNotIn("private-player", output)
        self.assertIn("ERROR payload: unexpected_field", output)

    def test_cli_rejects_duplicate_json_keys_without_echoing_input(self) -> None:
        private_value = "private-provenance-value"
        raw = (
            '{"payload":{},"sha256":"'
            + private_value
            + '","sha256":"'
            + private_value
            + '","idempotencyKey":"x"}'
        )
        with tempfile.TemporaryDirectory() as temporary_directory:
            input_path = Path(temporary_directory) / "handoff.json"
            input_path.write_text(raw, encoding="utf-8")
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                result = VALIDATOR["main"]([str(input_path)])
        self.assertEqual(result, 2)
        self.assertEqual(stderr.getvalue(), "ERROR document: unreadable_or_invalid_json\n")
        self.assertNotIn(private_value, stderr.getvalue())

    def test_cli_fails_safely_on_non_utf8_encodable_json_strings(self) -> None:
        raw = (
            '{"payload":{"schemaVersion":"asset-request-handoff@1",'
            '"route":"avatar_layer","curatorBrief":"\\ud800","provenance":{}},'
            '"sha256":"'
            + "a" * 64
            + '","idempotencyKey":"asset-request-handoff@1:'
            + "a" * 64
            + '"}'
        )
        with tempfile.TemporaryDirectory() as temporary_directory:
            input_path = Path(temporary_directory) / "handoff.json"
            input_path.write_text(raw, encoding="utf-8")
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                result = VALIDATOR["main"]([str(input_path)])
        self.assertEqual(result, 1)
        self.assertIn("ERROR payload: not_canonicalizable", stderr.getvalue())
        self.assertNotIn("ud800", stderr.getvalue().lower())

    def test_checked_schema_matches_the_strict_wrapper_and_license_contract(self) -> None:
        schema_path = Path(__file__).with_name("asset-request-handoff-v1.schema.json")
        schema = json.loads(schema_path.read_text(encoding="utf-8"))
        self.assertFalse(schema["additionalProperties"])
        self.assertEqual(set(schema["required"]), {"payload", "sha256", "idempotencyKey"})
        self.assertFalse(schema["$defs"]["payload"]["additionalProperties"])
        self.assertFalse(schema["$defs"]["provenance"]["additionalProperties"])
        self.assertEqual(
            set(schema["$defs"]["licenseId"]["enum"]),
            set(VALIDATOR["LICENSE_IDS"]),
        )


if __name__ == "__main__":
    unittest.main()
