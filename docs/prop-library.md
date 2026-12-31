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

The read service can accept an authorized origin projection keyed by existing manifest keys.
Only public identity/label, origin kind, collection and pack fields are emitted. Extra lineage fields
and private filesystem paths are dropped, and unknown keys never create runtime rows. A private
source-library projection is not loaded by this milestone; wiring an authorized projection from its
producer remains a separate handoff. Preparation-only entries remain collection summaries with zero
included records, not invented prop identities.
