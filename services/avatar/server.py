#!/usr/bin/env python3
"""Avatar derive service (live saves).

Wraps lpc2woka `build_sheet()` behind HTTP so an appearance save renders a WOKA
immediately, instead of waiting for the batch `pnpm gen` + upload deploy. It:
  - POST /derive  {characterId, appearance}  -> atomically caches the PNG,
    private freshness hash, and digest-bound public provenance sidecar
  - POST /invalidate-policy                  -> clears authenticated validation
    leases so the next public read re-checks the effective appearance
  - GET  /char-<id>.png                       -> serves it; if missing, self-heals
  - GET  /char-<id>.provenance.json           -> serves artifact-bound attribution/license facts
  - GET  /char-<id>-preview.png               -> serves the down-facing stand frame
    by fetching the appearance from the platform api and deriving on the fly
  - GET  /char-<id>-moves.png                 -> what the figure does besides walk (MOVES in
    lpc2woka), drawn when first asked for and deleted with the figure
  - GET  /held-<name>.png                     -> a weapon that goes over such a move (HELD)
    Both have a .provenance.json as well
  - GET  /healthz

Served under the game domain at /avatars (Traefik strips the prefix), so woka
urls are SAME-ORIGIN with the game client — no CORS needed. The api owns Postgres;
this service never touches the DB (appearance arrives in the derive call, or is
fetched from the api's token-guarded internal endpoint for cold starts).
"""

import contextlib
import functools
import hashlib
import hmac
import io
import json
import os
import re
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import urllib.parse
from collections import OrderedDict
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from PIL import Image

# lpc2woka.py is copied alongside server.py in the image. The repository-local
# fallback loads the same avatar-media-owned module without manufacturing /app.
SERVER_DIR = Path(__file__).resolve().parent
if (SERVER_DIR / "lpc2woka.py").is_file():
    COMPOSITOR_DIR = SERVER_DIR
else:
    COMPOSITOR_DIR = SERVER_DIR.parents[1] / "packages" / "avatar-media" / "tools"
sys.path.insert(0, str(COMPOSITOR_DIR))
import game_parts  # noqa: E402
from lpc2woka import (  # noqa: E402
    HELD,
    MOVES_VERSION,
    KNOWN_LICENSES,
    OUT_FRAME,
    SHARE_ALIKE_ORDER,
    artifact_license_of,
    build_held_with_provenance,
    build_item_thumb,
    build_moves_with_provenance,
    build_sheet,
    build_sheet_with_provenance,
    compositor_readiness,
    crop_woka_down_frame,
    lineage_document,
    provenance_document,
)

DATA = Path(os.environ.get("AVATAR_DATA", "/data"))
API = os.environ.get("API_INTERNAL_URL", "http://api:3000")
INTERNAL_TOKEN = os.environ.get("AVATAR_INTERNAL_TOKEN", "")
PORT = int(os.environ.get("PORT", "8080"))
MAX_REQUEST_BYTES = max(1024, int(os.environ.get("AVATAR_MAX_REQUEST_BYTES", str(256 * 1024))))
MAX_CONCURRENT_RENDERS = max(1, int(os.environ.get("AVATAR_MAX_CONCURRENT_RENDERS", "2")))
MAX_CONCURRENT_PUBLIC_GETS = max(1, int(os.environ.get("AVATAR_MAX_CONCURRENT_PUBLIC_GETS", "32")))
REQUEST_TIMEOUT_SECONDS = max(1.0, float(os.environ.get("AVATAR_REQUEST_TIMEOUT_SECONDS", "15")))
API_TIMEOUT_SECONDS = max(1.0, float(os.environ.get("AVATAR_API_TIMEOUT_SECONDS", "10")))
CACHE_VALIDATION_TTL_SECONDS = max(
    1.0, float(os.environ.get("AVATAR_CACHE_VALIDATION_TTL_SECONDS", "60"))
)
BACKEND_RETRY_SECONDS = max(1.0, float(os.environ.get("AVATAR_BACKEND_RETRY_SECONDS", "5")))
PUBLIC_GET_WAIT_SECONDS = 5.0
MAX_VALIDATION_CACHE_ENTRIES = max(
    128, int(os.environ.get("AVATAR_MAX_VALIDATION_CACHE_ENTRIES", "10000"))
)
_default_catalog = SERVER_DIR / "lpc-catalog.json"
if not _default_catalog.is_file():
    _default_catalog = (
        SERVER_DIR.parents[1] / "packages" / "avatar-media" / "generated" / "lpc-catalog.json"
    )
