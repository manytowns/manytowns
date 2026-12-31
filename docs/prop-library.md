# Finding and managing props

Manage > Props has a visual browser and an administration table. Search combines with category,
origin, source collection, pack, inclusion, publication, source health and audience filters.
The table retains the individual records, names and tags.

Both views offer the same seven bulk actions: publish, enable, disable, change category, add a search
tag, change audience, and approve a changed picture. Approval requires a review note. In Browse, tick
the individual variants you want to change; several variants of one family can be ticked together.
View changes the preview without changing any ticks. With JavaScript off, View opens a new tab so
the original page keeps its ticks; the individual checkboxes and bulk form still work.

Select all applies to all listed variants on the current page, not other pages or hidden aliases.
A bulk action accepts at most 200 selected records. Selections do not carry across page loads.
Each tick names a real registry record, and the server checks the current records and source state
again when applying the action.

A visual card can represent a family with several looks and facings. Its choices keep each prop's
existing registry id and manifest key. A family key is presentation only: it is never a prop to
place or a bulk-selection id. Equivalent aliases are normally hidden in the visual browser, but
an explicitly selected alias keeps its own identity. A prop that staff renamed remains separate.
The table continues to find aliases and old names.

The visual browser pages whole families after filtering all records. It does not group a sliced
record page. The table pages records. Changing between the views starts at page one while keeping
the filters. Counts name their unit; a family can contain several registry records.

## Inclusion is not permission

- **Included:** the deployment manifest contains the drawing. The Included filter also finds
  included drawings awaiting review or blocked by a source problem.
- **Available:** an authorized collection can be prepared or configured, but is not in this
  deployment. It has no registry rows to select or publish here.
- **Awaiting review:** the drawing is included, but its source changed or staff have not reviewed it.
- **Blocked:** a source is missing, invalid, or has inconsistent license information.

Publication, disabled/retired state, audience and source review remain separate facts. A prepared
theme or imported bundle needs its normal configuration, build and release before inclusion. Its
source count is not an included-record count. Authorized prepared packs can be filtered by origin,
collection, pack and search; their facet count remains zero registry records. The initial preparation
list contains only the engine's known public themes; it is not a list of purchased source art.

Runtime placement explanations use the existing policy and its reason codes for players, staff
and GMs. A GM audience restriction still restricts runtime placement by ordinary staff. Staff map
authoring is different: included unpublished art can be arranged in the map maker. Disabled and
retired props stay off there, as before. Authoring a map does not publish a drawing or authorize
runtime placement.

## Scope of a choice

One `startServer` runs one Game with one API configuration and database connection. Compose gives
each deployment its own database. The prop registry's unique identity is `(assetType, manifestKey)`;
it has no world column. Registry and placement-policy queries do not take a world selector.
Names, tags, publication, availability and audience choices therefore apply to that connected
deployment database, across the rooms it serves.

The room registry contains world/hub/room structures, but its schema calls multi-world hosting
dormant scaffolding. Active room and manager paths select the default world. These structures and
the separate directory/travel features do not establish isolated local tenants or per-world prop
permissions. Two APIs intentionally pointed at one database would share its registry; this is not
supported tenant isolation. Independently governed deployments need separate databases.

No world overrides or database migration are introduced by this browser.

## Adding art

The Add art entry leads to the existing intake paths. An individual upload remains an owner-linked
`player_art` record with an `art:<UUID>` identity in its own Added art collection. It does not become
a `world_prop` registry row. Ordinary players may place their own approved, non-hidden uploads;
staff and GMs may place approved, non-hidden uploads from other owners. Its review does not install
a shared source pack.

Host-prepared static props and pack review are separate paths. A reviewed import bundle preserves
stable source identities, credits and review requirements, but does not activate itself. Follow the
normal preparation, game configuration, build and release workflow.

## Metadata boundary

The browser joins the current authorized compiler manifest, configured GameProps layers and existing
family/look/facing metadata. Registry synchronization keeps staff names, tags and policy choices.
No source preparation, approval or inclusion is inferred from an inventory's presence on disk.

The API reads optional `props/browser-metadata.json` files only from the configured game's folder
and its configured setting, theme and dropped-art layers. Existing deployments need no new setting
or file. The same loaded metadata supplies browser filters and the staff intake's collection lookup.
Missing metadata keeps the existing manifest-based labels. Invalid, stale or wrong-layer metadata is
ignored as a whole, with a generic diagnostic; it cannot change publication or permission policy.

The current compiled pack stays distinct from a verified original pack. Whole-asset original-pack
associations can also be selected through the existing Pack filter, labeled **Verified original**.
Only `verified-original` lineage can carry them. `derived-verified` means a composition was verified;
partial component ancestry does not confirm the original pack of the whole drawing. Other states
record a source definition, a candidate or an unknown origin. None is publication approval.

## Preparing deployment metadata

Run the host-side producer against an explicitly authorized scope, not a source-library inventory:

```bash
pnpm --filter ./packages/api exec tsx tools/produce-prop-browser-metadata.ts --game town --input /path/to/authorized-props.json
```

A preparation-only input can be:

```json
{
  "schemaVersion": "authorized-prop-browser-input@1",
  "layerKey": "game:town",
  "origins": [],
  "preparationCollections": [
    {
      "id": "collection:chairs",
      "label": "Prepared chairs",
      "originKind": "custom",
      "packs": [{ "id": "pack:chairs", "label": "Chairs", "sourceDirectory": "./prepared-chairs" }]
    }
  ]
}
```

`sourceDirectory` is an explicit host input, relative to the scope file. It is never emitted. Only
direct same-basename PNG and `.sheet.json` pairs in that folder are read. Their `art-sheet@1` IDs,
recorded picture hashes and actual bytes must agree. Skipped sheets remain in the baseline revision;
their records do not count as prepared props. The output contains authorized labels and IDs, counts,
opaque sheet keys and digests, with a 2 MiB limit. It contains no source filenames, paths, rectangles,
review notes or image bytes. Labels and counts for an entire private library are never discovered.

Included-origin rows additionally name an existing `manifestKey`, its `sourceDigest`, `originKind`,
`collectionKey`, `collectionLabel`, `lineageState` and `sourceRevision`. Whole-asset verified
`originalPacks` use `original:` IDs. The producer checks the selected manifest, by default the layer's
`props/manifest.json`; `--manifest` can select an existing deployment manifest instead. The consumer
checks that manifest revision and each source digest against the current deployment. Unknown keys
never create runtime rows. Extra private fields are rejected.

The default output is the layer's `props/browser-metadata.json`; `--output` can write a review copy.
The API image already packages configured game and prop folders. Metadata adds no migration,
mandatory game change or map rebuild. Adding actual art still follows its normal build and release.

Preparation-only entries remain collection summaries with zero included records. Their intake links
carry only canonical collection/pack IDs and a revision; the server resolves the labels and baseline
from the same authorized metadata. A matching local folder establishes the initial baseline.
Intentional review edits retain that baseline and remain awaiting review; they do not install art,
create approval records, publish props or grant runtime permission. See [Art intake](art-intake.md).
