/** Closed wire contract. No game code, adapters, filesystem access or host defaults. */
const text = (max = 160, pattern) => ({ type: "string", min: 1, max, pattern });
const integer = (min = 1, max = 2147483647) => ({ type: "integer", min, max });
const literal = (...values) => ({ type: "enum", values });
const list = (items, min = 0, max = 256) => ({ type: "array", items, min, max });
const object = (properties) => ({ type: "object", properties });
const nullable = (value) => ({ type: "nullable", value });
const boolean = { type: "boolean" };
const id = text(100, /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u);
const namespace = text(120, /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)+$/u);
const sqlName = text(63, /^[a-z][a-z0-9_]*$/u);
// Release versions only: no tags, ranges, prereleases, build metadata or leading zeroes.
const release = text(40, /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u);
const digest = text(64, /^[a-f0-9]{64}$/u);
const path = { type: "path" };
const api = object({ id: namespace, versions: list(integer(), 1, 32) });
const capability = object({ id: namespace, version: integer() });

/** These are declaration contracts, not implemented loaders or compatibility promises. */
export const ROLES = Object.freeze({
  "api-game": { kind: "module", api: "manytowns.game", named: true },
  "api-browser": { kind: "module", api: "manytowns.browser-module", named: false },
  "map-build": { kind: "module", api: "manytowns.map-build", named: true },
  "play-server": { kind: "module", api: "manytowns.play-server", named: true },
  "play-client": { kind: "module", api: "manytowns.play-client", named: true },
  theme: { kind: "data", api: "manytowns.theme", named: false },
  props: { kind: "data", api: "manytowns.props", named: false },
  characters: { kind: "data", api: "manytowns.characters", named: false },
});

export const ASSET_SCHEMAS = Object.freeze({
  theme: null,
  "prop-catalog": "game-prop-catalog@1",
  "prop-sheets": "game-prop-sheets@1",
  "prop-grounds": "game-ground-sheets@1",
  "prop-finished": "game-finished-sheets@1",
  "prop-pieces": "game-prop-pieces@1",
  characters: "game-character-catalog@1",
  image: null,
  font: null,
  sound: null,
  data: null,
});

export const MANIFEST = object({
  schemaVersion: literal("setting-package@1"),
  package: object({
    id: namespace,
    version: release,
    publisher: object({ id: namespace, label: text() }),
    licenseId: id,
  }),
  compatibility: object({
    engine: object({
      builds: list(object({ version: release, revision: text(40, /^[a-f0-9]{40}$/u) }), 1, 64),
    }),
    apis: list(api, 1, 64),
  }),
  entryPoints: list(
    object({
      id,
      kind: literal("data", "module"),
      role: literal(...Object.keys(ROLES)),
      path,
      exportName: nullable(text(100, /^[A-Za-z_$][A-Za-z0-9_$]*$/u)),
      api: namespace,
      required: boolean,
    }),
    1,
    64,
  ),
  capabilities: object({ required: list(capability), optional: list(capability) }),
  dependencies: object({
    mode: literal("reviewed-bundles"),
    bundles: list(
      object({
        entryPointId: id,
        path,
        format: literal("esm"),
        reviewPath: path,
        hostImports: list(
          object({
            specifier: text(
              200,
              /^(?:node:[a-z][a-z0-9_/-]*|(?:@[a-z0-9-]+\/)?[a-z][a-z0-9._-]*(?:\/[a-zA-Z0-9._-]+)*)$/u,
            ),
            api: namespace,
            version: integer(),
          }),
        ),
        unresolved: list(text(), 0, 0),
        dynamicImports: literal(false),
        nativeAddons: literal(false),
      }),
      0,
      64,
    ),
  }),
  schemas: object({
    owned: list(object({ id: namespace, version: integer(), tables: list(sqlName, 1) })),
    engineExtensions: list(
      object({
        table: sqlName,
        columns: list(object({ name: sqlName, type: id, operation: literal("add", "narrow") }), 1),
        reviewPath: path,
      }),
    ),
    migrations: list(
      object({
        id,
        owner: namespace,
        path,
        order: integer(),
        fromVersion: integer(0),
        toVersion: integer(),
        baselinePath: path,
      }),
    ),
  }),
  auth: object({
    mode: literal("host", "package"),
    visitorMode: literal("off", "engine", "package"),
    staffPreview: boolean,
  }),
  services: list(
    object({
      id: namespace,
      api: namespace,
      versions: list(integer(), 1, 32),
      required: boolean,
      authority: list(namespace),
    }),
  ),
  assets: list(
    object({
      id,
      kind: literal(...Object.keys(ASSET_SCHEMAS)),
      path,
      schemaVersion: nullable(text(100)),
      licenseId: id,
      scope: literal("package", "shared-setting", "world"),
      pack: nullable(object({ id: namespace, source: namespace, layer: integer(0, 65535) })),
    }),
  ),
  licenses: list(
    object({
      id,
      expression: text(200, /^[A-Za-z0-9.+(): -]+$/u),
      noticePaths: list(path),
      redistribution: literal("allowed", "restricted"),
      source: text(300, /^https:\/\/[^\s]+$/u),
      attribution: text(500),
      changes: text(500),
      evidencePaths: list(path, 1),
    }),
    1,
  ),
  integrity: object({
    algorithm: literal("sha256"),
    files: list(object({ path, bytes: integer(0, 4294967296), sha256: digest }), 1, 4096),
  }),
  // Version 1 has no semantic extensions. Unknown optional metadata is retained inertly.
  extensions: list(
    object({
      id: namespace,
      version: integer(),
      required: literal(false),
      data: { type: "metadata" },
    }),
    0,
    64,
  ),
});
