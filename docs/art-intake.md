# Add art and prepare packs

The staff prop browser links to `/manager/assets/add`. It offers two existing workflows with different
scopes. Both staff pages use the manager's existing staff/GM authentication and mutation-origin checks.

| Path          | Storage and identity                                                                                                               | Review                                                                                                              | When it can be placed                                                                                                                                                                    |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One prop      | The existing `player_art` row belongs to its sender and has an `art:<UUID>` ID. The original and cut-out keep the supplied credit. | Staff/GM submissions are approved when sent. Player submissions wait for staff review. Staff can hide approved art. | Players can place their own approved, visible art. Staff/GMs can place approved, visible uploads from other owners. This does not create a deployment-wide `world_prop` registry record. |
| Sheet or pack | Local PNG files and their existing `art-sheet@1` sidecars. Existing IDs, names and fields are retained.                            | The browser exports an **awaiting-review** bundle. It writes no approval ledger, registry record or art upload.     | Accepted definitions still require the existing importer/build and the deployment's inclusion, publication and runtime policy checks.                                                    |

These choices use the current deployment/database scope. They do not introduce per-world overrides.
The prop service's collection metadata describes preparation and inclusion separately; a prepared pack
is not automatically an authorized runtime collection.

A collection's preparation link keeps the authorized collection and pack selection. A collection
with several packs asks which one to review. The pack page compares the chosen local folder with
the original image and definition digests supplied by that configured layer, including skipped
sheets. Unknown or stale selections return to Props. Opening a different folder cannot silently
change the selected pack. Later edits retain the matched original baseline and still await review.

## One prop

The in-game **Add your art** action opens `/chat/art` using the existing room session. The staff
**One prop** page reuses that same crop, background removal, size, seat, naming and attribution UI at
`/manager/assets/add/prop`, using the existing manager session instead. Its requests call the same
upload/moderation service. No role or approval is granted by the page itself.

The existing moderation list, hidden state, original-picture authorization, retry identity and
placement checks still apply. An ordinary player's submission remains waiting until staff review.
Approval in this system is not an import into the global prop registry.

## A prepared sheet or pack

