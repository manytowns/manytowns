# Setting package manifest

`setting-package.json` describes a setting package before any of its code loads. Its first contract is
`setting-package@1`. The file is plain JSON: it contains declarations, paths and review references,
never a loader, command, credential or runtime configuration.

This is an **opt-in declaration contract**. Existing games need no manifest and keep working as before.
The parser does not assess a host, read payload files, check their hashes, install dependencies, import
code, run SQL, activate a setting or change startup. Those are separate tasks. A valid declaration is
neither a compatibility result nor permission to run anything.

## Read it

The standalone parser needs Node 24 and no additional package:

```js
import { parseSettingPackage } from "../tools/setting-package/manifest.mjs";

const manifest = parseSettingPackage(rawManifest);
```

Pass the exact raw UTF-8 bytes as a `Uint8Array` or `Buffer`, or a JavaScript string. Do not pass an
already parsed object: duplicate members and the original spelling would have been lost. The caller
chooses how to obtain the bytes; the parser has no filesystem or network access. It returns the
validated record, preserving declarations and adding no defaults. Parsed objects have no prototype.

Structural and reference errors are `ManifestError` instances with `.code` and `.path`; JSON reader
errors have `.code` and `.offset`. An offset counts UTF-16 positions in decoded text, not UTF-8 bytes.
Messages identify the failing rule without echoing the supplied values. Do not turn a successful parse
into a `compatible`, `trusted`, `safe to install` or `ready to adopt` conclusion.

The executable examples and expected results are in
[`tools/setting-package/fixtures`](../tools/setting-package/fixtures/). Run the focused checks with:

```sh
node --test tools/setting-package/*.test.mjs
```

## Keep identities separate

| Identity               | What it means                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------- |
| Package ID and release | The publisher's declared artifact family and exact release.                                        |
| Publisher              | A claim about who supplied the artifact; it grants no trust or authority.                          |
| Payload integrity      | The declared byte lengths and SHA-256 digests of payload files.                                    |
| Game folder            | A host-owned mapping to a local directory. Never derive it from the package ID.                    |
| World                  | The existing world UUID and persistent federation identity. Package changes must preserve them.    |
| Directory setting      | The discovery identity supplied through `Game.site.setting`, independent of package installation.  |
| Standing               | The setting staff's judgment about a world's address; no publisher or digest can make it official. |
| Prop pack              | Its own pack ID, source and layer, independent of the executable setting package.                  |

The current distinctions are visible in [`Game`](../packages/api/src/game/game.ts),
[`worlds`](../packages/db/src/schema/engine/worlds.ts),
[`worldKeys`, `listedWorlds` and `listedSettings`](../packages/db/src/schema/engine/other-worlds.ts), and
[`GameProps`](../packages/wa-maps/src/game-props.ts). There are no manifest fields for world UUIDs,
federation keys, directory publication, official standing or a destination folder. Installing or
inspecting a package cannot create or change those identities.

Trust belongs to the local owner. A later owner-held review record must identify the exact publisher
ID, package ID, release, raw manifest SHA-256, paired engine build and reviewed evidence. Pin the exact
raw manifest bytes, including whitespace; a parsed or reformatted equivalent is a different pin.
Check the complete payload against its inventory separately. Different bytes claiming the same
publisher/package/release tuple are a conflict to reject during later assessment, not another release
to accept silently. The manifest cannot approve itself, and an integrity digest does not authenticate
its publisher or grant an art license.

## Closed records and common types

Every field shown below is required, including nested record fields. Use an empty array for no entries
where allowed, and explicit `null` only where specified. Unknown structural members reject the file;
there is no implicit optional field, alias, coercion or default. The only open record is an extension's
inert `data` object.

