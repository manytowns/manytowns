#!/usr/bin/env python3
"""Read-only validator for avatar-layer curator handoff downloads.

This command only reads and validates a local JSON document (or standard input).
It never follows URLs or generates, imports, uploads, or publishes asset data.
Diagnostics contain fixed field paths and error codes, never submitted values.
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import re
import sys
import unicodedata
from pathlib import Path
from typing import Any, Callable, Sequence
from urllib.parse import urlsplit


SCHEMA_VERSION = "asset-request-handoff@1"
EXPECTED_ROUTE = "avatar_layer"
MAX_DOCUMENT_BYTES = 512 * 1024
MAX_BRIEF_LENGTH = 4_000
MAX_AUTHOR_LENGTH = 200
MAX_URL_LENGTH = 2_048
MAX_ARRAY_LENGTH = 32

LICENSE_IDS = frozenset(
    {
        "CC0-1.0",
        "CC-BY-3.0",
        "CC-BY-4.0",
        "OGA-BY-3.0",
        "OGA-BY-4.0",
        "CC-BY-SA-3.0",
        "CC-BY-SA-4.0",
        "GPL-2.0",
        "GPL-3.0",
        "LGPL-3.0",
        "project-owned",
    }
)
SOURCE_LANES = frozenset({"direct_source", "reference_only"})
WRAPPER_REQUIRED = frozenset({"payload", "sha256", "idempotencyKey"})
PAYLOAD_REQUIRED = frozenset({"schemaVersion", "route", "curatorBrief", "provenance"})
PROVENANCE_REQUIRED = frozenset(
    {
        "sourceLane",
        "sourceUrls",
        "offeredLicenseIds",
        "electedLicenseId",
        "licenseEvidenceUrls",
        "authors",
        "attributionUrls",
    }
)
PROVENANCE_ALLOWED = PROVENANCE_REQUIRED | {"sourceSha256"}
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
IDEMPOTENCY_KEY_RE = re.compile(r"^asset-request-handoff@1:[0-9a-f]{64}$")
MULTILINE_CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
SINGLELINE_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")

Error = tuple[str, str]


class DuplicateKeyError(ValueError):
    """Raised without retaining or reporting the duplicated input key."""


def _reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise DuplicateKeyError
        result[key] = value
    return result


def canonical_json(value: Any) -> str:
    """Serialize JSON with recursive key sorting and compact separators."""

    return json.dumps(
        value,
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=True,
        separators=(",", ":"),
    )


def _add(errors: list[Error], path: str, code: str) -> None:
    issue = (path, code)
    if issue not in errors:
        errors.append(issue)


def _utf16_length(value: str) -> int:
    """Match JavaScript String.length, which the staff producer bounds."""

    return len(value.encode("utf-16-le", errors="surrogatepass")) // 2


def _require_object(value: Any, path: str, errors: list[Error]) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        _add(errors, path, "wrong_type")
        return None
    return value


def _check_keys(
    value: dict[str, Any],
    required: frozenset[str],
    allowed: frozenset[str],
    path: str,
    errors: list[Error],
) -> None:
    for key in sorted(required - value.keys()):
        _add(errors, f"{path}.{key}" if path else key, "missing_field")
    if any(key not in allowed for key in value):
        # Unknown names can themselves contain intake data, so do not echo them.
        _add(errors, path or "document", "unexpected_field")


def _check_text(
    value: Any,
    path: str,
    errors: list[Error],
    max_length: int,
    *,
    multiline: bool,
) -> str | None:
    if not isinstance(value, str):
        _add(errors, path, "wrong_type")
        return None
    if not value or _utf16_length(value) > max_length:
        _add(errors, path, "invalid_length")
        return None
    controls = MULTILINE_CONTROL_RE if multiline else SINGLELINE_CONTROL_RE
    if controls.search(value):
        _add(errors, path, "unsupported_control")
    if unicodedata.normalize("NFC", value) != value or value.strip() != value or "\r" in value:
        _add(errors, path, "not_normalized")
    return value


def _check_url(value: Any, path: str, errors: list[Error]) -> str | None:
    text = _check_text(value, path, errors, MAX_URL_LENGTH, multiline=False)
    if text is None:
        return None
    if "\\" in text or any(character.isspace() for character in text):
        _add(errors, path, "invalid_url")
        return None
    try:
        parsed = urlsplit(text)
        hostname = parsed.hostname
        _ = parsed.port
    except (UnicodeError, ValueError):
        _add(errors, path, "invalid_url")
        return None
    if parsed.scheme not in {"http", "https"}:
        _add(errors, path, "invalid_url_scheme")
    if not parsed.netloc or not hostname:
        _add(errors, path, "invalid_url")
    if parsed.username is not None or parsed.password is not None:
        _add(errors, path, "url_credentials_forbidden")
    return text


def _check_array(
    value: Any,
    path: str,
    errors: list[Error],
    item_validator: Callable[[Any, str, list[Error]], str | None],
) -> list[str] | None:
    if not isinstance(value, list):
        _add(errors, path, "wrong_type")
        return None
    if not 1 <= len(value) <= MAX_ARRAY_LENGTH:
        _add(errors, path, "invalid_length")
        return None
    checked: list[str] = []
    for index, item in enumerate(value):
        result = item_validator(item, f"{path}[{index}]", errors)
        if result is not None:
            checked.append(result)
    if len(checked) == len(value) and len(set(checked)) != len(checked):
        _add(errors, path, "duplicate_item")
    return checked if len(checked) == len(value) else None


def _check_license(value: Any, path: str, errors: list[Error]) -> str | None:
    if not isinstance(value, str):
        _add(errors, path, "wrong_type")
        return None
    if value not in LICENSE_IDS:
        _add(errors, path, "unsupported_license")
        return None
    return value


def _check_author(value: Any, path: str, errors: list[Error]) -> str | None:
    text = _check_text(value, path, errors, MAX_AUTHOR_LENGTH, multiline=False)
    if text is not None:
        normalized = unicodedata.normalize("NFC", re.sub(r"\s+", " ", text.strip()))
        if normalized != text:
            _add(errors, path, "not_normalized")
    return text


def _check_sha256(value: Any, path: str, errors: list[Error]) -> str | None:
    if not isinstance(value, str) or SHA256_RE.fullmatch(value) is None:
        _add(errors, path, "invalid_sha256")
        return None
    return value


def _validate_provenance(value: Any, errors: list[Error]) -> None:
    path = "payload.provenance"
    provenance = _require_object(value, path, errors)
    if provenance is None:
        return
    _check_keys(provenance, PROVENANCE_REQUIRED, PROVENANCE_ALLOWED, path, errors)

    source_lane = provenance.get("sourceLane")
    if not isinstance(source_lane, str) or source_lane not in SOURCE_LANES:
        _add(errors, f"{path}.sourceLane", "unsupported_source_lane")

    _check_array(provenance.get("sourceUrls"), f"{path}.sourceUrls", errors, _check_url)
    offered = _check_array(
        provenance.get("offeredLicenseIds"),
        f"{path}.offeredLicenseIds",
        errors,
        _check_license,
    )
    elected = _check_license(provenance.get("electedLicenseId"), f"{path}.electedLicenseId", errors)
    if offered is not None and elected is not None and elected not in offered:
        _add(errors, f"{path}.electedLicenseId", "license_not_offered")
    _check_array(
        provenance.get("licenseEvidenceUrls"),
        f"{path}.licenseEvidenceUrls",
        errors,
        _check_url,
    )
    _check_array(provenance.get("authors"), f"{path}.authors", errors, _check_author)
    _check_array(
        provenance.get("attributionUrls"),
        f"{path}.attributionUrls",
        errors,
        _check_url,
    )

    source_sha = provenance.get("sourceSha256")
    if source_lane == "direct_source" and source_sha is None:
        _add(errors, f"{path}.sourceSha256", "missing_field")
    if source_sha is not None:
        _check_sha256(source_sha, f"{path}.sourceSha256", errors)


def validate_document(document: Any, *, expected_route: str = EXPECTED_ROUTE) -> list[Error]:
    """Return safe field-level errors for one parsed wrapper."""

    errors: list[Error] = []
    wrapper = _require_object(document, "document", errors)
    if wrapper is None:
        return errors
    _check_keys(wrapper, WRAPPER_REQUIRED, WRAPPER_REQUIRED, "", errors)

    payload = _require_object(wrapper.get("payload"), "payload", errors)
    computed_digest: str | None = None
    if payload is not None:
        try:
            computed_digest = hashlib.sha256(canonical_json(payload).encode("utf-8")).hexdigest()
        except (RecursionError, TypeError, ValueError, UnicodeError):
            _add(errors, "payload", "not_canonicalizable")

        _check_keys(payload, PAYLOAD_REQUIRED, PAYLOAD_REQUIRED, "payload", errors)
        if payload.get("schemaVersion") != SCHEMA_VERSION:
            _add(errors, "payload.schemaVersion", "unsupported_schema_version")
        if payload.get("route") != expected_route:
            _add(errors, "payload.route", "wrong_lane")
        _check_text(
            payload.get("curatorBrief"),
            "payload.curatorBrief",
            errors,
            MAX_BRIEF_LENGTH,
            multiline=True,
        )
        _validate_provenance(payload.get("provenance"), errors)

    supplied_digest = _check_sha256(wrapper.get("sha256"), "sha256", errors)
    idempotency_key = wrapper.get("idempotencyKey")
    if (
        not isinstance(idempotency_key, str)
        or IDEMPOTENCY_KEY_RE.fullmatch(idempotency_key) is None
    ):
        _add(errors, "idempotencyKey", "invalid_idempotency_key")
    if computed_digest is not None:
        if supplied_digest is not None and not hmac.compare_digest(
            supplied_digest, computed_digest
        ):
            _add(errors, "sha256", "digest_mismatch")
        expected_key = f"{SCHEMA_VERSION}:{computed_digest}"
        if isinstance(idempotency_key, str) and not hmac.compare_digest(
            idempotency_key, expected_key
        ):
            _add(errors, "idempotencyKey", "digest_mismatch")

    return sorted(errors)


def _read_document(source: str) -> Any:
    if source == "-":
        raw = sys.stdin.buffer.read(MAX_DOCUMENT_BYTES + 1)
    else:
        with Path(source).open("rb") as handle:
            raw = handle.read(MAX_DOCUMENT_BYTES + 1)
    if len(raw) > MAX_DOCUMENT_BYTES:
        raise ValueError("document_too_large")
    return json.loads(
        raw.decode("utf-8"),
        object_pairs_hook=_reject_duplicate_keys,
        parse_constant=lambda _value: (_ for _ in ()).throw(ValueError("invalid_number")),
    )


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("handoff_json", metavar="HANDOFF_JSON", help="local JSON path, or -")
    return parser


def main(argv: Sequence[str] | None = None, *, expected_route: str = EXPECTED_ROUTE) -> int:
    args = _parser().parse_args(argv)
    try:
        document = _read_document(args.handoff_json)
    except (
        DuplicateKeyError,
        OSError,
        RecursionError,
        UnicodeError,
        ValueError,
        json.JSONDecodeError,
    ):
        print("ERROR document: unreadable_or_invalid_json", file=sys.stderr)
        return 2

    errors = validate_document(document, expected_route=expected_route)
    if errors:
        for path, code in errors:
            print(f"ERROR {path}: {code}", file=sys.stderr)
        return 1
    print(f"OK {SCHEMA_VERSION} {expected_route}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
