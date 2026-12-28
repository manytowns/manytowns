#!/usr/bin/env python3
"""Focused tests for dynamic-avatar provenance persistence and serving.

Run from the repository root:
    python3 services/avatar/test_server.py
"""

import contextlib
import hashlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from PIL import Image


MODULE_PATH = Path(__file__).with_name("server.py")
SPEC = importlib.util.spec_from_file_location("avatar_server_under_test", MODULE_PATH)
assert SPEC is not None and SPEC.loader is not None
avatar_server = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(avatar_server)

CHARACTER_ID = "12345678-1234-1234-1234-123456789abc"
AUTHORITATIVE_NOT_FOUND_RESPONSE = {
    "status": "error",
    "type": "error",
    "code": "NOT_FOUND",
    "title": "ERROR",
    "subtitle": "",
    "details": "No appearance for character",
}


def sheet_provenance() -> dict:
    return {
        "licenseClass": "share-alike",
        "shareAlike": True,
        "artifactLicense": "CC-BY-SA 3.0",
        "electedLicenses": ["CC-BY-SA 3.0"],
        "usedLayerPaths": ["body/bodies/muscular/walk/light.png"],
        "changeStatement": "Test transformation statement.",
        "sources": [
            {
                "selectedPath": "body/bodies/muscular/walk/light.png",
                "selectedArtifact": {"sha256": "1" * 64, "byteLength": 123},
                "definition": "sheet_definitions/body.json",
                "definitionArtifact": {"sha256": "2" * 64, "byteLength": 456},
                "zPosition": 10,
                "creditSelector": "body/bodies/muscular",
                "credits": [
                    {
                        "file": "body/bodies/muscular",
                        "notes": "test",
                        "authors": ["Test Artist"],
                        "licenses": ["CC-BY-SA 3.0"],
                        "urls": ["https://example.test/source"],
                        "electedLicense": "CC-BY-SA 3.0",
                    }
                ],
                "forcesShareAlike": True,
            }
        ],
    }


class AvatarProvenanceTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.original_data = avatar_server.DATA
        self.original_internal_token = avatar_server.INTERNAL_TOKEN
        avatar_server.DATA = Path(self.temporary.name)
        avatar_server.INTERNAL_TOKEN = "test-avatar-internal-token"
        with avatar_server._VALIDATION_CACHE_LOCK:
            avatar_server._VALIDATION_CACHE.clear()
        self.addCleanup(setattr, avatar_server, "DATA", self.original_data)
        self.addCleanup(
            setattr,
            avatar_server,
            "INTERNAL_TOKEN",
            self.original_internal_token,
        )
        self.sheet = Image.new(
            "RGBA",
            (3 * avatar_server.OUT_FRAME, 4 * avatar_server.OUT_FRAME),
            (20, 30, 40, 255),
        )

    def clear_validation_cache(self) -> None:
        with avatar_server._VALIDATION_CACHE_LOCK:
            avatar_server._VALIDATION_CACHE.clear()

    def appearance_http_error(
        self, payload: dict | str, status: int = 404
    ) -> urllib.error.HTTPError:
        body = json.dumps(payload).encode() if isinstance(payload, dict) else payload.encode()
        return urllib.error.HTTPError(
            f"{avatar_server.API}/internal/appearance/{CHARACTER_ID}",
            status,
            "Upstream Error",
            {"content-type": "application/json"},
            io.BytesIO(body),
        )

    def test_fetch_appearance_uses_only_the_avatar_internal_token(self) -> None:
        response = io.BytesIO(
            json.dumps({"appearance": {"body_type": "muscular", "layers": {}}}).encode()
        )
        with mock.patch.object(
            avatar_server.urllib.request,
            "urlopen",
            return_value=response,
        ) as urlopen:
            result = avatar_server.fetch_appearance(CHARACTER_ID)

        self.assertEqual(result.status, "found")
        request = urlopen.call_args.args[0]
        self.assertEqual(request.get_header("Authorization"), avatar_server.INTERNAL_TOKEN)

    def test_admin_token_alone_cannot_start_the_service(self) -> None:
        env = os.environ.copy()
        env.pop("AVATAR_INTERNAL_TOKEN", None)
        env["ADMIN_API_TOKEN"] = "test-admin-token-that-must-not-be-reused"
        env["AVATAR_DATA"] = self.temporary.name
        result = subprocess.run(
            [sys.executable, str(MODULE_PATH), "--preflight"],
            env=env,
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("AVATAR_INTERNAL_TOKEN is required", result.stderr)
        self.assertNotIn(env["ADMIN_API_TOKEN"], result.stderr)

    def test_freshness_hash_is_bound_to_the_native_render_schema(self) -> None:
        appearance = {"body_type": "muscular", "layers": {}}
        legacy = hashlib.sha256(
            json.dumps(appearance, sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()[:16]

        self.assertEqual(avatar_server.AVATAR_RENDER_SCHEMA, "native-woka-64px-v1")
        self.assertNotEqual(avatar_server.appearance_hash(appearance), legacy)

    def start_server(self) -> ThreadingHTTPServer:
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), avatar_server.Handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        return httpd

    def derive(self, appearance: dict | None = None) -> Path:
        with mock.patch.object(
            avatar_server,
            "build_sheet_with_provenance",
            return_value=(self.sheet, sheet_provenance(), []),
        ):
            result = avatar_server.derive(
                CHARACTER_ID,
                appearance or {"body_type": "muscular", "secret-stem": "do-not-persist"},
            )
        self.assertIsNotNone(result)
        return result

    def test_moves_are_drawn_once_and_go_with_the_figure(self) -> None:
        appearance = {"body_type": "muscular", "layers": {}}
        self.derive(appearance)
        moves = Image.new("RGBA", (832, 1600), (9, 9, 9, 255))
        port = self.start_server().server_address[1]
        base = f"http://127.0.0.1:{port}/char-{CHARACTER_ID}-moves"
        found = avatar_server.AppearanceFetch("found", appearance)
        with (
            mock.patch.object(avatar_server, "fetch_appearance", return_value=found),
            mock.patch.object(
                avatar_server,
                "build_moves_with_provenance",
                return_value=(moves, sheet_provenance(), []),
            ) as build,
        ):
            for _ in range(2):
                with urllib.request.urlopen(f"{base}.png", timeout=5) as response:
                    self.assertEqual(Image.open(io.BytesIO(response.read())).size, moves.size)
                    self.assertIn(f"char-{CHARACTER_ID}-moves.provenance.json", response.headers["Link"])
            with urllib.request.urlopen(f"{base}.provenance.json", timeout=5) as response:
                document = json.loads(response.read())
            self.assertEqual(document["artifact"]["file"], f"char-{CHARACTER_ID}-moves.png")
            self.assertNotIn("sources", document)
            self.assertEqual(build.call_count, 1)
            # Another outfit, so the old swing no longer matches.
            changed = {"body_type": "male", "layers": {}}
            self.derive(changed)
            found = avatar_server.AppearanceFetch("found", changed)
            avatar_server.fetch_appearance.return_value = found
            with urllib.request.urlopen(f"{base}.png", timeout=5):
                self.assertEqual(build.call_count, 2)
            # One that was kept from before the layout changed.
            with mock.patch.object(avatar_server, "MOVES_VERSION", avatar_server.MOVES_VERSION + 1):
                with urllib.request.urlopen(f"{base}.png", timeout=5):
                    self.assertEqual(build.call_count, 3)
        avatar_server._delete_cache_unlocked(CHARACTER_ID)
        self.assertEqual(list(avatar_server.DATA.glob(f"char-{CHARACTER_ID}*")), [])

    def test_a_figure_that_only_walks_has_no_moves_and_nothing_is_kept(self) -> None:
        appearance = {"marker_body": "drawn_figure_haze"}
        self.derive(appearance)
        port = self.start_server().server_address[1]
        found = avatar_server.AppearanceFetch("found", appearance)
        with (
            mock.patch.object(avatar_server, "fetch_appearance", return_value=found),
            self.assertRaises(urllib.error.HTTPError) as refused,
        ):
            urllib.request.urlopen(
                f"http://127.0.0.1:{port}/char-{CHARACTER_ID}-moves.png", timeout=5
            )
        self.assertEqual(refused.exception.code, 404)
        self.assertEqual(list(avatar_server.DATA.glob("*-moves*")), [])

    def test_only_listed_weapons_are_served(self) -> None:
        port = self.start_server().server_address[1]
        with self.assertRaises(urllib.error.HTTPError) as refused:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/held-rocket.png", timeout=5)
        self.assertEqual(refused.exception.code, 404)

    def test_derive_writes_digest_bound_public_provenance_without_appearance(self) -> None:
        target = self.derive()
        sidecar = avatar_server.provenance_path(CHARACTER_ID)
        document = json.loads(sidecar.read_text())

        self.assertEqual(document, avatar_server._valid_provenance(target))
        self.assertEqual(document["artifact"]["file"], target.name)
        self.assertTrue(document["shareAlike"])
        self.assertNotIn("sources", document)
        self.assertNotIn("selectedPath", sidecar.read_text())
        self.assertNotIn("definition", sidecar.read_text())
        self.assertNotIn("secret-stem", sidecar.read_text())
        self.assertNotIn("body_type", sidecar.read_text())
        lineage = json.loads(target.with_suffix(".lineage.json").read_text())
        self.assertEqual(lineage["sources"][0]["selectedArtifact"]["sha256"], "1" * 64)
        self.assertTrue((avatar_server.DATA / f"char-{CHARACTER_ID}.hash").exists())

        target.write_bytes(target.read_bytes() + b"tampered")
        self.assertIsNone(avatar_server._valid_provenance(target))

    def test_public_provenance_rejects_nested_smuggling_and_license_inconsistency(self) -> None:
        target = self.derive()
        png_bytes = target.read_bytes()
        base = json.loads(target.with_suffix(".provenance.json").read_text())

        def rejected(mutator) -> None:
            document = json.loads(json.dumps(base))
            mutator(document)
            self.assertIsNone(
                avatar_server._parse_provenance(
                    target.name,
                    png_bytes,
                    json.dumps(document).encode(),
                )
            )

        rejected(lambda document: document["artifact"].update(selectedPath="private/body.png"))
        rejected(lambda document: document["attributions"][0].update(authors=[{"x": 1}]))
        rejected(lambda document: document["attributions"][0].update(urls=["/relative"]))
        rejected(lambda document: document["attributions"][0].update(licenses=["unknown"]))
        rejected(lambda document: document["attributions"][0].update(electedLicense="CC-BY 4.0"))
        rejected(lambda document: document.update(shareAlike=False))
        rejected(lambda document: document["attributions"][0].update(notes={"path": "x"}))

    def test_unbound_cached_png_is_not_served_during_api_outage(self) -> None:
        target = avatar_server.DATA / f"char-{CHARACTER_ID}.png"
        target.write_bytes(b"unbound")
        with mock.patch.object(
            avatar_server,
            "fetch_appearance",
            return_value=avatar_server.AppearanceFetch("unavailable"),
        ):
            self.assertIsNone(avatar_server.ensure_avatar(CHARACTER_ID))

    def test_malformed_private_lineage_is_invalid_instead_of_crashing_public_read(self) -> None:
        target = self.derive()
        lineage = target.with_suffix(".lineage.json")
        document = json.loads(lineage.read_text())
        document["sources"] = [[]]
        lineage.write_text(json.dumps(document))
        self.clear_validation_cache()
        with mock.patch.object(
            avatar_server,
            "fetch_appearance",
            return_value=avatar_server.AppearanceFetch("unavailable"),
        ):
            self.assertIsNone(avatar_server.ensure_avatar(CHARACTER_ID))

    def test_policy_unbound_cached_png_is_not_served_during_api_outage(self) -> None:
        target = self.derive()
        self.clear_validation_cache()
        with mock.patch.object(
            avatar_server,
            "fetch_appearance",
            return_value=avatar_server.AppearanceFetch("unavailable"),
        ):
            snapshot = avatar_server.ensure_avatar(CHARACTER_ID)
        self.assertIsNone(snapshot)
        self.assertTrue(target.is_file())
        self.assertEqual(
            avatar_server._get_validation_state(CHARACTER_ID).status,
            "policy_unavailable",
        )

    def test_authoritatively_bound_cached_png_remains_available_during_later_outage(
        self,
    ) -> None:
        appearance = {"body_type": "muscular", "layers": {}}
        target = self.derive(appearance)
        with mock.patch.object(
            avatar_server,
            "fetch_appearance",
            return_value=avatar_server.AppearanceFetch("found", appearance),
        ):
            self.assertIsNotNone(avatar_server.ensure_avatar(CHARACTER_ID))
        state = avatar_server._get_validation_state(CHARACTER_ID)
        avatar_server._set_validation_state(
            CHARACTER_ID,
            avatar_server.ValidationState(state.status, state.version, 0.0),
        )

        with mock.patch.object(
            avatar_server,
            "fetch_appearance",
            return_value=avatar_server.AppearanceFetch("unavailable"),
        ):
            snapshot = avatar_server.ensure_avatar(CHARACTER_ID)

        self.assertIsNotNone(snapshot)
        self.assertEqual(snapshot.path, target)
        self.assertEqual(snapshot.png_bytes, target.read_bytes())

    def test_cache_first_validation_binds_once_and_rejects_version_cache_bypass(self) -> None:
        appearance = {"body_type": "muscular", "layers": {}}
        self.derive(appearance)
        fetch = mock.Mock(return_value=avatar_server.AppearanceFetch("found", appearance))
        with mock.patch.object(avatar_server, "fetch_appearance", fetch):
            self.assertIsNotNone(avatar_server.ensure_avatar(CHARACTER_ID, "100"))
            self.assertIsNotNone(avatar_server.ensure_avatar(CHARACTER_ID, "100"))
            self.assertIsNotNone(avatar_server.ensure_avatar(CHARACTER_ID, "101"))
            self.assertIsNotNone(avatar_server.ensure_avatar(CHARACTER_ID, "102"))
            self.derive(appearance)
            self.assertIsNotNone(avatar_server.ensure_avatar(CHARACTER_ID, "103"))
        self.assertEqual(fetch.call_count, 2)

    def test_unrecognized_404_retains_cache_without_logging_body_or_token(self) -> None:
        appearance = {"body_type": "muscular", "layers": {}}
        target = self.derive(appearance)
        with mock.patch.object(
            avatar_server,
            "fetch_appearance",
            return_value=avatar_server.AppearanceFetch("found", appearance),
        ):
            self.assertIsNotNone(avatar_server.ensure_avatar(CHARACTER_ID))
        paths = (
            target,
            target.with_suffix(".provenance.json"),
            target.with_suffix(".lineage.json"),
            avatar_server.DATA / f"char-{CHARACTER_ID}.hash",
        )
        before = {path: path.read_bytes() for path in paths}
        state = avatar_server._get_validation_state(CHARACTER_ID)
        avatar_server._set_validation_state(
            CHARACTER_ID,
            avatar_server.ValidationState(state.status, state.version, 0.0),
        )
        response_secret = "proxy-response-secret-do-not-log"
        output = io.StringIO()
        with (
            mock.patch.object(
                avatar_server.urllib.request,
                "urlopen",
                side_effect=self.appearance_http_error(
                    {
                        "code": "NOT_FOUND",
                        "details": "No appearance for character",
                        "proxyTrace": response_secret,
                    }
                ),
            ),
            contextlib.redirect_stdout(output),
        ):
            snapshot = avatar_server.ensure_avatar(CHARACTER_ID, "200")

        self.assertIsNotNone(snapshot)
        self.assertEqual(snapshot.path, target)
        self.assertEqual({path: path.read_bytes() for path in paths}, before)
        self.assertIn("fetch appearance failed (HTTPError)", output.getvalue())
        self.assertNotIn(response_secret, output.getvalue())
        self.assertNotIn(avatar_server.INTERNAL_TOKEN, output.getvalue())

    def test_transient_http_and_timeout_errors_retain_complete_cache(self) -> None:
        appearance = {"body_type": "muscular", "layers": {}}
        target = self.derive(appearance)
        with mock.patch.object(
            avatar_server,
            "fetch_appearance",
            return_value=avatar_server.AppearanceFetch("found", appearance),
        ):
            self.assertIsNotNone(avatar_server.ensure_avatar(CHARACTER_ID))
        paths = (
            target,
            target.with_suffix(".provenance.json"),
            target.with_suffix(".lineage.json"),
            avatar_server.DATA / f"char-{CHARACTER_ID}.hash",
        )
        before = {path: path.read_bytes() for path in paths}
        cases = (
            (
                "bad gateway",
                self.appearance_http_error(
                    {"error": "transient gateway failure"},
                    status=502,
                ),
                "HTTPError",
            ),
            (
                "timeout",
                TimeoutError("transient timeout detail must not be logged"),
                "TimeoutError",
            ),
        )

        for index, (name, error, error_type) in enumerate(cases):
            with self.subTest(name=name):
                state = avatar_server._get_validation_state(CHARACTER_ID)
                avatar_server._set_validation_state(
                    CHARACTER_ID,
                    avatar_server.ValidationState("found", state.version, 0.0),
                )
                output = io.StringIO()
                with (
                    mock.patch.object(
                        avatar_server.urllib.request,
                        "urlopen",
                        side_effect=error,
                    ),
                    contextlib.redirect_stdout(output),
                ):
                    snapshot = avatar_server.ensure_avatar(CHARACTER_ID, f"transient-{index}")

                self.assertIsNotNone(snapshot)
                self.assertEqual(snapshot.path, target)
                self.assertEqual({path: path.read_bytes() for path in paths}, before)
                self.assertIn(f"fetch appearance failed ({error_type})", output.getvalue())
                self.assertNotIn("transient gateway failure", output.getvalue())
                self.assertNotIn("transient timeout detail", output.getvalue())
                self.assertNotIn(avatar_server.INTERNAL_TOKEN, output.getvalue())

    def test_authoritative_not_found_response_deletes_complete_cache(self) -> None:
        target = self.derive()
        paths = (
            target,
            target.with_suffix(".provenance.json"),
            target.with_suffix(".lineage.json"),
            avatar_server.DATA / f"char-{CHARACTER_ID}.hash",
        )
        self.clear_validation_cache()
        output = io.StringIO()
        with (
            mock.patch.object(
                avatar_server.urllib.request,
                "urlopen",
                side_effect=self.appearance_http_error(AUTHORITATIVE_NOT_FOUND_RESPONSE),
            ),
            contextlib.redirect_stdout(output),
        ):
            self.assertIsNone(avatar_server.ensure_avatar(CHARACTER_ID, "201"))

        self.assertTrue(all(not path.exists() for path in paths))
        self.assertNotIn(avatar_server.INTERNAL_TOKEN, output.getvalue())
        self.assertNotIn("No appearance for character", output.getvalue())

    def test_validation_cache_evicts_oldest_entry_at_bound(self) -> None:
        with mock.patch.object(avatar_server, "MAX_VALIDATION_CACHE_ENTRIES", 2):
            for index in range(3):
                avatar_server._set_validation_state(
                    f"id-{index}",
                    avatar_server.ValidationState("unavailable", None, 1.0),
                )
        self.assertEqual(list(avatar_server._VALIDATION_CACHE), ["id-1", "id-2"])

    def test_invalid_character_id_cannot_escape_cache_root(self) -> None:
        self.assertIsNone(avatar_server.derive("../not-a-uuid", {}))
        self.assertEqual(list(avatar_server.DATA.iterdir()), [])

    def test_rejection_log_does_not_include_appearance_problem_text(self) -> None:
        output = io.StringIO()
        with mock.patch.object(
            avatar_server,
            "build_sheet_with_provenance",
            return_value=(None, None, ["hair:secret-selection"]),
        ):
            with contextlib.redirect_stdout(output):
                self.assertIsNone(avatar_server.derive(CHARACTER_ID, {"secret": "appearance"}))
        self.assertNotIn("secret", output.getvalue())
        self.assertIn("1 compositor problem", output.getvalue())

    def test_provenance_endpoint_serves_only_digest_valid_sidecar(self) -> None:
        appearance = {"body_type": "muscular", "layers": {}}
        target = self.derive(appearance)
        with mock.patch.object(
            avatar_server,
            "fetch_appearance",
            return_value=avatar_server.AppearanceFetch("found", appearance),
        ):
            self.assertIsNotNone(avatar_server.ensure_avatar(CHARACTER_ID))
        httpd = self.start_server()
        url = f"http://127.0.0.1:{httpd.server_port}/char-{CHARACTER_ID}.provenance.json"
        with mock.patch.object(
            avatar_server,
            "fetch_appearance",
            return_value=avatar_server.AppearanceFetch("unavailable"),
        ):
            with urllib.request.urlopen(url) as response:
                document = json.load(response)
                self.assertEqual(response.headers.get_content_type(), "application/json")
                self.assertEqual(document["artifact"]["file"], target.name)

            target.write_bytes(target.read_bytes() + b"tampered")
            with self.assertRaises(urllib.error.HTTPError) as rejected:
                urllib.request.urlopen(url)
            self.assertEqual(rejected.exception.code, 404)

    def test_internal_render_endpoints_require_exact_token(self) -> None:
        httpd = self.start_server()
        base = f"http://127.0.0.1:{httpd.server_port}"
        body = json.dumps({"characterId": CHARACTER_ID, "appearance": {}}).encode()
        for token in (None, "wrong-token"):
            headers = {"content-type": "application/json"}
            if token is not None:
                headers["authorization"] = token
            request = urllib.request.Request(
                f"{base}/derive",
                data=body,
                method="POST",
                headers=headers,
            )
            with self.assertRaises(urllib.error.HTTPError) as rejected:
                urllib.request.urlopen(request)
            self.assertEqual(rejected.exception.code, 401)

        for token in (None, "wrong-token"):
            headers = {} if token is None else {"authorization": token}
            request = urllib.request.Request(
                f"{base}/invalidate-policy",
                data=b"",
                method="POST",
                headers=headers,
            )
            with self.assertRaises(urllib.error.HTTPError) as rejected:
                urllib.request.urlopen(request)
            self.assertEqual(rejected.exception.code, 401)

        request = urllib.request.Request(f"{base}/item-preview?stem=body")
        with self.assertRaises(urllib.error.HTTPError) as rejected:
            urllib.request.urlopen(request)
        self.assertEqual(rejected.exception.code, 401)

    def test_authenticated_policy_invalidation_forces_the_next_effective_refresh(self) -> None:
        target = self.derive()
        old_png = target.read_bytes()
        self.assertIsNotNone(avatar_server._get_validation_state(CHARACTER_ID))
        httpd = self.start_server()
        request = urllib.request.Request(
            f"http://127.0.0.1:{httpd.server_port}/invalidate-policy",
            data=b"",
            method="POST",
            headers={"authorization": avatar_server.INTERNAL_TOKEN},
        )
        with urllib.request.urlopen(request) as response:
            payload = json.load(response)
        self.assertEqual(payload, {"ok": True, "invalidated": 1})
        self.assertIsNone(avatar_server._get_validation_state(CHARACTER_ID))
        self.assertTrue(target.is_file())

        # Simulate an eager derive that started before the policy commit but
        # reached the avatar service after invalidation completed.
        self.derive()
        self.assertIsNotNone(avatar_server._get_validation_state(CHARACTER_ID))

        effective_appearance = {
            "body_type": "muscular",
            "layers": {"cape": {"name": "policy-fallback", "color": "black"}},
        }
        replacement_sheet = Image.new(
            "RGBA",
            (3 * avatar_server.OUT_FRAME, 4 * avatar_server.OUT_FRAME),
            (90, 80, 70, 255),
        )
        fetch = mock.Mock(return_value=avatar_server.AppearanceFetch("found", effective_appearance))
        build = mock.Mock(return_value=(replacement_sheet, sheet_provenance(), []))
        with (
            mock.patch.object(avatar_server, "fetch_appearance", fetch),
            mock.patch.object(avatar_server, "build_sheet_with_provenance", build),
        ):
            refreshed = avatar_server.ensure_avatar(
                CHARACTER_ID,
                "avatar-signed-v2-1700000000000001-" + "b" * 64 + "-" + "c" * 64,
                trusted_version=True,
            )

        self.assertIsNotNone(refreshed)
        fetch.assert_called_once_with(CHARACTER_ID)
        build.assert_called_once_with(effective_appearance)
        self.assertNotEqual(refreshed.png_bytes, old_png)
        self.assertEqual(
            (avatar_server.DATA / f"char-{CHARACTER_ID}.hash").read_text(),
            avatar_server.appearance_hash(effective_appearance),
        )

    def test_invalidation_fences_an_in_flight_lazy_resolution(self) -> None:
        old_appearance = {"body_type": "muscular", "layers": {}}
        new_appearance = {
            "body_type": "muscular",
            "layers": {"cape": {"name": "effective-cape", "color": "black"}},
        }
        self.derive(old_appearance)
        self.clear_validation_cache()
        fetch_started = threading.Event()
        release_first_fetch = threading.Event()
        fetch_count = 0

        def fetch_effective(_character_id: str) -> avatar_server.AppearanceFetch:
            nonlocal fetch_count
            fetch_count += 1
            if fetch_count == 1:
                fetch_started.set()
                self.assertTrue(release_first_fetch.wait(timeout=2))
                return avatar_server.AppearanceFetch("found", old_appearance)
            return avatar_server.AppearanceFetch("found", new_appearance)

        replacement_sheet = Image.new(
            "RGBA",
            (3 * avatar_server.OUT_FRAME, 4 * avatar_server.OUT_FRAME),
            (100, 110, 120, 255),
        )
        result: list[avatar_server.AvatarSnapshot | None] = []
        with (
            mock.patch.object(avatar_server, "fetch_appearance", side_effect=fetch_effective),
            mock.patch.object(
                avatar_server,
                "build_sheet_with_provenance",
                return_value=(replacement_sheet, sheet_provenance(), []),
            ),
        ):
            worker = threading.Thread(
                target=lambda: result.append(avatar_server.ensure_avatar(CHARACTER_ID))
            )
            worker.start()
            self.assertTrue(fetch_started.wait(timeout=2))
            avatar_server.invalidate_policy_cache()
            release_first_fetch.set()
            worker.join(timeout=3)

        self.assertFalse(worker.is_alive())
        self.assertEqual(fetch_count, 2)
        self.assertIsNotNone(result[0])
        self.assertEqual(
            (avatar_server.DATA / f"char-{CHARACTER_ID}.hash").read_text(),
            avatar_server.appearance_hash(new_appearance),
        )

    def test_delayed_eager_derive_cannot_lease_old_pixels_to_unversioned_reads(self) -> None:
        old_appearance = {"body_type": "muscular", "layers": {}}
        new_appearance = {
            "body_type": "muscular",
            "layers": {"cape": {"name": "current-policy", "color": "black"}},
        }
        self.derive(old_appearance)
        avatar_server.invalidate_policy_cache()
        self.derive(old_appearance)

        replacement_sheet = Image.new(
            "RGBA",
            (3 * avatar_server.OUT_FRAME, 4 * avatar_server.OUT_FRAME),
            (130, 140, 150, 255),
        )
        fetch = mock.Mock(return_value=avatar_server.AppearanceFetch("found", new_appearance))
        with (
            mock.patch.object(avatar_server, "fetch_appearance", fetch),
            mock.patch.object(
                avatar_server,
                "build_sheet_with_provenance",
                return_value=(replacement_sheet, sheet_provenance(), []),
            ),
        ):
            refreshed = avatar_server.ensure_avatar(CHARACTER_ID)

        self.assertIsNotNone(refreshed)
        fetch.assert_called_once_with(CHARACTER_ID)
        self.assertEqual(
            (avatar_server.DATA / f"char-{CHARACTER_ID}.hash").read_text(),
            avatar_server.appearance_hash(new_appearance),
        )

    def test_signed_public_version_is_character_bound_and_rejects_forgery(self) -> None:
        signing_key = "signed-cache-test-secret-000000000000000"
        signed = (
            "avatar-signed-v2-1700000000000000-"
            + "a" * 64
            + "-ed2c3b74813a7475f11807930ef59e847f1ba0eb5079971f66ab1b32e1100986"
        )
        url = avatar_server.urllib.parse.urlsplit(f"/char-{CHARACTER_ID}.png?v={signed}")
        with mock.patch.object(avatar_server, "INTERNAL_TOKEN", signing_key):
            self.assertEqual(
                avatar_server.Handler._public_version(url, CHARACTER_ID),
                (signed, True),
            )
            self.assertEqual(
                avatar_server.Handler._public_version(url, "22345678-1234-1234-1234-123456789abc"),
                (None, False),
            )
            forged = avatar_server.urllib.parse.urlsplit(
                f"/char-{CHARACTER_ID}.png?v={signed[:-1]}0"
            )
            self.assertEqual(
                avatar_server.Handler._public_version(forged, CHARACTER_ID),
                (None, False),
            )
            numeric = avatar_server.urllib.parse.urlsplit(f"/char-{CHARACTER_ID}.png?v=123")
            self.assertEqual(
                avatar_server.Handler._public_version(numeric, CHARACTER_ID),
                ("123", False),
            )

    def test_signed_generation_replay_cannot_amplify_effective_appearance_reads(self) -> None:
        appearance = {"body_type": "muscular", "layers": {}}
        self.derive(appearance)
        older = "avatar-signed-v2-1700000000000100-" + "a" * 64 + "-" + "b" * 64
        newer = "avatar-signed-v2-1700000000000200-" + "c" * 64 + "-" + "d" * 64
        fetch = mock.Mock(return_value=avatar_server.AppearanceFetch("found", appearance))
        with mock.patch.object(avatar_server, "fetch_appearance", fetch):
            self.assertIsNotNone(
                avatar_server.ensure_avatar(CHARACTER_ID, older, trusted_version=True)
            )
            self.assertIsNotNone(
                avatar_server.ensure_avatar(CHARACTER_ID, newer, trusted_version=True)
            )
            for replayed in (older, newer, older, newer, older, newer):
                self.assertIsNotNone(
                    avatar_server.ensure_avatar(
                        CHARACTER_ID,
                        replayed,
                        trusted_version=True,
                    )
                )

        self.assertEqual(fetch.call_count, 2)
        self.assertEqual(
            avatar_server._get_validation_state(CHARACTER_ID).version,
            newer,
        )

    def test_older_signed_generation_cannot_replace_newer_generation_after_ttl(self) -> None:
        appearance = {"body_type": "muscular", "layers": {}}
        self.derive(appearance)
        older = "avatar-signed-v2-1700000000000300-" + "a" * 64 + "-" + "b" * 64
        newer = "avatar-signed-v2-1700000000000400-" + "c" * 64 + "-" + "d" * 64
        fetch = mock.Mock(return_value=avatar_server.AppearanceFetch("found", appearance))
        with mock.patch.object(avatar_server, "fetch_appearance", fetch):
            self.assertIsNotNone(
                avatar_server.ensure_avatar(CHARACTER_ID, newer, trusted_version=True)
            )
            state = avatar_server._get_validation_state(CHARACTER_ID)
            avatar_server._set_validation_state(
                CHARACTER_ID,
                avatar_server.ValidationState(state.status, state.version, 0.0),
            )
            self.assertIsNotNone(
                avatar_server.ensure_avatar(CHARACTER_ID, older, trusted_version=True)
            )
            self.assertIsNotNone(
                avatar_server.ensure_avatar(CHARACTER_ID, newer, trusted_version=True)
            )

        self.assertEqual(fetch.call_count, 2)
        self.assertEqual(
            avatar_server._get_validation_state(CHARACTER_ID).version,
            newer,
        )

    def test_failed_signed_refresh_stays_fail_closed_for_the_retry_lease(self) -> None:
        target = self.derive()
        signed = "avatar-signed-v2-1700000000000002-" + "b" * 64 + "-" + "c" * 64
        fetch = mock.Mock(return_value=avatar_server.AppearanceFetch("unavailable"))
        with mock.patch.object(avatar_server, "fetch_appearance", fetch):
            first = avatar_server.ensure_avatar(CHARACTER_ID, signed, trusted_version=True)
            second = avatar_server.ensure_avatar(CHARACTER_ID, signed, trusted_version=True)

            state = avatar_server._get_validation_state(CHARACTER_ID)
            avatar_server._set_validation_state(
                CHARACTER_ID,
                avatar_server.ValidationState(state.status, state.version, 0.0),
            )
            after_retry_window = avatar_server.ensure_avatar(
                CHARACTER_ID, signed, trusted_version=True
            )

        self.assertIsNone(first)
        self.assertIsNone(second)
        self.assertIsNone(after_retry_window)
        self.assertTrue(target.is_file())
        self.assertEqual(fetch.call_count, 2)
        self.assertEqual(
            avatar_server._get_validation_state(CHARACTER_ID).status,
            "policy_unavailable",
        )

    def test_unversioned_request_cannot_downgrade_a_failed_signed_refresh(self) -> None:
        target = self.derive()
        signed = "avatar-signed-v2-1700000000000005-" + "f" * 64 + "-" + "a" * 64
        fetch = mock.Mock(return_value=avatar_server.AppearanceFetch("unavailable"))
        with mock.patch.object(avatar_server, "fetch_appearance", fetch):
            self.assertIsNone(
                avatar_server.ensure_avatar(CHARACTER_ID, signed, trusted_version=True)
            )
            state = avatar_server._get_validation_state(CHARACTER_ID)
            avatar_server._set_validation_state(
                CHARACTER_ID,
                avatar_server.ValidationState(state.status, state.version, 0.0),
            )
            self.assertIsNone(avatar_server.ensure_avatar(CHARACTER_ID))
            self.assertIsNone(
                avatar_server.ensure_avatar(CHARACTER_ID, signed, trusted_version=True)
            )

        self.assertTrue(target.is_file())
        self.assertEqual(fetch.call_count, 2)
        state = avatar_server._get_validation_state(CHARACTER_ID)
        self.assertEqual(state.status, "policy_unavailable")
        self.assertEqual(state.version, signed)

    def test_delayed_eager_derive_stays_fail_closed_during_api_outage(self) -> None:
        target = self.derive()
        avatar_server.invalidate_policy_cache()
        self.derive()

        fetch = mock.Mock(return_value=avatar_server.AppearanceFetch("unavailable"))
        with mock.patch.object(avatar_server, "fetch_appearance", fetch):
            self.assertIsNone(avatar_server.ensure_avatar(CHARACTER_ID))

        self.assertTrue(target.is_file())
        fetch.assert_called_once_with(CHARACTER_ID)
        self.assertEqual(
            avatar_server._get_validation_state(CHARACTER_ID).status,
            "policy_unavailable",
        )

    def test_failed_signed_rederive_does_not_republish_old_pixels(self) -> None:
        target = self.derive()
        old_png = target.read_bytes()
        signed = "avatar-signed-v2-1700000000000003-" + "d" * 64 + "-" + "e" * 64
        effective = {
            "body_type": "muscular",
            "layers": {"cape": {"name": "new-policy", "color": "black"}},
        }
        fetch = mock.Mock(return_value=avatar_server.AppearanceFetch("found", effective))
        with (
            mock.patch.object(avatar_server, "fetch_appearance", fetch),
            mock.patch.object(
                avatar_server,
                "build_sheet_with_provenance",
                return_value=(None, None, ["render unavailable"]),
            ),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            first = avatar_server.ensure_avatar(CHARACTER_ID, signed, trusted_version=True)
            second = avatar_server.ensure_avatar(CHARACTER_ID, signed, trusted_version=True)

        self.assertIsNone(first)
        self.assertIsNone(second)
        self.assertEqual(target.read_bytes(), old_png)
        self.assertEqual(fetch.call_count, 1)

    def test_readiness_requires_internal_token_and_public_reader_limit_fails(self) -> None:
        httpd = self.start_server()
        base = f"http://127.0.0.1:{httpd.server_port}"
        with self.assertRaises(urllib.error.HTTPError) as rejected:
            urllib.request.urlopen(f"{base}/readyz")
        self.assertEqual(rejected.exception.code, 401)

        slots = mock.Mock()
        slots.acquire.return_value = False
        with (
            mock.patch.object(avatar_server, "_PUBLIC_GET_SLOTS", slots),
            mock.patch.object(avatar_server, "ensure_avatar") as ensure,
        ):
            with self.assertRaises(urllib.error.HTTPError) as busy:
                urllib.request.urlopen(f"{base}/char-{CHARACTER_ID}.png")
        self.assertEqual(busy.exception.code, 503)
        ensure.assert_not_called()
        slots.release.assert_not_called()

    def test_public_reader_waits_for_a_free_slot(self) -> None:
        httpd = self.start_server()
        slots = threading.BoundedSemaphore(1)
        slots.acquire()
        with mock.patch.object(avatar_server, "_PUBLIC_GET_SLOTS", slots):
            threading.Timer(0.3, slots.release).start()
            with self.assertRaises(urllib.error.HTTPError) as answered:
                urllib.request.urlopen(f"http://127.0.0.1:{httpd.server_port}/nobody.png")
        self.assertEqual(answered.exception.code, 404)

    def test_pictures_asked_for_at_once_wait_in_line(self) -> None:
        httpd = self.start_server()
        base = f"http://127.0.0.1:{httpd.server_port}"
        headers = {"Authorization": avatar_server.INTERNAL_TOKEN}
        body = json.dumps({"appearance": {}}).encode()
        asked = [
            urllib.request.Request(f"{base}/item-preview?stem=hat&body=male", headers=headers),
            urllib.request.Request(f"{base}/preview", body, headers),
        ] * 6
        drawn = Image.new("RGBA", (1, 1))

        def draw(*_: object) -> Image.Image:
            time.sleep(0.02)
            return drawn

        def answer(request: urllib.request.Request) -> int:
            try:
                return urllib.request.urlopen(request).status
            except urllib.error.HTTPError as error:
                return error.code

        with (
            mock.patch.object(avatar_server, "_RENDER_SLOTS", threading.BoundedSemaphore(1)) as slot,
            mock.patch.object(avatar_server, "build_item_thumb", side_effect=draw),
            mock.patch.object(
                avatar_server, "build_sheet", side_effect=lambda _: (draw(), [], False, [])
            ),
            ThreadPoolExecutor(len(asked)) as browsers,
        ):
            self.assertEqual(set(browsers.map(answer, asked)), {200})
            slot.acquire()
            with mock.patch.object(avatar_server, "RENDER_WAIT_SECONDS", 0.01):
                self.assertEqual([answer(one) for one in asked[:2]], [503, 503])
            slot.release()

    def test_oversized_internal_request_is_rejected_before_render(self) -> None:
        httpd = self.start_server()
        request = urllib.request.Request(
            f"http://127.0.0.1:{httpd.server_port}/preview",
            data=b"x" * (avatar_server.MAX_REQUEST_BYTES + 1),
            method="POST",
            headers={"authorization": avatar_server.INTERNAL_TOKEN},
        )
        with mock.patch.object(avatar_server, "build_sheet") as build:
            with self.assertRaises(urllib.error.HTTPError) as rejected:
                urllib.request.urlopen(request)
        self.assertEqual(rejected.exception.code, 413)
        build.assert_not_called()

    def test_cache_readiness_backfills_legacy_png(self) -> None:
        target = avatar_server.DATA / f"char-{CHARACTER_ID}.png"
        target.write_bytes(b"legacy-unbound")
        self.assertEqual(
            avatar_server.cache_readiness()["failures"],
            [CHARACTER_ID],
        )
        with (
            mock.patch.object(
                avatar_server,
                "fetch_appearance",
                return_value=avatar_server.AppearanceFetch("found", {}),
            ),
            mock.patch.object(
                avatar_server,
                "build_sheet_with_provenance",
                return_value=(self.sheet, sheet_provenance(), []),
            ),
        ):
            report = avatar_server.cache_readiness(backfill=True)
        self.assertEqual(report["failures"], [])
        self.assertEqual(report["ready"], 1)

    def test_cache_readiness_backfill_prunes_an_authoritatively_deleted_character(self) -> None:
        target = avatar_server.DATA / f"char-{CHARACTER_ID}.png"
        target.write_bytes(b"orphaned")
        sidecar = avatar_server.DATA / f"char-{CHARACTER_ID}.hash"
        sidecar.write_text("0123456789abcdef")
        with mock.patch.object(
            avatar_server,
            "fetch_appearance",
            return_value=avatar_server.AppearanceFetch("not_found"),
        ):
            report = avatar_server.cache_readiness(backfill=True)
        # The serving path prunes exactly this condition; the deploy gate
        # agreeing is what keeps character deletion — routine since NPC
        # retirement — from failing every later deploy.
        self.assertEqual(report["failures"], [])
        self.assertEqual(report["pruned"], [CHARACTER_ID])
        self.assertEqual(report["ready"], 0)
        self.assertFalse(target.exists())
        self.assertFalse(sidecar.exists())

    def test_cache_readiness_backfill_still_fails_when_the_api_is_unavailable(self) -> None:
        target = avatar_server.DATA / f"char-{CHARACTER_ID}.png"
        target.write_bytes(b"orphaned")
        with mock.patch.object(
            avatar_server,
            "fetch_appearance",
            return_value=avatar_server.AppearanceFetch("unavailable"),
        ):
            report = avatar_server.cache_readiness(backfill=True)
        self.assertEqual(report["failures"], [CHARACTER_ID])
        self.assertEqual(report["pruned"], [])
        # Nothing may be deleted on "cannot tell": the entry might be real.
        self.assertTrue(target.exists())

    def test_cache_write_failure_is_reported_as_a_clean_derive_failure(self) -> None:
        with (
            mock.patch.object(
                avatar_server,
                "build_sheet_with_provenance",
                return_value=(self.sheet, sheet_provenance(), []),
            ),
            mock.patch.object(avatar_server, "_atomic_write", side_effect=OSError("disk full")),
        ):
            self.assertIsNone(avatar_server.derive(CHARACTER_ID, {}))


if __name__ == "__main__":
    unittest.main()