| Type            | Accepted spelling or range                                                                                                                                                                                |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ID              | 1–100 characters; lowercase ASCII letter first, then lowercase letters/digits with single `.` or `-` separators.                                                                                          |
| Namespaced ID   | 1–120 characters; at least two dot-separated components, each starting with a lowercase letter and allowing lowercase letters, digits and single dashes. Examples: `example.town`, `example.town-makers`. |
| Release         | 1–40 characters; exactly `major.minor.patch`, decimal integers without leading zeroes. No `v` prefix, range, tag, prerelease or build metadata.                                                           |
| Version integer | 1–2,147,483,647 unless a different range is given. This is separate from a release number.                                                                                                                |
| SQL name        | 1–63 lowercase ASCII letters, digits or underscores, beginning with a letter.                                                                                                                             |
| Digest          | Exactly 64 lowercase hexadecimal characters.                                                                                                                                                              |
| Revision        | Exactly 40 lowercase hexadecimal characters.                                                                                                                                                              |
| Path            | The portable package-relative file spelling described below.                                                                                                                                              |

Unqualified arrays allow 0–256 entries. Unqualified text fields allow 1–160 UTF-16 code units. IDs and
lists reject duplicates at their declared scope, including capability IDs repeated with another
version or across required and optional lists. Array order is retained; only the inventory and
migration lists have required ordering.

## Package and compatibility

The top-level fields are `schemaVersion`, `package`, `compatibility`, `entryPoints`, `capabilities`,
`dependencies`, `schemas`, `auth`, `services`, `assets`, `licenses`, `integrity` and `extensions`.

`schemaVersion` must be exactly `"setting-package@1"`.

`package` is `{id, version, publisher: {id, label}, licenseId}`. The package and publisher IDs are
namespaced IDs, `version` is a release, `label` is ordinary text, and `licenseId` is an ID naming one of
the package's license records.

`compatibility` is `{engine: {builds}, apis}`:

- `builds` contains 1–64 `{version, revision}` records. Each record pairs one exact engine release with
  one exact revision. Neither a release nor a revision may occur twice. These are pairs, **not two
  allowlists whose cross-product is supported**.
- `apis` contains 1–64 `{id, versions}` records. Each namespaced API ID is unique; `versions` contains
  1–32 distinct version integers. These versions describe consumer contracts independently of the
  engine release. Entry and host-import API references must resolve here.

For development and isolated tests, the approved baseline is:

```json
{
  "version": "0.4.3",
  "revision": "d101661dae8c2b494b63240ddf498e5b6aaae445"
}
```

That is the exact revision behind tag `v0.4.3`. This approval does not move the public starter's stable
default or authorize a release. The manifest parser does not consult tags or verify that a revision
really belongs to its claimed release; a later offline host assessment must do so against owner-held
evidence and match one whole pair.

## Entry points and API roles

`entryPoints` contains 1–64 `{id, kind, role, path, exportName, api, required}` records. IDs are unique;
`required` is a boolean. The file path must occur exactly in the integrity inventory. `exportName` is
`null` or a JavaScript identifier of at most 100 ASCII characters. No export is inspected or called.

| Role          | Kind     | API ID, version 1          | Export declaration and current source                                                                                  |
| ------------- | -------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `api-game`    | `module` | `manytowns.game`           | Named export of a `Game`; [`Game` and `GameParts`](../packages/api/src/game/game.ts).                                  |
| `api-browser` | `module` | `manytowns.browser-module` | `null` or a named export; current modules are registered through `GameParts.browserModules`.                           |
| `map-build`   | `module` | `manytowns.map-build`      | Named export; [`TownMaps`](../packages/api/src/game/maps.ts) and [`GameRooms`](../packages/wa-maps/src/game-rooms.ts). |
| `play-server` | `module` | `manytowns.play-server`    | Named export; reserved for a future reviewed adapter.                                                                  |
| `play-client` | `module` | `manytowns.play-client`    | Named export; reserved for a future reviewed adapter.                                                                  |
| `theme`       | `data`   | `manytowns.theme`          | `null`; the existing [`theme.json` contract](../packages/theme/README.md).                                             |
| `props`       | `data`   | `manytowns.props`          | `null`; a licensed `prop-catalog` asset using its existing subordinate schema.                                         |
| `characters`  | `data`   | `manytowns.characters`     | `null`; a licensed character catalog using its existing subordinate schema.                                            |