Start with a folder of authorized PNG files and existing `.sheet.json` definitions, including prepared
material from the normal dropped-art workflow. This page does not discover, cut or approve a new
source library. It also does not start a build. The normal workflow remains documented under
[Your own sheets](art.md#your-own-sheets).

The pack page is an application adapter derived from the existing local `dropped-art/look.html`
editor described in that workflow. That local file was not a tracked CLI template: `dropped-art.ts`
and `dropped_art.py` do not read or generate an editor. The application now has one tracked review
adapter, `packages/api/src/routes/manager/art-sheet-review.html`, and exports that exact adapter as
an offline `look.html`. Both editors exchange the same
`art-sheet@1` sidecars; there is no second importer or translated definition format.

Select a local prepared folder. The page shows source boxes, stable record IDs, names, family/group,
look, facing, alias target, size beside a generic two-tile figure, and explicit collision rows. Blank
collision rows retain the normal build's automatic behavior. Grounds and joining definitions keep
the existing editor controls; roof definitions are preserved in the bundle. Original source PNGs are
not repainted or cropped by this editor. **Add box** also works from a keyboard: it creates a new
stable ID with a bounded initial rectangle, selects that record and focuses its name. The pixel
fields then set its exact geometry.
A whole sheet already marked as omitted keeps that decision. Its existing note is shown when
selected, and adding boxes is disabled; the editor does not turn it into importable art.

`about.json` supplies the nearest pack label, credit, source URL and license when present. Missing
values remain unknown. Existing `lineage.json`, `omissions.json` and `source-baseline.json` files
are retained byte-for-byte at their original relative paths, without interpreting them as approval.
Other JSON files are not swept into the bundle. The configured layer supplies the authorized
collection context; the page never enumerates a private source library.

The page compares the recorded source hash with the bytes actually selected. A changed picture keeps
its IDs and geometry, with a clear request to compare it again. Missing older bytes stay missing:
an old preview is included only when its hash matches the original recorded definition. The browser
makes basic checks for bounds, stable IDs and collision rows. The normal importer remains the full
validator. Invalid drafts cannot be saved or exported, including after another field is changed. The page
identifies invalid visible edits that have not yet been applied to the stored definition.

All processing stays in the browser. The authenticated pack route has a hash-bound script policy and
`connect-src 'none'`. The exported viewer also works from a local file. File access must be selected
by the person using the page. The review bundle may contain source bytes and belongs with authorized
reviewers, outside public repositories.

## The review bundle and build handoff

**Save definitions** writes the current sidecars when the browser grants local write access, or
provides downloads otherwise. **Export review bundle** creates an ordinary ZIP containing:

- The selected current PNGs and their `art-sheet@1` sidecars, with stable IDs.
- Initial definitions under hidden `.review-before/`, using `.definition.json` names. Matching initial
  pictures are included when available. The normal importer ignores these hidden baseline pictures;
  baseline definitions cannot shadow a current sidecar.
- Existing `about.json` and opaque `lineage.json`, `omissions.json` and `source-baseline.json`
  evidence from the selected folder, with their relative paths retained.
- The same offline `look.html`, instructions and a `review.json` preparation report. Its state is
  `awaiting-review`; source changes, removed initial IDs and missing baseline pictures remain explicit.

The baseline is the original on-disk definition loaded for this review, **not a claim of prior
approval**. Export before closing the page to retain that baseline; saving only the sidecars and then
reopening them starts a new comparison. No generated `approvals.json` is included.

An authorized reviewer can extract the bundle, open its `look.html`, and inspect the same source
boxes and controls. Feed accepted current PNG/sidecar files through the established dropped-art
workflow in an isolated game/build checkout. Run its existing validation and rights/review steps.
Adding a theme/pack can require game configuration, generated assets and the normal release branch;
this browser does not bypass those requirements or deploy anything.

For an unapproved pack, use the existing importer's preparation-only path in an isolated checkout
with the copied files under `dropped-art/`:

```bash
python3 packages/wa-maps/tools/dropped_art.py --prepare-only
```

This calls `dropped_art.prepare(sheets, input_folder, output_repository)`, the same output generator
used by the legacy importer. It replaces generated `games/dropped-art/assets` and prop definitions
and emits the same PNG atlases, credits, catalog, regions and applicable pieces/grounds. It writes no
approval ledger and refuses to replace an existing approval path. Invalid or extra command arguments
fail before reading or changing inputs. The normal command retains its existing approval handoff;
use preparation-only for work that still awaits owner review.

Validate these outputs with the existing `game_props.load_sources` and normal downstream build.
Without genuine approval, the downstream build must stop at the missing approval ledger. A local
preparation result is not a successful approved runtime build and must not be described as one.

## Local preview and checks

Run the read-only fixture server without a database:

```bash
PORT=4178 pnpm --filter @manytowns/api exec tsx tools/preview-art-intake.ts
```

It binds to `127.0.0.1`. The individual form uses a clearly marked presentation fixture, and the
server rejects all writes. Its fixtures grant no real identity, role or approval. The pack page uses
its actual local file handling and export code.

The optional browser regression needs Python Playwright, a Chromium browser and Pillow, which the
existing Python importer also uses:

```bash
CHROME_PATH=/path/to/chromium python3 packages/api/tools/check-art-intake-browser.py \
  http://127.0.0.1:4178 /tmp/intake-review
```

It creates neutral fixture art in the output folder, checks field edits followed by Tab and Backspace,
verifies stable IDs, invalid drafts across unrelated edits, keyboard box creation and phone layout,
exports the ZIP and passes its unchanged sidecar through
`dropped_art.check` and `read_sheets`. It also verifies changed-source and invalid-geometry feedback,
opaque lineage retention, and no uploads or approval ledger. Screenshots and a small report are
written beside the local fixture. The existing importer is used for validation only; no deployment
assets are generated.

Focused page and database tests cover the route boundary, source-file confinement, export format,
owned staff submissions, player moderation and placement rules. The database suite needs the normal
throwaway Postgres test setup.