CATALOG_PATH = Path(os.environ.get("LPC_CATALOG_PATH", str(_default_catalog)))
UUID_PATTERN = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
CHARACTER_ID_RE = re.compile(rf"^{UUID_PATTERN}$")
CHAR_RE = re.compile(rf"^char-({UUID_PATTERN})\.png$")
CHAR_PREVIEW_RE = re.compile(rf"^char-({UUID_PATTERN})-preview\.png$")
CHAR_PROVENANCE_RE = re.compile(rf"^char-({UUID_PATTERN})\.provenance\.json$")
# Everything a figure can do besides walk, drawn when somebody first asks for it.
CHAR_MOVES_RE = re.compile(rf"^char-({UUID_PATTERN})-moves(\.png|\.provenance\.json)$")
HELD_RE = re.compile(r"^held-([a-z]+)(\.png|\.provenance\.json)$")
# A drawing takes milliseconds, but the look editor asks for dozens at once and everybody in a fight
# for theirs. They wait in line, for less time than the API waits for an answer.
RENDER_WAIT_SECONDS = 8.0
BUNDLE_SUFFIXES = (".png", ".provenance.json", ".lineage.json", ".hash")
SIGNED_CACHE_VERSION_RE = re.compile(
    r"^avatar-signed-v2-([0-9]{13,20})-([0-9a-f]{64})-([0-9a-f]{64})$"
)
_RENDER_SLOTS = threading.BoundedSemaphore(MAX_CONCURRENT_RENDERS)
_PUBLIC_GET_SLOTS = threading.BoundedSemaphore(MAX_CONCURRENT_PUBLIC_GETS)
_CHARACTER_LOCKS = tuple(threading.RLock() for _ in range(256))
_VALIDATION_CACHE: OrderedDict[str, "ValidationState"] = OrderedDict()
_VALIDATION_CACHE_LOCK = threading.Lock()
_POLICY_CACHE_EPOCH = 0
AVATAR_RENDER_SCHEMA = f"native-woka-{OUT_FRAME}px-v1"
MAX_APPEARANCE_ERROR_BYTES = 16 * 1024
APPEARANCE_NOT_FOUND_FIELDS = {
    "status": "error",
    "type": "error",
    "code": "NOT_FOUND",
    "details": "No appearance for character",
}


class BusyError(RuntimeError):
    """The bounded compositor pool stayed full."""


@contextlib.contextmanager
def _render_slot():
    if not _RENDER_SLOTS.acquire(timeout=RENDER_WAIT_SECONDS):
        raise BusyError("avatar compositor is busy")
    try:
        yield
    finally:
        _RENDER_SLOTS.release()


@dataclass(frozen=True)
class AvatarSnapshot:
    path: Path
    png_bytes: bytes
    provenance: dict


@dataclass(frozen=True)
class AppearanceFetch:
    status: str
    appearance: dict | None = None


@dataclass(frozen=True)
class ValidationState:
    status: str
    version: str | None
    check_after: float


def _get_validation_state(character_id: str) -> ValidationState | None:
    state, _epoch = _get_validation_context(character_id)
    return state


def _get_validation_context(character_id: str) -> tuple[ValidationState | None, int]:
    with _VALIDATION_CACHE_LOCK:
        state = _VALIDATION_CACHE.get(character_id)
        if state is not None:
            _VALIDATION_CACHE.move_to_end(character_id)
        return state, _POLICY_CACHE_EPOCH


def _store_validation_state_unlocked(character_id: str, state: ValidationState) -> None:
    _VALIDATION_CACHE.pop(character_id, None)
    _VALIDATION_CACHE[character_id] = state
    while len(_VALIDATION_CACHE) > MAX_VALIDATION_CACHE_ENTRIES:
        _VALIDATION_CACHE.popitem(last=False)


def _set_validation_state(character_id: str, state: ValidationState) -> None:
    with _VALIDATION_CACHE_LOCK:
        _store_validation_state_unlocked(character_id, state)


def _set_validation_state_at_epoch(
    character_id: str, state: ValidationState, expected_epoch: int
) -> bool:
    """Publish a lease only if no policy invalidation crossed this resolution."""
    with _VALIDATION_CACHE_LOCK:
        if _POLICY_CACHE_EPOCH != expected_epoch:
            return False
        _store_validation_state_unlocked(character_id, state)
        return True


def invalidate_policy_cache() -> int:
    """Drop validation leases without deleting outage-safe rendered artifacts."""
    global _POLICY_CACHE_EPOCH
    with _VALIDATION_CACHE_LOCK:
        count = len(_VALIDATION_CACHE)
        _POLICY_CACHE_EPOCH += 1
        _VALIDATION_CACHE.clear()
        return count


def _character_lock(character_id: str) -> threading.RLock:
    slot = int(hashlib.sha256(character_id.encode()).hexdigest()[:8], 16)
    return _CHARACTER_LOCKS[slot % len(_CHARACTER_LOCKS)]


def _authorized(value: str | None) -> bool:
    return (
        bool(INTERNAL_TOKEN)
        and isinstance(value, str)
        and hmac.compare_digest(
            value,
            INTERNAL_TOKEN,
        )
    )


def _signed_cache_generation(value: str | None) -> int | None:
    match = SIGNED_CACHE_VERSION_RE.fullmatch(value or "")
    return int(match.group(1)) if match is not None else None