The kind and API ID must match the role, and its API declaration must include integer version `1`.
These are manifest declaration contracts, not a claim that the current engine negotiates these
tokens. In particular, [`rpgjs/vite.config.ts`](../rpgjs/vite.config.ts) selects the engine's own play
entries; it supplies no setting-package play-server or play-client adapter. A later assessor must
reject unsupported required roles or report missing adapter evidence, even though their declarations
parse.

There can be at most one `api-game` entry and at most one entry for each data role. Multiple executable
role entries may belong to that one setting. This does not permit several executable settings in one
host: later assessment must enforce the host-wide limit. Independent data prop packs may be combined
without merging their identities or implying another `Game` contract. Every data entry must point at
an asset of the matching kind. Browser entry IDs beginning with `rp-` are reserved in full, covering
the engine's current [`CHAT_MODULES`](../packages/api/src/routes/chat.ts) namespace and future additions.

Existing `GameParts` answers remain optional. The manifest does not turn an absent hook into a new
requirement or change its engine default. Its room, people, town, event, map, visitor, navigation and
soundscape hooks remain game-owned. `screens` is deprecated and ignored; map screens are supplied
through `maps.inEveryRoom`. A map-building contract may contain callbacks or executable script strings;
a declaration of a path does not make those bytes inert.

`Game.open` receives the web server, database and configuration. Schema `widen` calls may mutate table
definitions during module import. The current [`startServer`](../packages/api/src/start.ts),
[`game.open` and readiness hooks](../packages/api/src/app.ts), and
[`widen`](../packages/db/src/schema/widen.ts) therefore cannot be used as a pre-import inspection gate.
This parser is not called by any of them.

## Capabilities, dependencies and extensions

`capabilities` is `{required, optional}`; both arrays contain `{id, version}` records with namespaced
IDs and version integers. A capability is a requirement or an optional feature declaration, never an
authority grant or a sandbox. Unknown required capabilities must reject a package in later host
assessment. An unavailable optional capability remains unavailable; required behavior cannot secretly
depend on it. The parser validates these declarations and references, not a host's capability registry.

`dependencies` is `{mode: "reviewed-bundles", bundles}`. There must be exactly one bundle for every
module entry and none for data entries. The list allows at most 64 records:

```text
{
  entryPointId, path, format: "esm", reviewPath,
  hostImports: [{specifier, api, version}],
  unresolved: [], dynamicImports: false, nativeAddons: false
}
```

The bundle names its module entry and exact path. `reviewPath` names a different inventoried file.
Each host import has a distinct exact bare or `node:` specifier of at most 200 ASCII characters, a
namespaced API ID and a declared
integer API version. Relative, URL, query, fragment and dot-segment import spellings are not allowed.
This does not approve all `node:` imports: later owner review must approve the exact host-provided
imports, their authority and the pinned host implementation. No package-manager install, lifecycle
script or dependency resolution happens here.

The intended executable payload is a reviewed, self-contained ESM bundle with only explicitly reviewed
host imports. Its review must cover transitive dependency closure and the exact bytes. `unresolved`
must be empty; dynamic imports and native add-ons are forbidden declarations in v1. These are
**assertions**, not a static code analysis result. The parser does not detect a lying bundle, inspect
its imports or validate its review evidence. Missing or unresolved dependency evidence must prevent a
later compatibility conclusion. Any later execution needs the same immutable bytes that were reviewed.

`extensions` contains at most 64 `{id, version, required, data}` records with unique namespaced IDs.
Version 1 has no extension handlers: `required` must be `false`. Unknown required extensions reject
during parsing. `data` must be an object and remains inert metadata, including its nested values.
An optional extension cannot redefine a core field, relax validation, supply a loader, convey a secret,
configure a service or conceal required behavior. Adding semantic extensions requires a new reviewed
contract and supported reader, not interpretation of arbitrary metadata by this parser.

