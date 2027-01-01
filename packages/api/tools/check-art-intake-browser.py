#!/usr/bin/env python3
"""Read-only browser regression against preview-art-intake.ts. Needs Playwright and Pillow.

    python3 tools/check-art-intake-browser.py http://127.0.0.1:4178 /tmp/intake-review

No real art, identity, database, uploads, build or approval is involved.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
from pathlib import Path
import sys
import zipfile

from PIL import Image, ImageDraw
from playwright.sync_api import expect, sync_playwright


def fixture(folder: Path, *, changed: bool = False, invalid: bool = False, omitted: bool = False) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    picture = Image.new("RGBA", (64, 64))
    pen = ImageDraw.Draw(picture)
    for x in (2, 34):
        pen.rectangle((x, 8, x + 27, 63), fill="#77562f")
        pen.rectangle((x + 3, 12, x + 24, 56), fill="#302715")
        pen.rectangle((x + 3, 34, x + 24, 37), fill="#77562f")
    picture.save(folder / "shelves.png")
    digest = hashlib.sha256((folder / "shelves.png").read_bytes()).hexdigest()
    definition = {
        "schemaVersion": "art-sheet@1",
        "id": "SMALL_SHELVES",
        "tile": 32,
        "picture": "a" * 64 if changed else digest,
        "things": [
            {
                "id": "SMALL_SHELF_FRONT",
                "name": "Small shelf",
                "at": [50 if invalid else 0, 0, 32, 64],
                "stands": "floor",
                "solid": ["#"],
                "group": "Shelf",
                "look": "Wood",
                "facing": "front",
            },
            {
                "id": "SMALL_SHELF_BACK",
                "name": "Shelf back",
                "at": [32, 0, 32, 64],
                "stands": "floor",
                "solid": ["#"],
                "group": "Shelf",
                "look": "Wood",
                "facing": "back",
            },
        ],
    }
    if omitted:
        definition.update(skip=True, things=[], notes="Material sheet intentionally left out.")
    (folder / "shelves.sheet.json").write_text(json.dumps(definition))
    (folder / "about.json").write_text(
        json.dumps(
            {
                "label": "Sample shelves",
                "by": "Test fixture",
                "from": "https://example.com/art",
                "license": "CC0-1.0",
                "mayPassOn": True,
            }
        )
    )
    (folder / "lineage.json").write_text(json.dumps({"note": "Neutral opaque provenance fixture: " + folder.name}))
    (folder / "omissions.json").write_text(json.dumps({"omitted": ["Palette"]}))
    (folder / "source-baseline.json").write_text(json.dumps({"shelves.png": digest}))
    (folder / "other.json").write_text(json.dumps({"note": "Not review evidence."}))


def choose_folder(page, folder: Path) -> None:
    # Set ordinary File objects, then use the real directory input's change handler. This also
    # works with Chromium versions whose native directory chooser cannot be automated.
    files = [
        {
            "name": path.name,
            "relative": folder.name + "/" + str(path.relative_to(folder)),
            "bytes": base64.b64encode(path.read_bytes()).decode(),
        }
        for path in folder.rglob("*")
        if path.is_file()
    ]
    page.locator("#files").evaluate(
        """(input, files) => {
      const data = new DataTransfer();
      for (const file of files) {
        const item = new File([Uint8Array.from(atob(file.bytes), c => c.charCodeAt(0))], file.name);
        Object.defineProperty(item, 'webkitRelativePath', { value: file.relative });
        data.items.add(item);
      }
      input.files = data.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }""",
        files,
    )


def main() -> None:
    base = sys.argv[1].rstrip("/")
    output = Path(sys.argv[2]).resolve()
    output.mkdir(parents=True, exist_ok=True)
    for name in ("valid", "changed", "invalid", "omitted"):
        fixture(output / name, changed=name == "changed", invalid=name == "invalid", omitted=name == "omitted")
    errors, posts, checks = [], [], {}
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.environ.get("CHROME_PATH"),
            headless=True,
            args=["--no-sandbox", "--disable-dev-shm-usage"],
        )
        context = browser.new_context(
            viewport={"width": 1440, "height": 1000}, accept_downloads=True, reduced_motion="reduce"
        )
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on(
            "request",
            lambda request: posts.append(request.url) if request.method == "POST" else None,
        )
        try:
            page.goto(base + "/manager/assets/add", wait_until="networkidle")
            expect(page.get_by_role("link", name="Add one prop", exact=True)).to_be_visible()
            expect(
                page.get_by_role("link", name="Review a sheet or pack", exact=True)
            ).to_be_visible()
            page.screenshot(path=str(output / "intake-desktop.png"), full_page=True)
            page.set_viewport_size({"width": 390, "height": 844})
            page.screenshot(path=str(output / "intake-phone.png"), full_page=True)
            assert not page.locator("html").evaluate("n => n.scrollWidth > innerWidth")
            checks["discoverablePaths"] = True
            page.goto(base + "/manager/assets/add/pack", wait_until="networkidle")
            choose_folder(page, output / "valid")
            expect(page.locator("#bundle")).to_be_enabled()
            page.locator("#choose-prop").select_option("SMALL_SHELF_FRONT")
            expect(page.locator("#side")).to_contain_text("Stable ID: SMALL_SHELF_FRONT")
            expect(page.locator(".scale-preview")).to_be_visible()
            expect(page.locator("#side")).to_contain_text("Test fixture")
            # Regression: committing a field must not redraw away the next focused control.
            page.get_by_label("Name", exact=True).fill("Marked shelf")
            page.keyboard.press("Tab")
            family = page.get_by_label("Family", exact=True)
            expect(family).to_be_focused()
            page.keyboard.press("End")
            page.keyboard.press("Backspace")
            expect(family).to_be_focused()
            expect(family).to_have_value("Shel")
            page.keyboard.press("Tab")
            expect(page.get_by_label("Group heading", exact=True)).to_be_focused()
            expect(page.locator("#choose-prop")).to_have_value("SMALL_SHELF_FRONT")
            family.fill("Shelf")
            page.keyboard.press("Tab")
            left = page.get_by_label("Left (pixels)", exact=True)
            left.focus()
            page.keyboard.press("End")
            page.keyboard.press("Backspace")
            expect(left).to_be_focused()
            page.keyboard.type("0")
            page.keyboard.press("Tab")
            expect(page.get_by_label("Top (pixels)", exact=True)).to_be_focused()
            collision = page.get_by_label("Collision rows (# is solid, . is clear)", exact=True)
            collision.focus()
            page.keyboard.press("End")
            page.keyboard.press("Backspace")
            expect(collision).to_be_focused()
            page.keyboard.type("#")
            page.keyboard.press("Tab")
            expect(page.locator("#choose-prop")).to_have_value("SMALL_SHELF_FRONT")
            expect(page.locator("#choose-prop option")).to_have_count(3)
            checks["fieldEditsKeepFocusAndStableIds"] = True
            # Invalid visible drafts must stay blocking across unrelated valid field edits.
            width = page.get_by_label("Width (pixels)", exact=True)
            width.fill("9999")
            page.keyboard.press("Tab")
            expect(width).to_have_value("9999")
            expect(page.locator("#bundle")).to_be_disabled()
            expect(page.locator("#save")).to_be_disabled()
            page.get_by_label("Name", exact=True).fill("Marked shelf draft")
            page.keyboard.press("Tab")
            expect(width).to_have_value("9999")
            expect(page.locator("#bundle")).to_be_disabled()
            expect(page.locator("#save")).to_be_disabled()
            expect(page.locator("#review-summary")).to_contain_text(
                "Invalid field values have not been applied"
            )
            width.fill("32")
            page.keyboard.press("Tab")
            expect(page.locator("#bundle")).to_be_enabled()
            collision.fill("##")
            page.keyboard.press("Tab")
            expect(page.locator("#bundle")).to_be_disabled()
            page.get_by_label("Name", exact=True).fill("Marked shelf")
            page.keyboard.press("Tab")
            expect(collision).to_have_value("##")
            expect(page.locator("#bundle")).to_be_disabled()
            expect(page.locator("#save")).to_be_disabled()
            collision.fill("#")
            page.keyboard.press("Tab")
            expect(page.locator("#bundle")).to_be_enabled()
            expect(page.locator("#save")).to_be_enabled()
            checks["invalidDraftsBlockAfterUnrelatedEdits"] = True
            # Create and edit a new bounded box entirely from keyboard controls.
            page.get_by_role("button", name="Add box", exact=True).focus()
            page.keyboard.press("Enter")
            added = page.locator("#choose-prop").input_value()
            assert added == "SMALL_SHELVES_1"
            expect(page.get_by_label("Name", exact=True)).to_be_focused()
            page.keyboard.type("Small marker")
            page.keyboard.press("Tab")
            expect(page.get_by_label("Family", exact=True)).to_be_focused()
            page.get_by_label("Left (pixels)", exact=True).fill("32")
            page.keyboard.press("Tab")
            expect(page.get_by_label("Top (pixels)", exact=True)).to_be_focused()
            expect(page.locator("#choose-prop")).to_have_value(added)
            expect(page.locator("#bundle")).to_be_enabled()
            checks["keyboardAddsBoundedStableBox"] = True
            page.locator("#choose-prop").select_option("SMALL_SHELF_FRONT")
            for width, height, name in ((1440, 1000, "desktop"), (390, 844, "phone")):
                page.set_viewport_size({"width": width, "height": height})
                assert not page.locator("html").evaluate("n => n.scrollWidth > innerWidth")
                for label in ("Left", "Top", "Width", "Height"):
                    assert page.get_by_label(label + " (pixels)", exact=True).evaluate(
                        "n => n.getBoundingClientRect().width <= n.parentElement.getBoundingClientRect().width"
                    )
                page.screenshot(path=str(output / ("pack-" + name + ".png")), full_page=True)
            checks["phoneFits"] = True
            with page.expect_download() as bundle:
                page.locator("#bundle").click()
            bundle.value.save_as(output / "review-bundle.zip")
            with zipfile.ZipFile(output / "review-bundle.zip") as archive:
                assert archive.testzip() is None
                current = json.loads(archive.read("shelves.sheet.json"))
                before = json.loads(archive.read(".review-before/shelves.definition.json"))
                report = json.loads(archive.read("review.json"))
                assert current["things"][0]["name"] == "Marked shelf"
                assert (
                    current["things"][0]["id"] == before["things"][0]["id"] == "SMALL_SHELF_FRONT"
                )
                assert before["things"][0]["name"] == "Small shelf"
                new_box = next(
                    thing for thing in current["things"] if thing["id"] == "SMALL_SHELVES_1"
                )
                assert new_box["name"] == "Small marker" and new_box["at"] == [32, 0, 32, 32]
                assert len(current["things"]) == 3 and len(before["things"]) == 2
                assert len({thing["id"] for thing in current["things"]}) == 3
                assert report["state"] == "awaiting-review"
                assert report["sheets"][0]["baselinePictureAvailable"] is True
                assert archive.read("lineage.json") == (output / "valid/lineage.json").read_bytes()
                for name in ("omissions.json", "source-baseline.json"):
                    assert archive.read(name) == (output / "valid" / name).read_bytes()
                assert "other.json" not in archive.namelist()
                assert not any("approval" in name.lower() for name in archive.namelist())
                archive.extractall(output / "extracted")
            checks["bundlePreservesIdentityBaselineAndLineage"] = True
            # The same exported sidecar is consumed by the existing importer, without conversion.
            sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "wa-maps/tools"))
            import dropped_art

            extracted = output / "extracted"
            with Image.open(extracted / "shelves.png") as image:
                dropped_art.check(current, "shelves.sheet.json", image.size)
            known = output / "known"
            known.mkdir(exist_ok=True)
            notes = []
            sheets = dropped_art.read_sheets(extracted, known, notes)
            assert len(sheets) == 1 and not notes, notes
            assert sheets[0].said["things"][0]["name"] == "Marked shelf"
            assert not list(extracted.rglob("approvals.json"))
            checks["existingImporterConsumesBundle"] = True
            # Pause export after validation, then change both the editor and the selected folder.
            page.locator("#choose-prop").select_option("SMALL_SHELF_FRONT")
            page.evaluate("""() => {
              const original = Blob.prototype.arrayBuffer;
              let release;
              const pending = new Promise(resolve => { release = resolve; });
              let first = true;
              window.exportPaused = false;
              Blob.prototype.arrayBuffer = async function() {
                if (first) { first = false; window.exportPaused = true; await pending; }
                return original.call(this);
              };
              window.resumeExport = () => { Blob.prototype.arrayBuffer = original; release(); };
            }""")
            page.locator("#bundle").click()
            page.wait_for_function("window.exportPaused")
            page.get_by_label("Name", exact=True).fill("Changed during export")
            page.keyboard.press("Tab")
            choose_folder(page, output / "omitted")
            expect(page.locator(".omitted-sheet")).to_contain_text("Omitted from import")
            with page.expect_download() as pending_bundle:
                page.evaluate("window.resumeExport()")
            pending_bundle.value.save_as(output / "snapshot-bundle.zip")
            with zipfile.ZipFile(output / "snapshot-bundle.zip") as archive:
                snapshot = json.loads(archive.read("shelves.sheet.json"))
                assert len(snapshot["things"]) == 3 and not snapshot.get("skip")
                assert snapshot["things"][0]["name"] == "Marked shelf"
                assert archive.read("lineage.json") == (output / "valid/lineage.json").read_bytes()
                assert archive.read("lineage.json") != (output / "omitted/lineage.json").read_bytes()
            checks["pendingExportUsesValidatedSnapshot"] = True
            choose_folder(page, output / "changed")
            expect(page.locator("#review-summary")).to_contain_text("source pictures changed")
            with page.expect_download() as bundle:
                page.locator("#bundle").click()
            bundle.value.save_as(output / "changed-bundle.zip")
            with zipfile.ZipFile(output / "changed-bundle.zip") as archive:
                report = json.loads(archive.read("review.json"))
                assert report["sheets"][0]["sourceChanged"] is True
                assert report["sheets"][0]["baselinePictureAvailable"] is False
                assert ".review-before/shelves.png" not in archive.namelist()
            checks["changedSourceDoesNotInventOldBytes"] = True
            choose_folder(page, output / "omitted")
            expect(page.locator(".omitted-sheet")).to_contain_text("Omitted from import")
            expect(page.locator(".omitted-sheet")).to_contain_text("Material sheet intentionally left out.")
            expect(page.locator("#add-box")).to_be_disabled()
            expect(page.locator("#choose-prop")).to_be_disabled()
            page.locator("#sheet").dispatch_event("pointerdown", {"button": 0, "clientX": 10, "clientY": 10})
            page.locator("#sheet").dispatch_event("pointerup", {"button": 0, "clientX": 40, "clientY": 40})
            with page.expect_download() as omitted_bundle:
                page.locator("#bundle").click()
            omitted_bundle.value.save_as(output / "omitted-bundle.zip")
            with zipfile.ZipFile(output / "omitted-bundle.zip") as archive:
                omitted_definition = json.loads(archive.read("shelves.sheet.json"))
                assert omitted_definition["skip"] is True and omitted_definition["things"] == []
            page.screenshot(path=str(output / "pack-omitted-phone.png"), full_page=True)
            checks["wholeSheetOmissionPreservedAndCannotAdd"] = True
            choose_folder(page, output / "invalid")
            expect(page.locator("#review-summary")).to_contain_text("inside the source")
            expect(page.locator("#bundle")).to_be_disabled()
            page.screenshot(path=str(output / "pack-invalid.png"), full_page=True)
            checks["invalidGeometryBlocksExport"] = True
            page.goto(base + "/manager/assets/add/prop", wait_until="networkidle")
            page.locator("input[type=file]").set_input_files(output / "valid/shelves.png")
            expect(page.get_by_role("heading", name="Check the cut-out")).to_be_visible()
            page.screenshot(path=str(output / "prop-phone.png"), full_page=True)
            checks["existingIndividualCuttingUi"] = True
            assert not errors, errors
            assert not posts, posts
            checks["noUploadsOrPageErrors"] = True
            (output / "report.json").write_text(json.dumps(checks, indent=2) + "\n")
            print(json.dumps(checks, indent=2))
        except BaseException:
            page.screenshot(path=str(output / "failure.png"), full_page=True)
            raise
        finally:
            browser.close()


if __name__ == "__main__":
    main()