def appearance_hash(appearance: dict) -> str:
    """Stable short hash of an appearance — the freshness key for the cached PNG."""
    own = game_parts.fingerprint(appearance)
    canon = json.dumps(
        {
            "appearance": appearance,
            "renderSchema": AVATAR_RENDER_SCHEMA,
            # Nothing for who has only the library's, so that kept pictures of them stay good.
            **({"gameParts": own} if own else {}),
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canon.encode()).hexdigest()[:16]


def provenance_path(character_id: str) -> Path:
    if not CHARACTER_ID_RE.fullmatch(character_id):
        raise ValueError("invalid character id")
    return DATA / f"char-{character_id}.provenance.json"


def _atomic_write(path: Path, body: bytes) -> None:
    """Replace one cache artifact atomically without following caller paths."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as handle:
            temporary = handle.name
            handle.write(body)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        temporary = None
    finally:
        if temporary is not None:
            Path(temporary).unlink(missing_ok=True)


def _parse_provenance(target_name: str, png_bytes: bytes, sidecar_bytes: bytes) -> dict | None:
    """Validate a public, privacy-safe sidecar against one PNG byte snapshot."""
    try:
        document = json.loads(sidecar_bytes)
        if not isinstance(document, dict) or set(document) != {
            "schemaVersion",
            "artifact",
            "licenseClass",
            "shareAlike",
            "artifactLicense",
            "electedLicenses",
            "changeStatement",
            "attributions",
        }:
            return None
        artifact = document["artifact"]
        if not isinstance(artifact, dict) or set(artifact) != {"file", "sha256"}:
            return None
        if (
            document.get("schemaVersion") != 2
            or artifact.get("file") != target_name
            or not isinstance(artifact.get("sha256"), str)
            or re.fullmatch(r"[0-9a-f]{64}", artifact["sha256"]) is None
            or artifact["sha256"] != hashlib.sha256(png_bytes).hexdigest()
        ):
            return None
        share_alike = document.get("shareAlike")
        license_class = document.get("licenseClass")
        artifact_license = document.get("artifactLicense")
        change_statement = document.get("changeStatement")
        elected_licenses = document.get("electedLicenses")
        if (
            not isinstance(share_alike, bool)
            or license_class not in ("attribution-only", "share-alike")
            or not isinstance(artifact_license, str)
            or not artifact_license
            or not isinstance(change_statement, str)
            or not change_statement.strip()
            or not isinstance(elected_licenses, list)
            or not elected_licenses
            or any(
                not isinstance(license_name, str)
                or not license_name
                or license_name not in KNOWN_LICENSES
                for license_name in elected_licenses
            )
            or elected_licenses != sorted(set(elected_licenses))
        ):
            return None
        attributions = document.get("attributions")
        if not isinstance(attributions, list) or not attributions:
            return None
        attributed_elections = []
        required_attribution_keys = {"authors", "licenses", "urls", "electedLicense"}
        allowed_attribution_keys = required_attribution_keys | {"notes"}
        for attribution in attributions:
            if not isinstance(attribution, dict) or not (
                required_attribution_keys <= set(attribution) <= allowed_attribution_keys
            ):
                return None
            for field in ("authors", "licenses", "urls"):
                values = attribution.get(field)
                if (
                    not isinstance(values, list)
                    or not values
                    or any(not isinstance(value, str) or not value.strip() for value in values)
                ):
                    return None
            licenses = attribution["licenses"]
            if any(license_name not in KNOWN_LICENSES for license_name in licenses):
                return None
            for url in attribution["urls"]:
                parsed_url = urllib.parse.urlsplit(url)
                if parsed_url.scheme not in ("http", "https") or not parsed_url.netloc:
                    return None
            elected = attribution.get("electedLicense")
            if not isinstance(elected, str) or elected not in licenses:
                return None
            if "notes" in attribution and (
                not isinstance(attribution["notes"], str) or not attribution["notes"].strip()
            ):
                return None
            attributed_elections.append(elected)
        if elected_licenses != sorted(set(attributed_elections)):
            return None
        copyleft = sorted(set(elected_licenses) & set(SHARE_ALIKE_ORDER))
        if share_alike:
            if (
                license_class != "share-alike"
                or not copyleft
                or artifact_license != artifact_license_of(copyleft)
            ):
                return None
        elif (
            license_class != "attribution-only"
            or copyleft
            or artifact_license != "attribution-only"
        ):
            return None
        return document
    except (KeyError, TypeError, ValueError, json.JSONDecodeError, UnicodeError):
        return None


def _valid_lineage(target_name: str, png_bytes: bytes, lineage_bytes: bytes) -> bool:
    """Validate the private exact-input lineage without exposing it publicly."""
    try:
        document = json.loads(lineage_bytes)
        if not isinstance(document, dict) or set(document) != {
            "schemaVersion",
            "artifact",
            "usedLayerPaths",
            "sources",
        }:
            return False
        if document.get("schemaVersion") != 1:
            return False
        artifact = document["artifact"]
        if not isinstance(artifact, dict) or set(artifact) != {"file", "sha256"}:
            return False
        if artifact.get("file") != target_name:
            return False
        if (
            not isinstance(artifact.get("sha256"), str)
            or re.fullmatch(r"[0-9a-f]{64}", artifact["sha256"]) is None
            or artifact["sha256"] != hashlib.sha256(png_bytes).hexdigest()
        ):
            return False
        used_paths = document.get("usedLayerPaths")
        if (
            not isinstance(used_paths, list)
            or not used_paths
            or any(not isinstance(path, str) or not path for path in used_paths)
        ):
            return False
        sources = document.get("sources")
        if not isinstance(sources, list) or not sources:
            return False
        for source in sources:
            if not isinstance(source, dict):
                return False
            selected = source.get("selectedArtifact")
            if not isinstance(selected, dict) or set(selected) != {"sha256", "byteLength"}:
                return False
            if re.fullmatch(r"[0-9a-f]{64}", str(selected.get("sha256", ""))) is None:
                return False
            if not isinstance(selected.get("byteLength"), int) or selected["byteLength"] < 1:
                return False
            definition = source.get("definitionArtifact")
            if definition is not None:
                if not isinstance(definition, dict) or set(definition) != {
                    "sha256",
                    "byteLength",
                }:
                    return False
                if re.fullmatch(r"[0-9a-f]{64}", str(definition.get("sha256", ""))) is None:
                    return False
                if (
                    not isinstance(definition.get("byteLength"), int)
                    or definition["byteLength"] < 1
                ):
                    return False
        return True
    except (AttributeError, KeyError, TypeError, ValueError, json.JSONDecodeError, UnicodeError):
        return False


def _valid_provenance(target: Path) -> dict | None:
    """Compatibility helper for readiness checks and focused tests."""
    try:
        return _parse_provenance(
            target.name,
            target.read_bytes(),
            target.with_suffix(".provenance.json").read_bytes(),
        )
    except (FileNotFoundError, OSError):
        return None


def _read_snapshot_unlocked(character_id: str) -> AvatarSnapshot | None:
    target = DATA / f"char-{character_id}.png"
    try:
        png_bytes = target.read_bytes()
        sidecar_bytes = target.with_suffix(".provenance.json").read_bytes()
        lineage_bytes = target.with_suffix(".lineage.json").read_bytes()
    except (FileNotFoundError, OSError):
        return None
    document = _parse_provenance(target.name, png_bytes, sidecar_bytes)
    return (
        AvatarSnapshot(target, png_bytes, document)
        if document is not None and _valid_lineage(target.name, png_bytes, lineage_bytes)
        else None
    )


def _derive_unlocked(character_id: str, appearance: dict) -> Path | None:
    with _render_slot():
        try:
            sheet, sheet_provenance, problems = build_sheet_with_provenance(appearance)
        except Exception as error:  # noqa: BLE001 — malformed input must not crash
            # Never log the appearance, selected stems, internal token, or request URL.
            print(f"derive raised {type(error).__name__}", flush=True)
            return None
        if sheet is None:
            print(f"derive rejected ({len(problems)} compositor problem(s))", flush=True)
            return None
        assert sheet_provenance is not None
        out = DATA / f"char-{character_id}.png"
        buffer = io.BytesIO()
        sheet.save(buffer, format="PNG")
        artifact_bytes = buffer.getvalue()
        document = provenance_document(out.name, artifact_bytes, sheet_provenance)
        document_bytes = (
            json.dumps(document, sort_keys=True, separators=(",", ":")) + "\n"
        ).encode()
        private_lineage = lineage_document(out.name, artifact_bytes, sheet_provenance)
        lineage_bytes = (
            json.dumps(private_lineage, sort_keys=True, separators=(",", ":")) + "\n"
        ).encode()

        # The private freshness hash is written last as the commit marker. A crash
        # between replacements leaves a digest-invalid bundle or missing marker;
        # readiness checks reject it and an authoritative GET rebuilds it.
        try:
            _atomic_write(out, artifact_bytes)
            _atomic_write(provenance_path(character_id), document_bytes)
            _atomic_write(out.with_suffix(".lineage.json"), lineage_bytes)
            _atomic_write(
                DATA / f"char-{character_id}.hash",
                appearance_hash(appearance).encode(),
            )
        except OSError as error:
            print(f"avatar cache write failed ({type(error).__name__})", flush=True)
            return None
        return out


def _moves_path(character_id: str) -> Path:
    return DATA / f"char-{character_id}-moves.png"


def _moves_mark(appearance: str) -> str:
    """What it was drawn from, and by which layout of the sheet."""
    return f"{appearance}-{MOVES_VERSION}"


def _read_moves_unlocked(character_id: str) -> tuple[bytes, dict] | None:
    """The sheet, if it was drawn from the appearance the walk sheet shows now."""
    target = _moves_path(character_id)
    try:
        want = (DATA / f"char-{character_id}.hash").read_text().strip()
        if target.with_suffix(".hash").read_text().strip() != _moves_mark(want):
            return None
        png_bytes = target.read_bytes()
        document = _parse_provenance(
            target.name, png_bytes, target.with_suffix(".provenance.json").read_bytes()
        )
        lineage_bytes = target.with_suffix(".lineage.json").read_bytes()
    except (OSError, UnicodeError):
        return None
    if document is None or not _valid_lineage(target.name, png_bytes, lineage_bytes):
        return None
    return png_bytes, document


def _bundle(name: str, sheet: Image.Image, sheet_provenance: dict) -> tuple[bytes, bytes, bytes]:
    buffer = io.BytesIO()
    sheet.save(buffer, format="PNG")
    png_bytes = buffer.getvalue()
    documents = (
        provenance_document(name, png_bytes, sheet_provenance),
        lineage_document(name, png_bytes, sheet_provenance),
    )
    provenance_bytes, lineage_bytes = (
        (json.dumps(document, sort_keys=True, separators=(",", ":")) + "\n").encode()
        for document in documents
    )
    return png_bytes, provenance_bytes, lineage_bytes


def ensure_moves(
    character_id: str, version: str | None = None, trusted_version: bool = False
) -> tuple[bytes, dict] | None:
    """The second sheet of a figure. It follows the walk sheet in everything: who may be
    seen, how fresh it is, and when it goes. None for figures that can only walk."""
    if not CHARACTER_ID_RE.fullmatch(character_id):
        return None
    with _character_lock(character_id):
        if ensure_avatar(character_id, version, trusted_version) is None:
            return None
        found = _read_moves_unlocked(character_id)
        if found is not None:
            return found
        fetched = fetch_appearance(character_id)
        if fetched.status != "found" or fetched.appearance is None:
            return None
        want = appearance_hash(fetched.appearance)
        target = _moves_path(character_id)
        try:
            # It changed since the walk sheet was drawn: that one comes first.
            if (DATA / f"char-{character_id}.hash").read_text().strip() != want:
                return None
        except (OSError, UnicodeError):
            return None
        with _render_slot():
            try:
                sheet, sheet_provenance, _problems = build_moves_with_provenance(fetched.appearance)
                if sheet is None or sheet_provenance is None:
                    return None
                png_bytes, provenance_bytes, lineage_bytes = _bundle(
                    target.name, sheet, sheet_provenance
                )
                _atomic_write(target, png_bytes)
                _atomic_write(target.with_suffix(".provenance.json"), provenance_bytes)
                _atomic_write(target.with_suffix(".lineage.json"), lineage_bytes)
                _atomic_write(target.with_suffix(".hash"), _moves_mark(want).encode())
            except Exception as error:  # noqa: BLE001 — it only means they don't move their arms
                print(f"moves raised {type(error).__name__}", flush=True)
                return None
        return _read_moves_unlocked(character_id)


@functools.lru_cache(maxsize=len(HELD))
def held_sheet(name: str) -> tuple[bytes, bytes]:
    """A weapon's sheet and its public provenance. There are a handful, so they stay in memory."""
    png_bytes, provenance_bytes, _lineage = _bundle(
        f"held-{name}.png", *build_held_with_provenance(name)
    )
    return png_bytes, provenance_bytes


def derive(character_id: str, appearance: dict) -> Path | None:
    if not CHARACTER_ID_RE.fullmatch(character_id):
        return None
    with _character_lock(character_id):
        result = _derive_unlocked(character_id, appearance)
        if result is not None:
            _set_validation_state(
                character_id,
                ValidationState(
                    "policy_unbound",
                    None,
                    # Eager payloads can race a policy commit. Keep the artifact,
                    # but require the first public read to bind it authoritatively.
                    time.monotonic(),
                ),
            )
        return result


def _is_authoritative_appearance_not_found(error: urllib.error.HTTPError) -> bool:
    """Recognize only the API's explicit missing-appearance response contract."""
    if error.code != 404:
        return False
    try:
        raw = error.read(MAX_APPEARANCE_ERROR_BYTES + 1)
        if len(raw) > MAX_APPEARANCE_ERROR_BYTES:
            return False
        payload = json.loads(raw)
    except Exception:  # noqa: BLE001 — malformed/transient error bodies are not authoritative
        return False
    return isinstance(payload, dict) and all(
        payload.get(field) == value for field, value in APPEARANCE_NOT_FOUND_FIELDS.items()
    )


def fetch_appearance(character_id: str) -> AppearanceFetch:
    if not CHARACTER_ID_RE.fullmatch(character_id):
        return AppearanceFetch("not_found")
    req = urllib.request.Request(
        f"{API}/internal/appearance/{character_id}",
        headers={"Authorization": INTERNAL_TOKEN},
    )
    try:
        with urllib.request.urlopen(req, timeout=API_TIMEOUT_SECONDS) as response:
            payload = json.load(response)
        appearance = payload.get("appearance") if isinstance(payload, dict) else None
        return (
            AppearanceFetch("found", appearance)
            if isinstance(appearance, dict)
            else AppearanceFetch("unavailable")
        )
    except urllib.error.HTTPError as error:
        try:
            authoritative_not_found = _is_authoritative_appearance_not_found(error)
        finally:
            error.close()
        if authoritative_not_found:
            return AppearanceFetch("not_found")
        print(f"fetch appearance failed ({type(error).__name__})", flush=True)
        return AppearanceFetch("unavailable")
    except Exception as error:  # noqa: BLE001 — best-effort self-heal
        # Exception strings can include the internal URL. Log only the class.
        print(f"fetch appearance failed ({type(error).__name__})", flush=True)
        return AppearanceFetch("unavailable")


def _delete_cache_unlocked(character_id: str) -> None:
    for suffix in BUNDLE_SUFFIXES:
        try:
            (DATA / f"char-{character_id}{suffix}").unlink(missing_ok=True)
            _moves_path(character_id).with_suffix(suffix).unlink(missing_ok=True)
        except OSError as error:
            print(f"avatar cache delete failed ({type(error).__name__})", flush=True)


def ensure_avatar(
    character_id: str,
    version: str | None = None,
    trusted_version: bool = False,
) -> AvatarSnapshot | None:
    # Freshness self-heal: re-derive when the cached PNG is MISSING or STALE
    # (its sidecar hash != the current appearance's). This is what makes a
    # saved appearance actually show up even if the eager on-save derive
    # failed. A bounded validation TTL avoids one API call per public GET. A
    # post-derive `?v=<updatedAt>` binds once to the freshly written cache.
    # Once a concrete numeric version is bound, arbitrary public query changes
    # cannot bypass the TTL and amplify calls to the internal appearance API.
    # A changed character-bound HMAC version is trusted to force an immediate
    # effective-policy refresh; a failed forced refresh never serves old pixels.
    # Outages retain only a valid provenance-bound cache. Authoritative 404s
    # tombstone and remove the cache instead of falling back indefinitely.
    if not CHARACTER_ID_RE.fullmatch(character_id):
        return None
    with _character_lock(character_id):
        while True:
            snapshot = _read_snapshot_unlocked(character_id)
            now = time.monotonic()
            state, policy_epoch = _get_validation_context(character_id)
            incoming_generation = _signed_cache_generation(version) if trusted_version else None
            state_generation = _signed_cache_generation(
                state.version if state is not None else None
            )
            trusted_refresh_required = trusted_version and (
                state is None
                or (
                    incoming_generation is not None
                    and (state_generation is None or incoming_generation > state_generation)
                )
            )
            # A disk snapshot without a live validation lease, an eager derive,
            # or a previously failed policy refresh is policy-unbound. It stays
            # fail-closed for every URL form until an authoritative fetch
            # succeeds; an untrusted/raw request cannot downgrade that state.
            strict_policy_refresh = (state is None and snapshot is not None) or (
                state is not None and state.status in {"policy_unavailable", "policy_unbound"}
            )
            fail_closed_refresh = trusted_refresh_required or strict_policy_refresh
            lease_version = (
                state.version
                if (
                    state is not None
                    and state_generation is not None
                    and (incoming_generation is None or state_generation > incoming_generation)
                )
                else version
            )
            version_requires_initial_binding = (
                version is not None and state is not None and state.version is None
            )
            version_requires_refresh = (
                trusted_refresh_required if trusted_version else version_requires_initial_binding
            )
            if state is not None and not version_requires_refresh and now < state.check_after:
                if state.status == "not_found":
                    return None
                if state.status == "policy_unavailable":
                    return None
                if state.status == "policy_unbound":
                    return None
                if state.status == "unavailable":
                    return snapshot
                if snapshot is not None:
                    return snapshot

            fetched = fetch_appearance(character_id)
            if fetched.status == "not_found":
                _delete_cache_unlocked(character_id)
                next_state = ValidationState(
                    "not_found",
                    lease_version,
                    now + CACHE_VALIDATION_TTL_SECONDS,
                )
                candidate = None
            elif fetched.status == "found" and fetched.appearance is not None:
                appearance = fetched.appearance
                want = appearance_hash(appearance)
                sidecar = DATA / f"char-{character_id}.hash"
                try:
                    have = sidecar.read_text().strip()
                except (FileNotFoundError, OSError, UnicodeError):
                    have = None
                current = snapshot is not None and have == want
                if not current:
                    try:
                        _derive_unlocked(character_id, appearance)
                    except BusyError:
                        pass
                    snapshot = _read_snapshot_unlocked(character_id)
                    try:
                        have = sidecar.read_text().strip()
                    except (FileNotFoundError, OSError, UnicodeError):
                        have = None
                    current = snapshot is not None and have == want
                next_state = ValidationState(
                    (
                        "found"
                        if current
                        else "policy_unavailable" if fail_closed_refresh else "unavailable"
                    ),
                    lease_version,
                    now + (CACHE_VALIDATION_TTL_SECONDS if current else BACKEND_RETRY_SECONDS),
                )
                candidate = snapshot if current or not fail_closed_refresh else None
            else:
                next_state = ValidationState(
                    "policy_unavailable" if fail_closed_refresh else "unavailable",
                    lease_version,
                    now + BACKEND_RETRY_SECONDS,
                )
                candidate = None if fail_closed_refresh else snapshot

            if _set_validation_state_at_epoch(character_id, next_state, policy_epoch):
                # A PNG without an exact digest-bound provenance sidecar is not
                # publishable, including during API outage fallback.
                return candidate
            # An authenticated policy commit crossed this fetch/render. Retry
            # under the new epoch so pre-commit work cannot restore a stale lease.


def cache_readiness(*, backfill: bool = False) -> dict:
    """Audit or backfill all legacy cache entries before provenance cutover."""
    DATA.mkdir(parents=True, exist_ok=True)
    ids = sorted(
        match.group(1)
        for path in DATA.glob("char-*.png")
        if (match := CHAR_RE.fullmatch(path.name)) is not None
    )
    failures: list[str] = []
    pruned: list[str] = []
    for character_id in ids:
        with _character_lock(character_id):
            if backfill:
                fetched = fetch_appearance(character_id)
                if fetched.status == "not_found":
                    # The api answered authoritatively: this character no longer
                    # exists. The serving path already self-heals exactly this
                    # condition by pruning (ensure_avatar), and the deploy gate
                    # must agree with it — character deletion is routine (NPC
                    # retirement deletes its character every time), so an
                    # orphaned cache entry is expected residue, not a
                    # deploy-fatal defect. "unavailable" still fails below: an
                    # unreachable api proves nothing about the character.
                    _delete_cache_unlocked(character_id)
                    pruned.append(character_id)
                    continue
                if fetched.status != "found" or fetched.appearance is None:
                    failures.append(character_id)
                    continue
                try:
                    if _derive_unlocked(character_id, fetched.appearance) is None:
                        failures.append(character_id)
                        continue
                except BusyError:
                    failures.append(character_id)
                    continue
            snapshot = _read_snapshot_unlocked(character_id)
            try:
                freshness = (DATA / f"char-{character_id}.hash").read_text().strip()
            except (FileNotFoundError, OSError, UnicodeError):
                freshness = ""
            if snapshot is None or re.fullmatch(r"[0-9a-f]{16}", freshness) is None:
                failures.append(character_id)
    return {
        "schemaVersion": 1,
        "mode": "backfill" if backfill else "check",
        "checked": len(ids),
        "ready": len(ids) - len(failures) - len(pruned),
        "pruned": pruned,
        "failures": failures,
    }


def service_readiness() -> dict:
    """Offline deploy gate for compositor assets, API catalog, and cache bundles."""
    failures: list[str] = []
    asset_report = compositor_readiness()
    failures.extend(f"assets:{failure}" for failure in asset_report["failures"])
    try:
        catalog = json.loads(CATALOG_PATH.read_bytes())
        if (
            not isinstance(catalog, dict)
            or not isinstance(catalog.get("items"), dict)
            or not catalog["items"]
        ):
            failures.append("catalog:invalid")
    except (OSError, UnicodeError, json.JSONDecodeError):
        failures.append("catalog:unavailable")
    try:
        cache_report = cache_readiness()
        if cache_report["failures"]:
            failures.append(f"cache:{len(cache_report['failures'])} invalid")
    except OSError:
        failures.append("cache:unavailable")
        cache_report = {"checked": 0, "ready": 0, "failures": []}
    return {
        "schemaVersion": 1,
        "ok": not failures,
        "assetFailures": asset_report["failures"],
        "catalogAvailable": not any(failure.startswith("catalog:") for failure in failures),
        "cache": cache_report,
        "failures": failures,
    }


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(REQUEST_TIMEOUT_SECONDS)

    def _send(
        self,
        code: int,
        body: bytes = b"",
        ctype: str = "text/plain",
        headers: dict[str, str] | None = None,
    ):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        if ctype in ("image/png", "application/json"):
            self.send_header("Cache-Control", "no-cache")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _require_internal(self) -> bool:
        if _authorized(self.headers.get("Authorization")):
            return True
        self._send(401, b"unauthorized")
        return False

    def _read_json_body(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as error:
            raise ValueError("invalid content length") from error
        if length < 0:
            raise ValueError("invalid content length")
        if length > MAX_REQUEST_BYTES:
            raise OverflowError("request too large")
        payload = json.loads(self.rfile.read(length) or b"{}")
        if not isinstance(payload, dict):
            raise ValueError("request must be an object")
        return payload

    @staticmethod
    def _public_version(
        url: urllib.parse.SplitResult, character_id: str
    ) -> tuple[str | None, bool]:
        try:
            value = (urllib.parse.parse_qs(url.query, max_num_fields=20).get("v") or [None])[0]
        except ValueError:
            return None, False
        if not isinstance(value, str):
            return None, False
        if re.fullmatch(r"[0-9]{1,20}", value):
            return value, False
        signed = SIGNED_CACHE_VERSION_RE.fullmatch(value)
        if signed is None or not INTERNAL_TOKEN:
            return None, False
        generation, digest, signature = signed.groups()
        cache_key = f"avatar-effective-v1-{digest}"
        expected = hmac.new(
            INTERNAL_TOKEN.encode(),
            f"avatar-cache-url-v2\0{character_id}\0{generation}\0{cache_key}".encode(),
            hashlib.sha256,
        ).hexdigest()
        return (value, True) if hmac.compare_digest(signature, expected) else (None, False)

    def _serve_public_avatar(self, url: urllib.parse.SplitResult):
        name = url.path.lstrip("/")
        provenance_match = CHAR_PROVENANCE_RE.match(name)
        if provenance_match:
            character_id = provenance_match.group(1)
            version, trusted_version = self._public_version(url, character_id)
            snapshot = ensure_avatar(character_id, version, trusted_version)
            if snapshot is None:
                return self._send(404, b"no avatar provenance")
            body = (
                json.dumps(snapshot.provenance, sort_keys=True, separators=(",", ":")) + "\n"
            ).encode()
            return self._send(200, body, "application/json")
        held = HELD_RE.match(name)
        if held:
            if held.group(1) not in HELD:
                return self._send(404, b"not found")
            try:
                png_bytes, provenance_bytes = held_sheet(held.group(1))
            except (OSError, ValueError):
                return self._send(404, b"no such art")
            if held.group(2) != ".png":
                return self._send(200, provenance_bytes, "application/json")
            return self._send_artifact(Path(name).stem, png_bytes)
        moves = CHAR_MOVES_RE.match(name)
        if moves:
            character_id = moves.group(1)
            version, trusted_version = self._public_version(url, character_id)
            try:
                found = ensure_moves(character_id, version, trusted_version)
            except BusyError:
                return self._send(503, b"renderer busy")
            if found is None:
                return self._send(404, b"no moves")
            png_bytes, document = found
            if moves.group(2) != ".png":
                body = (json.dumps(document, sort_keys=True, separators=(",", ":")) + "\n").encode()
                return self._send(200, body, "application/json")
            return self._send_artifact(Path(name).stem, png_bytes)
        preview = CHAR_PREVIEW_RE.match(name)
        if preview:
            character_id = preview.group(1)
            version, trusted_version = self._public_version(url, character_id)
            snapshot = ensure_avatar(character_id, version, trusted_version)
            if snapshot is None:
                return self._send(404, b"no avatar")
            try:
                with Image.open(io.BytesIO(snapshot.png_bytes)) as source:
                    sheet = source.convert("RGBA")
                frame = crop_woka_down_frame(sheet)
                buf = io.BytesIO()
                frame.save(buf, format="PNG")
            except OSError:
                return self._send(404, b"no avatar")
            return self._send(200, buf.getvalue(), "image/png")
        avatar_match = CHAR_RE.match(name)
        if not avatar_match:
            return self._send(404, b"not found")
        character_id = avatar_match.group(1)
        version, trusted_version = self._public_version(url, character_id)
        snapshot = ensure_avatar(character_id, version, trusted_version)
        if snapshot is None:
            return self._send(404, b"no avatar")
        return self._send_artifact(snapshot.path.stem, snapshot.png_bytes)

    def _send_artifact(self, stem: str, png_bytes: bytes):
        link = f'<{stem}.provenance.json>; rel="describedby"; type="application/json"'
        return self._send(200, png_bytes, "image/png", {"Link": link})

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        path = url.path
        if path == "/healthz":
            return self._send(200, b'{"ok":true}', "application/json")
        if path == "/readyz":
            if not self._require_internal():
                return None
            report = service_readiness()
            body = json.dumps({"ok": report["ok"]}, separators=(",", ":")).encode()
            return self._send(200 if report["ok"] else 503, body, "application/json")
        if path == "/item-preview":
            if not self._require_internal():
                return None
            qs = urllib.parse.parse_qs(url.query)
            stem = (qs.get("stem") or [""])[0]
            body = (qs.get("bodyType") or ["male"])[0]
            color = (qs.get("color") or [""])[0]
            skin = (qs.get("skinTint") or ["light"])[0]
            size_raw = (qs.get("size") or ["44"])[0]
            try:
                size = max(24, min(96, int(size_raw)))
            except ValueError:
                size = 44
            # match_body_color items are driven by skin tint, not an independent variant.
            try:
                with _render_slot():
                    thumb = build_item_thumb(stem, body, color or skin, size)
                if thumb is None:
                    return self._send(404, b"no preview")
                buf = io.BytesIO()
                thumb.save(buf, format="PNG")
                return self._send(200, buf.getvalue(), "image/png")
            except BusyError:
                return self._send(503, b"renderer busy")
            except Exception:  # noqa: BLE001 — validated input must still fail safely
                return self._send(404, b"no preview")
        # A town filling up asks for many figures at once, and a browser asks for each only once.
        if not _PUBLIC_GET_SLOTS.acquire(timeout=PUBLIC_GET_WAIT_SECONDS):
            return self._send(503, b"avatar readers busy")
        try:
            return self._serve_public_avatar(url)
        finally:
            _PUBLIC_GET_SLOTS.release()

    def do_POST(self):
        if self.path == "/invalidate-policy":
            if not self._require_internal():
                return None
            invalidated = invalidate_policy_cache()
            return self._send(
                200,
                json.dumps({"ok": True, "invalidated": invalidated}).encode(),
                "application/json",
            )
        if self.path == "/derive":
            if not self._require_internal():
                return None
            try:
                payload = self._read_json_body()
                cid, appearance = payload["characterId"], payload["appearance"]
            except OverflowError:
                return self._send(413, b"request too large")
            except Exception:  # noqa: BLE001
                return self._send(400, b"bad request")
            if not isinstance(cid, str) or not CHARACTER_ID_RE.fullmatch(cid):
                return self._send(400, b"bad request")
            try:
                result = derive(cid, appearance)
            except BusyError:
                return self._send(503, b"renderer busy")
            if result is None:
                return self._send(422, b"derive failed")
            return self._send(200, b'{"ok":true}', "application/json")
        if self.path == "/preview":
            if not self._require_internal():
                return None
            # Stateless live preview: composite the current (unsaved) appearance
            # and return the PNG bytes. NO DB write, NO cache file, NO sidecar —
            # the editor hits this on every selection change; only Save persists.
            try:
                appearance = self._read_json_body()["appearance"]
            except OverflowError:
                return self._send(413, b"request too large")
            except Exception:  # noqa: BLE001
                return self._send(400, b"bad request")
            try:
                with _render_slot():
                    sheet, _paths, _sa, problems = build_sheet(appearance)
                if sheet is None:
                    print(
                        f"preview rejected ({len(problems)} compositor problem(s))",
                        flush=True,
                    )
                    return self._send(422, b"preview failed")
                buf = io.BytesIO()
                sheet.save(buf, format="PNG")
                return self._send(200, buf.getvalue(), "image/png")
            except BusyError:
                return self._send(503, b"renderer busy")
            except Exception as error:  # noqa: BLE001 — bad payload => 422, not a crash
                print(f"preview raised {type(error).__name__}", flush=True)
                return self._send(422, b"preview failed")
        return self._send(404, b"not found")

    def log_message(self, *_args):
        pass  # quiet — access logs add nothing over the api's


class AvatarHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    block_on_close = False
    request_queue_size = 64


if __name__ == "__main__":
    DATA.mkdir(parents=True, exist_ok=True)
    if not INTERNAL_TOKEN:
        raise SystemExit("AVATAR_INTERNAL_TOKEN is required")
    if len(sys.argv) == 2 and sys.argv[1] in (
        "--check-cache",
        "--backfill-cache",
        "--preflight",
    ):
        report = (
            service_readiness()
            if sys.argv[1] == "--preflight"
            else cache_readiness(backfill=sys.argv[1] == "--backfill-cache")
        )
        print(json.dumps(report, sort_keys=True))
        raise SystemExit(0 if not report["failures"] else 1)
    print(
        f"avatar derive service on :{PORT} (data={DATA}, assets={os.environ.get('LPC_ASSETS_ROOT')})",
        flush=True,
    )
    AvatarHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