## Schema ownership and migrations

`schemas` is `{owned, engineExtensions, migrations}`:

- `owned` contains `{id, version, tables}` records. The logical schema ID is namespaced and must differ
  from the package ID; `tables` contains at least one SQL name. Schema IDs and table names are unique.
- `engineExtensions` contains `{table, columns, reviewPath}`. The engine table is unique and cannot
  also be a package-owned table. `columns` contains at least one `{name, type, operation}` record:
  column names are distinct SQL names, `type` is an ID, and `operation` is `add` or `narrow`.
  `reviewPath` must be inventoried. The type is a declaration, not executable SQL or proof that a
  column change is safe. Later review must preserve engine defaults and required constraints; added
  columns need a default or must allow null because the engine still creates rows without them.
- `migrations` contains `{id, owner, path, order, fromVersion, toVersion, baselinePath}`. IDs, orders
  and SQL paths are unique. Owner is a declared logical schema ID, or the package ID when reviewed
  engine extensions exist. Orders must strictly increase across the list. Each step advances exactly
  one version, starting at zero or above, and each owner's listed chain must be contiguous. An owned
  schema's listed chain must end at its declared version. SQL and baseline paths must both be
  inventoried and must differ.

Baseline references allow later assessment to compare the owner's migration history with the host's
applied ledger. Parsing does not read a baseline, prove a complete history or make a database change.
The existing [`game-database` ledger](../packages/api/src/first-start/game-database.ts) rejects changed
or missing applied migrations. Never change a released migration; add another. Ownership conflicts,
missing applied history and incompatible engine-column changes reject during later assessment.

## Authentication and services

`auth` is `{mode, visitorMode, staffPreview}`. The explicit baseline is `mode: "host"`,
`visitorMode: "off"`, `staffPreview: false`. This preserves the host's sign-in choice. The parser adds
no defaults and no mode changes the host by itself.

| Declaration              | Required capability at version 1 |
| ------------------------ | -------------------------------- |
| `mode: "package"`        | `manytowns.auth.package`         |
| `visitorMode: "engine"`  | `manytowns.visitors.engine`      |
| `visitorMode: "package"` | `manytowns.visitors.package`     |
| `staffPreview: true`     | `manytowns.staff-preview`        |

Package authentication, package visitors and staff preview also require a required `api-game` entry.
A later host assessment must preserve authentication by default and require explicit owner consent
and supported capabilities for a change. Package sign-in cannot coexist with engine email accounts
or host-only login. Current restrictions cover outside identity/account hooks as well as
`hasOwnSignIn`; see [`email-accounts.ts`](../packages/api/src/accounts/email-accounts.ts) and
[`PeopleRules`](../packages/api/src/game/people.ts). A declaration cannot authorize authentication
replacement, elevated staff access or an issuer change.

`services` contains `{id, api, versions, required, authority}` records. IDs and API IDs are namespaced;
service IDs are unique. Versions contain 1–32 distinct integers and must be declared under
`compatibility.apis`. `authority` is a list of distinct capability IDs already declared by the package.
For a required service, every authority must be a required capability. An optional service can refer
to required or optional capabilities. This records requested authority without granting it.

Services are logical requirements, not endpoints or deployment instructions. There are no fields for
URLs, ports, environment variables, connection strings, tokens, issuer settings or provisioning
commands. Later assessment must establish which host service satisfies each requirement. It must
reject an unavailable required service; unavailable optional services stay disabled without weakening
required behavior.

## Assets and licenses

`assets` contains `{id, kind, path, schemaVersion, licenseId, scope, pack}` records. Asset IDs and paths
are unique; paths must be inventoried and license IDs must resolve. Scope is `package`,
`shared-setting` or `world`; it describes distribution intent, not an instruction to publish anything.

| Kind                                      | Exact `schemaVersion`      |
| ----------------------------------------- | -------------------------- |
| `prop-catalog`                            | `game-prop-catalog@1`      |
| `prop-sheets`                             | `game-prop-sheets@1`       |
| `prop-grounds`                            | `game-ground-sheets@1`     |
| `prop-finished`                           | `game-finished-sheets@1`   |
| `prop-pieces`                             | `game-prop-pieces@1`       |
| `characters`                              | `game-character-catalog@1` |
| `theme`, `image`, `font`, `sound`, `data` | `null`                     |

These retain the existing prop and character versions rather than replacing them with a package
version. The parser checks the token, not the contents of the subordinate file.

All `prop-*` assets require `pack: {id, source, layer}`. Pack and source are namespaced IDs; the pack ID
must differ from the setting package ID. Layer is an integer from 0 through 65,535. Every declaration
of one pack must agree on source and layer, and two distinct packs cannot share a layer. Other asset
kinds require `pack: null`. This retains independent pack identity and explicit ordering; it does not
enable a prop pack or merge its catalog with the engine's.

`licenses` contains at least one `{id, expression, noticePaths, redistribution, source, attribution,
changes, evidencePaths}` record:

- IDs are unique. `expression` allows up to 200 ASCII letters, digits, spaces and the punctuation
  `.+():-`. It is a license label/expression declaration, not an SPDX parser or legal validation.
- `noticePaths` contains distinct inventoried paths. `evidencePaths` contains at least one distinct
  inventoried path. They preserve notices and the evidence supporting the claimed terms.
- `redistribution` is `allowed` or `restricted`. Every `shared-setting` asset must refer to an
  `allowed` license; a package license cannot override restricted asset terms.
- `source` is an HTTPS reference of at most 300 characters without credentials, query, fragment or
  backslash. It is metadata, never fetched by this tool.
- `attribution` and `changes` each contain 1–500 characters. State explicitly when no changes were made.

The package's own license and each asset's license must be mapped separately. Later review must read
the notices, attribution, original source, changes and license evidence and check actual distribution
permission. A self-declared `allowed` flag is insufficient. Existing shared-setting checks likewise
reject art that cannot be passed on; see [`readGameProps`](../packages/wa-maps/src/read-game-props.ts).
Nothing here permits restricted purchased art to enter the engine repository or a shared setting pack.
Engine art additions still require the licenses and credits described in [art.md](art.md).

## Bounds, paths and payload integrity

The JSON reader accepts one strict JSON value, after which manifest validation requires the versioned
object. It rejects duplicate decoded member names at every depth, including escaped spellings of the
same name; trailing content and commas; comments; a BOM; malformed UTF-8; lone surrogates; non-NFC
strings; C0 controls and DEL inside strings. It also rejects `__proto__`, `constructor` and `prototype`
member names at every depth. Numbers must be safe integers in ordinary decimal spelling: no negative
zero, fraction, exponent, `NaN` or infinity. Field rules further restrict permitted integer ranges.

| Reader limit                      | Maximum                 |
| --------------------------------- | ----------------------- |
| Raw UTF-8 manifest                | 1,048,576 bytes         |
| Nested object/array containers    | 32                      |
| Parsed values                     | 50,000                  |
| One decoded string or member name | 4,096 UTF-16 code units |
| One array                         | 4,096 items             |
| One object                        | 256 members             |

Field-level bounds are narrower where specified. The parser scans member names recursively, including
extension metadata, for secret and deployment-configuration terms such as password, credential,
private key, API key, token, authorization, cookie, environment, connection string, endpoint, issuer,
database URL and the exact key `env`.
These fields reject rather than being redacted. Do not put personal data, credentials or private
configuration into any string, metadata or review artifact. A key-name check cannot detect every
secret hidden in an innocently named value; content review remains necessary.

Paths use a deliberately small portable grammar: 1–240 ASCII characters total, slash-separated
components of at most 64 characters, each beginning with a letter, digit or underscore and continuing
with letters, digits, underscores, dashes or dots. No component may end in a dot. Windows device names
`con`, `prn`, `aux`, `nul`, `com0`–`com9` and `lpt0`–`lpt9`, including extensions and any capitalization,
are forbidden. Consequently absolute paths, drive letters, backslashes, URL schemes, percent encoding,
spaces, `.`/`..` components, empty components, hidden-file spellings and alternate-stream syntax reject.
Paths are used as written, never decoded or normalized into another spelling.

`integrity` is `{algorithm: "sha256", files}`. Its 1–4,096 file records are `{path, bytes, sha256}`.
Each declared byte length is an integer from zero through 4,294,967,296; total declared payload size
must not exceed 17,179,869,184 bytes (16 GiB). The inventory must be strictly sorted by ASCII path.
Paths must be unique without regard to ASCII case. Ancestor component case must also agree: `Art/a`
and `art/b` conflict. A path cannot identify both a file and an ancestor directory.

The inventory declares **every payload file**, including code, dependency reviews, schema baselines,
SQL, art, subordinate catalogs, notices and license evidence. All paths referenced by the manifest must
occur exactly in it. The root `setting-package.json` is excluded, with case variants rejected, to avoid
self-reference; the owner pins its raw bytes separately.

The parser checks inventory declarations and references only. It does not establish that the actual
package has exactly these files, that a path stays within its root, or that lengths and digests match.
Later assessment must reject missing and extra payloads, checksum or size mismatches, symlinks in any
component, nonregular files and filesystem escapes. It needs a complete captured package and immutable
reviewed bytes; this manifest alone is not that evidence. No filesystem verifier is implemented here.

## Expected rejection and later assessment

The fixtures exercise neutral valid records and independently invalid changes. The key distinction is
between a malformed declaration, which rejects now, and unsupported or unproven use, which cannot be
approved by parsing.

| Input or condition                                                                              | Result                                                                             |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Supported version, closed fields, valid references and explicit host auth                       | Parses; no host compatibility or trust conclusion.                                 |
| Unknown root/nested structural member, missing field or unsupported manifest version            | Rejects during parsing.                                                            |
| Duplicate raw JSON key, ambiguous identity, duplicate API/capability/service ID or unsafe path  | Rejects during parsing.                                                            |
| Unpaired engine version/revision lists or duplicated release/revision in `builds`               | Rejects during parsing.                                                            |
| Unsupported role kind/API pairing, missing API version 1 or reserved `rp-` browser ID           | Rejects during parsing.                                                            |
| Unknown required extension, unresolved bundle imports, declared dynamic import or native add-on | Rejects during parsing.                                                            |
| Missing inventory reference, case collision, manifest self-inventory or restricted shared asset | Rejects during parsing.                                                            |
| Unknown required capability/API, unsupported required role or service                           | Declaration may parse; later host assessment must reject unsupported requirements. |
| Unknown optional capability/service/extension                                                   | Stays unavailable or inert; cannot hide a required dependency.                     |
| Missing owner pin, payload verification, dependency review, migration baseline or host evidence | No compatibility/trust conclusion; later assessment remains incomplete.            |
| Package sign-in alongside host-only login or engine email accounts                              | Declaration may parse; later host assessment must reject the conflict.             |

## Adoption prerequisites and scope

This contract permits at most one executable setting, with independent data prop packs. It preserves
host authentication by default and leaves package trust with the local owner. It does not introduce
game-specific rules or import a game into the engine.

Before any later populated-world adoption, protect the existing data with the starter project's
corrected backup PR #14 and its starter upgrade, and document recovery prerequisites and ownership. Confirm
the backup procedure, protected data scope, migration history, engine/package pins and the evidence
needed for recovery before considering adoption. Dropped-art PR #13 is separate later work and is not
bundled into that prerequisite. These references identify required follow-up work; this change does
not assert that either PR is merged or that a recovery procedure has been exercised.

There is no merge, release, deployment, restore, recovery drill or live operation in MT-01. No running
world is changed. Future offline compatibility assessment, payload verification, installation and
activation require their own work and authorization. The public stable default remains unchanged.
